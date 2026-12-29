// The screen: what happened scrolls up, and under it is one thing at a time: the message being written, a question, a
// window of an extension or a spinner. Around it, the panels and status that extensions keep.
import { CANCEL_SYMBOL } from '@clack/prompts'
import {
  Container,
  Editor,
  getKeybindings,
  isKeyRelease,
  KeybindingsManager,
  Loader,
  matchesKey,
  ProcessTerminal,
  setKeybindings,
  Spacer,
  Text,
  TUI_KEYBINDINGS,
  TuiMainScreen,
  type Component,
  type EditorTheme,
  type KeyId,
  type OverlayHandle,
  type OverlayOptions,
  type Terminal,
  type TUI,
} from '@earendil-works/pi-tui'
import { cleanLines, plain } from '../report.ts'
import type { Front } from '../terminal.ts'
import { createCompletion, type Completion } from './complete.ts'
import { markdown } from './markdown.ts'
import { dim, paint } from './paint.ts'
import { createParts, fenced, type Drawn, type Panel } from './extension-parts.ts'
import { createPrompts, type Hold, type Open, type ScreenPrompts } from './prompts.ts'

/** A window over what is on the screen, instead of one under the history. */
export interface Overlay {
  options?: OverlayOptions | (() => OverlayOptions)
  onHandle?(handle: OverlayHandle): void
}

/** Where extensions draw, besides what is printed and asked. */
export interface Stage {
  /** Shows a component until it calls `done`, or until Ctrl-C, which gives undefined. */
  window<T>(build: (tui: TUI, done: (result: T) => void) => Drawn | Promise<Drawn>, overlay?: Overlay): Promise<T | undefined>
  /** Keeps a panel over the message, or `below` it. Without content, takes it off. */
  panel(key: string, content: Panel | undefined, below?: boolean): void
  status(key: string, text: string | undefined): void
  /** The message being written. */
  draft(): string
  setDraft(text: string): void
  pasteDraft(text: string): void
  /** Takes off the windows, panels and status. */
  clear(): void
}

/** A key that an extension adds. */
export interface Shortcut {
  key: string
  description?: string
  run(): Promise<void>
}

export interface Screen extends Front, Stage {
  prompts: ScreenPrompts
  /** Shows what the agent answered, with its format. */
  say(text: string): void
  /** Runs something Esc can stop. */
  interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T>
  /** The next message of the person, or one that was sent to the screen. Undefined when they leave. */
  read(): Promise<string | { sent: string } | undefined>
  /** A message from somewhere else, such as an extension: read at once, or after what is being done. */
  send(text: string): void
  /** Forgets what was sent and not read. */
  drop(): void
  /** The commands completed while a message is written. */
  complete(from: () => Completion[]): void
  /** The keys extensions add, used while a message is written. Ours, and those of typing, are not theirs to take. */
  shortcuts(from: () => Shortcut[]): void
  /** Those of them that work. */
  usableShortcuts(): Shortcut[]
  /** Gives the terminal back. */
  close(): Promise<void>
}

interface Reading {
  leave(): void
  take(): void
}

/** A question or a window: what is open over the message being written, or over the spinner. */
interface Layer {
  /** What it shows under the history. A window over the rest shows itself. */
  parts?: Component[]
  focus: Component
  overlay?: OverlayHandle
  /** Hidden by us, behind what is asked. Its extension may hide it too, which is not ours to undo. */
  covered?: boolean
  /** It leaves the keys to what is under it. */
  passive?: boolean
  /** Esc cancels a question. A window is given it, as it may use it. */
  escapes: boolean
  cancel(): void
}

const WORKING = 'Working… (Ctrl-C quits)'
const STOPPABLE = 'Working… (Esc stops, Ctrl-C quits)'
/** A character on its own is typed, not a key of an extension. */
const TYPED = /^(shift\+)?(.|space)$/

const same = (text: string) => text

const THEME: EditorTheme = {
  borderColor: dim,
  selectList: { selectedPrefix: same, selectedText: same, description: dim, scrollInfo: dim, noMatch: dim },
}

/** Raw mode takes Ctrl-C from the terminal, so it is sent to the process, which stops the command that runs. */
const interruptProcess = () => void process.kill(process.pid, 'SIGINT')

