import { expect, test } from 'bun:test'
import { featureBrief, smallBrief, taskBrief, work, type Author, type WorkDependencies, type WorkInput } from '../src/core/phases/work.ts'
import { Work } from '../src/core/schemas.ts'
import { AgentError } from '../src/core/errors.ts'
import type { Check } from '../src/core/phases/checks.ts'
import type { AgentRunner, CommandRun } from '../src/core/agent-runner.ts'
import type { CommandResult } from '../src/core/project.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

const approval = { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [] }
const blocker = { file: 'src/a.ts', problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' }
const refusal = { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [blocker] }
const fixed = { requirements: [{ id: 'B1', verdict: 'met', reason: 'checked' }], findings: [] }
const done = { done: true, summary: 'Added it', checks: ['bun test'] }
const unfixed = { requirements: [{ id: 'B1', verdict: 'unmet', reason: 'the check is on the wrong route' }], findings: [] }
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
  review = false,
  reviews = [approval] as unknown[],
  corrects = true,
  before = undefined as Check[] | undefined,
  format = undefined as string | undefined,
  author = undefined as Author | undefined,
  signal = undefined as AbortSignal | undefined,
  agents = {} as Partial<WorkDependencies['verifier']>,
} = {}) {
  const fake = fakeRunner(...replies)
  const commands: string[] = []
  const remembered: (string | undefined)[] = []
  const attempts: number[] = []
  const offered: string[] = []
  const verifier = fakeRunner(...reviews)
  const corrections: string[] = []
  const reviewed: number[] = []
  const named: string[] = []
  const dependencies: WorkDependencies = {
    project: fakeProject(visible ?? files, contents),
    worker: worker ?? fake.runner,
    workspace: {
      changes: async () => files,
      create: async () => {},
      edit: async () => {},
      replace: async () => {},
      write: async () => {},
      diff: async () => (files.length ? 'THE DIFF' : ''),
      checkpoint: async () => {},
    },
    shell: {
      run: async (command, options) => {
        commands.push(command)
        remembered.push(options?.remember)
        return results[Math.min(commands.length, results.length) - 1]!
      },
    },
    verify,
    format,
    maxTurns: 20,
    retry: async (check) => (offered.push(check.command), retries),
    onAttempt: (_, turns) => attempts.push(turns),
    verifier: { runner: verifier.runner, maxTurns: 12, ...agents },
    correct: async (verdict) => (corrections.push(verdict.status), corrects),
    onReview: (_, turns, __, ___, name) => (reviewed.push(turns), named.push(name)),
    signal,
  }
  const input: WorkInput = {
    request: 'add an alias',
    context: 'NOTES',
    answers: [{ question: 'Name?', answer: 'ALIAS' }],
    explorations: [],
    triage: triageData({ summary: 'PLAN' }),
  }

  const asked = { context: 'NOTES', asked: 'Request:\nadd an alias', requirements: [{ id: 'R1', text: 'add an alias' }], risks: 'item 2' }
  const run = () => work(dependencies, smallBrief(input), { leftovers, expected: given, before, author, ...(review ? { review: asked } : {}) })

  return { run, requests: fake.requests, reviews: verifier.requests, commands, remembered, attempts, offered, corrections, reviewed, named }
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
  expect(requests[0]?.instructions).toContain('project notes ask of every change')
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

test('a blocked check leaves the change unverified, and says why', async () => {
  const { run } = setup({ verify: ['one'], results: [{ approved: false, blocked: 'why' }] })

  const outcome = await run()

  expect(outcome.status).toBe('unverified')
  expect(outcome.checks).toEqual([{ command: 'one', status: 'declined', reason: 'why' }])
})

test('a blocked format command is told with its reason', async () => {
  const { run } = setup({ format: 'fmt', results: [{ approved: false, blocked: 'why' }, passed] })

  expect((await run()).format).toEqual({ command: 'fmt', status: 'declined', reason: 'why' })
})

test('the worker is told which commands are asked about or blocked', async () => {
  const { run, requests } = setup()

  await run()

  expect(requests[0]?.instructions).toContain('is blocked')
  expect(requests[0]?.instructions).not.toContain('Every command you run is shown to the person')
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

const halfway = { done: false, summary: 'The old expectations are left', checks: ['bun test'] }

test('a worker that did not finish gets another attempt when a check shows what is left', async () => {
  const { run, requests, offered } = setup({ replies: [halfway, done], results: [failed, passed] })

  expect((await run()).status).toBe('verified')
  expect(offered).toEqual(['bun test'])
  for (const part of ['did not finish', 'The old expectations are left', 'src/a.ts', 'bun test', 'BOOM']) {
    expect(requests[1]?.prompt).toContain(part)
  }
})

test('a run that failed is tried again too when a check fails', async () => {
  const fake = fakeRunner(done)
  let calls = 0
  const worker: AgentRunner = {
    run: async (request) => {
      if (calls++ === 0) throw new AgentError('limitTurns', FAKE_TOKENS)
      return fake.runner.run(request)
    },
  }
  const { run } = setup({ worker, verify: ['npm test'], results: [failed, passed] })

  expect((await run()).status).toBe('verified')
  expect(fake.requests[0]?.prompt).toContain('did not finish')
})

test('an unfinished worker is tried 3 times at most, and stays incomplete', async () => {
  const { run, requests } = setup({ replies: [halfway], results: [failed] })

  expect((await run()).status).toBe('incomplete')
  expect(requests).toHaveLength(3)
})

test('a worker that did not finish is not tried again when no check fails', async () => {
  const { run, requests, offered } = setup({ replies: [halfway] })

  expect((await run()).status).toBe('incomplete')
  expect([offered.length, requests.length]).toEqual([0, 1])
})

test('a worker that did not finish is incomplete, and its changes are still checked', async () => {
  const { run, commands, offered, requests } = setup({ replies: [{ ...done, done: false }], results: [failed], retries: false })

  expect(await run()).toMatchObject({
    status: 'incomplete',
    diff: 'THE DIFF',
    checks: [{ command: 'bun test', status: 'failed', output: 'BOOM' }],
  })
  expect(commands).toEqual(['bun test'])
  expect([offered, requests.length]).toEqual([['bun test'], 1])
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
      verifier: { runner: fakeRunner().runner, maxTurns: 12 },
      correct: async () => false,
      onReview: () => {},
      project: fakeProject(['src/a.ts']),
      worker,
      workspace: { changes: async () => ['src/a.ts'], create: async () => {}, edit: async () => {}, replace: async () => {}, write: async () => {}, diff: async () => '', checkpoint: async () => {} },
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
      verifier: { runner: fakeRunner().runner, maxTurns: 12 },
      correct: async () => false,
      onReview: () => {},
      project: fakeProject(),
      worker: fake.runner,
      workspace: { changes: async () => [...files], create: async () => {}, edit: async () => {}, replace: async () => {}, write: async () => {}, diff: async () => '', checkpoint: async () => {} },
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

test('a change without risk is not reviewed', async () => {
  const { run, reviews } = setup()

  const outcome = await run()

  expect(reviews).toHaveLength(0)
  expect(outcome.review).toBeUndefined()
})

test('a risky change is reviewed after its checks pass, without the summary of the worker', async () => {
  const { run, reviews, reviewed } = setup({ review: true })

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'verified', review: { status: 'approved' } })
  expect(reviews[0]?.prompt).toContain('THE DIFF')
  expect(reviews[0]?.prompt).toContain('passed: bun test')
  expect(reviews[0]?.prompt).not.toContain('Added it')
  expect(reviewed).toEqual([3])
  expect(outcome.tokens.total).toBe(FAKE_TOKENS.total * 2)
})

test('a change the person did not let check is still reviewed', async () => {
  const { run } = setup({ review: true, results: [{ approved: false }] })

  expect(await run()).toMatchObject({ status: 'unverified', review: { status: 'approved' } })
})

test.each([
  ['its checks fail', { results: [failed], retries: false }],
  ['the worker does not finish', { replies: [{ ...done, done: false }] }],
  ['nothing changed', { files: [] }],
])('no review when %s', async (_, options) => {
  const { run, reviews } = setup({ ...options, review: true })

  await run()

  expect(reviews).toHaveLength(0)
})

test('blockers are asked about, corrected once, checked again and reviewed again', async () => {
  const { run, requests, reviews, commands, corrections } = setup({ review: true, reviews: [refusal, fixed] })

  const outcome = await run()

  expect(corrections).toEqual(['rejected'])
  expect(requests).toHaveLength(2)
  expect(requests[1]?.prompt).toContain('No owner check')
  expect(requests[1]?.prompt).toContain('not committed')
  expect(commands).toEqual(['bun test', 'bun test'])
  expect(reviews[1]?.prompt).toContain('B1. No owner check')
  expect(outcome).toMatchObject({ status: 'verified', review: { status: 'approved' } })
})

test('the same problem gets a second correction without asking again', async () => {
  const { run, requests, reviews, corrections } = setup({ review: true, reviews: [refusal, unfixed, fixed] })

  const outcome = await run()

  expect(corrections).toEqual(['rejected'])
  expect([requests.length, reviews.length]).toEqual([3, 3])
  for (const part of ['No owner check', 'the check is on the wrong route', 'did not fix']) expect(requests[2]?.prompt).toContain(part)
  expect(requests[1]?.prompt).not.toContain('did not fix')
  expect(outcome).toMatchObject({ status: 'verified', review: { status: 'approved' } })
})

test('rejected when the same problem remains after the second correction', async () => {
  const { run, requests, reviews } = setup({ review: true, reviews: [refusal, unfixed] })

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'rejected', review: { status: 'rejected' } })
  expect([requests.length, reviews.length]).toEqual([3, 3])
})

test.each([
  ['only a new problem blocks', { ...fixed, findings: [{ ...blocker, problem: 'Now it throws' }] }],
  ['the problem cannot be checked', { requirements: [], findings: [] }],
])('no second correction when %s', async (_, second) => {
  const { run, requests, reviews } = setup({ review: true, reviews: [refusal, second] })

  const outcome = await run()

  expect(outcome.status).toBe('rejected')
  expect([requests.length, reviews.length]).toEqual([2, 2])
})

test('once stopped, there is no second correction', async () => {
  const stop = new AbortController()
  let runs = 0
  const { run, requests } = setup({
    review: true,
    reviews: [refusal, unfixed],
    signal: stop.signal,
    // Stopped while the checks of the first correction run.
    results: [{ approved: true, get exitCode() { if (++runs > 1) stop.abort(); return 0 }, output: '' }],
  })

  expect(await run()).toMatchObject({ status: 'incomplete', error: 'Stopped.' })
  expect(requests).toHaveLength(2)
})

test('rejected without spending more when the person says no', async () => {
  const { run, requests, reviews } = setup({ review: true, reviews: [refusal], corrects: false })

  const outcome = await run()

  expect(outcome.status).toBe('rejected')
  expect([requests.length, reviews.length]).toEqual([1, 1])
})

test('a correction that breaks a check is retried, with the blockers still in front of it', async () => {
  const { run, requests, offered } = setup({ review: true, reviews: [refusal, fixed], results: [passed, failed, passed] })

  const outcome = await run()

  expect(offered).toEqual(['bun test'])
  expect(requests).toHaveLength(3)
  for (const part of ['No owner check', 'BOOM']) expect(requests[2]?.prompt).toContain(part)
  expect(outcome.status).toBe('verified')
})

test('a correction is made even when the check attempts are spent', async () => {
  const { run, requests } = setup({ review: true, reviews: [refusal, fixed], results: [failed, failed, passed, passed] })

  expect((await run()).status).toBe('verified')
  expect(requests).toHaveLength(4)
})

test.each([
  ['the worker does not finish it', { replies: [done, { ...done, done: false }] }, 'incomplete'],
  ['its checks fail and no more is tried', { results: [passed, failed], retries: false }, 'failed'],
])('a correction that goes wrong keeps the blockers: %s', async (_, options, status) => {
  const { run } = setup({ ...options, review: true, reviews: [refusal] })

  expect(await run()).toMatchObject({ status, review: { status: 'rejected' } })
})

test('checking what was left in the tree also reviews it', async () => {
  const { run, requests, reviews } = setup({ leftovers: 'check', verify: ['npm test'], review: true })

  const outcome = await run()

  expect([requests.length, reviews.length]).toEqual([0, 1])
  expect(outcome.review?.status).toBe('approved')
})

const broken: Check[] = [{ command: 'a', status: 'failed', output: 'OLD' }, { command: 'b', status: 'passed' }]

test('a check that already failed is not tried again, and the change stays unverified', async () => {
  const { run, requests, commands, offered } = setup({ verify: ['a', 'b'], before: broken, results: [failed, passed] })

  const outcome = await run()

  expect(outcome.status).toBe('unverified')
  expect(outcome.checks).toEqual([
    { command: 'a', status: 'failed', output: 'BOOM', before: true },
    { command: 'b', status: 'passed' },
  ])
  expect([requests.length, commands, offered]).toEqual([1, ['a', 'b'], []])
})

test('only a new failure goes to another attempt', async () => {
  const broke: CommandResult = { approved: true, exitCode: 1, output: 'NEW' }
  const { run, requests, offered } = setup({ verify: ['a', 'b'], before: broken, results: [failed, broke, failed, passed] })

  expect((await run()).status).toBe('unverified')
  expect(offered).toEqual(['b'])
  expect(requests[1]?.prompt).toContain('Then `b` failed')
  expect(requests[1]?.prompt).toContain('NEW')
  expect(requests[1]?.prompt).not.toContain('BOOM')
})

test('the worker is told the checks, and which failed before its change', async () => {
  const { run, requests } = setup({ verify: ['a', 'b'], before: broken })

  await run()

  expect(requests[0]?.prompt).toContain('after your change:\na\nb')
  expect(requests[0]?.prompt).toContain('already failed before your change:\na\nDo not change anything to make them pass.')
})

test('nothing is said about checks nobody ran before', async () => {
  const { run, requests } = setup({ verify: ['a'] })

  await run()

  expect(requests[0]?.prompt).not.toContain('after your change')
})

test('an unfinished worker has the checks after an old failure run too', async () => {
  const { run, commands } = setup({ verify: ['a', 'b'], before: broken, results: [failed, passed], replies: [{ ...done, done: false }] })

  await run()

  expect(commands).toEqual(['a', 'b'])
})

test('the reviewer knows which failures were there before', async () => {
  const { run, reviews } = setup({ verify: ['a', 'b'], before: broken, results: [failed, passed], review: true })

  expect((await run()).status).toBe('unverified')
  expect(reviews[0]?.prompt).toContain('failed (already failed before the change): a')
})

const named = (output: string): CommandResult => ({ approved: true, exitCode: 1, output })

test.each([
  ['its path', 'FAIL api/test/app.e2e-spec.ts'],
  ['its path under the root', '    at Object.<anonymous> (/repo/api/test/app.e2e-spec.ts:12:5)'],
  ['the end of its path', '\u001b[31mFAIL\u001b[0m ./test/app.e2e-spec.ts:12'],
])('a file the failed check names by %s goes to the next attempt', async (_, output) => {
  const files = ['src/a.ts', 'api/test/app.e2e-spec.ts']
  const { run, requests } = setup({ results: [named(output), passed], files, contents: { 'api/test/app.e2e-spec.ts': 'EXPECTED BODY' } })

  await run()

  expect(requests[0]?.prompt).not.toContain('EXPECTED BODY')
  expect(requests[1]?.prompt).toContain('--- api/test/app.e2e-spec.ts ---\nEXPECTED BODY')
  expect(requests[1]?.given).toContain('api/test/app.e2e-spec.ts')
})

test('a bare file name in the output does not pick a file in a folder', async () => {
  const files = ['src/a.ts', 'api/package.json']
  const { run, requests } = setup({ results: [named('see package.json'), passed], files, contents: { 'api/package.json': 'PACKAGE' } })

  await run()

  expect(requests[1]?.prompt).not.toContain('PACKAGE')
})

test('the failed check names 5 files at most', async () => {
  const files = [1, 2, 3, 4, 5, 6].map((number) => `test/t${number}.ts`)
  const { run, requests } = setup({ results: [named(files.join('\n')), passed], files })

  await run()

  expect(requests[1]?.given).toEqual(files.slice(0, 5))
})

test('the files of the failure are given before the expected ones, and what does not fit is named', async () => {
  const contents = { 'test/big.ts': 'b'.repeat(70_000), 'test/named.ts': 'n'.repeat(50_000), 'src/a.ts': 'a'.repeat(20_000) }
  const files = ['src/a.ts', 'test/big.ts', 'test/named.ts']
  const { run, requests } = setup({ results: [named('test/big.ts test/named.ts'), passed], files, contents, given: ['src/a.ts'] })

  await run()

  expect(requests[0]?.unread).toEqual([])
  expect(requests[1]?.given).toEqual(['test/named.ts'])
  expect(requests[1]?.unread).toEqual(['test/big.ts', 'src/a.ts'])
  expect(requests[1]?.prompt).toContain('do not fit here')
  expect(requests[1]?.prompt).toContain('test/big.ts\nsrc/a.ts')
})

test('the changed files are formatted before the checks, under one approval', async () => {
  const { run, commands, remembered, requests } = setup({ format: 'prettier --write', files: ['src/a.ts', 'src/b.ts'] })

  const outcome = await run()

  expect(commands).toEqual(["prettier --write './src/a.ts' './src/b.ts'", 'bun test'])
  expect(remembered).toEqual(['format: prettier --write', 'bun test'])
  expect(requests[0]?.instructions).toContain('Do not format')
  expect(outcome.status).toBe('verified')
  expect(outcome.format).toBeUndefined()
})

test('a file name cannot add to the format command', async () => {
  const { run, commands } = setup({ format: 'fmt', files: ["-rf", "it's; rm x $(id).ts"] })

  await run()

  expect(commands[0]).toBe("fmt './-rf' './it'\\''s; rm x $(id).ts'")
})

test('a file that is gone or hidden is not formatted', async () => {
  const { run, commands } = setup({ format: 'fmt', files: ['gone.ts', 'src/a.ts'], visible: ['src/a.ts'] })

  await run()

  expect(commands[0]).toBe("fmt './src/a.ts'")
})

test.each([
  ['fails', failed, 'failed'],
  ['is refused', { approved: false } as CommandResult, 'declined'],
])('a format command that %s is told, and spends no attempt', async (_, result, status) => {
  const { run, offered, requests } = setup({ format: 'fmt', results: [result, passed] })

  const outcome = await run()

  expect(outcome.status).toBe('verified')
  expect(outcome.format).toMatchObject({ command: 'fmt', status })
  expect(offered).toEqual([])
  expect(requests).toHaveLength(1)
})

test('nothing is formatted when nothing changed, or without a command', async () => {
  const unchanged = setup({ format: 'fmt', files: [] })
  await unchanged.run()
  expect(unchanged.commands).toEqual([])

  const plain = setup()
  await plain.run()
  expect(plain.commands).toEqual(['bun test'])
  expect(plain.requests[0]?.instructions).not.toContain('Do not format')
})

test('changes left in the tree are formatted before they are checked', async () => {
  const { run, commands } = setup({ format: 'fmt', leftovers: 'check', verify: ['npm test'] })

  await run()

  expect(commands).toEqual(["fmt './src/a.ts'", 'npm test'])
})

test('tells apart the files that appeared while formatting', async () => {
  const files = ['src/a.ts']
  const outcome = await work(
    {
      verifier: { runner: fakeRunner().runner, maxTurns: 12 },
      correct: async () => false,
      onReview: () => {},
      project: fakeProject(),
      worker: fakeRunner(done).runner,
      workspace: { changes: async () => [...files], create: async () => {}, edit: async () => {}, replace: async () => {}, write: async () => {}, diff: async () => '', checkpoint: async () => {} },
      shell: {
        run: async (command) => {
          if (command.startsWith('fmt ')) files.push('.formatter-cache')
          return passed
        },
      },
      verify: [],
      format: 'fmt',
      maxTurns: 20,
      retry: async () => true,
      onAttempt: () => {},
    },
    'brief',
  )

  expect(outcome.files).toEqual(['src/a.ts', '.formatter-cache'])
  expect(outcome.checkFiles).toEqual(['.formatter-cache'])
})

test('the commit message is the one of the first attempt, as the next ones only say what they fixed', async () => {
  const first = { ...done, commit: 'feat: add alias' }
  const { run } = setup({ replies: [first, { ...done, commit: 'fix: typo' }], results: [failed, passed] })

  expect((await run()).commit).toBe('feat: add alias')
})

/** A worker that answers each attempt with what it says and what it did. */
function acting(...attempts: { reply?: object; edits?: number; commands?: CommandRun[] }[]): AgentRunner {
  let calls = 0
  return {
    async run(request) {
      const { reply = {}, edits = 2, commands = [] } = attempts[Math.min(++calls, attempts.length) - 1]!
      return { data: request.schema.parse({ ...done, ...reply }) as never, tokens: FAKE_TOKENS, turns: 3, edits, commands }
    },
  }
}

const red = { command: 'bun test a', exitCode: 1, edits: 1 }

test('a test seen to fail between two edits is run again with the checks', async () => {
  const { run, commands } = setup({ worker: acting({ reply: { red: ' bun test a ' }, commands: [red] }) })

  const outcome = await run()

  expect(outcome.testFirst).toEqual({ command: 'bun test a' })
  expect(commands).toEqual(['bun test', 'bun test a'])
  expect(outcome.status).toBe('verified')
})

test('a red command that is already a check runs once', async () => {
  const { run, commands } = setup({ verify: ['bun test a'], worker: acting({ reply: { red: 'bun test a' }, commands: [red] }) })

  await run()

  expect(commands).toEqual(['bun test a'])
})

test.each([
  ['was never run', []],
  ['passed', [{ ...red, exitCode: 0 }]],
  ['was not found', [{ ...red, exitCode: 127 }]],
  ['ran before any edit', [{ ...red, edits: 0 }]],
  ['ran after the last edit', [{ ...red, edits: 2 }]],
  ['is another command', [{ ...red, command: 'bun test b' }]],
])('a red command that %s is not proof, and is not added', async (_, ran) => {
  const { run, commands } = setup({ worker: acting({ reply: { red: 'bun test a' }, commands: ran }) })

  const outcome = await run()

  expect(outcome.testFirst).toEqual({ missing: 'the command given was not seen to fail between two edits' })
  expect(commands).toEqual(['bun test'])
  expect(outcome.status).toBe('verified')
})

test('a check that already failed before the change is no red', async () => {
  const { run } = setup({
    verify: ['bun test a'],
    results: [failed],
    before: [{ command: 'bun test a', status: 'failed', output: 'BOOM' }],
    worker: acting({ reply: { red: 'bun test a' }, commands: [red] }),
  })

  expect((await run()).testFirst).toHaveProperty('missing')
})

test.each([
  [{ noRed: 'Only documentation.' }, 'Only documentation.'],
  [{}, 'the worker did not say why'],
])('without a red command the reason is kept: %o', async (reply, missing) => {
  const { run } = setup({ worker: acting({ reply }) })

  expect((await run()).testFirst).toEqual({ missing })
})

test('what was seen to fail is kept for the next attempt, which has to pass it', async () => {
  const { run, commands } = setup({
    results: [passed, failed, passed, passed],
    worker: acting({ reply: { red: 'bun test a' }, commands: [red] }, {}),
  })

  const outcome = await run()

  expect(commands).toEqual(['bun test', 'bun test a', 'bun test', 'bun test a'])
  expect(outcome).toMatchObject({ status: 'verified', testFirst: { command: 'bun test a' } })
})

test('a worker that does not answer leaves the red unseen', async () => {
  const worker: AgentRunner = {
    run: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS, 20)
    },
  }
  const { run } = setup({ worker })

  expect((await run()).testFirst).toEqual({ missing: 'the worker did not finish' })
})

