import { expect, test } from 'bun:test'
import { reviewFeature, type FinalInput } from '../src/core/phases/final.ts'
import type { WorkDependencies } from '../src/core/phases/work.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'

const met = { requirements: [{ id: 'S1', verdict: 'met', reason: 'seen' }], findings: [] }
const blocker = { file: 'src/a.ts', problem: 'Counts code units', failingCase: 'A long note fails', severity: 'blocker' }
const refused = { ...met, findings: [blocker] }
const done = { done: true, summary: 'Counted code points', checks: [] }

const input: FinalInput = {
  review: { context: 'NOTES', asked: 'THE DOCUMENT', requirements: [{ id: 'S1', text: 'Notes hold 280 characters' }], risks: 'item 3' },
  brief: 'THE BRIEF',
  from: 'abc123',
  except: ['odd/tasks/x.md'],
  checks: [{ command: 'bun test', status: 'passed' }],
}

function setup({ reviews = [met] as unknown[], replies = [done] as unknown[], corrects = true, exitCode = 0, changed = true, padding = 0, signal = undefined as AbortSignal | undefined } = {}) {
  const verifier = fakeRunner(...reviews)
  const worker = fakeRunner(...replies)
  /** Where each checkpoint was taken: the changes before the correction are those since there. */
  const checkpoints: (string | undefined)[] = []
  let from: string | undefined
  const dependencies: WorkDependencies = {
    project: fakeProject(['src/a.ts', 'src/b.ts'], { 'src/a.ts': 'THE FILE', 'src/b.ts': 'OTHER FILE' }),
    worker: worker.runner,
    workspace: {
      changes: async () => (from ? ['odd/tasks/x.md', 'src/a.ts', 'src/b.ts'] : worker.requests.length > 0 && changed ? ['src/a.ts'] : []),
      replace: async () => {},
      write: async () => {},
      diff: async (except) => `DIFF without ${except?.join() ?? 'nothing'} after ${worker.requests.length} workers${'x'.repeat(padding)}END`,
      checkpoint: async (at) => {
        from = at
        checkpoints.push(at)
      },
      create: async () => {},
      edit: async () => {},
    },
    shell: { run: async () => ({ approved: true, exitCode, output: 'BOOM' }) },
    verify: ['bun test'],
    maxTurns: 20,
    retry: async () => false,
    onAttempt: () => {},
    verifier: { runner: verifier.runner, maxTurns: 12 },
    correct: async () => corrects,
    onReview: () => {},
    signal,
  }
  return { verifier, worker, checkpoints, dependencies, run: () => reviewFeature(dependencies, input) }
}

test('reviews everything since the feature started, without its document, and writes nothing', async () => {
  const { run, verifier, worker, checkpoints } = setup()

  const result = await run()

  expect(result.verdict.status).toBe('approved')
  expect(result.correction).toBeUndefined()
  expect(result.tokens).toEqual(FAKE_TOKENS)
  const prompt = verifier.requests[0]!.prompt
  for (const part of ['THE DOCUMENT', 'S1. Notes hold 280', 'item 3', 'passed: bun test', 'DIFF without odd/tasks/x.md']) expect(prompt).toContain(part)
  expect(prompt).toContain('Files changed:\nsrc/a.ts\nsrc/b.ts')
  expect(worker.requests).toHaveLength(0)
  expect(checkpoints).toEqual(['abc123', undefined])
})

test('a diff past the limit of a task still fits, up to a limit of its own', async () => {
  const whole = setup({ padding: 100_000 })
  expect((await whole.run()).verdict.status).toBe('approved')
  expect(whole.verifier.requests[0]?.prompt).toContain('END')

  expect((await setup({ padding: 150_000 }).run()).verdict).toMatchObject({ status: 'inconclusive', cut: true })
})

test('what blocks gets one correction, checked and reviewed only for what blocked', async () => {
  const { run, verifier, worker, checkpoints } = setup({ reviews: [refused, { requirements: [{ id: 'B1', verdict: 'met', reason: 'fixed' }], findings: [] }] })

  const result = await run()

  expect(result.verdict.status).toBe('approved')
  expect(result.correction).toMatchObject({ status: 'verified', files: ['src/a.ts'] })
  const brief = worker.requests[0]!.prompt
  for (const part of ['THE BRIEF', 'Counts code units', 'A long note fails', 'committed', 'src/b.ts', 'THE FILE']) expect(brief).toContain(part)
  expect(brief).not.toContain('OTHER FILE')
  expect(verifier.requests[1]?.prompt).toContain('B1. Counts code units')
  expect(verifier.requests[1]?.prompt).toContain('after 1 workers')
  // Compared with the current commit for the correction, and with the start of the feature to review it.
  expect(checkpoints).toEqual(['abc123', undefined, 'abc123', undefined])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 3)
})

