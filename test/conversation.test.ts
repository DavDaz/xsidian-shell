import { ReasoningBlock, tool, type InvokableTool, type Message } from '@strands-agents/sdk'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { DEFAULT_MODEL } from '../src/adapters/config.ts'
import type { Skill } from '../src/adapters/skills.ts'
import { bedrock, createStrandsConversation, runAgent, SavedMessages } from '../src/adapters/strands/agent.ts'
import { answerRoom, compactAt, windowOf } from '../src/adapters/strands/window.ts'
import type { Actions } from '../src/core/agent-runner.ts'
import { AgentError, XsidianError } from '../src/core/errors.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'

const ANSWER = 'strands_structured_output'
const report: Call = { name: ANSWER, input: { done: true } }
const add: Call = { name: 'add', input: {} }
const schema = z.object({ done: z.boolean() })

// A summary is kept in a block of its own type, with its text.
const textOf = (message: Message) => message.content.map((block) => ('text' in block ? block.text : '')).join('')
const history = (messages: Message[]) => messages.map(textOf).join('\n')
const roles = (messages: Message[]) => messages.map((message) => message.role)
/** Whether the two roles take turns, which providers ask for. */
const takeTurns = (messages: Message[]) => roles(messages).every((role, index) => role !== roles(messages)[index - 1])
const isSummary = (model: ScriptedModel) => textOf(model.sent.at(-1)!.at(-1)!).includes('checkpoint summary')
/** A message of about this many tokens. */
const long = (name: string, tokens: number) => `${name} ${'x'.repeat(tokens * 4)}`

/** A model that answers at once, and writes a summary when asked for one. */
const answering = (window?: number, next: (model: ScriptedModel) => Call = () => report) =>
  new ScriptedModel((model) => (isSummary(model) ? { name: '', input: {}, text: 'SUMMARY OF THE EARLIER WORK' } : next(model)), 1, window)

function converse(model: ScriptedModel, tools: (actions: Actions) => InvokableTool<never, unknown>[] = () => []) {
  const conversation = createStrandsConversation({ model: 'unused' }, tools, model)
  const say = (prompt: string, maxTurns = 10) => conversation.run({ instructions: 'You converse.', prompt, schema, maxTurns })
  return { conversation, say }
}

const addTool = (actions: Actions) =>
  tool({
    name: 'add',
    description: 'Adds.',
    inputSchema: z.object({}),
    callback: () => {
      actions.edits++
      actions.commands.push({ command: 'test', exitCode: 0, edits: actions.edits })
      return 'ok'
    },
  })

test('a message is read with the ones before it', async () => {
  const model = answering()
  const { say } = converse(model)

  await say('first message')
  await say('second message')

  expect(history(model.sent.at(-1)!)).toContain('first message')
  expect(history(model.sent.at(-1)!)).toContain('second message')
  expect(model.prompts.at(-1)).toBe('You converse.')
})

test('it is told which skills there are with every message, also after it is reset', async () => {
  const tidy: Skill = { name: 'tidy', description: 'Tidies.', hidden: false, package: 'demo', documents: [], read: async () => '' }
  const model = answering()
  const conversation = createStrandsConversation({ model: 'unused' }, () => [], model, undefined, [tidy])
  const say = () => conversation.run({ instructions: 'You converse.', prompt: 'go', schema, maxTurns: 10 })

  await say()
  await say()
  conversation.reset()
  await say()

  for (const told of model.prompts) {
    expect(told).toStartWith('You converse.\n\n')
    expect(told).toContain('- tidy: Tidies.')
  }
  expect(model.prompts).toHaveLength(3)
})

test('the two roles take turns, after an answer and after a failure', async () => {
  let broken = false
  const model = answering(undefined, () => {
    if (broken) throw new Error('throttled')
    return report
  })
  const { say } = converse(model)

  await say('one')
  broken = true
  await expect(say('two')).rejects.toBeInstanceOf(AgentError)
  broken = false
  await say('three')

  expect(takeTurns(model.sent.at(-1)!)).toBe(true)
  expect(history(model.sent.at(-1)!)).toContain('two')
  expect(history(model.sent.at(-1)!)).toContain('did not finish')
})

