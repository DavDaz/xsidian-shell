import { expect, test } from 'bun:test'
import { countTokens } from '../src/adapters/strands/agent.ts'

// Some models leave cached tokens out of inputTokens, but totalTokens always has them.
test.each([
  ['cache counted apart', { inputTokens: 8, outputTokens: 2275, totalTokens: 14209 }, { input: 11934, output: 2275, total: 14209 }],
  ['no cache apart', { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, { input: 10, output: 5, total: 15 }],
  ['no usage data', undefined, { input: 0, output: 0, total: 0 }],
])('counts input tokens with %s', (_, usage, tokens) => {
  expect(countTokens(usage)).toEqual(tokens)
})
