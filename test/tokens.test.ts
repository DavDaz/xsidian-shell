import { expect, test } from 'bun:test'
import { countTokens } from '../src/adapters/strands/agent.ts'
import { addTokens } from '../src/core/agent-runner.ts'

// Some models leave cached tokens out of inputTokens, but totalTokens always has them.
test.each([
  ['cache counted apart', { inputTokens: 8, outputTokens: 2275, totalTokens: 14209, cacheReadInputTokens: 9000 }, { input: 11934, output: 2275, total: 14209, cached: 9000, cacheWrite: 0 }],
  ['cache written', { inputTokens: 8, outputTokens: 2, totalTokens: 110, cacheWriteInputTokens: 100 }, { input: 108, output: 2, total: 110, cached: 0, cacheWrite: 100 }],
  ['no cache', { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, { input: 10, output: 5, total: 15, cached: 0, cacheWrite: 0 }],
  ['no usage data', undefined, { input: 0, output: 0, total: 0, cached: 0, cacheWrite: 0 }],
])('counts tokens with %s', (_, usage, tokens) => {
  expect(countTokens(usage)).toEqual(tokens)
})

test('adds up tokens', () => {
  const one = { input: 1, output: 2, total: 3, cached: 4, cacheWrite: 5 }

  expect(addTokens(one, one)).toEqual({ input: 2, output: 4, total: 6, cached: 8, cacheWrite: 10 })
  expect(addTokens()).toEqual({ input: 0, output: 0, total: 0, cached: 0, cacheWrite: 0 })
})
