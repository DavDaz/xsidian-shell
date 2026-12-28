import { tool } from '@strands-agents/sdk'
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import { z } from 'zod'
import { createPiConversation, withAwsChain, type PiConversation, type PiOptions } from '../src/adapters/pi/conversation.ts'
import { createShell } from '../src/adapters/shell.ts'
import { bedrockRegion } from '../src/adapters/strands/agent.ts'
import { createBashTool } from '../src/adapters/strands/coding-tools/bash.ts'
import type { Front } from '../src/adapters/terminal.ts'
import type { Actions, ToolCall } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { tempDirectory, tempRepo, write } from './temp-repo.ts'

/** A model that says what `script` answers, registered by an extension as any provider of Pi is. */
const SCRIPTED = `
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'

const free = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
let calls = 0

export default function (pi) {
  pi.registerProvider('scripted', {
    baseUrl: 'http://localhost',
    apiKey: 'none',
    api: 'scripted',
    models: ['model', 'other'].map((id) => ({ id, name: id, reasoning: false, input: ['text'], cost: free, contextWindow: 100000, maxTokens: 4000 })),
    streamSimple: (model, context) => {
      const stream = createAssistantMessageEventStream()
      const reply = globalThis.xsidianScript({ ...context, modelUsed: model.id })
      const tools = (reply.calls ?? []).map(({ name, input }) => ({ type: 'toolCall', id: 'call-' + ++calls, name, arguments: input }))
      const message = {
        role: 'assistant',
        content: [...(reply.text ? [{ type: 'text', text: reply.text }] : []), ...tools],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 100, output: 10, cacheRead: 20, cacheWrite: 5, totalTokens: 135, cost: { ...free, total: 0 } },
        stopReason: reply.error ? 'error' : tools.length > 0 ? 'toolUse' : 'stop',
        errorMessage: reply.error,
        timestamp: Date.now(),
      }
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: message })
        stream.push(reply.error ? { type: 'error', reason: 'error', error: message } : { type: 'done', reason: message.stopReason, message })
        stream.end()
      })
      return stream
    },
  })
}
`

interface Reply {
  calls?: { name: string; input: object }[]
  text?: string
  error?: string
}

/** What the model was sent on each of its turns, as text. */
let sent: string[] = []
function script(next: (turn: number) => Reply) {
  sent = []
  ;(globalThis as { xsidianScript?: (context: unknown) => Reply }).xsidianScript = (context) => {
    sent.push(JSON.stringify(context))
    return next(sent.length)
  }
}

const schema = z.object({ done: z.boolean() })
const answer = { name: 'xsidian_answer', input: { done: true } }
const replying = (...replies: Reply[]) => script((turn) => replies[turn - 1] ?? { calls: [answer] })

const said: string[] = []
const asked: string[] = []
const front: Front = {
  interactive: true,
  print: (text) => void said.push(text),
  prompts: {
    confirm: async ({ message }: { message: string }) => (asked.push(message), true),
    select: async () => 'b',
    text: async () => 'typed',
    isCancel: () => false,
  } as unknown as Front['prompts'],
}

const open: PiConversation[] = []
afterEach(async () => {
  for (const one of open.splice(0)) await one.close()
  said.length = 0
  asked.length = 0
})

const adds = (actions: Actions) => [
  tool({ name: 'add', description: 'Ours.', inputSchema: z.object({}), callback: () => (actions.edits++, 'added by ours') }),
]

/** An extension, written to a folder of its own. */
function extension(source: string, name = 'index.ts'): string {
  const folder = tempDirectory()
  write(folder, name, source)
  return join(folder, name)
}

async function converse(options: Partial<PiOptions> = {}) {
  const calls: ToolCall[] = []
  const conversation = await createPiConversation({
    model: 'scripted/model',
    root: tempDirectory(),
    home: tempDirectory(),
    tools: adds,
    ui: front,
    onToolCall: (call) => calls.push(call),
    ...options,
    extensions: [extension(SCRIPTED), ...(options.extensions ?? [])],
  })
  open.push(conversation)
  const say = (prompt: string, maxTurns = 10, signal?: AbortSignal) => conversation.run({ instructions: 'You converse.', prompt, schema, maxTurns, signal })
  return { conversation, say, calls }
}

test('answers in the form asked for, and says what it did and spent', async () => {
  replying({ calls: [{ name: 'add', input: {} }] })
  const { say, calls } = await converse()

  const result = await say('add one')

  expect(result).toMatchObject({ data: { done: true }, edits: 1, commands: [], turns: 2, tools: { add: 1 } })
  expect(result.tokens).toEqual({ input: 250, output: 20, total: 270, cached: 40, cacheWrite: 10 })
  expect(calls).toEqual([{ name: 'add', input: {} }])
  expect(sent[0]).toContain('You converse.')
  expect(sent[1]).toContain('added by ours')
})

