// The screen: what happened scrolls up, and under it is one thing at a time: the message being written, a question or a
// spinner.
import { CANCEL_SYMBOL } from '@clack/prompts'
import {
  Container,
  Editor,
  isKeyRelease,
  KeybindingsManager,
  Loader,
  matchesKey,
  ProcessTerminal,
  setKeybindings,
  Spacer,
  Text,
  TUI_KEYBINDINGS,
  type Component,
  type EditorTheme,
  truncateToWidth,
  type Terminal,
} from '@earendil-works/pi-tui'
import type { RunWatch } from '../../core/agent-runner.ts'
import type { Phase } from '../config.ts'
import { cleanLines } from '../report.ts'
import type { Front } from '../terminal.ts'
import { createAgentsView, type AgentsView } from './agents.ts'
import { createCompletion, type Completion } from './complete.ts'
import { CoveringScreen } from './covering.ts'
import { markdown } from './markdown.ts'
import { dim, paint } from './paint.ts'
import { createPrompts, type Hold, type Open, type ScreenPrompts } from './prompts.ts'
import { agentName, agentWindow, formatElapsed, speaking, type ShownRun } from './steps.ts'

export interface Screen extends Front {
  prompts: ScreenPrompts
  /** Shows what the agent answered, with its format. */
  say(text: string): void
  /** Runs something Esc can stop. */
  interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T>
  /** The next message of the person. Undefined when they leave. */
  read(): Promise<string | undefined>
  /** The commands completed while a message is written. */
  complete(from: () => Completion[]): void
  /** The line kept under everything, asked for each time it is drawn. */
  status(from: () => string): void
  /** Opens the view of what each agent did. The person closes it. */
  agents(): void
  /** Takes the runs out of that view. */
  forgetAgents(): void
  /** Gives the terminal back. */
  close(): Promise<void>
}

/** A question: what is open over the message being written, or over the spinner. */
interface Layer {
  parts: Component[]
  focus: Component
  cancel(): void
}

