import { expect, test } from 'bun:test'
import { smallBrief, work, type WorkDependencies, type WorkInput } from '../src/core/phases/work.ts'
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
  retries = true,
  leftovers = undefined as 'check' | 'continue' | undefined,
  contents = {} as Record<string, string>,
  given = [] as string[],
} = {}) {
  const fake = fakeRunner(...replies)
  const commands: string[] = []
  const attempts: number[] = []
  const offered: string[] = []
  const dependencies: WorkDependencies = {
    project: fakeProject(visible ?? files, contents),
    worker: worker ?? fake.runner,
    workspace: {
      changes: async () => files,
      create: async () => {},
      edit: async () => {},
      diff: async () => (files.length ? 'THE DIFF' : ''),
      checkpoint: async () => {},
    },
    shell: {
      run: async (command) => {
        commands.push(command)
        return results[Math.min(commands.length, results.length) - 1]!
      },
    },
    verify,
    maxTurns: 20,
    retry: async (check) => (offered.push(check.command), retries),
    onAttempt: (_, turns) => attempts.push(turns),
  }
  const input: WorkInput = {
    request: 'add an alias',
    context: 'NOTES',
    answers: [{ question: 'Name?', answer: 'ALIAS' }],
    explorations: [],
    triage: triageData({ summary: 'PLAN' }),
  }

  return { run: () => work(dependencies, smallBrief(input), leftovers, given), requests: fake.requests, commands, attempts, offered }
}

test('the worker writes, and a passing check verifies the change', async () => {
  const { run, requests, commands, attempts } = setup()

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'verified', summary: 'Added it', files: ['src/a.ts'], diff: 'THE DIFF' })
  expect(outcome.checks).toEqual([{ command: 'bun test', status: 'passed' }])
  expect(commands).toEqual(['bun test'])
  expect(requests[0]).toMatchObject({ access: 'write', maxTurns: 20, readBudget: 100_000 })
  expect(requests[0]?.instructions).toContain('in the same turn')
  expect(requests[0]?.instructions).toContain('Never use a command to read or search files')
  expect(requests[0]?.instructions).toContain('make every edit in one call of edit_files')
  expect(requests[0]?.instructions).toContain('git diff --check')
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

test('a worker that did not finish is incomplete, and its changes are still checked', async () => {
  const { run, commands, offered, requests } = setup({ replies: [{ ...done, done: false }], results: [failed] })

  expect(await run()).toMatchObject({
    status: 'incomplete',
    diff: 'THE DIFF',
    checks: [{ command: 'bun test', status: 'failed', output: 'BOOM' }],
  })
  expect(commands).toEqual(['bun test'])
  expect([offered.length, requests.length]).toEqual([0, 1])
})

test('a worker that did not finish and changed nothing runs no check', async () => {
  const { run, commands } = setup({ replies: [{ ...done, done: false }], files: [] })

  expect(await run()).toMatchObject({ status: 'incomplete', checks: [] })
  expect(commands).toEqual([])
})

test('a failed worker run is checked with the configured commands', async () => {
  const worker: AgentRunner = {
    run: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS)
    },
  }
  const { run, commands } = setup({ worker, verify: ['npm test'] })

  expect(await run()).toMatchObject({ status: 'incomplete', checks: [{ command: 'npm test', status: 'passed' }] })
  expect(commands).toEqual(['npm test'])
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

test('a new attempt is asked for first, and a no leaves the failure as it is', async () => {
  const { run, requests, offered } = setup({ results: [failed], retries: false })

  const outcome = await run()

  expect(outcome.status).toBe('failed')
  expect(offered).toEqual(['bun test'])
  expect(requests).toHaveLength(1)
})

test('nothing is asked after the last attempt', async () => {
  const { run, offered } = setup({ results: [failed] })

  await run()

  expect(offered).toHaveLength(2)
})

test('checking the changes in the tree runs the commands without the model', async () => {
  const { run, requests, commands } = setup({ leftovers: 'check', verify: ['npm test'] })

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'verified', files: ['src/a.ts'], summary: 'The changes were already in the tree.' })
  expect([requests.length, commands]).toEqual([0, ['npm test']])
})

test('checking without commands leaves the change unverified', async () => {
  const { run, requests } = setup({ leftovers: 'check' })

  expect((await run()).status).toBe('unverified')
  expect(requests).toHaveLength(0)
})

test('a failed check of the changes in the tree goes to the worker', async () => {
  const { run, requests } = setup({ leftovers: 'check', verify: ['npm test'], results: [failed, passed] })

  expect((await run()).status).toBe('verified')
  expect(requests).toHaveLength(1)
  for (const part of ['add an alias', 'npm test', 'BOOM', 'src/a.ts']) expect(requests[0]?.prompt).toContain(part)
})