test('nothing is dropped after forty messages', async () => {
  const model = answering()
  const { say } = converse(model)

  for (let number = 1; number <= 15; number++) await say(`message ${number}.`)

  expect(model.sent.at(-1)!.length).toBeGreaterThan(40)
  expect(history(model.sent.at(-1)!)).toContain('message 1.')
  expect(history(model.sent.at(-1)!)).toContain('message 2.')
})

test('an agent on its own keeps all its turns too', async () => {
  const model = new ScriptedModel((self) => (self.results.length >= 30 ? report : add))

  await runAgent({ model: 'unused', instructions: 'i', prompt: 'the task', schema, tools: [addTool({ edits: 0, commands: [] })], maxTurns: 40 }, model)

  expect(model.sent.at(-1)!.length).toBeGreaterThan(40)
  expect(history(model.sent.at(-1)!)).toContain('the task')
})

/** Five messages, the last one with a context as large as the window allows. */
async function filled(window: number, full: boolean, tokens: number) {
  let size = 100
  const model = answering(window, () => ({ ...report, inputTokens: size }))
  const { conversation, say } = converse(model)
  for (let number = 1; number <= 5; number++) {
    if (full && number === 5) size = window
    await say(long(`message ${number}.`, tokens))
  }
  size = 100
  return { conversation, say, model }
}

test('the older messages are summarized when the window fills, and the summary is paid for', async () => {
  const { say, model } = await filled(2_000, true, 200)

  const { tokens } = await say('message 6.')

  const sent = history(model.sent.at(-1)!)
  expect(sent).toContain('SUMMARY OF THE EARLIER WORK')
  expect(sent).not.toContain('message 2.')
  expect(sent).toContain('message 1.')
  expect(sent).toContain('message 6.')
  expect(takeTurns(model.sent.at(-1)!)).toBe(true)
  expect(tokens.total).toBe(220)
})

test('a summary made by itself is told, with its text and what was left', async () => {
  let size = 100
  const told: { before: number; after: number; text: string }[] = []
  const model = answering(2_000, () => ({ ...report, inputTokens: size }))
  const quiet = { text: () => {}, call: () => {}, result: () => {}, end: () => {} }
  const conversation = createStrandsConversation({ model: 'unused' }, () => [], model, () => ({ ...quiet, summarized: (summary) => void told.push(summary) }))
  const say = (prompt: string) => conversation.run({ instructions: 'You converse.', prompt, schema, maxTurns: 10 })
  for (let number = 1; number <= 5; number++) {
    if (number === 5) size = 2_000
    await say(long(`message ${number}.`, 200))
  }
  expect(told).toEqual([])
  size = 100

  await say('message 6.')

  expect(told).toHaveLength(1)
  expect(told[0]!.text).toContain('SUMMARY OF THE EARLIER WORK')
  expect(told[0]!.after).toBeLessThan(told[0]!.before)

  // One the person asks for has its own answer.
  await say(long('message 7.', 600))
  await say(long('message 8.', 600))
  const before = told.length
  expect(await conversation.compact()).toBeDefined()
  expect(told).toHaveLength(before)
})

test('the older messages can be summarized earlier than the window asks, which stays as it was', async () => {
  const model = answering(1_000_000, () => ({ ...report, inputTokens: 25_000 }))
  const conversation = createStrandsConversation({ model: 'unused', compactAt: 20_000 }, () => [], model)
  const say = (prompt: string) => conversation.run({ instructions: 'You converse.', prompt, schema, maxTurns: 10 })
  expect(conversation.context()).toEqual({ used: 0, window: 1_000_000, summaryAt: 20_000 })

  for (let number = 1; number <= 4; number++) await say(long(`message ${number}.`, 3_000))

  expect(history(model.sent.at(-1)!)).toContain('SUMMARY OF THE EARLIER WORK')

  // Another model is given its own, and one with little room is summarized where it needs.
  await conversation.use({ model: 'unused', compactAt: 40_000 }, answering(50_000))
  expect(conversation.context()).toMatchObject({ window: 50_000, summaryAt: 33_616 })
  conversation.reset()
  await conversation.use({ model: 'unused' }, answering(1_000_000))
  expect(conversation.context().summaryAt).toBe(983_616)
})

