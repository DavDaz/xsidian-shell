// What happens to the tests a reviewer wrote: the worker adds them to the project.
import { expect, test } from 'bun:test'
import type { AgentRequest, AgentRunner } from '../src/core/agent-runner.ts'
import { reviewFeature, type FinalInput } from '../src/core/phases/final.ts'
import type { ProbeCopy, Verifier } from '../src/core/phases/verify.ts'
import { work, type WorkDependencies } from '../src/core/phases/work.ts'
import type { Project } from '../src/core/project.ts'
import type { z } from 'zod'
import { FAKE_TOKENS } from './fake-runner.ts'

const probe = { path: 'test/limit.test.ts', command: 'bun test test/limit.test.ts', requirements: ['R1'] }
const approval = { requirements: [{ id: 'R1', verdict: 'met', reason: 'ran' }], findings: [], tests: [probe] }
const refusal = { requirements: [{ id: 'R1', verdict: 'unmet', reason: 'ran: it fails' }], findings: [], tests: [probe] }
const fixed = { requirements: [{ id: 'R1', verdict: 'met', reason: 'ran' }], findings: [] }

type Tree = Map<string, string>
/** What a worker turn does to the tree. */
type Turn = (tree: Tree) => void

const change: Turn = (tree) => void tree.set('a.ts', 'changed')
const addTest: Turn = (tree) => void tree.set(probe.path, 'TEST')
const nothing: Turn = () => {}

function setup({
  turns = [change, addTest] as Turn[],
  reviews = [approval] as unknown[],
  /** The exit code of the test command in the copy, and then in the project. */
  inCopy = 0,
  inProject = 0,
  existing = [] as string[],
} = {}) {
  const tree: Tree = new Map()
  const briefs: string[] = []
  const ran: string[] = []
  const reply = { done: true, summary: 'Did it', checks: [] }

  const worker: AgentRunner = {
    async run(request: AgentRequest<z.ZodType>) {
      briefs.push(request.prompt)
      turns[briefs.length - 1]?.(tree)
      return { data: request.schema.parse(reply) as never, tokens: FAKE_TOKENS, turns: 2 }
    },
  }
  let reviewed = 0
  const reviewer: AgentRunner = {
    async run(request) {
      const data = request.schema.parse(reviews[Math.min(reviewed++, reviews.length - 1)])
      return { data: data as never, tokens: FAKE_TOKENS, turns: 3 }
    },
  }
  const copy: ProbeCopy = {
    runner: reviewer,
    folder: '/tmp/p',
    work: '/tmp/p/work',
    baseline: '/tmp/p/baseline',
    read: async () => 'TEST',
    run: async () => inCopy,
    close: async () => {},
  }
  const verifier: Verifier = { runner: reviewer, maxTurns: 12, probeTurns: 20, probing: async () => copy }

  const project = { root: '/p', exists: async (path: string) => tree.has(path) || existing.includes(path), list: async () => ({ files: [...tree.keys()] }), read: async (path: string) => ({ path, text: tree.get(path) ?? '', truncated: false }) } as unknown as Project

  const dependencies: WorkDependencies = {
    project,
    worker,
    workspace: {
      changes: async () => [...tree.keys()].sort(),
      create: async () => {},
      edit: async () => {},
      replace: async () => {},
      write: async () => {},
      diff: async (except: string[] = []) =>
        [...tree].filter(([file]) => !except.includes(file)).map(([file, text]) => `+++ ${file} ${text}\n`).join(''),
      checkpoint: async () => {},
    },
    shell: {
      run: async (command) => (ran.push(command), { approved: true, exitCode: command === probe.command ? inProject : 0, output: 'out' }),
    },
    verify: ['bun check'],
    maxTurns: 20,
    retry: async () => false,
    onAttempt: () => {},
    verifier,
    correct: async () => true,
    onReview: () => {},
  }
  const review = { context: 'NOTES', asked: 'Request:\nlimit it', requirements: [{ id: 'R1', text: 'limit it' }], risks: 'item 6' }

  return { dependencies, tree, briefs, ran, review, run: () => work(dependencies, 'BRIEF', { review }) }
}

