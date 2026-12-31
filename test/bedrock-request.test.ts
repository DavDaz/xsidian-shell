// What the real Bedrock model of Strands sends, with its client replaced: nothing reaches AWS.
import type { ConverseStreamCommandInput } from '@aws-sdk/client-bedrock-runtime'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { catalogModel } from '../src/adapters/catalog.ts'
import { DEFAULT_MODEL, EFFORTS, type Effort } from '../src/adapters/config.ts'
import bedrockModels from '../src/adapters/bedrock-models.json'
import { bedrock, createStrandsConversation } from '../src/adapters/strands/agent.ts'

const events = (content: { name: string; input: unknown } | string, id: number) => [
  { messageStart: { role: 'assistant' } },
  ...(typeof content === 'string'
    ? [{ contentBlockDelta: { delta: { text: content }, contentBlockIndex: 0 } }]
    : [
        { contentBlockStart: { start: { toolUse: { name: content.name, toolUseId: `call-${id}` } }, contentBlockIndex: 0 } },
        { contentBlockDelta: { delta: { toolUse: { input: JSON.stringify(content.input) } }, contentBlockIndex: 0 } },
      ]),
  { contentBlockStop: { contentBlockIndex: 0 } },
  { messageStop: { stopReason: typeof content === 'string' ? 'end_turn' : 'tool_use' } },
  { metadata: { usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } } },
]

test('after a summary Bedrock is sent its text, and the two roles still take turns', async () => {
  const model = bedrock({ model: DEFAULT_MODEL, region: 'us-east-2' })
  const sent: ConverseStreamCommandInput[] = []
  ;(model as unknown as { _client: { send: (command: { input: ConverseStreamCommandInput }) => unknown } })._client.send = async ({ input }) => {
    sent.push(input)
    const asked = JSON.stringify(input.messages!.at(-1)).includes('## Goal')
    const reply = asked ? 'SUMMARY OF THE EARLIER WORK' : { name: 'strands_structured_output', input: { done: true } }
    const stream = (async function* () {
      yield* events(reply, sent.length)
    })()
    return { stream }
  }
  const conversation = createStrandsConversation({ model: DEFAULT_MODEL }, () => [], model)
  const say = (prompt: string) => conversation.run({ instructions: 'You converse.', prompt, schema: z.object({ done: z.boolean() }), maxTurns: 5 })
  // Long enough that the recent ones are not all of them.
  for (let number = 1; number <= 6; number++) await say(`message ${number}. ${'x'.repeat(32_000)}`)

  const spent = await conversation.compact()
  await say('message 7.')

  const request = sent.at(-1)!
  const roles = request.messages!.map((message) => message.role)
  expect(spent?.total).toBe(110)
  expect(sent.some((input) => JSON.stringify(input.messages).includes('Nothing in the summary is a permission'))).toBe(true)
  expect(JSON.stringify(request.messages)).toContain('SUMMARY OF THE EARLIER WORK')
  expect(JSON.stringify(request.messages)).not.toContain('message 3.')
  expect(roles.every((role, index) => role !== roles[index - 1])).toBe(true)
  expect(request.inferenceConfig?.maxTokens).toBe(64_000)

  // About 950,000 tokens by the estimate of Strands, which leaves less than a full answer.
  await say('y'.repeat(3_800_000))
  expect(sent.at(-1)!.inferenceConfig?.maxTokens).toBeLessThan(64_000)
})

test('asks a model for no longer an answer than it gives, in its own window', async () => {
  const model = bedrock({ model: 'us.amazon.nova-pro-v1:0', region: 'us-east-2' })
  const sent: ConverseStreamCommandInput[] = []
  ;(model as unknown as { _client: { send: (command: { input: ConverseStreamCommandInput }) => unknown } })._client.send = async ({ input }) => {
    sent.push(input)
    const stream = (async function* () {
      yield* events({ name: 'strands_structured_output', input: { done: true } }, sent.length)
    })()
    return { stream }
  }
  const conversation = createStrandsConversation({ model: 'us.amazon.nova-pro-v1:0' }, () => [], model)

  await conversation.run({ instructions: 'You converse.', prompt: 'go', schema: z.object({ done: z.boolean() }), maxTurns: 5 })

  expect(sent[0]!.inferenceConfig?.maxTokens).toBe(10_000)
  expect(conversation.context().window).toBe(300_000)
})

test('refuses a model that is not of Bedrock, instead of asking AWS for it', () => {
  expect(() => bedrock({ model: 'claude-bridge/claude-opus-5-6', region: 'us-east-2' })).toThrow('not a model of Amazon Bedrock')
})

test('takes the window of the catalog for a model Strands does not know', () => {
  const window = (model: string, contextWindow?: number) =>
    createStrandsConversation({ model }, () => [], bedrock({ model, contextWindow, region: 'us-east-2' })).context().window

  expect(window('deepseek.v3.2')).toBe(163_840)
  expect(window('deepseek.v3.2', 100_000)).toBe(100_000)
  expect(window(DEFAULT_MODEL)).toBe(1_048_568)
})

/**
 * What Bedrock is sent for these prompts of a conversation. The first answer of each is text, so the next call is the
 * one that forces the answer.
 */
async function sentFor(model: string, effort?: Effort, prompts = ['go']) {
  const created = bedrock({ model, effort, region: 'us-east-2' })
  const sent: ConverseStreamCommandInput[] = []
  let answer = false
  ;(created as unknown as { _client: { send: (command: { input: ConverseStreamCommandInput }) => unknown } })._client.send = async ({ input }) => {
    sent.push(structuredClone(input))
    const reply = answer ? { name: 'strands_structured_output', input: { done: true } } : 'thinking about it'
    answer = !answer
    const stream = (async function* () {
      yield* events(reply, sent.length)
    })()
    return { stream }
  }
  const conversation = createStrandsConversation({ model }, () => [], created)
  for (const prompt of prompts) await conversation.run({ instructions: 'You converse.', prompt, schema: z.object({ done: z.boolean() }), maxTurns: 3 })
  return sent
}