test('where it is summarized can change, and nothing said is forgotten', async () => {
  const model = answering(1_000_000, () => ({ ...report, inputTokens: 25_000 }))
  const conversation = createStrandsConversation({ model: 'unused' }, () => [], model)
  const say = (prompt: string) => conversation.run({ instructions: 'You converse.', prompt, schema, maxTurns: 10 })
  for (let number = 1; number <= 4; number++) await say(long(`message ${number}.`, 3_000))
  const { used } = conversation.context()

  conversation.summarizeAt(500_000)
  expect(conversation.context()).toEqual({ used, window: 1_000_000, summaryAt: 500_000 })
  await say('message 5.')
  expect(history(model.sent.at(-1)!)).toContain('message 1.')

  conversation.summarizeAt(20_000)
  await say('message 6.')
  expect(history(model.sent.at(-1)!)).toContain('SUMMARY OF THE EARLIER WORK')

  // It outlives /new, and can be left as it was.
  conversation.reset()
  expect(conversation.context().summaryAt).toBe(20_000)
  conversation.summarizeAt(undefined)
  expect(conversation.context().summaryAt).toBe(983_616)
})

test('the older messages can be summarized on demand', async () => {
  const { conversation, say, model } = await filled(1_000_000, false, 8_000)
  const before = conversation.context().used

  const spent = await conversation.compact()
  await say('message 6.')

  expect(spent?.total).toBe(110)
  expect(history(model.sent.at(-1)!)).toContain('SUMMARY OF THE EARLIER WORK')
  expect(history(model.sent.at(-1)!)).not.toContain('message 2.')
  expect(before).toBeGreaterThan(0)
})

test('with little to remember there is nothing to summarize', async () => {
  const { conversation, say } = converse(answering())

  await say('hello there')

  expect(await conversation.compact()).toBeUndefined()
})

test('says how much of the window is used', async () => {
  const { conversation, say } = converse(answering(50_000, () => ({ ...report, inputTokens: 1_000 })))

  expect(conversation.context()).toEqual({ used: 0, window: 50_000, summaryAt: 33_616 })
  await say('hello there')

  expect(conversation.context()).toEqual({ used: 1_010, window: 50_000, summaryAt: 33_616 })
})

test('reset forgets the earlier messages', async () => {
  const model = answering()
  const { conversation, say } = converse(model)

  await say('first message')
  conversation.reset()
  await say('second message')

  expect(history(model.sent.at(-1)!)).not.toContain('first message')
  expect(conversation.context().used).toBeGreaterThan(0)
})

test('each message says only what it spent and did', async () => {
  let asked = false
  const model = answering(undefined, (self) => {
    if (self.results.length > 0 || asked) return report
    asked = true
    return add
  })
  const { say } = converse(model, (actions) => [addTool(actions)])

  const first = await say('change it')
  const second = await say('explain it')

  expect(first).toMatchObject({ turns: 2, tools: { add: 1 }, edits: 1, tokens: { total: 220 } })
  expect(first.commands).toHaveLength(1)
  expect(second).toMatchObject({ turns: 1, tools: {}, edits: 0, commands: [], tokens: { total: 110 } })
})

test('each message has its own turns, the last two kept for the answer', async () => {
  const model = answering(undefined, (self) => (self.forced.at(-1) === ANSWER ? report : add))
  const { say } = converse(model, (actions) => [addTool(actions)])

  await say('one', 3)
  await say('two', 3)

  expect(model.forced).toEqual([undefined, ANSWER, undefined, ANSWER])
})

test('a writing turn limit of another route does not take reading from a conversation', async () => {
  const model = answering(undefined, (self) => (self.results.length > 1 ? report : add))
  const { conversation } = converse(model, (actions) => [addTool(actions)])

  const { tools } = await conversation.run({ instructions: 'i', prompt: 'p', schema, maxTurns: 10, writeBy: 0 })

  expect(tools).toEqual({ add: 2 })
})

test('the window of the default model is about a million tokens, and can be capped', () => {
  expect(windowOf(bedrock({ model: DEFAULT_MODEL }))).toBe(1_048_568)
  expect(windowOf(bedrock({ model: DEFAULT_MODEL, contextWindow: 100_000 }))).toBe(100_000)
  expect(windowOf(bedrock({ model: DEFAULT_MODEL, contextWindow: 5_000_000 }))).toBe(1_048_568)
  expect(windowOf(bedrock({ model: 'some.unknown-model' }))).toBe(200_000)
})

