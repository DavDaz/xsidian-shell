// What a run of an agent does, shown as it does it. The agent of the screen speaks in the history, each tool on a line.
// Every other agent has a window of its own: its last steps while it works, one line once it ends well. Ctrl+O opens
// everything, with what each tool gave.
import { Text, truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { RunEnd, RunWatch, ToolCall } from '../../core/agent-runner.ts'
import type { Phase } from '../config.ts'
import { estimateCost } from '../pricing.ts'
import { clean, cleanLines, formatCall } from '../report.ts'
import { markdown } from './markdown.ts'
import { dim, green, red } from './paint.ts'

/** The steps a closed window shows. */
const LAST = 3

const NAMES: Partial<Record<Phase, string>> = { work: 'worker', verify: 'reviewer', plan: 'planner' }

export const agentName = (phase: Phase) => NAMES[phase] ?? phase

/** A model by its own name, without the region and the maker before it. */
export const shortModel = (model: string) => clean(model).replace(/^.*\//, '').replace(/^([a-z-]+\.)+(?=[a-z])/, '')

export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
}

type Look = 'running' | 'ok' | 'failed' | 'left'

const GLYPHS: Record<Look, string> = { running: '·', ok: green('✓'), failed: red('✗'), left: dim('–') }

interface Step {
  id: string
  /** The tool and what it was asked. */
  what: string
  look: Look
  output?: Component
}

/** What each tool was asked, as the command line says it. */
const step = (call: ToolCall): Step => ({ id: call.id, what: formatCall(call).replace(/^ {2}· /, ''), look: 'running' })

/** What a tool gave, under its step. */
function given(output: string): Component | undefined {
  const text = cleanLines(output).trimEnd()
  return text ? new Text(dim(text), 2, 0) : undefined
}

function finish(steps: Step[], { id, ok, output }: { id: string; ok: boolean; output: string }): void {
  const found = steps.findLast((one) => one.id === id && one.look === 'running')
  if (!found) return
  found.look = ok ? 'ok' : 'failed'
  found.output = given(output)
}

/** A call that never gave anything back. */
function leave(steps: Step[]): void {
  for (const one of steps) if (one.look === 'running') one.look = 'left'
}

const fit = (line: string, width: number) => truncateToWidth(line, width, '…')

/** A line that is cut, not wrapped. */
const cut = (line: () => string): Component => ({ render: (width) => [fit(line(), width)], invalidate: () => {} })

/** A step of the agent of the screen: its command is whole, as it may run without a question. */
function spoken(one: Step, open: () => boolean): Component {
  return {
    render(width) {
      const head = new Text(`${GLYPHS[one.look]} ${one.what}`, 2, 0).render(width)
      if (!open() || !one.output) return head
      // Its lines are padded to the width they are given, so they get the 2 columns less that the indent takes.
      return [...head, ...one.output.render(Math.max(1, width - 2)).map((line) => fit(`  ${line}`, width))]
    },
    invalidate: () => one.output?.invalidate(),
  }
}

export interface Seen {
  open(): boolean
  /** Something changed, so the screen has to be drawn. */
  changed(): void
}

/** The run of the agent of the screen. What it does goes to the history as it happens, between what else is printed. */
export function speaking(add: (part: Component) => void, { open, changed }: Seen): RunWatch {
  const steps: Step[] = []
  let started = false
  const say = (part: Component) => {
    if (!started) add(new Text('', 0, 0))
    started = true
    add(part)
    changed()
  }

  return {
    text: (text) => say(markdown(text)),
    call: (call) => {
      const one = step(call)
      steps.push(one)
      say(spoken(one, open))
    },
    result: (result) => {
      finish(steps, result)
      changed()
    },
    end: () => {
      leave(steps)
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
}

/** The window of one run of an agent. */
export function agentWindow({ phase, model, about }: AgentRun, { open, changed }: Seen): { part: Component; watch: RunWatch; run: ShownRun } {
  const since = performance.now()
  const name = [agentName(phase), about && clean(about)].filter(Boolean).join(' · ')
  const title = `${name} · ${shortModel(model)}`
  const steps: Step[] = []
  /** What it said and did, in order. */
  const told: ({ said: Component } | Step)[] = []
  let ended: RunEnd | undefined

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

  /** All it said and did, and why it failed. */
  const everything = () => [
    ...told.flatMap((one) => ('said' in one ? [one.said] : one.output ? [row(one), one.output] : [row(one)])),
    ...(ended ? why(ended) : []),
  ]

  /** Inside the frame, which takes 2 columns. */
  const framed = (parts: Component[], width: number) =>
    parts.flatMap((part) => part.render(Math.max(1, width - 2)).map((line) => fit(`${dim('│')} ${line}`, width)))

  const row = (one: Step) => cut(() => `${GLYPHS[one.look]} ${one.what}`)

  /** Everything. Its head never changes, as a long one is above what the terminal can redraw in place. */
  function whole(width: number): string[] {
    const foot = ended ? `${dim('╰')} ${mark(ended)} ${summary(ended)}` : dim('╰')
    return [fit(`${dim('╭')} ${title}`, width), ...framed(everything(), width), fit(foot, width)]
  }

  function closed(width: number): string[] {
    if (ended && !ended.error) return new Text(`${mark(ended)} ${title} · ${summary(ended)}`, 0, 0).render(width).map((line) => line.trimEnd())

    const hidden = steps.length - LAST
    const earlier = hidden > 0 ? [cut(() => dim(`… ${hidden} earlier step${hidden === 1 ? '' : 's'}`))] : []
    const body = framed([...earlier, ...steps.slice(-LAST).map(row), ...(ended ? why(ended) : [])], width)
    return [fit(`${dim('╭')} ${ended ? mark(ended) : '◐'} ${title}`, width), ...body, dim('╰')]
  }

  return {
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
      invalidate: () => told.forEach((one) => ('said' in one ? one.said.invalidate() : one.output?.invalidate())),
    },
    watch: {
      text: (text) => {
        told.push({ said: markdown(text) })
        changed()
      },
      call: (call) => {
        const one = step(call)
        steps.push(one)
        told.push(one)
        changed()
      },
      result: (result) => {
        finish(steps, result)
        changed()
      },
      end: (end) => {
        leave(steps)
        ended = end
        changed()
      },
    },
  }
}
