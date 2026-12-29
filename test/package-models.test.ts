// The life of a model of a package: one for each run, closed by whoever opened it.
import type { BaseModelConfig } from '@strands-agents/sdk'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { closeModel, createStrandsConversation, createStrandsRunner, type ModelOptions } from '../src/adapters/strands/agent.ts'
import { AgentError } from '../src/core/errors.ts'
import { fakeProject } from './fake-project.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'

const report: Call = { name: 'strands_structured_output', input: { done: true } }
const schema = z.object({ done: z.boolean() })
const request = { instructions: 'i', prompt: 'the task', schema, maxTurns: 4 }

/** A package model that says when it was closed. */
class Closing extends ScriptedModel {
  closed = 0
  limit: number | undefined
  constructor(
    next: () => Call = () => report,
    private readonly closing: () => void | Promise<void> = () => {},
  ) {
    super(next)
  }
  override updateConfig(config?: BaseModelConfig): void {
    this.limit = config?.contextWindowLimit
  }
  override getConfig(): BaseModelConfig {
    return { modelId: 'closing', ...(this.limit ? { contextWindowLimit: this.limit } : {}) }
  }
  async close(): Promise<void> {
    await this.closing()
    this.closed++
  }
}

/** Options of a package model, with every one it opened. */
function packageModel(make: () => Closing = () => new Closing()) {
  const made: Closing[] = []
  const options: ModelOptions = { model: 'demo/one', contextWindow: 50_000, create: () => (made.push(make()), made.at(-1)!) }
  return { options, made, closed: () => made.map((model) => model.closed) }
}

const broken = () => {
  throw new Error('no answer')
}

test('each run gets a model of its own, closed when the run ends', async () => {
  const { options, made, closed } = packageModel()
  const runner = createStrandsRunner(options, fakeProject([]))
  expect(made).toHaveLength(0)

  expect((await runner.run(request)).data).toEqual({ done: true })
  await runner.run(request)

  expect(closed()).toEqual([1, 1])
  expect(made.map((model) => model.limit)).toEqual([50_000, 50_000])
})

test('a model is closed also when its run fails', async () => {
  const { options, closed } = packageModel(() => new Closing(broken))

  await expect(createStrandsRunner(options, fakeProject([])).run(request)).rejects.toThrow('no answer')

  expect(closed()).toEqual([1])
})

test.each([
  ['throws', broken],
  ['rejects', async () => broken()],
])('a close that %s is not the error of the run', async (_, closing) => {
  const fine = packageModel(() => new Closing(undefined, closing))
  const failing = packageModel(() => new Closing(broken, closing))

  expect((await createStrandsRunner(fine.options, fakeProject([])).run(request)).data).toEqual({ done: true })
  await expect(createStrandsRunner(failing.options, fakeProject([])).run(request)).rejects.toThrow('no answer')
})

test('a close that never ends does not hold what used the model', async () => {
  const model = new Closing(undefined, () => new Promise(() => {}))

  await closeModel(model, 20)

  expect(model.closed).toBe(0)
})

test('the control characters of an error of a package model are escaped', async () => {
  const { options } = packageModel(
    () =>
      new Closing(() => {
        throw new Error('bad \u001b[2J thing')
      }),
  )

  await expect(createStrandsRunner(options, fakeProject([])).run(request)).rejects.toThrow('bad \\u{1b}[2J thing')
})

test.each([
  [
    'cannot be made',
    () => {
      throw new Error('not signed in')
    },
    'not signed in',
  ],
  ['is not a Model of the host', () => ({}) as never, 'not a Model'],
])('a model that %s fails its run, and Bedrock is not used instead', async (_, create, reason) => {
  const running = createStrandsRunner({ model: 'demo/one', create }, fakeProject([])).run(request)

  await expect(running).rejects.toBeInstanceOf(AgentError)
  await expect(createStrandsRunner({ model: 'demo/one', create }, fakeProject([])).run(request)).rejects.toThrow(reason)
})

test('a model that is made and cannot be used is closed', async () => {
  const model = new Closing()
  model.updateConfig = () => {
    throw new Error('no such window')
  }

  await expect(createStrandsRunner({ model: 'demo/one', contextWindow: 10, create: () => model }, fakeProject([])).run(request)).rejects.toThrow('no such window')

  expect(model.closed).toBe(1)
})

const say = (conversation: ReturnType<typeof createStrandsConversation>) => conversation.run(request)

test('the conversation keeps its model, and closes it when it is forgotten, changed or closed', async () => {
  const first = packageModel()
  const second = packageModel()
  const conversation = createStrandsConversation(first.options, () => [])

  await say(conversation)
  await say(conversation)
  expect(first.closed()).toEqual([0])
  expect(conversation.context().window).toBe(50_000)

  conversation.reset()
  await Bun.sleep(0)
  expect(first.closed()).toEqual([1, 0])

  await say(conversation)
  await conversation.use(second.options)
  expect(first.closed()).toEqual([1, 1])
  await say(conversation)
  // What was said stays.
  expect(second.made[0]!.sent[0]!.length).toBeGreaterThan(1)

  await conversation.close()
  expect(second.closed()).toEqual([1])
})

test('closing the conversation waits for the models it is still closing', async () => {
  const slow = packageModel(() => new Closing(undefined, () => Bun.sleep(30)))
  const conversation = createStrandsConversation(slow.options, () => [])

  conversation.reset()
  await conversation.close()

  expect(slow.closed()).toEqual([1, 1])
})

test('a model that cannot be made leaves the conversation as it was', async () => {
  const first = packageModel()
  const conversation = createStrandsConversation(first.options, () => [])
  const failing = {
    model: 'demo/two',
    create: () => {
      throw new Error('not signed in')
    },
  }

  await expect(conversation.use(failing)).rejects.toThrow('not signed in')

  expect(first.closed()).toEqual([0])
  expect((await say(conversation)).data).toEqual({ done: true })
})

test('a model passed by a test is reused and never closed', async () => {
  const model = new Closing()
  const conversation = createStrandsConversation({ model: 'unused' }, () => [], model)
  await createStrandsRunner({ model: 'unused' }, fakeProject([]), model).run(request)

  await say(conversation)
  conversation.reset()
  await say(conversation)
  await conversation.close()

  expect(model.closed).toBe(0)
  expect(model.turns).toBe(3)
})