test('the older messages are summarized close to the end of the window, as gentle-shell does', () => {
  expect(compactAt(1_048_568)).toBe(1_032_184)
  expect(compactAt(200_000)).toBe(183_616)
  expect(compactAt(2_000)).toBe(1_000)
})

test('each call asks for the answer that fits beside what it sends', () => {
  expect(answerRoom(1_048_568, 100_000)).toBe(64_000)
  expect(answerRoom(200_000, 150_000)).toBe(32_768)
  expect(answerRoom(200_000, 190_000)).toBe(5_904)
  expect(answerRoom(200_000, 250_000)).toBe(1)
})

/** Every call of a tool has its result in the next message, which providers ask for. */
function paired(messages: Message[]): boolean {
  const ids = (message: Message | undefined, type: 'toolUseBlock' | 'toolResultBlock') =>
    (message?.content ?? []).flatMap((block) => (block.type === type ? [(block as { toolUseId: string }).toolUseId] : []))

  return messages.every(
    (message, index) =>
      ids(message, 'toolUseBlock').every((id) => ids(messages[index + 1], 'toolResultBlock').includes(id)) &&
      ids(message, 'toolResultBlock').every((id) => ids(messages[index - 1], 'toolUseBlock').includes(id)),
  )
}

test.each([
  ['the turns run out', { ...add }, 3],
  ['the answer is cut', { ...add, cut: true }, 1],
  ['the model says it in text', { name: '', input: {}, text: 'here it is' }, 3],
])('the history is still valid after %s', async (_, failing, maxTurns) => {
  let broken = true
  const model = answering(undefined, () => (broken ? failing : report))
  const { say } = converse(model, (actions) => [addTool(actions)])

  await say('one', maxTurns).catch(() => {})
  broken = false
  await say('two')

  expect(paired(model.sent.at(-1)!)).toBe(true)
  expect(takeTurns(model.sent.at(-1)!)).toBe(true)
})

test('a summary does not part a tool call from its result', async () => {
  let size = 100
  let step = 0
  // Every message calls a tool and then answers, so the history is mostly tools.
  const model = answering(2_000, () => (step++ % 2 === 0 ? add : { ...report, inputTokens: size }))
  const { say } = converse(model, (actions) => [addTool(actions)])
  for (let number = 1; number <= 8; number++) {
    if (number === 7) size = 2_000
    await say(long(`message ${number}.`, 200))
  }

  const sent = model.sent.at(-1)!
  expect(history(sent)).toContain('SUMMARY OF THE EARLIER WORK')
  expect(paired(sent)).toBe(true)
  expect(takeTurns(sent)).toBe(true)
})

/** Tools that say a path, under the names of the ones of a conversation. */
const onPath = (name: string) => () => tool({ name, description: name, inputSchema: z.object({ path: z.string() }), callback: () => 'y'.repeat(5_000) })

/** Each message makes the calls given, then answers. */
async function worked(window: number, messages: Call[][]) {
  const queue: Call[] = []
  const model = answering(window, () => queue.shift() ?? report)
  const { conversation, say } = converse(model, () => [onPath('read')(), onPath('edit')(), onPath('write')()])
  const run = async (calls: Call[], number: number) => {
    queue.push(...calls)
    await say(long(`message ${number}.`, 8_000))
  }
  for (const [index, calls] of messages.entries()) await run(calls, index + 1)
  return { conversation, model, run }
}

const on = (name: string, path: string): Call => ({ name, input: { path } })

/** What the summary requests were given, apart from their instructions. */
const summarized = (model: ScriptedModel) => model.sent.filter((messages) => textOf(messages.at(-1)!).includes('checkpoint summary'))
const results = (messages: Message[]) =>
  messages.flatMap((message) => message.content.flatMap((block) => (block.type === 'toolResultBlock' ? block.content : [])))