export function createScreen(
  terminal: Terminal = new ProcessTerminal(),
  { interrupt = interruptProcess }: { interrupt?: () => unknown } = {},
): Screen {
  // Alt+Enter is what reaches every terminal, tmux included.
  setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS, { 'tui.input.newLine': ['shift+enter', 'ctrl+j', 'alt+enter'] }))

  const tui = new TuiMainScreen(terminal)
  const history = new Container()
  const below = new Container()
  const editor = new Editor(tui, THEME)
  const spinner = new Loader(tui, same, dim, WORKING)
  spinner.stop()
  const kept = createParts(tui)

  /** What is under the questions and windows: nothing, the spinner or the message being written. */
  let base: 'idle' | 'working' | Reading = 'idle'
  const layers: Layer[] = []
  let spinning = false
  let stopped = false
  /** What Esc stops, when what runs can be stopped. */
  let running: AbortController | undefined
  /** The messages sent to the screen and not read yet. */
  let waiting: string[] = []
  let added: () => Shortcut[] = () => []
  let commands: () => Completion[] = () => []
  editor.setAutocompleteProvider(createCompletion(() => commands()))

  const holdsKeys = () => layers.findLast((layer) => !layer.passive)

  /** Started only when it was not, so what changes around it does not hold it still. */
  function spin(on: boolean): void {
    if (on === spinning) return
    spinning = on
    if (on) spinner.start()
    else spinner.stop()
  }

  function draw(): void {
    const asked = layers.findLast((layer) => layer.parts)
    const current: Component[] = asked?.parts ?? (base === 'idle' ? [] : base === 'working' ? [spinner] : [editor])
    // A window over the rest would cover what is asked after it.
    layers.forEach((layer, index) => {
      const covered = asked !== undefined && index < layers.indexOf(asked)
      if (layer.overlay && covered !== Boolean(layer.covered)) layer.overlay.setHidden((layer.covered = covered))
    })
    spin(current.includes(spinner))

    const parts = [...kept.over(), ...current, ...kept.under()]
    below.clear()
    if (parts.length > 0) for (const part of [new Spacer(1), ...parts]) below.addChild(part)
    tui.requestRender()
  }

  /** Something was opened or closed, so the keys may go somewhere else. */
  function arrange(): void {
    draw()
    const top = holdsKeys()
    tui.setFocus(top?.focus ?? (typeof base === 'object' ? editor : null))
    if (!top && typeof base === 'object' && waiting.length > 0) base.take()
  }

  function remove(layer: Layer): boolean {
    const index = layers.indexOf(layer)
    if (index >= 0) layers.splice(index, 1)
    return index >= 0
  }

  function print(text: string): void {
    history.addChild(text.trim() ? new Text(paint(cleanLines(text)), 0, 0) : new Spacer(1))
    tui.requestRender()
  }

  function say(text: string): void {
    history.addChild(new Spacer(1))
    history.addChild(markdown(text))
    tui.requestRender()
  }

  const hold: Hold = <T>(message: string, open: (answer: (value: T, shown: string) => void) => Open, signal?: AbortSignal) =>
    new Promise<T | typeof CANCEL_SYMBOL>((resolve) => {
      if (signal?.aborted) return resolve(CANCEL_SYMBOL)
      const finish = (value: T | typeof CANCEL_SYMBOL, shown: string) => {
        if (!remove(layer)) return
        signal?.removeEventListener('abort', cancel)
        print(`\n${message}\n> ${shown}`)
        arrange()
        resolve(value)
      }
      const cancel = () => finish(CANCEL_SYMBOL, 'cancelled')
      const { parts, focus } = open(finish)
      const layer: Layer = { parts: [new Text(cleanLines(message), 0, 0), ...parts], focus, escapes: true, cancel }
      signal?.addEventListener('abort', cancel, { once: true })
      layers.push(layer)
      arrange()
    })

  function openWindow<T>(build: (tui: TUI, done: (result: T) => void) => Drawn | Promise<Drawn>, overlay?: Overlay): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      let layer: Layer | undefined
      let component: Drawn | undefined
      let closed = false

      function done(result?: T): void {
        if (closed) return
        closed = true
        if (layer) {
          remove(layer)
          layer.overlay?.hide()
        }
        component?.dispose?.()
        arrange()
        resolve(result)
      }

      function show(built: Drawn): void {
        component = fenced(built)
        // It was done before it was ever shown.
        if (closed) return component.dispose?.()
        layer = { focus: component, escapes: false, cancel: () => done() }
        if (!overlay) layer.parts = [component]
        else {
          const options = typeof overlay.options === 'function' ? overlay.options() : overlay.options
          layer.overlay = tui.showOverlay(component, options)
          layer.passive = options?.nonCapturing
          overlay.onHandle?.(layer.overlay)
        }
        layers.push(layer)
        arrange()
      }

      const fail = (error: unknown) => {
        closed = true
        reject(error)
      }
      try {
        const built = build(tui, done)
        // Shown at once when it can be, so no key goes past it.
        if ('then' in built) built.then(show).catch(fail)
        else show(built)
      } catch (error) {
        fail(error)
      }
    })
  }

  function usableShortcuts(): Shortcut[] {
    const ours = new Set<string>(['ctrl+c', 'escape', ...Object.values(getKeybindings().getResolvedBindings()).flat().filter((key) => key !== undefined)])
    return added().filter(({ key }) => !ours.has(key) && !TYPED.test(key))
  }

  function stop(): void {
    if (stopped) return
    stopped = true
    // What is under the history, a spinner included, would stay in the terminal.
    for (const layer of layers.splice(0)) layer.overlay?.hide()
    kept.clear()
    base = 'idle'
    draw()
    // pi-tui writes a space where it leaves the cursor, so it is left on an empty line.
    below.addChild(new Spacer(1))
    tui.renderNow()
    tui.stop()
  }

  tui.addInputListener((data) => {
    // A key being let go is not a second press.
    if (isKeyRelease(data)) return undefined
    const ctrlC = matchesKey(data, 'ctrl+c')
    const top = holdsKeys()

    if (top) {
      if (!ctrlC && !(top.escapes && matchesKey(data, 'escape'))) return undefined
      top.cancel()
    } else if (typeof base === 'object') {
      if (!ctrlC) {
        const shortcut = usableShortcuts().find(({ key }) => matchesKey(data, key as KeyId))
        if (!shortcut) return undefined
        void shortcut.run()
      } else if (editor.getText()) editor.setText('')
      else base.leave()
      tui.requestRender()
    } else if (ctrlC) {
      stop()
      interrupt()
    } else if (running && matchesKey(data, 'escape')) {
      // Anything else was typed before there was a question to read.
      running.abort()
      // So an extension that keeps sending messages can be stopped.
      waiting = []
      spinner.setMessage('Stopping…')
    }
    return { consume: true }
  })

  tui.addChild(history)
  tui.addChild(below)
  tui.start()

  return {
    interactive: true,
    print,
    say,
    prompts: createPrompts(tui, THEME, hold),
    read: () =>
      new Promise((resolve) => {
        const done = (message: string | { sent: string } | undefined) => {
          base = message === undefined ? 'idle' : 'working'
          arrange()
          resolve(message)
        }
        editor.onSubmit = (message) => {
          editor.addToHistory(message)
          done(message)
        }
        base = { leave: () => done(undefined), take: () => done({ sent: waiting.shift()! }) }
        arrange()
      }),
    send(text) {
      if (running?.signal.aborted) return
      waiting.push(text)
      if (typeof base === 'object' && !holdsKeys()) base.take()
    },
    drop: () => void (waiting = []),
    async interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const controller = new AbortController()
      running = controller
      spinner.setMessage(STOPPABLE)
      base = 'working'
      arrange()
      try {
        return await run(controller.signal)
      } finally {
        running = undefined
        spinner.setMessage(WORKING)
      }
    },
    window: openWindow,
    panel(key, content, below) {
      kept.panel(key, content, below)
      draw()
    },
    status(key, text) {
      kept.status(key, text)
      draw()
    },
    draft: () => editor.getExpandedText(),
    setDraft(text) {
      editor.setText(cleanLines(plain(text)))
      tui.requestRender()
    },
    pasteDraft(text) {
      editor.handleInput(`\x1b[200~${cleanLines(plain(text))}\x1b[201~`)
      tui.requestRender()
    },
    clear() {
      // The windows only: a question may be ours.
      for (const layer of [...layers]) if (!layer.escapes) layer.cancel()
      kept.clear()
      draw()
    },
    complete: (from) => void (commands = from),
    shortcuts: (from) => void (added = from),
    usableShortcuts,
    close: async () => {
      if (stopped) return
      // So a key still on its way does not reach the shell.
      await terminal.drainInput()
      stop()
    },
  }
}