test('a worker that continues is told what is already in the tree', async () => {
  const { run, requests } = setup({ leftovers: 'continue', files: ['.env', 'src/a.ts'], visible: ['src/a.ts'] })

  await run()

  expect(requests[0]?.prompt).toContain('not committed')
  expect(requests[0]?.prompt).toContain('src/a.ts')
  expect(requests[0]?.prompt).not.toContain('.env')
})

test('reports the tools each attempt used', async () => {
  const used: unknown[] = []
  const worker: AgentRunner = {
    run: async (request) => ({ data: request.schema.parse(done) as never, tokens: FAKE_TOKENS, turns: 3, tools: { read_file: 2 } }),
  }

  await work(
    {
      project: fakeProject(['src/a.ts']),
      worker,
      workspace: { changes: async () => ['src/a.ts'], create: async () => {}, edit: async () => {}, diff: async () => '', checkpoint: async () => {} },
      shell: { run: async () => passed },
      verify: [],
      maxTurns: 20,
      retry: async () => true,
      onAttempt: (_, __, tools) => used.push(tools),
    },
    'brief',
  )

  expect(used).toEqual([{ read_file: 2 }])
})

test('the files of a task go in the brief, and count against the reading', async () => {
  const { run, requests } = setup({ given: ['src/a.ts', 'new.ts', 'src/'], contents: { 'src/a.ts': 'const a = 1' } })

  await run()

  expect(requests[0]?.prompt).toContain('--- src/a.ts ---\nconst a = 1')
  expect(requests[0]?.prompt).not.toContain('--- new.ts')
  expect(requests[0]?.readBudget).toBe(100_000 - 'const a = 1'.length)
})

test('a file that does not fit is left out whole, and the smaller ones after it still go', async () => {
  const contents = { big: 'x'.repeat(60_001), small: 'kept' }
  const { run, requests } = setup({ given: ['big', 'small'], files: ['big', 'small'], contents })

  await run()

  expect(requests[0]?.prompt).not.toContain('--- big ---')
  expect(requests[0]?.prompt).toContain('--- small ---\nkept')
  expect(requests[0]?.readBudget).toBe(100_000 - 4)
})

test('each attempt gets the files as they are by then', async () => {
  let reads = 0
  const contents = {
    get 'src/a.ts'() {
      return ++reads === 1 ? 'before' : 'after'
    },
  }
  const { run, requests } = setup({ given: ['src/a.ts'], contents, results: [failed, passed] })

  await run()

  expect(requests[0]?.prompt).toContain('--- src/a.ts ---\nbefore')

  expect(requests[1]?.prompt).toContain('--- src/a.ts ---\nafter')
})

test('a failed attempt is reported with its turns and tools', async () => {
  const worker: AgentRunner = {
    run: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS, 20, { read_file: 9 })
    },
  }
  const { run, attempts } = setup({ worker })

  await run()

  expect(attempts).toEqual([20])
})

test('the worker has a turn to start writing by, and knows which files it was given', async () => {
  const { run, requests } = setup({ given: ['src/a.ts', 'new.ts'], contents: { 'src/a.ts': 'const a = 1' } })

  await run()

  expect(requests[0]).toMatchObject({ writeBy: 6, given: ['src/a.ts'] })
  expect(requests[0]?.instructions).toContain('after 6 turns without an edit')
})

test('tells apart the files that appeared while the checks ran', async () => {
  const files = ['src/a.ts']
  const fake = fakeRunner(done)
  const outcome = await work(
    {
      project: fakeProject(),
      worker: fake.runner,
      workspace: { changes: async () => [...files], create: async () => {}, edit: async () => {}, diff: async () => '', checkpoint: async () => {} },
      shell: {
        run: async () => {
          files.push('coverage/all.json')
          return passed
        },
      },
      verify: [],
      maxTurns: 20,
      retry: async () => true,
      onAttempt: () => {},
    },
    'brief',
  )

  expect(outcome.files).toEqual(['src/a.ts', 'coverage/all.json'])
  expect(outcome.checkFiles).toEqual(['coverage/all.json'])
})

test('a decision nobody was asked about goes to the worker, to take the recommended option', () => {
  const triage = triageData({ openQuestions: [{ question: 'Which format?', options: ['CSV', 'JSON'], recommended: 2 }] })
  const brief = smallBrief({ request: 'r', context: '', answers: [], explorations: [], triage })

  for (const part of ['Which format?', 'CSV', 'recommended: JSON', 'nobody was asked']) expect(brief).toContain(part)
})