test('after an approval the worker adds the tests that passed, and they are run with the checks', async () => {
  const { run, briefs, ran } = setup()

  const outcome = await run()

  expect(briefs).toHaveLength(2)
  for (const part of ['BRIEF', probe.path, probe.command, 'TEST']) expect(briefs[1]).toContain(part)
  expect(ran).toEqual(['bun check', 'bun check', probe.command])
  expect(outcome.status).toBe('verified')
  expect(outcome.files).toEqual(['a.ts', probe.path])
  expect(outcome.diff).toContain('TEST')
  expect(outcome.review).toMatchObject({ status: 'approved', added: [probe.path] })
  expect(outcome.checks.map((check) => check.command)).toEqual(['bun check', probe.command])
  expect(outcome.tokens.total).toBe(FAKE_TOKENS.total * 3)
})

test.each([
  ['the test failed in the copy', { inCopy: 1 }],
  ['its file is already in the project', { existing: [probe.path] }],
  ['the review is inconclusive', { reviews: [{ ...approval, requirements: [] }] }],
])('nothing is added when %s', async (_, options) => {
  const { run, briefs } = setup(options)

  const outcome = await run()

  expect(briefs).toHaveLength(1)
  expect(outcome.review?.added).toBeUndefined()
})

test('when the worker writes nothing the change stays as it was', async () => {
  const { run } = setup({ turns: [change, nothing] })

  const outcome = await run()

  expect(outcome).toMatchObject({ status: 'verified', files: ['a.ts'] })
  expect(outcome.review).toMatchObject({ status: 'approved' })
  expect(outcome.review?.added).toBeUndefined()
})

test('a test that fails in the project fails the change', async () => {
  const { run } = setup({ inProject: 1 })

  expect((await run()).status).toBe('failed')
})

test('a change to anything else while the tests are added makes the review inconclusive', async () => {
  const both: Turn = (tree) => {
    addTest(tree)
    tree.set('a.ts', 'changed again')
  }
  const { run } = setup({ turns: [change, both] })

  const outcome = await run()

  expect(outcome.review).toMatchObject({ status: 'inconclusive', moved: ['a.ts'] })
})

test('a rejected change gives the tests to the correction, which adds them and runs them', async () => {
  const fix: Turn = (tree) => {
    tree.set('a.ts', 'fixed')
    addTest(tree)
  }
  const { run, briefs, ran } = setup({ turns: [change, fix], reviews: [refusal, fixed], inCopy: 1 })

  const outcome = await run()

  expect(briefs).toHaveLength(2)
  expect(briefs[1]).toContain('TEST')
  expect(ran).toEqual(['bun check', 'bun check', probe.command])
  expect(outcome).toMatchObject({ status: 'verified', review: { status: 'approved', added: [probe.path] } })
})

async function final(options: Parameters<typeof setup>[0]) {
  const made = setup(options)
  const input: FinalInput = { review: made.review, brief: 'BRIEF', from: 'abc', except: [], checks: [{ command: 'bun check', status: 'passed' }] }
  // The feature is committed, so the tree is clean when the review starts.
  return { ...made, result: await reviewFeature(made.dependencies, input) }
}

test('the review of a whole feature adds its tests too', async () => {
  const { result, briefs, ran, tree } = await final({ turns: [addTest] })

  expect(briefs).toHaveLength(1)
  expect(ran).toEqual(['bun check', probe.command])
  expect(result.tests).toMatchObject({ status: 'verified', files: [probe.path] })
  expect(result.verdict).toMatchObject({ status: 'approved', added: [probe.path] })
  expect(tree.has(probe.path)).toBe(true)
})

test('the correction of a whole feature gets the tests and runs them', async () => {
  const fix: Turn = (tree) => {
    tree.set('a.ts', 'fixed')
    addTest(tree)
  }

  const { result, briefs, ran } = await final({ turns: [fix], reviews: [refusal, fixed], inCopy: 1 })

  expect(briefs[0]).toContain('TEST')
  expect(ran).toContain(probe.command)
  expect(result.tests).toBeUndefined()
  expect(result.verdict).toMatchObject({ status: 'approved', added: [probe.path] })
})