test('changes only checked had no worker to write a test', async () => {
  const { run } = setup({ leftovers: 'check', verify: ['bun test'] })

  expect((await run()).testFirst).toBeUndefined()
})

test('the worker is asked to see its test fail first', async () => {
  const { run, requests } = setup()

  await run()

  expect(requests[0]?.instructions).toContain('see the new ones fail')
  expect(requests[0]?.instructions).toContain('Apart from the command in red')
})

test('the worker is asked which cases to test, and to tidy its code afterwards', async () => {
  const { run, requests } = setup()

  await run()

  const instructions = requests[0]?.instructions
  expect(instructions).toContain('one test for each rule that was asked')
  expect(instructions).toContain('one test that it still works as before')
  expect(instructions).toContain('Add no other cases')
  expect(instructions).toContain('make what you wrote clearer')
  expect(instructions).toContain('to see them pass')
  expect(instructions).not.toContain('do not run it again')
})

test('the worker is asked to update the help and the documents of what it changes', async () => {
  const { run, requests } = setup()

  await run()

  expect(requests[0]?.instructions).toContain('update the help text and the documents of the project that describe it')
})

test('a test run again after it passed, and after the code was tidied, was still seen to fail', async () => {
  const green = { ...red, exitCode: 0, edits: 2 }
  const tidied = { ...red, exitCode: 0, edits: 3 }
  const { run } = setup({ worker: acting({ reply: { red: 'bun test a' }, commands: [red, green, tidied], edits: 3 }) })

  expect((await run()).testFirst).toEqual({ command: 'bun test a' })
})

