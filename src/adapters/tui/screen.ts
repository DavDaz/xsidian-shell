// The screen: what happened scrolls up, and under it is one thing at a time: the message being written, a question or a spinner.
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
  TuiMainScreen,
  type Component,
  type EditorTheme,
  type Terminal,
} from '@earendil-works/pi-tui'
import { cleanLines } from '../report.ts'
import type { Front } from '../terminal.ts'
import { createPrompts, type Hold, type Open, type ScreenPrompts } from './prompts.ts'

export interface Screen extends Front {
  prompts: ScreenPrompts
  /** Runs something Esc can stop. */
  interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T>
  /** The next message of the person, or one that was sent to the screen. Undefined when they leave. */
  read(): Promise<string | { sent: string } | undefined>
  /** A message from somewhere else, such as an extension: read at once, or after what is being done. */
  send(text: string): void
  /** Forgets what was sent and not read. */
  drop(): void
  /** Gives the terminal back. */
  close(): Promise<void>
}

type Reading = { name: 'reading'; leave(): void; take(): void }
type Mode = { name: 'working' } | Reading | { name: 'asking'; cancel(): void }

const WORKING = 'Working… (Ctrl-C quits)'
const STOPPABLE = 'Working… (Esc stops, Ctrl-C quits)'

const same = (text: string) => text
const dim = (text: string) => `\x1b[2m${text}\x1b[22m`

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

  let mode: Mode = { name: 'working' }
  let stopped = false
  /** What Esc stops, when what runs can be stopped. */
  let running: AbortController | undefined
  /** The messages sent to the screen and not read yet. */
  let waiting: string[] = []

  function show(parts: Component[], focus: Component | null): void {
    if (!parts.includes(spinner)) spinner.stop()
    below.clear()
    if (parts.length > 0) for (const part of [new Spacer(1), ...parts]) below.addChild(part)
    tui.setFocus(focus)
    tui.requestRender()
  }

  function work(): void {
    mode = { name: 'working' }
    spinner.start()
    show([spinner], null)
  }

  function print(text: string): void {
    history.addChild(text.trim() ? new Text(cleanLines(text), 0, 0) : new Spacer(1))
    tui.requestRender()
  }

  /** Shows the message being written, with whatever it had, unless one that was sent is waiting. */
  function reading(mine: Reading): void {
    mode = mine
    show([editor], editor)
    if (waiting.length > 0) mine.take()
  }

  const hold: Hold = <T>(message: string, open: (answer: (value: T, shown: string) => void) => Open) =>
    new Promise<T | typeof CANCEL_SYMBOL>((resolve) => {
      // An extension can ask while a message is being written, which is gone back to.
      const interrupted = mode.name === 'reading' ? mode : undefined
      const finish = (value: T | typeof CANCEL_SYMBOL, shown: string) => {
        print(`\n${message}\n> ${shown}`)
        if (interrupted) reading(interrupted)
        else work()
        resolve(value)
      }
      const { parts, focus } = open(finish)
      mode = { name: 'asking', cancel: () => finish(CANCEL_SYMBOL, 'cancelled') }
      show([new Text(cleanLines(message), 0, 0), ...parts], focus)
    })

  function stop(): void {
    if (stopped) return
    stopped = true
    // What is under the history, a spinner included, would stay in the terminal.
    // pi-tui writes a space where it leaves the cursor, so it is left on an empty line.
    show([], null)
    below.addChild(new Spacer(1))
    tui.renderNow()
    tui.stop()
  }

  tui.addInputListener((data) => {
    // A key being let go is not a second press.
    if (isKeyRelease(data)) return undefined
    const ctrlC = matchesKey(data, 'ctrl+c')

    if (mode.name === 'working') {
      // Anything else was typed before there was a question to read.
      if (ctrlC) {
        stop()
        interrupt()
      } else if (running && matchesKey(data, 'escape')) {
        running.abort()
        // So an extension that keeps sending messages can be stopped.
        waiting = []
        spinner.setMessage('Stopping…')
      }
    } else if (mode.name === 'asking') {
      if (!ctrlC && !matchesKey(data, 'escape')) return undefined
      mode.cancel()
    } else {
      if (!ctrlC) return undefined
      if (editor.getText()) editor.setText('')
      else mode.leave()
      tui.requestRender()
    }
    return { consume: true }
  })

  tui.addChild(history)
  tui.addChild(below)
  tui.start()

  return {
    interactive: true,
    print,
    prompts: createPrompts(tui, THEME, hold),
    read: () =>
      new Promise((resolve) => {
        const done = (message: string | { sent: string } | undefined) => {
          if (message === undefined) {
            mode = { name: 'working' }
            show([], null)
          } else work()
          resolve(message)
        }
        editor.onSubmit = (message) => {
          editor.addToHistory(message)
          done(message)
        }
        reading({ name: 'reading', leave: () => done(undefined), take: () => done({ sent: waiting.shift()! }) })
      }),
    send(text) {
      if (running?.signal.aborted) return
      waiting.push(text)
      if (mode.name === 'reading') mode.take()
    },
    drop: () => void (waiting = []),
    async interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const controller = new AbortController()
      running = controller
      spinner.setMessage(STOPPABLE)
      work()
      try {
        return await run(controller.signal)
      } finally {
        running = undefined
        spinner.setMessage(WORKING)
      }
    },
    close: async () => {
      if (stopped) return
      // So a key still on its way does not reach the shell.
      await terminal.drainInput()
      stop()
    },
  }
}