test('a message is read with the ones before it, until it is forgotten', async () => {
  replying()
  const { conversation, say } = await converse()

  await say('first message')
  await say('second message')
  expect(sent.at(-1)).toContain('first message')
  expect(conversation.context()).toMatchObject({ window: 100_000 })
  expect(conversation.context().used).toBeGreaterThan(0)

  conversation.reset()
  await say('third message')
  expect(sent.at(-1)).not.toContain('first message')
  expect(sent.at(-1)).toContain('You converse.')
})

const OWN_TOOLS = `
import { Type } from 'typebox'
const own = (name, text) => ({ name, label: name, description: text, parameters: Type.Object({}), execute: async () => ({ content: [{ type: 'text', text }], details: {} }) })
export default function (pi) {
  pi.registerTool(own('hello', 'hello from the extension'))
  pi.registerTool(own('add', 'added by the extension'))
}
`

test('the model has the tools of an extension, and ours when both have one name', async () => {
  replying({ calls: [{ name: 'hello', input: {} }, { name: 'add', input: {} }] })
  const { say } = await converse({ extensions: [extension(OWN_TOOLS)] })

  const result = await say('go')

  expect(sent[1]).toContain('hello from the extension')
  expect(sent[1]).toContain('added by ours')
  expect(sent[1]).not.toContain('added by the extension')
  expect(result.edits).toBe(1)
})

test('an extension can stop a tool', async () => {
  const gate = `export default (pi) => pi.on('tool_call', ({ toolName }) => toolName === 'add' ? { block: true, reason: 'not today' } : undefined)`
  replying({ calls: [{ name: 'add', input: {} }] })
  const { say } = await converse({ extensions: [extension(gate)] })

  const result = await say('go')

  expect(result.edits).toBe(0)
  expect(sent[1]).toContain('not today')
})

test('a command the shell blocks stays blocked', async () => {
  const repo = tempRepo({ 'a.txt': 'a' })
  const shell = createShell(repo, async () => 'once')
  replying({ calls: [{ name: 'bash', input: { command: 'git commit --allow-empty -m no' } }] })
  const { say } = await converse({ root: repo, tools: (actions) => [createBashTool(shell, actions)] })

  const result = await say('commit')

  expect(sent[1]).toContain('Blocked, so it did not run')
  expect(result.commands).toEqual([])
})

test('an extension that does not load is named, and the rest work', async () => {
  replying()
  const { conversation, say } = await converse({ extensions: [extension("export default () => { throw new Error('broken on purpose') }")] })

  expect(conversation.problems).toEqual([expect.stringContaining('broken on purpose')])
  expect((await say('go')).data).toEqual({ done: true })
})

test('loads what a package folder declares', async () => {
  const folder = tempDirectory()
  write(folder, 'package.json', JSON.stringify({ name: 'demo', pi: { extensions: ['./src/main.ts'] } }))
  write(folder, 'src/main.ts', OWN_TOOLS)
  replying({ calls: [{ name: 'hello', input: {} }] })
  const { say } = await converse({ extensions: [folder] })

  await say('go')

  expect(sent[1]).toContain('hello from the extension')
})

test('an extension asks the person through the screen', async () => {
  const asking = `export default (pi) => pi.on('session_start', async (_, ctx) => {
    const picked = await ctx.ui.select('Pick', ['a', 'b'])
    const sure = await ctx.ui.confirm('Sure?', 'really')
    ctx.ui.notify(ctx.ui.theme.fg('accent', 'picked ' + picked + ' ' + sure))
    await ctx.ui.custom(() => ({}))
    await ctx.ui.custom(() => ({}))
  })`
  await converse({ extensions: [extension(asking)] })

  expect(asked).toEqual(['Sure?'])
  expect(said.join('\n')).toContain('picked b true')
  expect(said.filter((line) => line.includes('its own window'))).toHaveLength(1)
})

test('asks for the answer when the model ends without it', async () => {
  replying({ text: 'All done.' })
  const { say } = await converse()

  expect((await say('go')).data).toEqual({ done: true })
  expect(sent[1]).toContain('Call xsidian_answer')
})

test('fails when the model never answers in the form asked for', async () => {
  script(() => ({ text: 'no form' }))
  const { say } = await converse()

  await expect(say('go')).rejects.toThrow('no answer')
  expect(sent).toHaveLength(3)
})

test('an answer that does not fit is given back to be put right', async () => {
  replying({ calls: [{ name: 'xsidian_answer', input: { done: 'maybe' } }] })
  const { say } = await converse()

  expect((await say('go')).data).toEqual({ done: true })
  expect(sent).toHaveLength(2)
})

test('keeps the last two turns for the answer', async () => {
  script((turn) => ({ calls: turn < 4 ? [{ name: 'add', input: {} }] : [answer] }))
  const { say, calls } = await converse()

  const result = await say('go', 4)

  expect(result.edits).toBe(2)
  expect(calls.map((call) => call.refused ?? false)).toEqual([false, false, true])
})