test('a small change is reported in the language of the request, and committed in English', async () => {
  const { run, requests } = setup()

  await run()

  expect(requests[0]?.prompt).toContain('in the language of their request')
  expect(requests[0]?.instructions).toContain('commit message is in English')
  expect(requests[0]?.instructions).not.toContain('Answer in English')
})

test('what goes into a feature document is asked for in English', () => {
  const task = { id: 'T1', title: 't', specs: ['S1'], files: [], commit: 'feat: t', status: 'pending' as const, note: '' }

  for (const brief of [taskBrief({ context: '', path: 'p.md', document: 'D', task }), featureBrief('', 'p.md', 'D')]) {
    expect(brief).toContain('summary in English')
    expect(brief).not.toContain('in the language of their request')
  }
})

const authored = (extra: Partial<Author> = {}): Author => ({ instructions: 'You converse.', schema: Work, ...extra })

const risky = { context: 'NOTES', asked: 'WHAT THEY WROTE', requirements: [{ id: 'R1', text: 'add an alias' }], risks: 'item 2' }

test('another author writes with its own instructions and schema', async () => {
  const schema = Work.extend({})
  const { run, requests } = setup({ author: authored({ schema }) })

  await run()

  expect(requests[0]).toMatchObject({ instructions: 'You converse.', schema, access: 'write' })
})

