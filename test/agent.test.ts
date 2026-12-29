import { tool } from '@strands-agents/sdk'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { createStrandsRunner, logWarningsTo, runAgent } from '../src/adapters/strands/agent.ts'
import type { RunWatch } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { fakeProject } from './fake-project.ts'
import { ScriptedModel } from './scripted-model.ts'

const add = { name: 'add', input: { a: 1, b: 2 } }
const addTool = (onUse: () => void) =>
  tool({
    name: 'add',
    description: 'Adds two numbers.',
    inputSchema: z.object({ a: z.number(), b: z.number() }),
    callback: ({ a, b }) => {
      onUse()
      return String(a + b)
    },
  })
const report = { name: 'strands_structured_output', input: { done: true } }
/** Keeps the calls it is told. */
const watching = (calls: unknown[]): RunWatch => ({ text: () => {}, call: (call) => calls.push(call), result: () => {}, end: () => {} })

function run(model: ScriptedModel, maxTurns: number, onUse = () => {}) {
  return runAgent(
    { model: 'unused', instructions: 'i', prompt: 'p', schema: z.object({ done: z.boolean() }), tools: [addTool(onUse)], maxTurns },
    model,
  )
}

/** Keeps using the tool until it is refused, like a reviewer that wants to read everything. */
const greedy = () => new ScriptedModel((model) => (model.results.at(-1)?.includes('report now') ? report : add))

test('refuses tools in the last turns, so there is still an answer', async () => {
  let uses = 0
  const model = greedy()

  const { data } = await run(model, 5, () => uses++)

  expect(data).toEqual({ done: true })
  expect(uses).toBe(3)
  expect(model.turns).toBe(5)
})

test('always leaves one turn to use the tools', async () => {
  let uses = 0
  const model = new ScriptedModel((self) => (self.results.length > 0 ? report : add))

  await run(model, 2, () => uses++)

  expect(uses).toBe(1)
})

test('a run that never reports fails and says what it spent', async () => {
  const error = await run(new ScriptedModel(() => add), 3).catch((thrown: unknown) => thrown)

  expect(error).toBeInstanceOf(AgentError)
  expect((error as AgentError).message).toContain('limitTurns')
  expect((error as AgentError).tokens).toEqual({ input: 300, output: 30, total: 330, cached: 0, cacheWrite: 0 })
})

test('the runner gives its tools the reading budget of the request', async () => {
  const project = fakeProject(['a.ts'], { 'a.ts': 'content' })
  const read = { name: 'read_file', input: { path: 'a.ts' } }
  const model = new ScriptedModel((self) => (self.results.length > 0 ? report : read))

  await createStrandsRunner({ model: 'unused' }, project, model).run({
    access: 'read',
    readBudget: 0,
    instructions: 'i',
    prompt: 'p',
    schema: z.object({ done: z.boolean() }),
    maxTurns: 5,
  })

  expect(model.results[0]).toContain('report now')
})

test('says how many turns a run took', async () => {
  expect((await run(greedy(), 5)).turns).toBe(5)
})

test('a writing agent runs the tools of a turn one at a time', async () => {
  let running = 0
  let most = 0
  const slow = tool({
    name: 'add',
    description: 'Adds two numbers.',
    inputSchema: z.object({ a: z.number(), b: z.number() }),
    callback: async () => {
      most = Math.max(most, ++running)
      await Bun.sleep(20)
      running--
      return 'ok'
    },
  })
  const model = new ScriptedModel((self) => (self.results.length > 0 ? report : add), 2)

  await runAgent(
    { model: 'unused', instructions: 'i', prompt: 'p', schema: z.object({ done: z.boolean() }), tools: [slow], access: 'write', maxTurns: 5 },
    model,
  )

  expect(most).toBe(1)
})

test('counts the calls of each tool, not the structured answer', async () => {
  expect((await run(greedy(), 5)).tools).toEqual({ add: 3 })
})

test('tells each tool call as it happens, not the structured answer', async () => {
  const calls: unknown[] = []
  const project = fakeProject(['a.ts'], { 'a.ts': 'content' })
  const read = { name: 'read_file', input: { path: 'a.ts' } }
  const model = new ScriptedModel((self) => (self.results.length > 0 ? report : read))

  await createStrandsRunner({ model: 'unused' }, project, model, undefined, () => watching(calls)).run({
    access: 'read',
    instructions: 'i',
    prompt: 'p',
    schema: z.object({ done: z.boolean() }),
    maxTurns: 5,
  })

  expect(calls).toEqual([{ id: 'call-1-0', ...read }])
})