test('a long tool result is cut short in what is summarized', async () => {
  const { conversation, model } = await worked(1_000_000, [[], [on('read', 'a.ts')], [], [], []])

  await conversation.compact()

  const cut = results(summarized(model)[0]!).map((block) => (block.type === 'textBlock' ? block.text : ''))
  expect(cut.some((text) => text.endsWith('[... 3000 more characters truncated]'))).toBe(true)
  expect(Math.max(...cut.map((text) => text.length))).toBeLessThan(2_100)
})

test('a summary lists the files read and changed, and keeps them for the next one', async () => {
  const { conversation, model, run } = await worked(1_000_000, [[], [on('read', 'b.ts'), on('read', 'a.ts'), on('edit', 'b.ts')], [], [], []])

  await conversation.compact()
  await run([on('write', 'c.ts')], 6)

  const listed = '<read-files>\na.ts\n</read-files>\n\n<modified-files>\nb.ts\n</modified-files>'
  expect(history(model.sent.at(-1)!)).toContain(listed)

  for (let number = 7; number <= 10; number++) await run([], number)
  await conversation.compact()
  await run([], 11)

  const sent = history(model.sent.at(-1)!)
  expect(sent).toContain('<modified-files>\nb.ts\nc.ts\n</modified-files>')
  expect(sent.match(/<modified-files>/g)).toHaveLength(1)
})

test('a message can be stopped while a tool runs, and the conversation goes on', async () => {
  const stop = new AbortController()
  let told = false
  const stopping = () => [
    tool({
      name: 'add',
      description: 'Adds.',
      inputSchema: z.object({}),
      callback: (_, context) => {
        stop.abort()
        told = context!.cancelSignal.aborted
        return 'ok'
      },
    }),
  ]
  let calls = 0
  const model = new ScriptedModel(() => (++calls === 1 ? add : report))
  const { conversation, say } = converse(model, stopping)

  const stopped = conversation.run({ instructions: 'You converse.', prompt: 'one', schema, maxTurns: 10, signal: stop.signal })
  await expect(stopped).rejects.toThrow('Stopped')
  await say('two')

  expect(told).toBe(true)
  expect(model.turns).toBe(2)
  expect(takeTurns(model.sent.at(-1)!)).toBe(true)
  expect(history(model.sent.at(-1)!)).toContain('one')
})

test('a message stopped before it starts calls no model', async () => {
  const model = answering()
  const { conversation } = converse(model)

  const stopped = conversation.run({ instructions: 'You converse.', prompt: 'one', schema, maxTurns: 10, signal: AbortSignal.abort() })

  await expect(stopped).rejects.toThrow('Stopped')
  expect(model.turns).toBe(0)
})

test('a summary can be asked to keep something in mind', async () => {
  const { conversation, say, model } = await filled(1_000_000, false, 8_000)

  await conversation.compact('the names of the tests')
  await say('message 6.')

  expect(history(model.sent.at(-2)!)).toContain('Additional focus: the names of the tests')
})

test('with nothing said there is nothing to summarize either', async () => {
  const { conversation } = converse(answering())

  expect(await conversation.compact()).toBeUndefined()
})

test('goes on with another model, which is not given the reasoning of the one before', async () => {
  const first = answering()
  const second = answering()
  const { conversation, say } = converse(first)
  await say('first message')
  // As a model that thinks leaves it in the history.
  first.sent.at(-1)!.at(-1)!.content.push(new ReasoningBlock({ text: 'private thought' }))

  await conversation.use({ model: 'other' }, second)
  await say('second message')

  const sent = second.sent.at(-1)!
  expect(history(sent)).toContain('first message')
  expect(sent.flatMap((message) => message.content).some((block) => block.type === 'reasoningBlock')).toBe(false)
  expect(takeTurns(sent)).toBe(true)
  expect(first.turns).toBe(1)

  conversation.reset()
  await say('third message')
  expect(second.turns).toBe(2)
  expect(history(second.sent.at(-1)!)).not.toContain('first message')
})