const WORKING = 'Working… (Ctrl-C quits)'
const STOPPABLE = 'Working… (Esc stops, Ctrl-C quits)'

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

  const tui = new CoveringScreen(terminal)
  const history = new Container()
  const below = new Container()
  const editor = new Editor(tui, THEME)
  const spinner = new Loader(tui, same, dim, WORKING)
  spinner.stop()

  /** What is under the questions: nothing, the spinner, or the message being written and what leaves it. */
  let base: 'idle' | 'working' | { leave(): void } = 'idle'
  const layers: Layer[] = []
  let spinning = false
  let stopped = false
  /** What Esc stops, when what runs can be stopped. */
  let running: AbortController | undefined
  let commands: () => Completion[] = () => []
  /** The line under everything, once there is one. */
  let footer: Component | undefined
  /** Ctrl+O: everything an agent did is shown, or only the last of it. */
  let expanded = false
  /** What the view of the agents lists, oldest first. */
  let runs: ShownRun[] = []
  /** That view, while it is open. It takes every key. */
  let view: AgentsView | undefined
  const seen = { open: () => expanded, changed: () => tui.requestRender() }
  editor.setAutocompleteProvider(createCompletion(() => commands()))

  /** Started only when it was not, so what changes around it does not hold it still. */
  function spin(on: boolean): void {
    if (on === spinning) return
    spinning = on
    if (on) spinner.start()
    else spinner.stop()
  }

  function draw(): void {
    const current: Component[] = layers.at(-1)?.parts ?? (base === 'idle' ? [] : base === 'working' ? [spinner] : [editor])
    spin(current.includes(spinner))

    below.clear()
    if (current.length > 0) for (const part of [new Spacer(1), ...current, ...(footer ? [footer] : [])]) below.addChild(part)
    tui.requestRender()
  }

  function showAgents(on: boolean): void {
    if (on === Boolean(view)) return
    // A question that comes stays under it: a key meant for the view must not answer it.
    view = on ? createAgentsView({ runs: () => runs, asked: () => layers.length > 0, close: () => showAgents(false) }) : undefined
    tui.cover(view?.render)
  }

  /** Something was opened or closed, so the keys may go somewhere else. */
  function arrange(): void {
    draw()
    tui.setFocus(layers.at(-1)?.focus ?? (typeof base === 'object' ? editor : null))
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

  /** What the spinner says: who works and for how long, when it is an agent with a window. */
  let working: { name: string; since: number; clock: ReturnType<typeof setInterval> } | undefined

  function status(): void {
    // Said once Esc is pressed, and it stays until what runs ends.
    if (running?.signal.aborted) return
    if (!working) return spinner.setMessage(running ? STOPPABLE : WORKING)
    const keys = `Ctrl+O expands, ${running ? 'Esc stops, ' : ''}Alt+A agents, Ctrl-C quits`
    spinner.setMessage(`${working.name} · ${formatElapsed(performance.now() - working.since)} (${keys})`)
  }

  function idle(): void {
    clearInterval(working?.clock)
    working = undefined
    status()
  }

  function watch(phase: Phase, model: string, about?: string): RunWatch {
    const add = (part: Component) => history.addChild(part)
    if (phase === 'chat') return speaking(add, seen)

    const { part, watch, run } = agentWindow({ phase, model, about }, seen)
    add(part)
    runs.push(run)
    idle()
    // The time is on the spinner: a line that has scrolled away cannot change without everything being drawn again.
    working = { name: agentName(phase), since: performance.now(), clock: setInterval(status, 1000) }
    status()
    tui.requestRender()
    return {
      ...watch,
      end: (end) => {
        watch.end(end)
        idle()
      },
    }
  }

  const hold: Hold = <T>(message: string, open: (answer: (value: T, shown: string) => void) => Open) =>
    new Promise<T | typeof CANCEL_SYMBOL>((resolve) => {
      const finish = (value: T | typeof CANCEL_SYMBOL, shown: string) => {
        if (!remove(layer)) return
        print(`\n${message}\n> ${shown}`)
        arrange()
        resolve(value)
      }
      const { parts, focus } = open(finish)
      const layer: Layer = { parts: [new Text(cleanLines(message), 0, 0), ...parts], focus, cancel: () => finish(CANCEL_SYMBOL, 'cancelled') }
      layers.push(layer)
      arrange()
    })

  function stop(): void {
    if (stopped) return
    stopped = true
    idle()
    showAgents(false)
    // What is under the history, a spinner included, would stay in the terminal.
    layers.splice(0)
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
    if (matchesKey(data, 'alt+a')) {
      showAgents(!view)
      return { consume: true }
    }
    if (view) {
      view.press(data)
      tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+o')) {
      expanded = !expanded
      tui.requestRender()
      return { consume: true }
    }
    const ctrlC = matchesKey(data, 'ctrl+c')
    const asked = layers.at(-1)

    if (asked) {
      if (!ctrlC && !matchesKey(data, 'escape')) return undefined
      asked.cancel()
    } else if (typeof base === 'object') {
      if (!ctrlC) return undefined
      if (editor.getText()) editor.setText('')
      else base.leave()
      tui.requestRender()
    } else if (ctrlC) {
      stop()
      interrupt()
    } else if (running && matchesKey(data, 'escape')) {
      // Anything else was typed before there was a question to read.
      running.abort()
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
    watch,
    windowed: true,
    prompts: createPrompts(tui, THEME, hold),
    read: () =>
      new Promise((resolve) => {
        const done = (message: string | undefined) => {
          base = message === undefined ? 'idle' : 'working'
          arrange()
          resolve(message)
        }
        editor.onSubmit = (message) => {
          editor.addToHistory(message)
          done(message)
        }
        base = { leave: () => done(undefined) }
        arrange()
      }),
    async interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const controller = new AbortController()
      running = controller
      status()
      base = 'working'
      arrange()
      try {
        return await run(controller.signal)
      } finally {
        running = undefined
        status()
      }
    },
    agents: () => showAgents(true),
    forgetAgents: () => void (runs = []),
    complete: (from) => void (commands = from),
    status: (from) => {
      footer = { render: (width) => [truncateToWidth(from(), width, '…')], invalidate: () => {} }
      draw()
    },
    close: async () => {
      if (stopped) return
      // So a key still on its way does not reach the shell.
      await terminal.drainInput()
      stop()
    },
  }
}