test('a failed run also says its turns and tool calls', async () => {
  const error = await run(new ScriptedModel(() => add), 3).catch((thrown: unknown) => thrown)

  expect(error).toMatchObject({ turns: 3, tools: { add: 1 } })
})

/** A writing agent whose tools only count how often they ran. */
function gated(model: ScriptedModel, writeBy: number, calls: unknown[] = [], unread?: string[]) {
  const ran: string[] = []
  const tools = ['read_file', 'edit_files'].map((name) =>
    tool({
      name,
      description: name,
      inputSchema: z.object({}),
      callback: () => {
        ran.push(name)
        if (name === 'edit_files') throw new Error('Text not found')
        return 'ok'
      },
    }),
  )
  const request = { model: 'unused', instructions: 'i', prompt: 'p', schema: z.object({ done: z.boolean() }), tools, maxTurns: 10, writeBy, unread }
  return { ran, run: () => runAgent({ ...request, access: 'write', watch: watching(calls) }, model) }
}

const readIt = { name: 'read_file', input: {} }
const editIt = { name: 'edit_files', input: {} }

test('refuses to read more once the time to write has passed without an edit', async () => {
  const calls: unknown[] = []
  const model = new ScriptedModel((self) => (self.results.at(-1)?.includes('Stop reading') ? report : readIt))
  const { ran, run } = gated(model, 2, calls)

  await run()

  expect(ran).toEqual(['read_file', 'read_file'])
  expect(model.results.at(-1)).toContain('make the change now')
  expect(calls.at(-1)).toMatchObject({ ...readIt, refused: true })
})

test('an attempt to edit opens reading again, even if it fails', async () => {
  const turns = [readIt, editIt, readIt]
  const model = new ScriptedModel((self) => turns[self.turns - 1] ?? report)
  const { ran, run } = gated(model, 1)

  await run()

  expect(ran).toEqual(['read_file', 'edit_files', 'read_file'])
})

const readPath = (path: string) => ({ name: 'read_file', input: { path } })

test('a file that was not given can still be read once the time to write has passed', async () => {
  const calls: unknown[] = []
  const turns = [readIt, readPath('./big.ts'), readPath('other.ts')]
  const model = new ScriptedModel((self) => turns[self.turns - 1] ?? report)
  const { ran, run } = gated(model, 1, calls, ['big.ts'])

  await run()

  expect(ran).toEqual(['read_file', 'read_file'])
  expect(calls.at(-1)).toMatchObject({ ...readPath('other.ts'), refused: true })
})

test('at twice the time to write nothing is left to read', async () => {
  const turns = [readPath('big.ts'), readPath('big.ts'), readPath('big.ts')]
  const model = new ScriptedModel((self) => turns[self.turns - 1] ?? report)
  const { ran, run } = gated(model, 1, [], ['big.ts'])

  await run()

  expect(ran).toEqual(['read_file', 'read_file'])
  expect(model.results.at(-1)).toContain('make the change now')
})

const cutAdd = { ...add, cut: true }

test('goes on after a cut answer, without running its tool calls', async () => {
  let uses = 0
  const model = new ScriptedModel((self) => (self.turns === 1 ? cutAdd : report))

  const { data, tokens, turns } = await run(model, 5, () => uses++)

  expect(data).toEqual({ done: true })
  expect(uses).toBe(0)
  expect(turns).toBe(2)
  expect(tokens.total).toBe(220)
})

// Written to the console, they would break the screen.
test('the warnings of Strands go where they are told', async () => {
  const warned: string[] = []
  logWarningsTo((text) => warned.push(text))
  try {
    await run(new ScriptedModel((self) => (self.turns === 1 ? cutAdd : report)), 5)
  } finally {
    logWarningsTo(console.warn)
  }

  expect(warned).toEqual([expect.stringContaining('maxTokens truncation')])
})