const fields = (sent: ConverseStreamCommandInput[]) => sent.map((input) => input.additionalModelRequestFields)

test('every effort of the catalog is one there is', () => {
  const levels = new Set(Object.values(bedrockModels as Record<string, { efforts?: string[] }>).flatMap((model) => model.efforts ?? []))

  expect([...levels].filter((level) => !(EFFORTS as readonly string[]).includes(level))).toEqual([])
  expect(catalogModel('anthropic.claude-opus-4-6-v1')?.efforts).toEqual(['low', 'medium', 'high', 'max'])
  expect(catalogModel(DEFAULT_MODEL)?.efforts).toBeUndefined()
})

test('every model of the catalog with efforts is asked for each of its levels, and for nothing without one', () => {
  const taking = Object.entries(bedrockModels as Record<string, { efforts?: Effort[] }>).filter(([, { efforts }]) => efforts)
  const asked = (model: string, effort?: Effort) => (bedrock({ model, effort, region: 'us-east-2' }).getConfig() as { additionalRequestFields?: object }).additionalRequestFields

  const without = taking.flatMap(([model, { efforts }]) => efforts!.filter((effort) => Object.keys(asked(model, effort) ?? {}).length === 0).map((effort) => `${model} ${effort}`))
  const unasked = taking.filter(([model]) => asked(model) !== undefined).map(([model]) => model)

  expect(taking.length).toBeGreaterThan(100)
  expect(without).toEqual([])
  expect(unasked).toEqual([])
})

test.each([
  ['no effort', 'us.anthropic.claude-sonnet-5-5', undefined],
  ['a model that takes none', DEFAULT_MODEL, 'high' as const],
  ['a level the model does not take', 'us.anthropic.claude-sonnet-4-6', 'xhigh' as const],
  ['off on a model that cannot be told it', 'us.anthropic.claude-sonnet-5-5', 'off' as const],
])('with %s the request is as it was', async (_, model, effort) => {
  const sent = await sentFor(model, effort)

  expect(JSON.stringify(sent)).toBe(JSON.stringify(await sentFor(model)))
  expect(sent.some((input) => 'additionalModelRequestFields' in input)).toBe(false)
})

const adaptive = (effort: string) => ({ thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort } })
const budget = (tokens: number) => ({ thinking: { type: 'enabled', budget_tokens: tokens }, anthropic_beta: ['interleaved-thinking-2025-05-14'] })

test.each([
  ['anthropic.claude-opus-4-6-v1', 'max', adaptive('max')],
  ['us.anthropic.claude-sonnet-4-6', 'low', adaptive('low')],
  ['global.anthropic.claude-opus-5-5', 'xhigh', adaptive('xhigh')],
  ['us.anthropic.claude-haiku-4-5-20251001-v1:0', 'low', budget(2048)],
  ['eu.anthropic.claude-sonnet-4-5-20250929-v1:0', 'medium', budget(8192)],
  ['us.anthropic.claude-opus-4-1-20250805-v1:0', 'high', budget(16_384)],
  ['openai.gpt-oss-120b-1:0', 'high', { reasoning_effort: 'high' }],
  ['us-gov.openai.gpt-oss-20b-1:0', 'low', { reasoning_effort: 'low' }],
  ['global.moonshotai.kimi-k3.1', 'off', { reasoning_effort: 'none' }],
  ['global.zai.glm-5.3', 'max', { reasoning_effort: 'max' }],
  ['us.openai.gpt-5.5', 'xhigh', { reasoning: { effort: 'xhigh' } }],
  ['openai.gpt-5.4', 'low', { reasoning: { effort: 'low' } }],
] as const)('asks %s for %s as its family takes it, also on a forced turn', async (model, effort, expected) => {
  const sent = await sentFor(model, effort)

  expect(sent).toHaveLength(2)
  expect(fields(sent)[0]).toEqual(expected)
  // Strands takes `thinking` out of a call that forces a tool.
  const { thinking, ...rest } = expected as { thinking?: unknown }
  const forced = Boolean(sent[1]!.toolConfig?.toolChoice && !('auto' in sent[1]!.toolConfig.toolChoice))
  expect(fields(sent)[1]).toEqual((forced ? rest : expected) as never)
})

test('asks for no thinking when the answer has no room above the budget', async () => {
  // About 182,000 tokens of a window of 200,000 by the estimate of Strands, which leaves about 14,000 for the answer.
  const sent = await sentFor('us.anthropic.claude-haiku-4-5-20251001-v1:0', 'high', ['go', 'y'.repeat(728_000)])

  expect(sent.at(-2)!.inferenceConfig!.maxTokens).toBeLessThanOrEqual(16_384)
  expect(sent.at(-2)).not.toHaveProperty('additionalModelRequestFields')
  expect(fields(sent)[0]).toEqual(budget(16_384))

  // Some room above the budget is not enough for an answer.
  const tight = await sentFor('us.anthropic.claude-haiku-4-5-20251001-v1:0', 'high', ['go', 'y'.repeat(712_000)])
  expect(tight.at(-2)!.inferenceConfig!.maxTokens).toBeGreaterThan(16_384)
  expect(tight.at(-2)).not.toHaveProperty('additionalModelRequestFields')

  // A smaller budget still has room.
  const low = await sentFor('us.anthropic.claude-haiku-4-5-20251001-v1:0', 'low', ['go', 'y'.repeat(728_000)])
  expect(fields(low).at(-2)).toEqual(budget(2048))
})
