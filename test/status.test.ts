import { expect, test } from 'bun:test'
import { createSpending } from '../src/adapters/pricing.ts'
import { colorsOnly } from '../src/adapters/report.ts'
import { countRuns, formatStatus } from '../src/adapters/tui/status.ts'
import type { RunEnd } from '../src/core/agent-runner.ts'

const ERGO = 'global.amazon.ergo-1.0'
const million = { input: 1_000_000, output: 0, total: 1_000_000, cached: 0, cacheWrite: 0 }
const plain = (text: string) => text.replace(/\x1b\[\d+m/g, '')

test('says how full the window is, what the session spent and the model', () => {
  const status = formatStatus({ context: { used: 50_000, window: 200_000, summaryAt: 183_616 }, spent: { tokens: 45_300, cost: 0.1234 }, model: ERGO })

  expect(plain(status)).toBe('Context ▰▰▱▱▱▱▱▱ 25% (133k to compact) · Spent 45k tokens, ~$0.123 · ergo-1.0')
})

test('says the effort of the conversation after its model, when one is sent', () => {
  const context = { used: 0, window: 200_000, summaryAt: 183_616 }

  expect(plain(formatStatus({ context, spent: { tokens: 0, cost: 0 }, model: ERGO, effort: 'high' }))).toEndWith('· ergo-1.0 · high')
})

test('starts empty, and leaves out a cost it does not know', () => {
  const context = { used: 0, window: 200_000, summaryAt: 183_616 }

  expect(plain(formatStatus({ context, spent: { tokens: 0, cost: 0 }, model: ERGO }))).toBe('Context ▱▱▱▱▱▱▱▱ 0% (183k to compact) · Spent 0 tokens, ~$0.000 · ergo-1.0')
  expect(plain(formatStatus({ context, spent: { tokens: 900, cost: undefined }, model: 'demo/one' }))).toBe('Context ▱▱▱▱▱▱▱▱ 0% (183k to compact) · Spent 900 tokens · one')
})

test('the gauge is yellow from 80%, and does not grow past its end', () => {
  const at = (used: number) => formatStatus({ context: { used, window: 100_000, summaryAt: 83_616 }, spent: { tokens: 0, cost: 0 }, model: ERGO })

  expect(at(79_000)).not.toContain('\x1b[33m')
  expect(at(80_000)).toContain('\x1b[33m')
  expect(plain(at(130_000))).toContain('▰▰▰▰▰▰▰▰ 130% (0k to compact)')
})

test('the name of a model cannot steer the terminal', () => {
  const status = formatStatus({ context: { used: 0, window: 1000, summaryAt: 500 }, spent: { tokens: 0, cost: 0 }, model: 'demo/a\x1b[2J\nb' })

  expect(status).toBe(colorsOnly(status))
  expect(status).not.toContain('\n')
})

test('a session adds up its runs, each at the price of its model', () => {
  const spending = createSpending()
  expect(spending.total()).toEqual({ tokens: 0, cost: 0 })

  spending.add(million, ERGO)
  spending.add(million, ERGO)
  expect(spending.total()).toEqual({ tokens: 2_000_000, cost: 2 })

  // A part of the cost would read as the whole.
  spending.add(million, 'demo/one')
  spending.add(million, ERGO)
  expect(spending.total()).toEqual({ tokens: 4_000_000, cost: undefined })
})

test('counts every run as it ends, also one that failed, and still shows it', () => {
  const shown: RunEnd[] = []
  const counted: unknown[] = []
  const quiet = { text: () => {}, call: () => {}, result: () => {} }
  const watch = countRuns(() => ({ ...quiet, end: (end) => void shown.push(end) }), (tokens, model) => void counted.push([tokens.total, model]))

  watch('chat', 'a').end({ tokens: million, turns: 1 })
  watch('verify', 'b', 'T1').end({ tokens: million, turns: 1, error: 'broke' })

  expect(counted).toEqual([[1_000_000, 'a'], [1_000_000, 'b']])
  expect(shown.map((end) => end.error)).toEqual([undefined, 'broke'])
})

test('says how many jobs run, before the model, and nothing when none does', () => {
  const at = (jobs?: number) => plain(formatStatus({ context: { used: 0, window: 200_000, summaryAt: 183_616 }, spent: { tokens: 0, cost: 0 }, model: ERGO, jobs }))

  expect(at(1)).toEndWith('Spent 0 tokens, ~$0.000 · 1 job · ergo-1.0')
  expect(at(2)).toEndWith('Spent 0 tokens, ~$0.000 · 2 jobs · ergo-1.0')
  expect(at(0)).toEndWith('Spent 0 tokens, ~$0.000 · ergo-1.0')
  expect(at()).toBe(at(0))
})

test('says how many explorers work in the background, before the jobs', () => {
  const said = (agents: number, jobs: number) =>
    plain(formatStatus({ context: { used: 0, window: 200_000, summaryAt: 183_616 }, spent: { tokens: 0, cost: 0 }, model: ERGO, agents, jobs }))

  expect(said(0, 0)).not.toContain('agent')
  expect(said(1, 0)).toEndWith('· Spent 0 tokens, ~$0.000 · 1 agent · ergo-1.0')
  expect(said(2, 1)).toEndWith('· 2 agents · 1 job · ergo-1.0')
})
