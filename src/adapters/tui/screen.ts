// The screen: what happened scrolls up, and under it is the message being written or a question. The bar over the message
// says what is being done, and moves while a turn runs. What was sent meanwhile waits over it.
import { stripVTControlCharacters } from 'node:util'
import { CANCEL_SYMBOL } from '@clack/prompts'
import {
  Container,
  Editor,
  isKeyRelease,
  KeybindingsManager,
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
  type TerminalColors,
} from '@earendil-works/pi-tui'
import type { RunWatch } from '../../core/agent-runner.ts'
import { mayHoldKey } from '../arguments.ts'
import type { Phase } from '../config.ts'
import { cleanLines, formatElapsed } from '../report.ts'
import type { Front } from '../terminal.ts'
import { createAgentsView } from './agents.ts'
import { BAR_STEP_MS, inputBar, type BarState } from './bar.ts'
import { fillFor, type Fill } from './block.ts'
import { createCompletion, type Completion } from './complete.ts'
import { CoveringScreen } from './covering.ts'
import type { ShownJobs } from './jobs.ts'
import { markdown } from './markdown.ts'
import { cyan, dim, italic, paint } from './paint.ts'
import { createPrompts, type Hold, type Open, type ScreenPrompts } from './prompts.ts'
import { agentName, agentWindow, speaking, type Seen, type ShownRun } from './steps.ts'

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
   * The next message of the person: the oldest one queued, or the one they write. Undefined when they leave. `due`:
   * while nothing is queued, written, asked or shown over it, WOKEN is given instead once it says so.
   */
  read(due?: () => boolean): Promise<string | undefined | typeof WOKEN>
  /** What `due` says may have changed. */
  rouse(): void
  /** A turn failed: what was queued goes back to the editor, unless the person had stopped it, instead of being sent. */
  giveBack(): void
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
  /** Covers the terminal with a view of the caller, which takes every key. Ends once it closes itself. */
  cover(create: (host: { close(): void; redraw(): void }) => Covering): Promise<void>
  /** Gives the terminal back. */
  close(): Promise<void>
}

/** A view over the whole terminal: the lines of a frame, and what a key does to it. */
export interface Covering {
  render(width: number, height: number): string[]
  press(key: string): void
}

/** A question: what is open over the message being written. */
interface Layer {
  parts: Component[]
  focus: Component
  cancel(): void
}

/** How many of the queued messages are shown. */
const QUEUE_ROWS = 3

const WAITING: BarState = { label: 'Waiting for input' }
const WORKING: BarState = { label: 'Working…', keys: ' (Ctrl-C quits)' }
const STOPPABLE: BarState = { label: 'Working…', keys: ' (Esc stops, Ctrl-C quits)' }

/** What the editor says in its first line when there is more above. */
const MORE_ABOVE = /↑ \d+ more/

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

