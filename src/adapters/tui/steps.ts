// What a run of an agent does, shown as it does it. The agent of the screen speaks in the history, each tool in the shape
// of its kind: a bar for what only looks, a card for what edits or delegates, a block for commands and the rest.
// Every other agent has a window of its own: its last steps while it works, one line once it ends well. Ctrl+O opens
// everything, with what each tool gave.
import { Text, truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { RunEnd, RunWatch, Summarized, ToolCall, ToolResult } from '../../core/agent-runner.ts'
import type { Phase } from '../config.ts'
import { estimateCost } from '../pricing.ts'
import { clean, cleanLines, formatCall, formatElapsed, gist, thousands } from '../report.ts'
import { barred, block, type Fill } from './block.ts'
import { card, inside } from './card.ts'
import { hiddenThought, markdown, thought } from './markdown.ts'
import { dim, green, magenta, red, yellow } from './paint.ts'

/** The steps a closed window shows when it works alone. */
const LAST = 3

/** The lines a tool that failed shows of what it gave. */
const WHY = 3

/** The lines a block shows of what its tool gave, as it ends well or not. */
const TAIL = 5

const NAMES: Partial<Record<Phase, string>> = {
  explore: 'explorer',
  work: 'worker',
  verify: 'reviewer',
  plan: 'planner',
  'review-risk': 'risk lens',
  'review-resilience': 'resilience lens',
  'review-readability': 'readability lens',
  'review-reliability': 'reliability lens',
  'review-refuter': 'refuter',
  'review-validator': 'validator',
  'judge-a': 'judge A',
  'judge-b': 'judge B',
  'judge-fix': 'judge fix',
}

export const agentName = (phase: Phase) => NAMES[phase] ?? phase

/** A model by its own name, without the region and the maker before it. */
export const shortModel = (model: string) => clean(model).replace(/^.*\//, '').replace(/^([a-z-]+\.)+(?=[a-z])/, '')

type Look = 'running' | 'ok' | 'failed' | 'left'

export const GLYPHS: Record<Look, string> = { running: '·', ok: green('✓'), failed: red('✗'), left: dim('–') }

const FRAMES: Record<Look, (text: string) => string> = { running: yellow, ok: green, failed: red, left: dim }

/** Any other tool has none: its name says it. */
const TOOLS = new Map([['read', '≡'], ['bash', '$'], ['grep', '⌕'], ['find', '⌖'], ['ls', '☷'], ['edit', '✎'], ['write', '+']])

/** How each tool is drawn. Any other is a block. */
const SHAPES = new Map<string, 'bar' | 'card'>([
  ['read', 'bar'],
  ['grep', 'bar'],
  ['find', 'bar'],
  ['ls', 'bar'],
  ['edit', 'card'],
  ['write', 'card'],
  ['delegate', 'card'],
])

interface Step {
  id: string
  /** The tool and what it was asked. */
  what: string
  /** The same with the glyph of the tool, for its card. */
  title: string
  look: Look
  shape: 'bar' | 'card' | 'block'
  since: number
  /** What it took, when that says something: one refused or left in the background was not waited for. */
  ms?: number
  timed: boolean
  output?: {
    /** Everything it gave. */
    whole: Component
    /** Its lines that say something. */
    lines: string[]
  }
}

/** What each tool was asked, as the command line says it. */
function step(call: ToolCall, now = performance.now()): Step {
  const what = formatCall(call).replace(/^ {2}· /, '')
  // `$` already says bash.
  const asked = call.name === 'bash' ? what.replace(/^bash ?/, '') : what
  const later = (call.input as { background?: unknown } | undefined)?.background === true
  return {
    id: call.id,
    what,
    title: [TOOLS.get(call.name), asked].filter(Boolean).join(' '),
    look: 'running',
    shape: SHAPES.get(call.name) ?? 'block',
    since: now,
    timed: !call.refused && !later,
  }
}

/** What a tool gave, indented under its step. */
function given(output: string, indent: number): Step['output'] {
  const text = cleanLines(output).trimEnd()
  if (!text) return undefined
  return { whole: new Text(dim(text), indent, 0), lines: text.split('\n').filter((line) => line.trim()).map(dim) }
}

/** The step the result is of. */
function finish(steps: Step[], { id, ok, output, notRun }: ToolResult, indent: number, now = performance.now()): Step | undefined {
  const found = steps.findLast((one) => one.id === id && one.look === 'running')
  if (!found) return undefined
  found.look = ok ? 'ok' : 'failed'
  found.output = given(output, indent)
  if (found.timed && !notRun) found.ms = now - found.since
  return found
}

/** A call that never gave anything back. */
function leave(steps: Step[]): void {
  for (const one of steps) if (one.look === 'running') one.look = 'left'
}

const fit = (line: string, width: number) => truncateToWidth(line, width, '…')

/** A line that is cut, not wrapped. */
const cut = (line: () => string): Component => ({ render: (width) => [fit(line(), width)], invalidate: () => {} })

/** With a decimal under a minute, as most commands take a few seconds. */
const formatTook = (ms: number) => `Took ${ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : formatElapsed(ms)}`

/** What a closed step shows of what its tool gave. */
function closedRows({ look, shape, output }: Step): string[] {
  // A look is told by its color alone: it stays one line.
  if (look === 'running') return shape === 'bar' ? [] : [dim('running…')]
  const lines = output?.lines ?? []
  if (shape !== 'block') return look === 'failed' ? lines.slice(-WHY) : []
  const hidden = lines.length - TAIL
  return [...(hidden > 0 ? [dim(`… ${hidden} earlier line${hidden === 1 ? '' : 's'}`)] : []), ...lines.slice(-TAIL)]
}

/** A step of the agent of the screen: its command is whole, as it may run without a question. */
function spoken(one: Step, { open, fill }: Pick<Seen, 'open' | 'fill'>): Component {
  return {
    render(width) {
      const expanded = open()
      const rows = expanded && one.output ? one.output.whole.render(inside(width)) : closedRows(one)
      const hint = one.output && `ctrl+o to ${expanded ? 'collapse' : 'expand'}`
      const parts = { title: `${GLYPHS[one.look]} ${one.title}`, hint, rows }
      if (one.shape === 'block') return block({ ...parts, foot: one.ms === undefined ? undefined : dim(formatTook(one.ms)), fill: fill?.(one.look) }, width)
      const framed = { ...parts, color: FRAMES[one.look] }
      return one.shape === 'bar' ? barred({ ...framed, whole: expanded }, width) : card(framed, width)
    },
    invalidate: () => one.output?.whole.invalidate(),
  }
}

export interface Seen {
  open(): boolean
  /** Something changed, so the screen has to be drawn. */
  changed(): void
  /** Several agents are at work, so each window shows less to fit them all. */
  crowded?(): boolean
  /** The time a tool is measured with: that of a question is of the person. */
  now?(): number
  /** The background of a block. */
  fill?: Fill
  /** Whether the model of the agent of the screen is being waited for. */
  waiting?(on: boolean): void
}

/** What is said of a summary: the messages it took the place of are no longer sent. */
const summaryTitle = ({ before, after }: Summarized) => `Compacted · ${thousands(before)} → ${thousands(after)} tokens`

/** A summary in the history. Its text is what the agent remembers from now on. */
function summaryCard(summary: Summarized, open: () => boolean): Component {
  const text = new Text(dim(cleanLines(summary.text)), 0, 0)
  return {
    render: (width) =>
      card({ title: summaryTitle(summary), hint: `ctrl+o to ${open() ? 'collapse' : 'expand'}`, rows: open() ? text.render(inside(width)) : [], color: dim }, width),
    invalidate: () => text.invalidate(),
  }
}

/** The run of the agent of the screen. What it does goes to the history as it happens, between what else is printed. */
export function speaking(add: (part: Component) => void, seen: Seen): RunWatch {
  const { open, changed } = seen
  const steps: Step[] = []
  let started = false
  const say = (part: Component) => {
    if (!started) add(new Text('', 0, 0))
    started = true
    add(part)
    changed()
  }
  /** Calls of delegate, whose card waits for the result: above the windows of its agents it would change under them. */
  const held = new Set<Step>()
  const show = (one: Step) => say(spoken(one, seen))

  return {
    text: (text) => say(markdown(text)),
    thought: (text) => say(thought(text)),
    hidden: () => say(hiddenThought()),
    waiting: () => seen.waiting?.(true),
    call: (call) => {
      seen.waiting?.(false)
      const one = step(call, seen.now?.())
      steps.push(one)
      if (call.name === 'delegate') held.add(one)
      else show(one)
    },
    result: (result) => {
      const one = finish(steps, result, 0, seen.now?.())
      if (one && held.delete(one)) show(one)
      else changed()
    },
    summarized: (summary) => say(summaryCard(summary, open)),
    end: () => {
      seen.waiting?.(false)
      leave(steps)
      held.forEach(show)
      held.clear()
      changed()
    },
  }
}

export interface AgentRun {
  phase: Phase
  model: string
  /** What it works on. */
  about?: string
}

/** A run as the view of the agents shows it. */
export interface ShownRun {
  /** Who it is and what it works on. */
  name: string
  /** The name, with the model. */
  title: string
  glyph(): string
  ended(): boolean
  /** What it took. Its tokens are known once it ends. */
  spent(): string
  /** Everything it said and did, with what each tool gave. */
  whole(width: number): string[]
  /** Stops it alone, for one that works apart from any message. */
  stop?(): void
}

/** The window of one run of an agent. */
export function agentWindow(
  { phase, model, about }: AgentRun,
  { open, changed, crowded }: Seen,
): { part: Component; watch: RunWatch; run: ShownRun; line(): Component } {
  const since = performance.now()
  const name = [agentName(phase), about && clean(about)].filter(Boolean).join(' · ')
  const title = `${name} · ${shortModel(model)}`
  const steps: Step[] = []
  /** What it said and did, in order. */
  const told: ({ said: Component } | Step)[] = []
  let ended: RunEnd | undefined
  const room = () => (crowded?.() ? 1 : LAST)
  /** The steps it showed as it ended: one that ended does not change again. */
  let kept = LAST

  const count = () => `${steps.length} step${steps.length === 1 ? '' : 's'}`

  function summary({ tokens, ms }: RunEnd): string {
    const cost = estimateCost(tokens, model)
    const spent = tokens.total >= 1000 ? `${Math.round(tokens.total / 1000)}k` : String(tokens.total)
    return [count(), `${spent} tokens`, cost !== undefined && `~$${cost.toFixed(3)}`, ms !== undefined && formatElapsed(ms)]
      .filter(Boolean)
      .join(' · ')
  }

  const mark = (end: RunEnd) => GLYPHS[end.stopped ? 'left' : end.error ? 'failed' : 'ok']
  const why = (end: RunEnd) => (end.error ? [new Text(cleanLines(end.error), 2, 0)] : [])
  /** One that ended beside others takes no more room than it had, or what is above the screen would be drawn again. */
  const shortWhy = (end: RunEnd) => (end.error && kept < LAST ? [cut(() => `  ${clean(end.error!)}`)] : why(end))

  /** All it said and did, and why it failed. */
  const everything = () => [
    ...told.flatMap((one) => ('said' in one ? [one.said] : one.output ? [row(one), one.output.whole] : [row(one)])),
    ...(ended ? why(ended) : []),
  ]

  const renderInside = (parts: Component[], width: number) => parts.flatMap((part) => part.render(inside(width)))

  const row = (one: Step) => cut(() => `${GLYPHS[one.look]} ${one.what}`)

  /** Everything. Its head and frame never change, as a long one is above what the terminal can redraw in place. */
  function whole(width: number): string[] {
    const foot = ended && `${mark(ended)} ${summary(ended)}`
    return card({ title: `Delegating ${title}`, rows: renderInside(everything(), width), foot, color: magenta }, width)
  }

  function closed(width: number): string[] {
    if (ended && !ended.error) {
      const named = magenta(agentName(phase)) + title.slice(agentName(phase).length)
      return new Text(`${mark(ended)} ${named} · ${summary(ended)}`, 0, 0).render(width).map((line) => line.trimEnd())
    }

    const shown = ended ? kept : room()
    const hidden = steps.length - shown
    const earlier = hidden > 0 ? [cut(() => dim(`… ${hidden} earlier step${hidden === 1 ? '' : 's'}`))] : []
    const body = renderInside([...earlier, ...steps.slice(-shown).map(row), ...(ended ? shortWhy(ended) : [])], width)
    return card({ title: `${ended ? mark(ended) : '◐'} Delegating ${title}`, rows: body, color: magenta }, width)
  }

  /** All there is to say of one that was shown nowhere while it worked, once it ended. */
  function line(): Component {
    const end = ended!
    const said = [`${mark(end)} ${magenta(agentName(phase))}`, about && clean(about), summary(end)].filter(Boolean).join(' · ')
    const why = end.error && !end.stopped ? `: ${gist(end.error)}` : ''
    const text = new Text(said + why, 0, 0)
    return { render: (width) => ['', ...text.render(width).map((one) => one.trimEnd())], invalidate: () => text.invalidate() }
  }

  return {
    line,
    run: {
      name,
      title,
      glyph: () => (ended ? mark(ended) : '◐'),
      ended: () => ended !== undefined,
      spent: () => (ended ? summary(ended) : `${count()} · ${formatElapsed(performance.now() - since)}`),
      whole: (width) => everything().flatMap((part) => [...part.render(width)]),
    },
    part: {
      render: (width) => ['', ...(open() ? whole(width) : closed(width))],
      invalidate: () => told.forEach((one) => ('said' in one ? one.said.invalidate() : one.output?.whole.invalidate())),
    },
    watch: {
      text: (text) => {
        told.push({ said: markdown(text) })
        changed()
      },
      thought: (text) => {
        told.push({ said: thought(text) })
        changed()
      },
      hidden: () => {
        told.push({ said: hiddenThought() })
        changed()
      },
      call: (call) => {
        const one = step(call)
        steps.push(one)
        told.push(one)
        changed()
      },
      result: (result) => {
        finish(steps, result, 2)
        changed()
      },
      summarized: (summary) => {
        told.push({ said: new Text(`${summaryTitle(summary)}\n${dim(cleanLines(summary.text))}`, 0, 0) })
        changed()
      },
      end: (end) => {
        leave(steps)
        kept = room()
        ended = end
        changed()
      },
    },
  }
}