test('what the author says of its change decides whether it is reviewed', async () => {
  const said: string[] = []
  const { run, reviews } = setup({
    author: authored({ review: (work) => (said.push(work.summary), risky) }),
  })

  const outcome = await run()

  expect(said).toEqual(['Added it'])
  expect(reviews[0]?.prompt).toContain('WHAT THEY WROTE')
  expect(outcome.review?.status).toBe('approved')
})

test('an author that names no risk is not reviewed', async () => {
  const { run, reviews } = setup({ author: authored({ review: () => undefined }) })

  await run()

  expect(reviews).toEqual([])
})

test('the tests of the reviewer are added by the same author, and not reviewed again', async () => {
  const proven = { ...approval, tests: [{ path: 'test/probe.test.ts', command: 'bun test probe', requirements: ['R1'] }] }
  let reviewed = 0
  const fake = fakeRunner(done)
  const { run } = setup({ worker: fake.runner, author: authored({ review: () => (reviewed++, risky) }), reviews: [proven] })

  await run()

  expect(fake.requests.map((request) => request.instructions)).toEqual(fake.requests.map(() => 'You converse.'))
  expect(reviewed).toBe(1)
})

test('the author is not told to leave alone what it may be asked to fix', async () => {
  const before: Check[] = [{ command: 'a', status: 'failed', output: 'BOOM' }]
  const { run, requests } = setup({ verify: ['a'], before, author: authored() })

  await run()

  expect(requests[0]?.prompt).toContain('Do not change anything to make them pass, unless you are asked to fix them.')
})

