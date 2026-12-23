import { expect, test } from 'bun:test'
import { work, type WorkDependencies, type WorkInput } from '../src/core/phases/work.ts'
import { AgentError } from '../src/core/errors.ts'
import type { AgentRunner } from '../src/core/agent-runner.ts'
import type { CommandResult } from '../src/core/project.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

const done = { done: true, summary: 'Added it', checks: ['bun test'] }
const passed: CommandResult = { approved: true, exitCode: 0, output: 'ok' }
const failed: CommandResult = { approved: true, exitCode: 1, output: 'BOOM' }

function setup({
  replies = [done] as unknown[],
  results = [passed],
  verify = [] as string[],
  files = ['src/a.ts'] as string[],
  visible = undefined as string[] | undefined,
  worker = undefined as AgentRunner | undefined,
} = {}) {
  const fake = fakeRunner(...replies)
  const commands: string[] = []
  const attempts: number[] = []
  const dependencies: WorkDependencies = {
    project: fakeProject(visible ?? files),
    worker: worker ?? fake.runner,
    workspace: {
      changes: async () => files,
      create: async () => {},
      edit: async () => {},
      diff: async () => (files.length ? 'THE DIFF' : ''),
    },
    shell: {
      run: async (command) => {
        commands.push(command)
        return results[Math.min(commands.length, results.length) - 1]!
      },
    },
    verify,
    maxTurns: 20,
    onAttempt: (_, turns) => attempts.push(turns),
  }
  const input: WorkInput = {
    request: 'add an alias',
    context: 'NOTES',
    answers: [{ question: 'Name?', answer: 'ALIAS' }],
    explorations: [],
    triage: triageData({ summary: 'PLAN' }),
  }

  return { run: () => work(dependencies, input), requests: fake.requests, commands, attempts }
}

test('the worker writes, and a passing check verifies the change', async () => {
  const { run, requests, commands, attempts } = setup()

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'verified', summary: 'Added it', files: ['src/a.ts'], diff: 'THE DIFF' })
  expect(outcome.checks).toEqual([{ command: 'bun test', status: 'passed' }])
  expect(commands).toEqual(['bun test'])
  expect(requests[0]).toMatchObject({ access: 'write', maxTurns: 20, readBudget: 60_000 })
  for (const part of ['add an alias', 'NOTES', 'ALIAS', 'PLAN']) expect(requests[0]?.prompt).toContain(part)
  expect(attempts).toEqual([3])
  expect(outcome.tokens).toEqual(FAKE_TOKENS)
})

test('the configured commands replace the ones the worker proposes', async () => {
  const { run, commands } = setup({ verify: ['npm test', 'npm run lint'] })

  await run()

  expect(commands).toEqual(['npm test', 'npm run lint'])
})

test('runs at most 3 proposed commands', async () => {
  const { run, commands } = setup({ replies: [{ ...done, checks: ['1', '2', '3', '4'] }] })

  await run()

  expect(commands).toEqual(['1', '2', '3'])
})

test('a failed check goes to a new attempt with its output, not with the diff', async () => {
  const { run, requests } = setup({ results: [failed, passed] })

  const outcome = await run()

  expect(outcome.status).toBe('verified')
  expect(requests).toHaveLength(2)
  for (const part of ['bun test', 'BOOM', 'src/a.ts']) expect(requests[1]?.prompt).toContain(part)
  expect(requests[1]?.prompt).not.toContain('THE DIFF')
  expect(outcome.tokens.total).toBe(FAKE_TOKENS.total * 2)
})

test('after 3 failed attempts it stops and does not claim success', async () => {
  const { run, requests, commands } = setup({ results: [failed] })

  const outcome = await run()

  expect(outcome.status).toBe('failed')
  expect([requests.length, commands.length]).toEqual([3, 3])
  expect(outcome.checks).toEqual([{ command: 'bun test', status: 'failed', output: 'BOOM' }])
  expect(outcome.diff).toBe('THE DIFF')
})

test('a refused command leaves the change unverified, but the others still run', async () => {
  const { run, commands, requests } = setup({ verify: ['one', 'two'], results: [{ approved: false }, passed] })

  const outcome = await run()

  expect(outcome.status).toBe('unverified')
  expect(commands).toEqual(['one', 'two'])
  expect(requests).toHaveLength(1)
})

test('without any command the change is unverified', async () => {
  const { run } = setup({ replies: [{ ...done, checks: [] }] })

  expect((await run()).status).toBe('unverified')
})

test('a worker that changed nothing runs no check', async () => {
  const { run, commands } = setup({ files: [] })

  expect((await run()).status).toBe('unchanged')
  expect(commands).toEqual([])
})

test('a worker that did not finish is incomplete and keeps the diff', async () => {
  const { run, commands } = setup({ replies: [{ ...done, done: false }] })

  expect(await run()).toMatchObject({ status: 'incomplete', diff: 'THE DIFF' })
  expect(commands).toEqual([])
})

test('a failed worker run is incomplete, with the tokens it spent', async () => {
  const worker: AgentRunner = {
    run: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS)
    },
  }

  const outcome = await setup({ worker }).run()

  expect(outcome).toMatchObject({ status: 'incomplete', error: 'limitTurns', diff: 'THE DIFF', tokens: FAKE_TOKENS })
})

test('file names the model may not read are not sent back to it', async () => {
  const { run, requests } = setup({ results: [failed, passed], files: ['.env', 'src/a.ts'], visible: ['src/a.ts'] })

  await run()

  expect(requests[1]?.prompt).toContain('src/a.ts')
  expect(requests[1]?.prompt).not.toContain('.env')
})
