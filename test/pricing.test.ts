import { expect, test } from 'bun:test'
import { createMeter, estimateCost } from '../src/adapters/pricing.ts'

const ERGO = 'global.amazon.ergo-1.0'
/** A real run: task T4 of the phase 6 trial. */
const tokens = { input: 1_036_693, output: 42_322, total: 1_079_015, cached: 961_491, cacheWrite: 75_202 }

test('prices what was read from the cache, written to it, sent plain and answered', () => {
  expect(estimateCost(tokens, ERGO)).toBeCloseTo(0.2498, 4)
  expect(estimateCost({ input: 1_000_000, output: 0, total: 1_000_000, cached: 0, cacheWrite: 0 }, ERGO)).toBe(1)
})

test('prices a model of the catalog that has no price of its own here', () => {
  expect(estimateCost({ input: 1_000_000, output: 1_000_000, total: 2_000_000, cached: 0, cacheWrite: 0 }, 'global.anthropic.claude-sonnet-5-6')).toBe(12)
})

test('does not guess the price of another model', () => {
  expect(estimateCost(tokens, 'some.other-model')).toBeUndefined()
})

test('adds up the cost of the steps, each with the model of its phase', () => {
  const meter = createMeter(() => ERGO)

  expect(meter.total()).toBe(0)
  expect(meter.add('triage', tokens)).toBeCloseTo(0.2498, 4)
  meter.add('work', tokens)
  expect(meter.total()).toBeCloseTo(0.4996, 4)
})

test('gives no total when one step has no price', () => {
  const meter = createMeter((phase) => (phase === 'work' ? 'some.other-model' : ERGO))

  meter.add('triage', tokens)
  expect(meter.add('work', tokens)).toBeUndefined()
  expect(meter.total()).toBeUndefined()
})