test('once stopped, nothing is checked', async () => {
  const stop = new AbortController()
  const worker: AgentRunner = {
    run: async (request) => {
      expect(request.signal).toBe(stop.signal)
      stop.abort()
      throw new AgentError('Stopped.', FAKE_TOKENS)
    },
  }
  const { run, commands } = setup({ worker, verify: ['bun test'], signal: stop.signal })

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'incomplete', error: 'Stopped.', tokens: FAKE_TOKENS })
  expect(commands).toEqual([])
})

test('stopped during a check, it is not tried again', async () => {
  const stop = new AbortController()
  const fake = fakeRunner(done)
  const { run, offered } = setup({
    worker: fake.runner,
    results: [{ approved: true, get exitCode() { stop.abort(); return 130 }, output: '' }],
    signal: stop.signal,
  })

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'incomplete', error: 'Stopped.' })
  expect(fake.requests).toHaveLength(1)
  expect(offered).toEqual([])
})

test('once stopped, the reviewer is not asked for a correction', async () => {
  const stop = new AbortController()
  const fake = fakeRunner(done)
  const { run, corrections } = setup({
    worker: fake.runner,
    review: true,
    reviews: [refusal],
    signal: stop.signal,
    results: [{ approved: true, get exitCode() { stop.abort(); return 0 }, output: '' }],
  })

  expect(await run()).toMatchObject({ status: 'incomplete', error: 'Stopped.' })
  expect(corrections).toEqual([])
})