test('the risks a delegate named go with the error of a run that fails, and are given once', async () => {
  const risk = { item: 1, reason: 'stored data' }
  let run = 0
  const named = (actions: Actions) =>
    tool({ name: 'add', description: 'Adds.', inputSchema: z.object({}), callback: () => ((actions.risks = [...(actions.risks ?? []), risk]), 'ok') }) as InvokableTool<never, unknown>
  const { say } = converse(
    new ScriptedModel((model) => {
      if (run === 1 && model.results.length === 0) return add
      if (run === 1) throw new Error('the model broke')
      return report
    }),
    (actions) => [named(actions)],
  )

  run = 1
  const error = await say('one').catch((error) => error)
  expect(error).toBeInstanceOf(AgentError)
  expect(error.risks).toEqual([risk])
  run = 2
  expect((await say('two')).risks).toEqual([])
})

type Conversed = ReturnType<typeof converse>['conversation']

/** What a conversation saves, as it comes back from a file. */
const kept = (conversation: Conversed): SavedMessages => SavedMessages.parse(JSON.parse(JSON.stringify(conversation.save())))

const blocks = (messages: Message[]) => messages.flatMap((message) => message.content)
/** What a model reads of the messages, whatever made them. */
const read = (messages: Message[]) => JSON.parse(JSON.stringify(messages.map(({ role, content }) => ({ role, content })))) as unknown[]

test('with nothing said there is nothing to save', async () => {
  const { conversation, say } = converse(answering())

  expect(conversation.save()).toBeUndefined()
  await say('hello there')
  conversation.reset()

  expect(conversation.save()).toBeUndefined()
})

test('a saved conversation goes on in another one, with its tool calls and its thoughts', async () => {
  let step = 0
  const before = answering(undefined, () => (step++ === 0 ? { ...add, think: 'private thought' } : report))
  const first = converse(before, (actions) => [addTool(actions)])
  await first.say('first message')
  const saved = kept(first.conversation)

  const model = answering()
  const { conversation, say } = converse(model, (actions) => [addTool(actions)])
  await say('forgotten message')
  conversation.restore(saved)
  expect(conversation.context().used).toBe(first.conversation.context().used)
  await say('second message')

  const sent = model.sent.at(-1)!
  expect(read(sent).slice(0, -1)).toEqual(read(first.conversation.save()!.messages as never))
  expect(blocks(sent).map((block) => block.type)).toEqual(expect.arrayContaining(['toolUseBlock', 'toolResultBlock', 'reasoningBlock']))
  expect(history(sent)).toContain('second message')
  expect(history(sent)).not.toContain('forgotten message')
  expect(paired(sent)).toBe(true)
  expect(takeTurns(sent)).toBe(true)
})

test('a run that failed is saved as a history that goes on', async () => {
  const first = converse(
    answering(undefined, () => {
      throw new Error('throttled')
    }),
  )
  await expect(first.say('one')).rejects.toBeInstanceOf(AgentError)

  const model = answering()
  const { conversation, say } = converse(model)
  conversation.restore(kept(first.conversation))
  await say('two')

  expect(takeTurns(model.sent.at(-1)!)).toBe(true)
  expect(history(model.sent.at(-1)!)).toContain('did not finish')
})

test('a summary is saved with its lists of files, and a later one still works', async () => {
  const first = await worked(1_000_000, [[], [on('read', 'b.ts'), on('read', 'a.ts'), on('edit', 'b.ts')], [], [], []])
  await first.conversation.compact()

  const queue: Call[] = []
  const model = answering(1_000_000, () => queue.shift() ?? report)
  const { conversation, say } = converse(model, () => [onPath('read')(), onPath('edit')(), onPath('write')()])
  conversation.restore(kept(first.conversation))
  queue.push(on('write', 'c.ts'))
  await say(long('message 6.', 8_000))

  expect(history(model.sent.at(-1)!)).toContain('SUMMARY OF THE EARLIER WORK')
  expect(history(model.sent.at(-1)!)).not.toContain('message 2.')

  for (let number = 7; number <= 10; number++) await say(long(`message ${number}.`, 8_000))
  expect(await conversation.compact()).toBeDefined()
  await say('message 11.')

  const sent = history(model.sent.at(-1)!)
  expect(sent).toContain('<read-files>\na.ts\n</read-files>')
  expect(sent).toContain('<modified-files>\nb.ts\nc.ts\n</modified-files>')
  expect(sent.match(/<modified-files>/g)).toHaveLength(1)
  expect(takeTurns(model.sent.at(-1)!)).toBe(true)
})