/**
 * How long after the last key a turn may start by itself, as what was deleted may be about to be written again, and a
 * question that came over what was being written can be answered.
 */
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
  /** What the bar says while it works. */
  let doing = WORKING

  /**
   * What is under the questions: nothing, the message being written while it works, or that message and the read
   * that waits for it.
   */
  let base: 'idle' | 'working' | { give(message: string | undefined): void } = 'idle'
  /** What was sent while it worked, oldest first. */
  const queue: string[] = []
  /** The person stopped the turn that runs, so what they queued since is to be sent. */
  let stoppedByPerson = false
  const layers: Layer[] = []
  /** Moves the bar while it works. */
  let moving: ReturnType<typeof setInterval> | undefined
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
  /** The view over the whole terminal, while one is open: of one of the two, or of a caller. It takes every key. */
  let view: (Covering & { kind: Kind | 'own'; end(): void }) | undefined
  /** The agents with a window that are at work, in the order they started: several may at once. */
  const working = new Set<{ name: string; since: number }>()
  /** Moves the time on the bar while any works. */
  let clock: ReturnType<typeof setInterval> | undefined
  /** How long questions were open, and since when one is. */
  let answering = 0
  let askedAt: number | undefined
  /** The background of the terminal is asked for as the screen opens, and few say it late. */
  let fill: Fill | undefined
  /** The model of the conversation is being waited for. */
  let thinking = false
  const seen: Seen = {
    open: () => expanded,
    changed: () => tui.requestRender(),
    crowded: () => working.size > 1,
    now: () => (askedAt ?? performance.now()) - answering,
    fill: (state) => fill?.(state),
    waiting: (on) => {
      thinking = on
      tui.requestRender()
    },
  }
  /** Ends the read in course with WOKEN, when nothing is in the way. */
  let wake: (() => void) | undefined
  // Later, so the key being answered has done all it does.
  const rouse = () => void setTimeout(() => wake?.())
  let lastKey = -Infinity
  /** The last key meant for the message being written, not for a question. */
  let lastTyped = -Infinity
  /** When a command was sent to run at once, or a question of one answered: the person looks for the question that follows. */
  let expected = -Infinity
  const notYet = new Text(dim('Stop typing for a moment to answer'), 0, 0)
  let settling: ReturnType<typeof setTimeout> | undefined
  /** What waits for the questions to be answered: over a tall one, a change of the history clears the scrollback. */
  const held: Component[] = []
  editor.setAutocompleteProvider(createCompletion(() => commands()))
  editor.onSubmit = (message) => {
    // The up arrow must not bring a key back.
    if (!mayHoldKey(message)) editor.addToHistory(message)
    if (typeof base === 'object') base.give(message)
    else if (message) queue.push(message)
  }

  /** The queued messages, a row each. */
  const waiting: Component = {
    render: (width) => {
      const rows = queue.slice(0, QUEUE_ROWS).map((message) => (mayHoldKey(message) ? '…' : cleanLines(message).split('\n')[0]!))
      if (queue.length > QUEUE_ROWS) rows.push(`+${queue.length - QUEUE_ROWS} more`)
      return rows.map((row) => dim(truncateToWidth(row, width, '…')))
    },
    invalidate: () => {},
  }

  /** Under the history and not in it, so nothing is left of it. */
  const pondering: Component = {
    render: (width) => (thinking ? [truncateToWidth(italic(cyan('Thinking...')), width, '…')] : []),
    invalidate: () => {},
  }

  /** Several agents were at work at once, and not all have ended. */
  let crowded = false
  /**
   * The bar and the message being written under it. While crowded the message is shown once it has text, as the windows
   * need the room.
   */
  const field: Component = {
    render: (width) => {
      const [rule = '', ...rest] = editor.render(width)
      const shown = base === 'working' && crowded && editor.getText() === '' ? [] : rest
      // A line that changes above what is in sight makes pi-tui draw everything again, and clears the scrollback.
      if (1 + shown.length + (footer ? 1 : 0) > terminal.rows) return [rule, ...shown]
      const state = base === 'working' ? { ...doing, step: Math.floor(performance.now() / BAR_STEP_MS) } : WAITING
      return [inputBar(width, state, stripVTControlCharacters(rule).match(MORE_ABOVE)?.[0]), ...shown]
    },
    invalidate: () => editor.invalidate(),
  }

  /** Puts the queued messages back in the editor, before what is being written. */
  function restore(): void {
    const kept = queue.splice(0).filter((message) => !mayHoldKey(message))
    if (kept.length === 0) return
    const draft = editor.getExpandedText()
    // After other text a /login is no longer read as one, and its key would be sent.
    editor.setText([...kept, ...(draft && !mayHoldKey(draft) ? [draft] : [])].join('\n'))
    tui.requestRender()
  }

  /** Started only when it was not, so what changes around it does not hold it still. */
  function move(on: boolean): void {
    if (on === (moving !== undefined)) return
    clearInterval(moving)
    moving = on ? setInterval(() => tui.requestRender(), BAR_STEP_MS) : undefined
  }

  /** How long the question still takes no key: one meant for the message must not approve what nobody has read. */
  const unread = () => (layers.length > 0 ? Math.max(0, lastTyped + quietMs - performance.now()) : 0)

  /** Says that the question waits, until it no longer does. */
  function settle(): void {
    clearTimeout(settling)
    const left = unread()
    // Drawn whatever is left: a timer may fire a moment early, and the wait end between two looks at the clock.
    if (left > 0) settling = setTimeout(() => (settle(), draw()), left)
  }

  function draw(): void {
    const asked = layers.at(-1)
    const own = base === 'idle' ? [] : base === 'working' ? [pondering, waiting, field] : [field]
    const current: Component[] = asked ? [...asked.parts, ...(unread() > 0 ? [notYet] : [])] : own
    move(base === 'working' && !asked)

    below.clear()
    if (current.length > 0) for (const part of [new Spacer(1), ...current, ...(footer ? [footer] : [])]) below.addChild(part)
    tui.requestRender()
  }

  /** Ends the view there is, if any. */
  function dismiss(): void {
    const old = view
    view = undefined
    old?.end()
  }

  function show(kind: Kind | undefined): void {
    if (kind === view?.kind) return
    dismiss()
    if (kind) {
      const listed =
        kind === 'agents'
          ? // Only those apart from the message: the others are stopped with it.
            { runs: () => runs, stops: (run: ShownRun) => run.stop !== undefined && !run.ended(), stop: (run: ShownRun) => run.stop?.() }
          : { runs: () => jobs.runs(), stop: (run: ShownRun) => void jobs.stop(run).then(() => tui.requestRender()) }
      // A question that comes stays under it: a key meant for the view must not answer it.
      const opened = createAgentsView({ ...VIEWS[kind], ...listed, asked: () => layers.length > 0, close: () => show(undefined) })
      // Its times move also when nothing else does.
      const clock = setInterval(() => tui.requestRender(), 1000)
      view = { ...opened, kind, end: () => clearInterval(clock) }
    }
    tui.cover(view?.render)
    rouse()
  }

  const cover: Screen['cover'] = (create) =>
    new Promise((end) => {
      dismiss()
      const own = { ...create({ close: () => void (view === own && show(undefined)), redraw: () => tui.requestRender() }), kind: 'own' as const, end }
      view = own
      tui.cover(own.render)
    })

  /** Something was opened or closed, so the keys may go somewhere else. */
  function arrange(): void {
    if (layers.length > 0) askedAt ??= performance.now()
    else if (askedAt !== undefined) {
      answering += performance.now() - askedAt
      askedAt = undefined
    }
    if (layers.length === 0) for (const part of held.splice(0)) history.addChild(part)
    draw()
    tui.setFocus(layers.at(-1)?.focus ?? (base === 'idle' ? null : editor))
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

  /** What the bar says while it works: who works and for how long, when it is an agent with a window. */
  function status(): void {
    doing = atWork()
    tui.requestRender()
  }

  function atWork(): BarState {
    // Until what runs ends.
    if (running?.signal.aborted) return { label: 'Stopping…' }
    const [first] = working
    if (!first) return running ? STOPPABLE : WORKING
    const who = working.size > 1 ? `${working.size} agents` : first.name
    const keys = `Ctrl+O expands, ${running ? 'Esc stops, ' : ''}Alt+A agents, Alt+J jobs, Ctrl-C quits`
    return { label: `${who} · ${formatElapsed(performance.now() - first.since)}`, keys: ` (${keys})` }
  }

  /** One is no longer at work, or none is. */
  function left(one?: { name: string; since: number }): void {
    if (one) working.delete(one)
    else working.clear()
    if (working.size === 0) {
      crowded = false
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
    // The time is on the bar: a line that has scrolled away cannot change without everything being drawn again.
    const one = { name: agentName(phase), since: performance.now() }
    working.add(one)
    crowded ||= working.size > 1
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
        expected = performance.now()
        arrange()
        resolve(value)
      }
      const { parts, focus } = open(finish)
      const layer: Layer = { parts: [new Text(cleanLines(message), 0, 0), ...parts], focus, cancel: () => finish(CANCEL_SYMBOL, 'cancelled') }
      // An Enter may be on its way, however long ago the last key was, and while it works a message may be started at any moment.
      const now = performance.now()
      if (running || editor.getText() !== '' || (base === 'working' && now - expected >= quietMs)) lastTyped = now
      layers.push(layer)
      arrange()
      settle()
    })

  function stop(): void {
    if (stopped) return
    stopped = true
    left()
    clearTimeout(settling)
    show(undefined)
    // What is under the history, the bar included, would stay in the terminal.
    layers.splice(0)
    queue.splice(0)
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
      // While the view of a caller is open every key is its own, and these mean nothing to it.
      if (view?.kind !== 'own') show(view?.kind === asks ? undefined : asks)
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
      if (!ctrlC && unread() > 0) {
        lastTyped = performance.now()
        settle()
        return { consume: true }
      }
      if (!ctrlC && !matchesKey(data, 'escape')) return undefined
      asked.cancel()
    } else if (base !== 'idle') {
      // With the commands listed, Esc is for the list.
      if (base === 'working' && running && matchesKey(data, 'escape') && !editor.isShowingAutocomplete()) {
        running.abort()
        stoppedByPerson = true
        status()
        restore()
        return { consume: true }
      }
      lastTyped = performance.now()
      if (!ctrlC) return undefined
      if (editor.getText()) editor.setText('')
      else if (base !== 'working') base.give(undefined)
      else {
        stop()
        interrupt()
      }
      tui.requestRender()
    } else if (ctrlC) {
      stop()
      interrupt()
    }
    // Before the first read there is nothing to write in: what is typed then answers nothing unseen.
    return { consume: true }
  })

  tui.addChild(history)
  tui.addChild(below)
  tui.start()
  const learn = ({ background }: TerminalColors) => {
    fill = fillFor(background)
    if (fill && !stopped) tui.requestRender()
  }
  void tui.queryTerminalColors({ timeoutMs: 200, onLateReply: learn }).then(learn)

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
        stoppedByPerson = false
        const queued = queue.shift()
        // lastTyped stays: the person may be writing the next one.
        if (queued !== undefined) {
          expected = -Infinity
          tui.requestRender()
          return resolve(queued)
        }
        const done = (message: string | undefined | typeof WOKEN) => {
          wake = undefined
          // What it asks comes of what was just sent, so it is expected.
          lastTyped = -Infinity
          expected = performance.now()
          base = message === undefined ? 'idle' : 'working'
          arrange()
          resolve(message)
        }
        base = { give: done }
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
    giveBack: () => {
      if (!stoppedByPerson) restore()
    },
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
    cover,
    complete: (from) => void (commands = from),
    status: (from) => {
      footer = { render: (width) => [truncateToWidth(from(), width, '…')], invalidate: () => {} }
      draw()
    },
    async lend(use) {
      const before = base
      show(undefined)
      // What is under the history, the bar included, would stay above what the other program writes.
      base = 'idle'
      draw()
      tui.renderNow()
      await terminal.drainInput()
      tui.stop()
      try {
        return await use()
      } finally {
        base = before
        if (!stopped) {
          tui.start()
          draw()
          // Drawn whole, as the other program moved the cursor.
          tui.requestRender(true)
        }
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
