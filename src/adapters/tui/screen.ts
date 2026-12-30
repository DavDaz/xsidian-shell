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
import { mayHoldKey } from '../arguments.ts'
import type { Phase } from '../config.ts'
import { cleanLines, formatElapsed } from '../report.ts'
import type { Front } from '../terminal.ts'
import { createAgentsView, type AgentsView } from './agents.ts'
import { createCompletion, type Completion } from './complete.ts'
import { CoveringScreen } from './covering.ts'
import type { ShownJobs } from './jobs.ts'
import { markdown } from './markdown.ts'
import { dim, paint } from './paint.ts'
import { createPrompts, type Hold, type Open, type ScreenPrompts } from './prompts.ts'
import { agentName, agentWindow, speaking, type ShownRun } from './steps.ts'

/** What `read` gives when a turn is to start by itself, with no message of the person. */
export const WOKEN = Symbol('woken')

export interface Screen extends Front {
  prompts: ScreenPrompts
  /** Prints what comes at any moment: with a question open, once it is answered. */
  later(text: string): void
  /** Shows what the agent answered, with its format. */
  say(text: string): void
  /** Runs something Esc can stop. */
  interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T>
  /**
   * The next message of the person. Undefined when they leave. `due`: while nothing is written, asked or shown over it,
   * WOKEN is given instead once it says so.
   */
  read(due?: () => boolean): Promise<string | undefined | typeof WOKEN>
  /** What `due` says may have changed. */
  rouse(): void
  /**
   * Shows the runs of an agent that works apart from any message: in the view of the agents, where `stop` stops it,
   * and in one line once it ends.
   */
  watchAside(stop: () => void): Front['watch']
  /** The commands completed while a message is written. */
  complete(from: () => Completion[]): void
  /** The line kept under everything, asked for each time it is drawn. */
  status(from: () => string): void
  /** Opens the view of what each agent did. The person closes it. */
  agents(): void
  /** Takes the runs out of that view. */
  forgetAgents(): void
  /** What the view of the jobs lists, and how one is stopped. */
  listJobs(from: ShownJobs): void
  /** Opens that view. The person closes it. */
  jobs(): void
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

type Kind = 'agents' | 'jobs'

/** What the view of each says of itself. */
const VIEWS = {
  agents: { title: 'Agents', noun: 'agent', none: 'No agent has worked yet. Explorers, planners, workers and reviewers are listed here, and the conversation is not.' },
  jobs: { title: 'Jobs', noun: 'job', none: 'No background jobs. The commands the agent leaves running are listed here.' },
}

/** The key that opens each view, closes it, or switches to it from the other. */
const VIEW_KEYS = [['alt+a', 'agents'], ['alt+j', 'jobs']] as const

const THEME: EditorTheme = {
  borderColor: dim,
  selectList: { selectedPrefix: same, selectedText: same, description: dim, scrollInfo: dim, noMatch: dim },
}

/** Raw mode takes Ctrl-C from the terminal, so it is sent to the process, which stops the command that runs. */
const interruptProcess = () => void process.kill(process.pid, 'SIGINT')

/** How long after the last key a turn may start by itself: what was deleted may be about to be written again. */
const QUIET_MS = 1000

export function createScreen(
  terminal: Terminal = new ProcessTerminal(),
  { interrupt = interruptProcess, quietMs = QUIET_MS }: { interrupt?: () => unknown; quietMs?: number } = {},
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
  let jobs: ShownJobs = { runs: () => [], stop: async () => {} }
  /** The view of one of the two, while it is open. It takes every key. */
  let view: (AgentsView & { kind: Kind; clock: ReturnType<typeof setInterval> }) | undefined
  /** The agents with a window that are at work, in the order they started: several may at once. */
  const working = new Set<{ name: string; since: number }>()
  /** Moves the time on the spinner while any works. */
  let clock: ReturnType<typeof setInterval> | undefined
  const seen = { open: () => expanded, changed: () => tui.requestRender(), crowded: () => working.size > 1 }
  /** Ends the read in course with WOKEN, when nothing is in the way. */
  let wake: (() => void) | undefined
  // Later, so the key being answered has done all it does.
  const rouse = () => void setTimeout(() => wake?.())
  let lastKey = -Infinity
  /** What waits for the questions to be answered: over a tall one, a change of the history clears the scrollback. */
  const held: Component[] = []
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

  function show(kind: Kind | undefined): void {
    if (kind === view?.kind) return
    clearInterval(view?.clock)
    view = undefined
    if (kind) {
      const listed =
        kind === 'agents'
          ? // Only those apart from the message: the others are stopped with it.
            { runs: () => runs, stops: (run: ShownRun) => run.stop !== undefined && !run.ended(), stop: (run: ShownRun) => run.stop?.() }
          : { runs: () => jobs.runs(), stop: (run: ShownRun) => void jobs.stop(run).then(() => tui.requestRender()) }
      // A question that comes stays under it: a key meant for the view must not answer it.
      const opened = createAgentsView({ ...VIEWS[kind], ...listed, asked: () => layers.length > 0, close: () => show(undefined) })
      // Its times move also when nothing else does.
      view = { ...opened, kind, clock: setInterval(() => tui.requestRender(), 1000) }
    }
    tui.cover(view?.render)
    rouse()
  }

  /** Something was opened or closed, so the keys may go somewhere else. */
  function arrange(): void {
    if (layers.length === 0) for (const part of held.splice(0)) history.addChild(part)
    draw()
    tui.setFocus(layers.at(-1)?.focus ?? (typeof base === 'object' ? editor : null))
    rouse()
  }

  function remove(layer: Layer): boolean {
    const index = layers.indexOf(layer)
    if (index >= 0) layers.splice(index, 1)
    return index >= 0
  }

  const printed = (text: string) => (text.trim() ? new Text(paint(cleanLines(text)), 0, 0) : new Spacer(1))

  function print(text: string): void {
    history.addChild(printed(text))
    tui.requestRender()
  }

  /** Adds to the history what comes at any moment, once no question is open. */
  function add(part: Component): void {
    if (layers.length > 0) held.push(part)
    else history.addChild(part)
    tui.requestRender()
  }

  function say(text: string): void {
    history.addChild(new Spacer(1))
    history.addChild(markdown(text))
    tui.requestRender()
  }

  /** What the spinner says: who works and for how long, when it is an agent with a window. */
  function status(): void {
    // Said once Esc is pressed, and it stays until what runs ends.
    if (running?.signal.aborted) return
    const [first] = working
    if (!first) return spinner.setMessage(running ? STOPPABLE : WORKING)
    const who = working.size > 1 ? `${working.size} agents` : first.name
    const keys = `Ctrl+O expands, ${running ? 'Esc stops, ' : ''}Alt+A agents, Alt+J jobs, Ctrl-C quits`
    spinner.setMessage(`${who} · ${formatElapsed(performance.now() - first.since)} (${keys})`)
  }

  /** One is no longer at work, or none is. */
  function left(one?: { name: string; since: number }): void {
    if (one) working.delete(one)
    else working.clear()
    if (working.size === 0) {
      clearInterval(clock)
      clock = undefined
    }
    status()
  }

  function watch(phase: Phase, model: string, about?: string): RunWatch {
    const add = (part: Component) => history.addChild(part)
    if (phase === 'chat') return speaking(add, seen)

    const { part, watch, run } = agentWindow({ phase, model, about }, seen)
    add(part)
    runs.push(run)
    // The time is on the spinner: a line that has scrolled away cannot change without everything being drawn again.
    const one = { name: agentName(phase), since: performance.now() }
    working.add(one)
    clock ??= setInterval(status, 1000)
    status()
    tui.requestRender()
    return {
      ...watch,
      end: (end) => {
        watch.end(end)
        left(one)
      },
    }
  }

  function watchAside(stop: () => void): Front['watch'] {
    return (phase, model, about) => {
      const { watch, run, line } = agentWindow({ phase, model, about }, seen)
      const shown = { ...run, stop }
      runs.push(shown)
      tui.requestRender()
      return {
        ...watch,
        end: (end) => {
          watch.end(end)
          // One that /new forgot says nothing.
          if (runs.includes(shown)) add(line())
        },
      }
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
    left()
    show(undefined)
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
    lastKey = performance.now()
    // What was written may be gone once the key is answered.
    rouse()
    const asks = VIEW_KEYS.find(([key]) => matchesKey(data, key))?.[1]
    if (asks) {
      show(view?.kind === asks ? undefined : asks)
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
    later: (text) => add(printed(text)),
    say,
    watch,
    windowed: true,
    prompts: createPrompts(tui, THEME, hold),
    read: (due) =>
      new Promise((resolve) => {
        const done = (message: string | undefined | typeof WOKEN) => {
          wake = undefined
          base = message === undefined ? 'idle' : 'working'
          arrange()
          resolve(message)
        }
        editor.onSubmit = (message) => {
          // The up arrow must not bring a key back.
          if (!mayHoldKey(message)) editor.addToHistory(message)
          done(message)
        }
        base = { leave: () => done(undefined) }
        wake =
          due &&
          (() => {
            // Nothing of the person is moved: not what they write, a question they have not answered or a view they read.
            if (stopped || layers.length > 0 || view || editor.getText() !== '' || !due()) return
            const left = lastKey + quietMs - performance.now()
            if (left > 0) setTimeout(() => wake?.(), left)
            else done(WOKEN)
          })
        arrange()
      }),
    rouse,
    watchAside,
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
    agents: () => show('agents'),
    forgetAgents: () => void (runs = []),
    listJobs: (from) => void (jobs = from),
    jobs: () => show('jobs'),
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