test('each attempt says which it is, and a correction that it is one', async () => {
  const retried = setup({ results: [failed, passed] })
  await retried.run()
  expect(retried.requests.map((request) => request.about)).toEqual([undefined, 'attempt 2'])

  const corrected = setup({ review: true, reviews: [refusal, fixed] })
  await corrected.run()
  expect(corrected.requests.map((request) => request.about)).toEqual([undefined, 'correction'])
})

test('each agent of a review is told apart, and what it spent is counted once', async () => {
  const lensed = { ...approval, lenses: ['risk'], lensesReason: 'permissions' }
  const lens = fakeRunner({ findings: [blocker] })
  const refuter = fakeRunner({ outcomes: [{ id: 'B1', outcome: 'corroborated', reason: 'seen' }] })
  const validator = fakeRunner(fixed)
  const { run, named, reviews } = setup({
    review: true,
    reviews: [lensed],
    agents: { lenses: { risk: lens.runner, resilience: lens.runner, readability: lens.runner, reliability: lens.runner }, refuter: refuter.runner, validator: validator.runner },
  })

  const outcome = await run()

  expect(named).toEqual(['verify', 'review-risk', 'review-refuter', 'review-validator'])
  expect([reviews.length, lens.requests.length, refuter.requests.length, validator.requests.length]).toEqual([1, 1, 1, 1])
  // The worker and its correction, and the four of the review.
  expect(outcome.tokens.total).toBe(FAKE_TOKENS.total * 6)
  expect(outcome.review).toMatchObject({ status: 'approved', lenses: { ran: ['risk'], reason: 'permissions' } })
})