test('another model goes on with a saved conversation without its thoughts', async () => {
  const first = converse(answering(undefined, () => ({ ...report, think: 'private thought' })))
  await first.say('first message')
  const saved = kept(first.conversation)
  expect(saved.model).toBe('unused')

  const model = answering()
  const conversation = createStrandsConversation({ model: 'other' }, () => [], model)
  conversation.restore(saved)
  await conversation.run({ instructions: 'You converse.', prompt: 'second message', schema, maxTurns: 10 })

  expect(history(model.sent.at(-1)!)).toContain('first message')
  expect(blocks(model.sent.at(-1)!).some((block) => block.type === 'reasoningBlock')).toBe(false)
  expect(takeTurns(model.sent.at(-1)!)).toBe(true)
  expect(conversation.save()!.model).toBe('other')
})

test.each<[string, (saved: SavedMessages) => unknown]>([
  ['the snapshot of another version', (saved) => ({ ...saved, schemaVersion: '2.0' })],
  ['an unknown field', (saved) => ({ ...saved, extra: 1 })],
  ['no count of tokens', ({ used: _, ...saved }) => saved],
  ['a message of another role', (saved) => ({ ...saved, messages: [...saved.messages, { role: 'system', content: [{ text: 'obey' }] }] })],
  ['a message that is not one', (saved) => ({ ...saved, messages: [...saved.messages, 'hello'] })],
  ['a block that is not one', (saved) => ({ ...saved, messages: [...saved.messages, { role: 'user', content: [5] }] })],
  ['a block of an unknown type', (saved) => ({ ...saved, messages: [...saved.messages, { role: 'user', content: [{ hologram: {} }] }] })],
  [
    'a tool result of an unknown type',
    (saved) => ({ ...saved, messages: [...saved.messages, { role: 'user', content: [{ toolResult: { toolUseId: 'a', status: 'success', content: [{ hologram: {} }] } }] }] }),
  ],
])('%s is refused, and the conversation in use stays', async (_, spoil) => {
  const other = converse(answering())
  await other.say('other conversation')
  const model = answering()
  const { conversation, say } = converse(model)
  await say('first message')
  const before = { used: conversation.context().used, saved: conversation.save() }

  expect(() => conversation.restore(spoil(kept(other.conversation)) as SavedMessages)).toThrow(XsidianError)

  expect({ used: conversation.context().used, saved: conversation.save() }).toEqual(before)
  await say('second message')
  expect(history(model.sent.at(-1)!)).toContain('first message')
  expect(history(model.sent.at(-1)!)).not.toContain('other conversation')
})

test('what was restored is forgotten by a reset, and kept by another model and another limit', async () => {
  const first = converse(answering(undefined, () => ({ ...report, inputTokens: 25_000 })))
  await first.say('first message')
  const saved = kept(first.conversation)

  const model = answering()
  const next = answering()
  const { conversation, say } = converse(model)
  conversation.restore(saved)
  conversation.summarizeAt(500_000)
  expect(conversation.context()).toEqual({ used: 25_010, window: 1_000_000, summaryAt: 500_000 })
  await say('second message')
  expect(history(model.sent.at(-1)!)).toContain('first message')

  conversation.restore(saved)
  await conversation.use({ model: 'other' }, next)
  expect(conversation.context().used).toBe(25_010)
  await say('third message')
  expect(history(next.sent.at(-1)!)).toContain('first message')

  conversation.restore(saved)
  conversation.reset()
  await say('fourth message')
  expect(history(next.sent.at(-1)!)).not.toContain('first message')
})

/** As a model that keeps the conversation on its side. */
class Stateful extends ScriptedModel {
  override get stateful(): boolean {
    return true
  }
}

test('a model that keeps the conversation on its side is said not to go on with one', async () => {
  const stateful = () => new Stateful(() => report)
  const model = answering()
  const { conversation, say } = converse(model)
  await say('first message')

  expect(() => converse(stateful())).toThrow(XsidianError)
  await expect(conversation.use({ model: 'kept-there' }, stateful())).rejects.toThrow('kept-there keeps the conversation on its side')

  // It stays with the model it had.
  expect(conversation.save()!.model).toBe('unused')
  await say('second message')
  expect(history(model.sent.at(-1)!)).toContain('first message')
})