test('without the correction the review stands', async () => {
  const { run, worker } = setup({ reviews: [refused], corrects: false })

  const result = await run()

  expect(result.verdict.status).toBe('rejected')
  expect(worker.requests).toHaveLength(0)
})

test.each([
  ['fails its checks', { exitCode: 1 }, 'failed'],
  ['changes nothing', { changed: false }, 'unchanged'],
])('a correction that %s is not reviewed again, and the review stands', async (_, options, status) => {
  const { run, verifier } = setup({ reviews: [refused], ...options })

  const result = await run()

  expect(result.verdict.status).toBe('rejected')
  expect(result.correction?.status).toBe(status as never)
  expect(verifier.requests).toHaveLength(1)
})

test('a blocker the correction did not fix still blocks', async () => {
  const { run } = setup({ reviews: [refused, { requirements: [{ id: 'B1', verdict: 'unmet', reason: 'same' }], findings: [] }] })

  expect((await run()).verdict.status).toBe('rejected')
})

const unfixed = { requirements: [{ id: 'B1', verdict: 'unmet', reason: 'the check is on the wrong route' }], findings: [] }
const fixed = { requirements: [{ id: 'B1', verdict: 'met', reason: 'fixed' }], findings: [] }

test('the same problem gets a second correction, and both are reported as one', async () => {
  const { run, verifier, worker } = setup({
    reviews: [refused, unfixed, fixed],
    replies: [{ ...done, commit: 'fix: count code points' }, { ...done, summary: 'Counted them in the other route', commit: 'fix: other' }],
  })

  const result = await run()

  expect(result).toMatchObject({ twice: true, verdict: { status: 'approved' } })
  expect(result.correction).toMatchObject({ status: 'verified', commit: 'fix: count code points' })
  expect(result.correction?.summary).toBe('Counted code points. Counted them in the other route')
  expect([worker.requests.length, verifier.requests.length]).toEqual([2, 3])
  for (const part of ['the check is on the wrong route', 'not committed', 'did not fix']) expect(worker.requests[1]?.prompt).toContain(part)
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 5)
})

test('the feature stays blocked when the second correction does not fix it either', async () => {
  const { run, worker } = setup({ reviews: [refused, unfixed] })

  const result = await run()

  expect(result).toMatchObject({ twice: true, verdict: { status: 'rejected' } })
  expect(worker.requests).toHaveLength(2)
})

test('once stopped, the feature gets no second correction', async () => {
  const stop = new AbortController()
  const { run, worker, verifier } = setup({ reviews: [refused, unfixed], signal: stop.signal })
  const reading = verifier.runner.run.bind(verifier.runner)
  // Stopped as the check of the first correction ends.
  verifier.runner.run = async (request) => {
    const answer = await reading(request)
    if (verifier.requests.length === 2) stop.abort()
    return answer
  }

  await run()

  expect(worker.requests).toHaveLength(1)
})


test('the review of a whole feature has no lens nor refuter, and its correction is checked by the validator', async () => {
  const lens = fakeRunner({ findings: [] })
  const refuter = fakeRunner({ outcomes: [] })
  const validator = fakeRunner({ requirements: [{ id: 'B1', verdict: 'met', reason: 'fixed' }], findings: [] })
  const { run, verifier, dependencies } = setup({ reviews: [refused] })
  dependencies.verifier = {
    ...dependencies.verifier,
    lenses: { risk: lens.runner, resilience: lens.runner, readability: lens.runner, reliability: lens.runner },
    refuter: refuter.runner,
    validator: validator.runner,
  }
  const named: string[] = []
  dependencies.onReview = (_, __, ___, ____, name) => named.push(name)

  const result = await run()

  expect(result.verdict.status).toBe('approved')
  expect(verifier.requests).toHaveLength(1)
  expect(verifier.requests[0]!.instructions).not.toContain('lensesReason')
  expect([lens.requests.length, refuter.requests.length, validator.requests.length]).toEqual([0, 0, 1])
  expect(named).toEqual(['verify', 'review-validator'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 3)
})
