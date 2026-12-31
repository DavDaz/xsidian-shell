// What is told of a run as it goes on.
import { tool } from '@strands-agents/sdk'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { createStrandsConversation, createStrandsRunner } from '../src/adapters/strands/agent.ts'
import type { AgentRequest, RunWatch } from '../src/core/agent-runner.ts'
import { fakeProject } from './fake-project.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'

const report: Call = { name: 'strands_structured_output', input: { done: true } }
const schema = z.object({ done: z.boolean() })
const request = { instructions: 'i', prompt: 'p', schema, maxTurns: 10 }

/** Keeps what it is told, in order. */
function recorder() {
  const told: unknown[] = []
  const watch: RunWatch = {
    text: (text) => told.push(['text', text]),
    thought: (text) => told.push(['thought', text]),
    call: (call) => told.push(['call', call]),
    result: (result) => told.push(['result', result]),
    end: (end) => told.push(['end', end]),
  }
  return { told, watch, kinds: () => told.map((one) => (one as [string])[0]) }
}

const echo = (fails = false) =>
  tool({
    name: 'add',
    description: 'Adds.',
    inputSchema: z.object({}),
    callback: () => {
      if (fails) throw new Error('Text not found')
      return 'three'
    },
  })
const add: Call = { name: 'add', input: {} }

/** Plays these turns, then answers. */
const playing = (...turns: Call[]) => new ScriptedModel((model) => turns[model.turns - 1] ?? report)

function converse(model: ScriptedModel, tools = [echo()]) {
  const seen = recorder()
  const about: unknown[] = []
  const conversation = createStrandsConversation({ model: 'unused' }, () => tools, model, (asked: AgentRequest<z.ZodType>) => {
    about.push(asked.about)
    return seen.watch
  })
  return { ...seen, about, run: (more: Partial<AgentRequest<typeof schema>> = {}) => conversation.run({ ...request, ...more }) }
}

test('tells the words, then the call, then what it gave, then how it ended', async () => {
  const { told, run } = converse(playing({ ...add, say: 'Looking.' }))

  await run({ about: 'T1' })

  expect(told).toEqual([
    ['text', 'Looking.'],
    ['call', { id: 'call-1-0', name: 'add', input: {} }],
    ['result', { id: 'call-1-0', ok: true, output: 'three' }],
    ['end', expect.objectContaining({ turns: 2, tokens: expect.objectContaining({ total: 220 }) })],
  ])
})

test('tells what the model thinks as it does, also before the answer, and nothing of an empty thought', async () => {
  const { told, run } = converse(playing({ ...add, think: 'I must add.', say: 'Looking.' }, { ...add, think: ' ' }, { ...report, think: 'It is three.' }))

  await run()

  const said = (told as [string, unknown][]).filter(([kind]) => kind !== 'end').map(([kind, what]) => (typeof what === 'string' ? `${kind}: ${what}` : kind))
  expect(said).toEqual(['thought: I must add.', 'text: Looking.', 'call', 'result', 'call', 'result', 'thought: It is three.'])
})

test('tells of a thought that is hidden, once a turn, and each time the model is waited for', async () => {
  const told: string[] = []
  const watch: RunWatch = {
    text: () => {},
    thought: () => told.push('thought'),
    hidden: () => told.push('hidden'),
    waiting: () => told.push('waiting'),
    call: () => told.push('call'),
    result: () => told.push('result'),
    end: () => told.push('end'),
  }
  const model = playing({ ...add, hides: true }, add, { ...report, think: ' ' })

  await createStrandsConversation({ model: 'unused' }, () => [echo()], model, () => watch).run(request)

  expect(told).toEqual(['waiting', 'hidden', 'call', 'result', 'waiting', 'call', 'result', 'waiting', 'end'])
})

test('says what the run is about to whoever makes its watch', async () => {
  const { about, run } = converse(playing())

  await run({ about: 'T1' })

  expect(about).toEqual(['T1'])
})

test('a tool that fails says so', async () => {
  const { told, run } = converse(playing(add), [echo(true)])

  await run()

  expect(told).toContainEqual(['result', { id: 'call-1-0', ok: false, output: expect.stringContaining('Text not found') }])
})

test('a refused call is told as one, with why', async () => {
  const { told, run } = converse(playing(add, add))

  await run({ maxTurns: 3 })

  expect(told).toContainEqual(['call', { id: 'call-2-0', name: 'add', input: {}, refused: true }])
  expect(told).toContainEqual(['result', { id: 'call-2-0', ok: false, output: expect.stringContaining('No turns left') }])
})

test('an answer given as words is not told, as it is shown once it is the answer', async () => {
  const { kinds, run } = converse(playing({ name: '', input: {}, text: 'Here is my answer.' }))

  await run()

  expect(kinds()).toEqual(['end'])
})

test('words before the answer alone are not told either', async () => {
  const { kinds, run } = converse(new ScriptedModel(() => ({ ...report, say: 'Done.' })))

  await run()

  expect(kinds()).toEqual(['end'])
})

test('a run that fails ends with why, and a stopped one says it was', async () => {
  const failing = converse(new ScriptedModel(() => add))
  await expect(failing.run({ maxTurns: 2 })).rejects.toThrow()
  expect(failing.told.at(-1)).toEqual(['end', expect.objectContaining({ error: expect.stringContaining('limitTurns') })])

  const stopper = new AbortController()
  stopper.abort()
  const stopped = converse(playing())
  await expect(stopped.run({ signal: stopper.signal })).rejects.toThrow('Stopped.')
  expect(stopped.told).toEqual([['end', expect.objectContaining({ error: 'Stopped.', stopped: true })]])
})

test('each run of a runner has a watch of its own', async () => {
  const all: ReturnType<typeof recorder>[] = []
  const project = fakeProject(['a.ts'], { 'a.ts': 'content' })
  const read = { name: 'read_file', input: { path: 'a.ts' } }
  const model = new ScriptedModel((self) => (self.turns % 2 ? read : report))
  const runner = createStrandsRunner({ model: 'unused' }, project, model, undefined, () => {
    all.push(recorder())
    return all.at(-1)!.watch
  })

  await runner.run({ ...request, access: 'read' })
  await runner.run({ ...request, access: 'read' })

  expect(all.map((one) => one.kinds())).toEqual([
    ['call', 'result', 'end'],
    ['call', 'result', 'end'],
  ])
})

test.each([
  ['passed', { approved: true, exitCode: 0, output: 'ok' }, true],
  ['failed', { approved: true, exitCode: 1, output: 'BOOM' }, false],
  ['was blocked', { approved: false, blocked: 'it deletes' }, false],
  ['the person refused', { approved: false }, false],
] as const)('a command of the worker that %s is told as it went', async (_, ran, ok) => {
  const seen = recorder()
  const writer = { shell: { run: async () => ran } }
  const model = playing({ name: 'run_command', input: { command: 'bun test' } })
  const runner = createStrandsRunner({ model: 'unused' }, fakeProject([]), model, writer, () => seen.watch)

  await runner.run({ ...request, access: 'probe' })

  expect(seen.told).toContainEqual(['result', expect.objectContaining({ ok })])
})
