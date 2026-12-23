import { tool } from '@strands-agents/sdk'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { createStrandsRunner, runAgent } from '../src/adapters/strands/agent.ts'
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
  expect((error as AgentError).tokens).toEqual({ input: 300, output: 30, total: 330, cached: 0 })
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
