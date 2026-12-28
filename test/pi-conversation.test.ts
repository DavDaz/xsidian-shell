import { tool } from '@strands-agents/sdk'
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import { z } from 'zod'
import { createPiConversation, type PiConversation, type PiOptions } from '../src/adapters/pi/conversation.ts'
import { withAwsChain } from '../src/adapters/pi/session.ts'
import { createShell } from '../src/adapters/shell.ts'
import { bedrockRegion } from '../src/adapters/strands/agent.ts'
import { createBashTool } from '../src/adapters/strands/coding-tools/bash.ts'
import type { Front } from '../src/adapters/terminal.ts'
import type { Stage } from '../src/adapters/tui/screen.ts'
import type { Actions, ToolCall } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { answer, extension, replying, schema, SCRIPTED, script, sent } from './pi-scripted.ts'
import { tempDirectory, tempRepo, write } from './temp-repo.ts'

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

const COMMANDS = `
export default function (pi) {
  pi.registerCommand('greet', { description: 'Says hello', handler: async (args, ctx) => ctx.ui.notify('hello ' + args) })
  pi.registerCommand('boom', { handler: async () => { throw new Error('broke inside') } })
  pi.registerCommand('ask', { handler: async (args) => pi.sendUserMessage(args) })
  pi.registerCommand('wake', { handler: async (args) => pi.sendMessage({ customType: 'note', content: args, display: true }, { triggerTurn: true }) })
  pi.registerCommand('note', { handler: async (args) => pi.sendMessage({ customType: 'note', content: args, display: true }) })
  pi.registerCommand('start', { handler: async (_, ctx) => {
    const { cancelled } = await ctx.newSession()
    await ctx.reload()
    await ctx.waitForIdle()
    ctx.ui.notify('cancelled ' + cancelled)
  } })
}
`

test('lists the commands of the extensions, and runs them', async () => {
  replying()
  const { conversation } = await converse({ extensions: [extension(COMMANDS)] })

  expect(conversation.commands()).toContainEqual({ name: 'greet', description: 'Says hello' })
  await conversation.runCommand('greet', 'you')
  await conversation.runCommand('boom', '')

  expect(said.join('\n')).toContain('hello you')
  expect(said.join('\n')).toContain('broke inside')
  expect(sent).toEqual([])
})

test('what a command sends to the agent is handed out, not sent to the model', async () => {
  replying()
  const posted: string[] = []
  const { conversation, say } = await converse({ extensions: [extension(COMMANDS)], onSend: (text) => posted.push(text) })

  await conversation.runCommand('ask', 'do this')
  await conversation.runCommand('wake', 'and this')
  await Bun.sleep(20)
  expect(posted).toEqual(['do this', 'and this'])
  expect(sent).toEqual([])

  // One that only adds to the conversation is shown, and read with the next message.
  await conversation.runCommand('note', 'for later')
  await say('go')
  expect(said.join('\n')).toContain('for later')
  expect(sent[0]).toContain('for later')
})

test('what an extension says to correct a turn reaches it, and the rest waits', async () => {
  const correcting = `export default (pi) => pi.on('tool_call', ({ toolName }) => {
    if (toolName !== 'add') return
    pi.sendUserMessage('look again', { deliverAs: 'steer' })
    pi.sendUserMessage('one more thing', { deliverAs: 'followUp' })
  })`
  replying({ calls: [{ name: 'add', input: {} }] })
  const posted: string[] = []
  const { say } = await converse({ extensions: [extension(correcting)], onSend: (text) => posted.push(text) })

  await say('go')

  expect(sent.join()).toContain('look again')
  expect(sent.join()).not.toContain('one more thing')
  expect(posted).toEqual(['one more thing'])
})

test('a command cannot start or change the session, and is told so', async () => {
  replying()
  const { conversation } = await converse({ extensions: [extension(COMMANDS)] })

  await conversation.runCommand('start', '')

  expect(said.join('\n')).toContain('cancelled true')
  expect(said.filter((line) => line.includes('saved sessions'))).toHaveLength(1)
})

test('has the commands after the conversation is forgotten', async () => {
  replying()
  const posted: string[] = []
  const { conversation, say } = await converse({ extensions: [extension(COMMANDS)], onSend: (text) => posted.push(text) })
  await say('go')

  conversation.reset()
  expect(conversation.commands().map((command) => command.name)).toContain('greet')
  await conversation.runCommand('ask', 'again')

  await Bun.sleep(20)
  expect(posted).toEqual(['again'])
})

/** Stands for the screen, and keeps what an extension put on it. */
function fakeStage() {
  const log: unknown[][] = []
  const tui = {} as never
  const stage: NonNullable<PiOptions['stage']> = {
    window: async <T>(build: Parameters<Stage['window']>[0]) => {
      let result: T | undefined
      const component = await build(tui, (value) => (result = value as T))
      log.push(['window', ...component.render(80)])
      return result
    },
    panel: (key, content, below) => void log.push(['panel', key, ...(typeof content === 'function' ? content(tui).render(80) : (content ?? [])), ...(below ? ['below'] : [])]),
    status: (key, text) => void log.push(['status', key, text]),
    draft: () => 'drafted',
    setDraft: (text) => void log.push(['draft', text]),
    pasteDraft: (text) => void log.push(['paste', text]),
    clear: () => void log.push(['clear']),
  }
  return { stage, log }
}