const second = { path: 'test/astral.test.ts', command: 'bun test test/astral.test.ts', requirements: ['R1'] }
const fix: Turn = (tree) => {
  tree.set('a.ts', 'fixed')
  addTest(tree)
}
const addSecond: Turn = (tree) => void tree.set(second.path, 'TEST')
const corrected = { turns: [change, fix, addSecond], reviews: [refusal, { ...fixed, tests: [second] }] }

test('the tests of the check of a correction that passed are added too', async () => {
  const { run, briefs, ran } = setup(corrected)

  const outcome = await run()

  expect(briefs).toHaveLength(3)
  expect(briefs[2]).toContain(second.path)
  expect(briefs[2]).not.toContain(`--- ${probe.path}`)
  expect(ran.slice(-3)).toEqual(['bun check', probe.command, second.command])
  expect(outcome).toMatchObject({ status: 'verified', review: { status: 'approved', added: [probe.path, second.path] } })
  expect(outcome.files).toEqual(['a.ts', second.path, probe.path])
})

test('no test of the check of a correction is added when it still blocks', async () => {
  const { run, briefs } = setup({ ...corrected, reviews: [refusal, { ...refusal, tests: [second] }] })

  const outcome = await run()

  // The requirement stays unmet, so it is corrected twice, and nothing is added after that.
  expect(briefs).toHaveLength(3)
  expect(outcome.status).toBe('rejected')
})

test('a whole feature gets the tests of the check of its correction too', async () => {
  const { result, briefs } = await final({ turns: [fix, addSecond], reviews: corrected.reviews })

  expect(briefs).toHaveLength(2)
  expect(result.correction?.status).toBe('verified')
  expect(result.tests?.status).toBe('verified')
  expect(result.verdict).toMatchObject({ status: 'approved', added: [probe.path, second.path] })
})

// A real run gave the correction a test of an advisory finding that asked for the opposite of the tests of the project.
const legacy = { path: 'test/legacy.test.ts', command: 'bun test test/legacy.test.ts', requirements: ['R1'], failure: 'advisory' }
const mixed = { ...refusal, tests: [probe, legacy] }

test('the correction gets the tests of what blocks, not those of advisory findings', async () => {
  const { run, briefs, ran } = setup({ turns: [change, fix], reviews: [mixed, fixed], inCopy: 1 })

  const outcome = await run()

  expect(briefs[1]).toContain(probe.path)
  expect(briefs[1]).not.toContain(legacy.path)
  expect(ran).toContain(probe.command)
  expect(ran).not.toContain(legacy.command)
  expect(outcome.review?.tests?.map((test) => test.path)).toEqual([probe.path, legacy.path])
})

test('nor does the correction of a whole feature', async () => {
  // Already in the project, so only its mark can keep it out.
  const { briefs, ran } = await final({ turns: [fix], reviews: [mixed, fixed], inCopy: 1, existing: [legacy.path] })

  expect(briefs[0]).toContain(probe.path)
  expect(briefs[0]).not.toContain(legacy.path)
  expect(ran).not.toContain(legacy.command)
})

test('a second correction is not asked to add again a test that is in the project, which still runs', async () => {
  const unfixed = { requirements: [{ id: 'R1', verdict: 'unmet', reason: 'same' }], findings: [] }
  const again: Turn = (tree) => void tree.set('a.ts', 'fixed again')
  const { run, briefs, ran } = setup({ turns: [change, fix, again], reviews: [mixed, unfixed, fixed], inCopy: 1 })

  const outcome = await run()

  expect(briefs).toHaveLength(3)
  expect(briefs[2]).not.toContain(`--- ${probe.path}`)
  expect(ran.filter((command) => command === probe.command)).toHaveLength(2)
  expect(outcome).toMatchObject({ status: 'verified', review: { status: 'approved', added: [probe.path] } })
})

