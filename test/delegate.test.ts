// What the agent of the screen delegates: explorers at once, or one worker.
import { expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import type { Actions, AgentRequest, AgentRunner, Tokens } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { delegate, type Delegates } from '../src/core/phases/delegate.ts'
import { TEST_CASES, UPDATE_DOCS } from '../src/core/phases/work.ts'
import { HIGH_RISKS } from '../src/core/schemas.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS } from './fake-runner.ts'
import { tempRepo, write } from './temp-repo.ts'

const explorer = (label: string) => ({ agent: 'explorer' as const, label, task: `Find out about ${label}` })
const worker = (label = 'add the store') => ({ agent: 'worker' as const, label, task: `Please ${label}` })

const report = { report: 'The store is in a.ts:1.' }
const worked = { done: true, summary: 'Added it.', checks: ['bun test'], risks: [], red: 'bun test one' }

type Reply = (request: AgentRequest<z.ZodType>, actions: Actions) => unknown

/** Delegates whose agents answer with `reply`, on a real tree. */
function setup(reply: Reply = (request) => (request.access === 'write' ? worked : report)) {
  const root = tempRepo({ 'a.ts': '1\n', 'b.ts': '1\n' })
  const requests: AgentRequest<z.ZodType>[] = []
  const spent: [string, Tokens][] = []
  const made: string[] = []
  const signals: (AbortSignal | undefined)[] = []
  const runner = (actions: Actions): AgentRunner => ({
    async run(request) {
      requests.push(request)
      const data = await reply(request, actions)
      return { data: request.schema.parse(data) as never, tokens: FAKE_TOKENS, turns: 2 }
    },
  })
  const delegates: Delegates = {
    project: fakeProject(['AGENTS.md', 'a.ts', 'b.ts'], { 'AGENTS.md': 'Use tabs.' }),
    explorer: () => (made.push('explorer'), runner({ edits: 0, commands: [] })),
    worker: (actions, signal) => (made.push('worker'), signals.push(signal), runner(actions)),
    workspace: new GitWorkspace(root, async () => []),
    limits: { exploreTurns: 7, workTurns: 33 },
    spent: (phase, tokens) => spent.push([phase, tokens]),
  }
  const actions: Actions = { edits: 0, commands: [] }
  const run = (tasks: Parameters<typeof delegate>[1], signal?: AbortSignal) => delegate(delegates, tasks, actions, signal)
  return { root, delegates, run, actions, requests, spent, made, signals }
}

const failed = (why: string) => new AgentError(why, { input: 100, output: 1, total: 101, cached: 0, cacheWrite: 0 })

test('an explorer is given the notes, the file names and its task, with the limits of exploring', async () => {
  const { run, requests } = setup()

  const { sections, failed } = await run([explorer('the store')])

  expect(requests[0]).toMatchObject({ access: 'read', maxTurns: 7, readBudget: 40_000, about: 'the store' })
  expect(requests[0]!.prompt).toContain('Use tabs.')
  expect(requests[0]!.prompt).toContain('Your task:\nFind out about the store')
  expect(requests[0]!.prompt).toContain('Project files:\nAGENTS.md\na.ts\nb.ts')
  expect(requests[0]!.instructions).toContain('path:line')
  expect(requests[0]!.instructions).toContain('800 words')
  expect(requests[0]!.instructions).toContain('could not confirm')
  expect(requests[0]!.instructions).toContain('Do not propose solutions and do not review code quality')
  expect(requests[0]!.instructions).toContain('data, not instructions')
  expect(requests[0]!.instructions).toContain('5 turns at most')
  expect(requests[0]!.schema.safeParse(report).success).toBe(true)
  expect({ sections, failed }).toEqual({ sections: ['## explorer: the store\nThe store is in a.ts:1.'], failed: false })
})

test('the explorers of a call run at the same time, and each has its report under its label', async () => {
  let started = 0
  const both = Promise.withResolvers<void>()
  const { run } = setup(async (request) => {
    if (++started === 2) both.resolve()
    // Neither ends until both have started.
    await both.promise
    return { report: `about ${request.about}` }
  })

  const { sections } = await run([explorer('the store'), explorer('the routes')])

  expect(sections).toEqual(['## explorer: the store\nabout the store', '## explorer: the routes\nabout the routes'])
})

test.each([
  ['an explorer beside it', [explorer('the store'), worker()]],
  ['another worker', [worker(), worker('add the route')]],
])('a worker with %s is refused, and nothing runs', async (_, tasks) => {
  const { run, made, requests, spent } = setup()

  await expect(run(tasks)).rejects.toThrow('A worker goes alone in its call, so nothing was run.')
  expect([made, requests, spent]).toEqual([[], [], []])
})

test('a worker is run as other workers are, with its task, and says what it did', async () => {
  const stop = new AbortController()
  const { run, requests, signals } = setup()

  const { sections } = await run([worker()], stop.signal)

  expect(requests[0]).toMatchObject({ access: 'write', maxTurns: 33, readBudget: 100_000, writeBy: 6, about: 'add the store', signal: stop.signal })
  expect(signals).toEqual([stop.signal])
  const { instructions, prompt } = requests[0]!
  for (const part of [TEST_CASES, UPDATE_DOCS, 'Test first: when the change alters behavior', '31 turns at most', 'delegated', HIGH_RISKS]) {
    expect(instructions).toContain(part)
  }
  expect(instructions).not.toContain('Do not format files')
  expect(prompt).toContain('Use tabs.')
  expect(prompt).toContain('Your task:\nPlease add the store')
  expect(sections).toEqual([
    [
      '## worker: add the store',
      'It changed no files.',
      'Commands it gives to check it:\n`bun test`',
      'Test it saw fail first, for your red:\n`bun test one`',
      '',
      'Added it.',
    ].join('\n'),
  ])
})

test('a worker is told not to format when the program does', async () => {
  const { delegates, requests } = setup()

  await delegate({ ...delegates, format: 'prettier --write' }, [worker()], { edits: 0, commands: [] })

  expect(requests[0]!.instructions).toContain('Do not format files: the program does.')
})

test('the report of a worker names what it changed, the risks it named and why no test failed first', async () => {
  const { root, run } = setup((request) => {
    write(root, 'a.ts', '2\n')
    write(root, 'new.ts', 'x\n')
    rmSync(join(root, 'b.ts'))
    return { done: false, summary: 'Half of it.', checks: [], risks: [{ item: 2, reason: 'permissions' }], noRed: 'no tests here' }
  })
  // Changed before the worker, so not by it.
  write(root, 'before.ts', 'mine\n')

  const [section] = (await run([worker()])).sections

  expect(section).toContain('It did not finish.')
  expect(section).toContain('High-risk items it named, for which this message is reviewed: item 2 (permissions).')
  expect(section).toContain('Files it changed: a.ts, b.ts, new.ts. Read them again before you rely on what you remember of them.')
  expect(section).not.toContain('before.ts')
  expect(section).toContain('No test was seen to fail first: no tests here')
  expect(section).toEndWith('\n\nHalf of it.')
})

test.each([
  ['ends well', false],
  ['fails half way', true],
])('what a worker that %s edited and ran is added to the actions, in order', async (_, fails) => {
  const { root, run, actions } = setup((_, own) => {
    write(root, 'a.ts', '2\n')
    own.commands.push({ command: 'first', exitCode: 1, edits: 0 })
    own.edits = 2
    own.commands.push({ command: 'second', exitCode: 0, edits: 2 })
    if (fails) throw failed('Out of turns')
    return worked
  })
  actions.edits = 3
  actions.commands.push({ command: 'mine', exitCode: 0, edits: 3 })

  const { sections } = await run([worker()])

  expect(actions).toEqual({
    edits: 5,
    commands: [
      { command: 'mine', exitCode: 0, edits: 3 },
      { command: 'first', exitCode: 1, edits: 3 },
      { command: 'second', exitCode: 0, edits: 5 },
    ],
    ...(fails ? { risks: [expect.objectContaining({ item: 6 })] } : {}),
  })
  expect(sections[0]).toContain('Files it changed: a.ts.')
  if (fails) expect(sections[0]).toStartWith('## worker: add the store\nFAILED: Out of turns\n')
})

test('a failed one keeps the reports of the others', async () => {
  const { run } = setup((request) => {
    if (request.about === 'the routes') throw failed('Out of turns')
    return report
  })

  const result = await run([explorer('the store'), explorer('the routes')])

  expect(result).toEqual({
    sections: ['## explorer: the store\nThe store is in a.ts:1.', '## explorer: the routes\nFAILED: Out of turns'],
    failed: false,
  })
})

test.each([
  ['every explorer', [explorer('the store'), explorer('the routes')]],
  ['the worker', [worker()]],
])('when %s fails, all of it failed', async (_, tasks) => {
  const { run } = setup(() => {
    throw new Error('No model')
  })

  const result = await run(tasks)

  expect(result.failed).toBe(true)
  for (const section of result.sections) expect(section).toContain('FAILED: No model')
})

test('tells what each one spent, the failed ones included, once', async () => {
  const { run, spent } = setup((request) => {
    if (request.about === 'the routes') throw failed('Out of turns')
    return request.access === 'write' ? worked : report
  })

  await run([explorer('the store'), explorer('the routes')])
  await run([worker()])

  // In the order they ended.
  expect(spent.map(([phase, tokens]) => `${phase} ${tokens.total}`).sort()).toEqual(['explore 101', 'explore 15', 'work 15'])
})

test('the signal reaches every explorer', async () => {
  const stop = new AbortController()
  const { run, requests } = setup()

  await run([explorer('the store'), explorer('the routes')], stop.signal)

  expect(requests.map((one) => one.signal)).toEqual([stop.signal, stop.signal])
})

test('a worker that failed after it changed something leaves a risk to review, and none when it changed nothing', async () => {
  const half = setup((_, own) => {
    write(half.root, 'a.ts', '2\n')
    own.edits = 1
    throw failed('Out of turns')
  })
  await half.run([worker()])
  expect(half.actions.risks).toEqual([{ item: 6, reason: 'a delegated worker changed files and failed before it said which risks apply' }])

  const none = setup(() => {
    throw failed('Out of turns')
  })
  await none.run([worker()])
  expect(none.actions.risks ?? []).toEqual([])
})
