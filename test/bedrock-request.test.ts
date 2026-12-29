// What the real Bedrock model of Strands sends, with its client replaced: nothing reaches AWS.
import type { ConverseStreamCommandInput } from '@aws-sdk/client-bedrock-runtime'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { DEFAULT_MODEL } from '../src/adapters/config.ts'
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