test('a second cut answer fails and says what it spent', async () => {
  const model = new ScriptedModel(() => cutAdd)

  const error = await run(model, 5).catch((thrown: unknown) => thrown)

  expect(error).toMatchObject({ message: expect.stringContaining('MaxTokensError'), turns: 2, tokens: { total: 220 } })
  expect(model.turns).toBe(2)
})

test('going on after a cut answer does not add turns', async () => {
  const model = new ScriptedModel((self) => (self.turns === 1 ? cutAdd : add))

  const error = await run(model, 3).catch((thrown: unknown) => thrown)

  expect(error).toBeInstanceOf(AgentError)
  expect(model.turns).toBe(3)
})

test('a cut answer on the last turn is not retried', async () => {
  const model = new ScriptedModel(() => cutAdd)

  await run(model, 1).catch(() => {})

  expect(model.turns).toBe(1)
})

test('says how long the run took', async () => {
  const { ms } = await run(greedy(), 5)

  expect(ms).toBeGreaterThanOrEqual(0)
})

const ANSWER = 'strands_structured_output'
/** Keeps using the tool until the code forces the answer, whatever a refusal says. */
const stubborn = () => new ScriptedModel((self) => (self.forced.at(-1) === ANSWER ? report : add))

test('forces the answer in the last two turns only', async () => {
  const model = new ScriptedModel(() => add)

  await run(model, 5).catch(() => {})

  expect(model.forced).toEqual([undefined, undefined, undefined, ANSWER, ANSWER])
})

test('never forces the first turn', async () => {
  const model = stubborn()

  await run(model, 2)

  expect(model.forced).toEqual([undefined, ANSWER])
})

test('a model that only asks for tools still ends with an answer', async () => {
  const { data, turns } = await run(stubborn(), 5)

  expect(data).toEqual({ done: true })
  expect(turns).toBe(4)
})

test('forces the answer after a cut answer too', async () => {
  const model = new ScriptedModel((self) => (self.turns === 1 ? cutAdd : self.forced.at(-1) === ANSWER ? report : add))

  await run(model, 4)

  expect(model.forced).toEqual([undefined, undefined, ANSWER])
})

const failed = async (model: ScriptedModel) => ((await run(model, 3).catch((thrown: unknown) => thrown)) as AgentError).message

test('a run without an answer says which tools the last turn asked for', async () => {
  expect(await failed(new ScriptedModel(() => add))).toContain('limitTurns). Its last turn asked for: add')
})

test('a run without an answer says why the last one was not accepted', async () => {
  const wrong = { name: ANSWER, input: { done: 'yes' } }

  expect(await failed(new ScriptedModel(() => wrong))).toMatch(/Its last answer was not accepted: .*done/)
})

test('a run without an answer shows the text the model wrote instead, on one short line', async () => {
  const message = await failed(new ScriptedModel(() => ({ ...add, text: `I cannot\nsize it. ${'x'.repeat(1000)}` })))

  expect(message).toContain('Its last turn was text: I cannot size it.')
  expect(message).not.toContain('\n')
  expect(message.length).toBeLessThan(450)
})

test('a writing run tells its edits and the commands it ran between them', async () => {
  const calls = [
    { name: 'create_file', input: { path: 'a.test.ts', content: 'x' } },
    { name: 'run_command', input: { command: 'test a' } },
    { name: 'run_command', input: { command: 'refused' } },
    { name: 'edit_files', input: { edits: [{ path: 'a.ts', old_text: 'a', new_text: 'b' }] } },
  ]
  const model = new ScriptedModel((self) => calls[self.results.length] ?? report)
  const writer = {
    workspace: { changes: async () => [], create: async () => {}, edit: async () => {}, replace: async () => {}, write: async () => {}, diff: async () => '', checkpoint: async () => {} },
    shell: {
      run: async (command: string) =>
        command === 'refused' ? ({ approved: false } as const) : ({ approved: true, exitCode: 1, output: 'BOOM' } as const),
    },
  }

  const response = await createStrandsRunner({ model: 'unused' }, fakeProject(['a.ts']), model, writer).run({
    access: 'write',
    instructions: 'i',
    prompt: 'p',
    schema: z.object({ done: z.boolean() }),
    maxTurns: 10,
  })

  expect(response.edits).toBe(2)
  expect(response.commands).toEqual([{ command: 'test a', exitCode: 1, edits: 1 }])
})