test('stops a model that goes past its turns', async () => {
  script(() => ({ calls: [{ name: 'add', input: {} }] }))
  const { say } = await converse()

  await expect(say('go', 4)).rejects.toThrow('turns')
  expect(sent.length).toBeLessThanOrEqual(5)
})

test('says why when the model fails, with what was spent', async () => {
  replying({ calls: [{ name: 'add', input: {} }] }, { error: 'the model is gone' })
  const { say } = await converse()

  const error = await say('go').catch((error: unknown) => error)

  expect(error).toBeInstanceOf(AgentError)
  expect((error as AgentError).message).toContain('the model is gone')
  expect((error as AgentError).tokens.total).toBe(270)
})

test('a signal stops it', async () => {
  const controller = new AbortController()
  script(() => (controller.abort(), { calls: [{ name: 'add', input: {} }] }))
  const { say } = await converse()

  await expect(say('go', 10, controller.signal)).rejects.toThrow('Stopped')
})

test('has nothing to summarize at first', async () => {
  replying()
  const { conversation, say } = await converse()

  expect(await conversation.compact()).toBeUndefined()
  await say('go')
  expect(await conversation.compact()).toBeUndefined()
})

test('summarizes the older messages, and still says how large the conversation is', async () => {
  script(() => (sent.at(-1)!.includes('You converse.') ? { calls: [answer] } : { text: 'a summary' }))
  const { conversation, say } = await converse()
  const long = 'word '.repeat(20_000)
  await say(long)
  await say(long)

  expect(await conversation.compact()).toBeDefined()

  expect(conversation.context().used).toBeGreaterThan(0)
})

test('is told of the skills', async () => {
  replying()
  const { say } = await converse({ skills: [{ name: 'tidy', description: 'Tidies.', hidden: false, package: 'demo', documents: [], read: async () => '' }] })

  await say('go')

  expect(sent[0]).toContain('- tidy: Tidies.')
})

test('goes on with another model, which stays after the conversation is forgotten', async () => {
  replying()
  const { conversation, say } = await converse()
  await say('first message')

  await conversation.use({ model: 'scripted/other' })
  await say('second message')

  expect(conversation.model).toBe('scripted/other')
  expect(sent.at(-1)).toContain('"modelUsed":"other"')
  expect(sent.at(-1)).toContain('first message')

  await expect(conversation.use({ model: 'scripted/nothing' })).rejects.toThrow('scripted/nothing')
  conversation.reset()
  await say('third message')
  expect(sent.at(-1)).toContain('"modelUsed":"other"')
})

test('takes a Bedrock model without a provider before it, and says which it does not know', async () => {
  replying()
  const { conversation } = await converse({ model: 'global.amazon.ergo-1.0' })
  expect(conversation.model).toBe('amazon-bedrock/global.amazon.ergo-1.0')

  await expect(converse({ model: 'scripted/nothing' })).rejects.toThrow('scripted/nothing')
})

test('leaves Bedrock to the AWS credential chain, with the region and profile of the configuration', async () => {
  const resolve = async () => undefined
  const found = async () => ({ auth: {}, env: { OTHER: '1' }, source: 'stored' })

  expect(await withAwsChain(resolve, { region: 'us-east-2', profile: 'work' })({} as never)).toMatchObject({ auth: {}, env: { AWS_REGION: 'us-east-2', AWS_PROFILE: 'work' } })
  expect(await withAwsChain(found, {})({} as never)).toEqual({ auth: {}, env: { OTHER: '1' }, source: 'stored' })
})

test('says why an extension did not load when the model is not known', async () => {
  const broken = extension("export default () => { throw new Error('broken on purpose') }")

  await expect(converse({ model: 'gone/model', extensions: [broken] })).rejects.toThrow('broken on purpose')
})

const REGION_SETTINGS = ['AWS_CONFIG_FILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_PROFILE', 'AWS_EC2_METADATA_DISABLED'] as const

test('sends Bedrock requests to the region Strands would', async () => {
  const before = REGION_SETTINGS.map((name) => [name, process.env[name]] as const)
  for (const name of REGION_SETTINGS) delete process.env[name]
  // A machine of EC2 says its own region, which is not what is tried here.
  process.env.AWS_EC2_METADATA_DISABLED = 'true'
  const folder = tempDirectory()
  write(folder, 'none', '')
  write(folder, 'some', '[default]\nregion = eu-west-1\n')

  try {
    process.env.AWS_CONFIG_FILE = join(folder, 'none')
    expect(await bedrockRegion({ model: 'm' })).toBe('us-west-2')
    process.env.AWS_CONFIG_FILE = join(folder, 'some')
    expect(await bedrockRegion({ model: 'm' })).toBe('eu-west-1')
    expect(await bedrockRegion({ model: 'm', region: 'us-east-2' })).toBe('us-east-2')
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})
