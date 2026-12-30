// The line under everything on the screen: how full the window of the model is, what the session spent and the model.
import type { ContextUse, Tokens } from '../../core/agent-runner.ts'
import type { Spent } from '../pricing.ts'
import { thousands } from '../report.ts'
import type { Front } from '../terminal.ts'
import { dim, yellow } from './paint.ts'
import { shortModel } from './steps.ts'

/** The cells of the gauge, and from which share of the window it is a warning: those of gentle-shell. */
const CELLS = 8
const WARNING = 0.8

/** The model goes last, as a narrow terminal cuts the end. */
export function formatStatus({
  context: { used, window, summaryAt },
  spent: { tokens, cost },
  model,
  effort,
  agents = 0,
  jobs = 0,
}: {
  context: ContextUse
  spent: Spent
  model: string
  /** The effort it is asked for, when one is sent. */
  effort?: string
  /** How many explorers work in the background. */
  agents?: number
  /** How many run in the background. */
  jobs?: number
}): string {
  const share = used / window
  const full = Math.min(CELLS, Math.round(share * CELLS))
  const gauge = `${'▰'.repeat(full)}${'▱'.repeat(CELLS - full)} ${Math.round(share * 100)}%`
  const spent = `${tokens < 1000 ? tokens : thousands(tokens)} tokens${cost === undefined ? '' : `, ~$${cost.toFixed(3)}`}`
  const many = (count: number, one: string) => (count > 0 ? ` · ${count} ${one}${count === 1 ? '' : 's'}` : '')
  const running = many(agents, 'agent') + many(jobs, 'job')
  return `${dim('Context ')}${(share >= WARNING ? yellow : dim)(gauge)}${dim(` (${thousands(Math.max(0, summaryAt - used))} to compact) · Spent ${spent}${running} · ${shortModel(model)}${effort ? ` · ${effort}` : ''}`)}`
}

/** Tells what each run took as it ends, whether it ends well or not. */
export function countRuns(watch: Front['watch'], add: (tokens: Tokens, model: string) => void): Front['watch'] {
  return (phase, model, about) => {
    const seen = watch(phase, model, about)
    return {
      ...seen,
      end: (end) => {
        add(end.tokens, model)
        seen.end(end)
      },
    }
  }
}