const PAINTING = `export default (pi) => pi.on('session_start', async (_, ctx) => {
  ctx.ui.notify('mode ' + ctx.mode)
  if (ctx.mode !== 'tui') return
  ctx.ui.setStatus('s', ctx.ui.theme.fg('accent', 'ready'))
  ctx.ui.setWidget('w', ['one'], { placement: 'belowEditor' })
  ctx.ui.setWidget('made', (tui, theme) => ({ render: () => [theme.fg('accent', 'made')], invalidate() {} }))
  ctx.ui.setEditorText('hello')
  ctx.ui.pasteToEditor('more')
  ctx.ui.notify('has ' + ctx.ui.getEditorText())
  const picked = await ctx.ui.custom((tui, theme, keys, done) => {
    done('x')
    return { render: () => ['enter ' + keys.matches('\\r', 'tui.select.confirm')], invalidate() {} }
  })
  ctx.ui.notify('picked ' + picked)
})`

test('an extension draws on the screen it is given, with colors', async () => {
  replying()
  const { stage, log } = fakeStage()

  await converse({ extensions: [extension(PAINTING)], stage })

  expect(said.join('\n')).toContain('mode tui')
  expect(said.join('\n')).toContain('has drafted')
  expect(said.join('\n')).toContain('picked x')
  const [status, below, made, draft, paste, window] = log
  expect(status).toEqual(['status', 's', expect.stringMatching(/\x1b\[.*ready/)])
  expect(below).toEqual(['panel', 'w', 'one', 'below'])
  expect(made).toEqual(['panel', 'made', expect.stringMatching(/\x1b\[.*made/)])
  expect([draft, paste, window]).toEqual([['draft', 'hello'], ['paste', 'more'], ['window', 'enter true']])
})

test('without a screen to draw on, an extension is told there is none', async () => {
  replying()

  await converse({ extensions: [extension(PAINTING)] })

  expect(said.join('\n')).toContain('mode rpc')
})

test('what was drawn goes when the conversation is forgotten, and the extensions start again', async () => {
  replying()
  const late = `let kept
  export default (pi) => {
    pi.on('session_start', (_, ctx) => { kept = ctx; ctx.ui.setStatus('s', 'started') })
    pi.on('session_shutdown', () => kept.ui.setStatus('s', 'late'))
  }`
  const { stage, log } = fakeStage()
  const { conversation } = await converse({ extensions: [extension(late)], stage })

  conversation.reset()
  await Bun.sleep(200)

  expect(log).toEqual([['status', 's', 'started'], ['clear'], ['status', 's', 'started']])
  await conversation.close()
  expect(log.at(-1)).toEqual(['clear'])
})

test('every session that starts is told when it ends, also when it is left while starting', async () => {
  replying()
  const counting = `export default (pi) => {
    pi.on('session_start', (_, ctx) => ctx.ui.notify('started'))
    pi.on('session_shutdown', (_, ctx) => ctx.ui.notify('ended'))
  }`
  const { stage } = fakeStage()
  const { conversation } = await converse({ extensions: [extension(counting)], stage })

  conversation.reset()
  await conversation.close()
  await Bun.sleep(200)

  const times = (word: string) => said.filter((line) => line.includes(word)).length
  expect(times('ended')).toBe(times('started'))
})

test('a question of an extension is given up when its time or its signal says so', async () => {
  const waiting: Front = {
    ...front,
    prompts: {
      ...front.prompts,
      select: ({ signal }: { signal: AbortSignal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve('cancelled'))),
      confirm: ({ signal }: { signal: AbortSignal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve('cancelled'))),
      isCancel: (value: unknown) => value === 'cancelled',
    } as unknown as Front['prompts'],
  }
  const asking = `export default (pi) => pi.on('session_start', async (_, ctx) => {
    const picked = await ctx.ui.select('Pick', ['a'], { timeout: 5 })
    const sure = await ctx.ui.confirm('Sure?', 'really', { signal: AbortSignal.timeout(5) })
    ctx.ui.notify('got ' + picked + ' ' + sure)
  })`

  await converse({ extensions: [extension(asking)], ui: waiting })

  expect(said.join('\n')).toContain('got undefined false')
})

test('lists the keys the extensions add, and runs them, after forgetting too', async () => {
  replying()
  const keyed = `export default (pi) => pi.registerShortcut('ctrl+t', { description: 'Does a thing', handler: async (ctx) => ctx.ui.notify('did it') })`
  const { conversation } = await converse({ extensions: [extension(keyed)] })
  const [shortcut] = conversation.shortcuts()
  expect(shortcut).toMatchObject({ key: 'ctrl+t', description: 'Does a thing' })

  conversation.reset()
  await conversation.shortcuts()[0]!.run()

  expect(said.join('\n')).toContain('did it')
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

test('lists the models that the extensions add, and none of its own', async () => {
  replying()
  const { conversation, say } = await converse()
  const added = ['model', 'other'].map((id) => ({ id: `scripted/${id}`, name: id, contextWindow: 100_000, maxTokens: 4000 }))

  expect(await conversation.offered()).toEqual(added)

  await say('go')
  conversation.reset()
  expect(await conversation.offered()).toEqual(added)
})
