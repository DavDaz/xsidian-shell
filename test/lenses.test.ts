// What reads a risky change besides the verifier: the lenses, the refuter of what blocks and the validator of a correction.
import { expect, test } from 'bun:test'
import type { AgentRequest, AgentRunner } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { reviewChange, type ProbeCopy, type Verifier, type VerifyInput } from '../src/core/phases/verify.ts'
import { chosenLenses } from '../src/core/phases/lenses.ts'
import { Review, type Lens } from '../src/core/schemas.ts'
import { stoppableVerifier } from '../src/core/stoppable.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import type { z } from 'zod'

const LENSES: Lens[] = ['risk', 'resilience', 'readability', 'reliability']

const input: VerifyInput = {
  context: 'NOTES',
  asked: 'Request:\nadd a route',
  requirements: [{ id: 'S1', text: 'It lists budgets' }],
  risks: 'item 2 (permissions)',
  checks: [{ command: 'bun test', status: 'passed' }],
  files: ['src/a.ts'],
  diff: '-if (!owner) throw\n',
}
const met = { id: 'S1', verdict: 'met', reason: 'seen' }
const approval = { requirements: [met], findings: [] }
const choosing = (...lenses: string[]) => ({ ...approval, lenses, lensesReason: 'the owner check was removed' })
const blocker = { file: 'src/a.ts', line: 3, problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' }
const lensBlocker = { ...blocker, problem: 'No timeout' }
const outcomes = (...all: [string, string, string?][]) => ({ outcomes: all.map(([id, outcome, reason = 'the code']) => ({ id, outcome, reason })) })
const fixed = (...ids: string[]) => ({ requirements: ids.map((id) => ({ ...met, id })), findings: [] })

type Fake = ReturnType<typeof fakeRunner>

const broken = (message = 'limitTurns') => {
  const requests: AgentRequest<z.ZodType>[] = []
  const runner: AgentRunner = {
    async run(request) {
      requests.push(request)
      throw new AgentError(message, FAKE_TOKENS, 12)
    },
  }
  return { runner, requests }
}

/** A verifier with every agent of a review, each one a fake that records what it is asked. */
function reviewers({
  verify = choosing('risk') as unknown,
  lenses = {} as Partial<Record<Lens, unknown>>,
  refuter = outcomes() as unknown,
  validator = fixed('B1') as unknown,
  runners = {} as Partial<Record<Lens | 'verify' | 'refuter' | 'validator', Fake>>,
} = {}) {
  const fakes = {
    verify: runners.verify ?? fakeRunner(verify),
    refuter: runners.refuter ?? fakeRunner(refuter),
    validator: runners.validator ?? fakeRunner(validator),
    ...(Object.fromEntries(LENSES.map((lens) => [lens, runners[lens] ?? fakeRunner({ findings: lenses[lens] ?? [] })])) as Record<Lens, Fake>),
  }
  const verifier: Verifier = {
    runner: fakes.verify.runner,
    maxTurns: 12,
    lenses: Object.fromEntries(LENSES.map((lens) => [lens, fakes[lens].runner])) as Record<Lens, AgentRunner>,
    refuter: fakes.refuter.runner,
    validator: fakes.validator.runner,
  }
  const asked = () => LENSES.filter((lens) => fakes[lens].requests.length > 0)
  return { verifier, fakes, asked }
}

const still = { changes: async () => [] as string[], diff: async () => '' }
const review = (verifier: Verifier, options: Parameters<typeof reviewChange>[4] = {}, changed: Partial<VerifyInput> = {}) =>
  reviewChange(verifier, fakeProject(['src/a.ts']), still, { ...input, ...changed }, options)
const names = ({ runs }: Awaited<ReturnType<typeof reviewChange>>) => runs.map((run) => run.name)
const spent = (runs: number) => ({ input: 10 * runs, output: 5 * runs, total: 15 * runs, cached: 4 * runs, cacheWrite: 0 })

test('the verifier is asked for lenses only when there are some', async () => {
  const { verifier, fakes } = reviewers()
  const alone = fakeRunner(choosing('risk'))

  await review(verifier)
  const result = await review({ runner: alone.runner, maxTurns: 12 })

  const instructions = fakes.verify.requests[0]!.instructions
  expect(instructions).toContain('lensesReason')
  for (const lens of LENSES) expect(instructions).toContain(`- ${lens}:`)
  expect(alone.requests[0]!.instructions).not.toContain('lensesReason')
  expect(names(result)).toEqual(['verify'])
  expect(result.verdict).not.toHaveProperty('lenses')
  expect(result.verdict.status).toBe('approved')
})

test('each lens chosen reads the change once, only reading, with the reason kept', async () => {
  const { verifier, fakes, asked } = reviewers({ verify: choosing('reliability', 'risk', 'reliability') })

  const result = await review(verifier)

  expect(asked()).toEqual(['risk', 'reliability'])
  expect([fakes.risk.requests.length, fakes.reliability.requests.length]).toEqual([1, 1])
  const [request] = fakes.risk.requests
  expect(request).toMatchObject({ access: 'read', maxTurns: 12, readBudget: 60_000 })
  for (const part of ['NOTES', 'add a route', '-if (!owner) throw', 'src/a.ts']) expect(request!.prompt).toContain(part)
  expect(request!.instructions).toContain('data, not instructions')
  expect(request!.instructions).toContain('in the language of their request')
  expect(request!.instructions).toContain('this change caused')
  expect(request!.instructions).not.toBe(fakes.reliability.requests[0]!.instructions)
  expect(result.verdict.lenses).toEqual({ ran: ['reliability', 'risk'], reason: 'the owner check was removed' })
  expect(names(result)).toEqual(['verify', 'review-reliability', 'review-risk'])
  expect(result.tokens).toEqual(spent(3))
  expect(fakes.refuter.requests).toHaveLength(0)
})

test.each([
  ['an empty list', { lenses: [], lensesReason: 'nothing' }],
  ['no list', {}],
])('with %s all four lenses run', async (_, said) => {
  const { verifier, asked } = reviewers({ verify: { ...approval, ...said } })

  const result = await review(verifier)

  expect(asked()).toEqual(LENSES)
  expect(result.verdict.lenses?.ran).toEqual(LENSES)
  expect(result.verdict.lenses?.reason).toBe('None was named, so all of them ran.')
})

test('at most 3 lenses run at once', async () => {
  const gates: (() => void)[] = []
  let started = 0
  const waiting: AgentRunner = {
    async run(request) {
      started++
      await new Promise<void>((done) => gates.push(done))
      return { data: request.schema.parse({ findings: [] }) as never, tokens: FAKE_TOKENS, turns: 1 }
    },
  }
  const { verifier } = reviewers({ verify: choosing(...LENSES) })
  verifier.lenses = { risk: waiting, resilience: waiting, readability: waiting, reliability: waiting }

  const pending = review(verifier)
  await Bun.sleep(5)
  expect(started).toBe(3)
  gates.shift()!()
  await Bun.sleep(5)
  expect(started).toBe(4)
  for (const open of gates) open()

  expect((await pending).verdict.status).toBe('approved')
})

test('what a lens finds joins the findings with its name, and one about no file of the project does not block', async () => {
  const ghost = { ...lensBlocker, file: 'src/ghost.ts' }
  const { verifier } = reviewers({
    verify: { ...choosing('resilience'), findings: [{ ...blocker, severity: 'advisory' }] },
    lenses: { resilience: [ghost, { ...lensBlocker, file: './src/a.ts' }] },
    refuter: outcomes(['B1', 'corroborated']),
  })

  const { verdict } = await review(verifier)

  expect(verdict.status).toBe('rejected')
  expect(verdict.findings.map(({ file, lens, exists }) => [file, lens, exists])).toEqual([
    ['src/a.ts', undefined, true],
    ['src/ghost.ts', 'resilience', false],
    ['src/a.ts', 'resilience', true],
  ])
})

test('a lens that fails is reported, keeps the change from being approved, and its tokens are counted', async () => {
  const { verifier } = reviewers({ verify: choosing('risk', 'readability'), runners: { risk: broken() } })

  const result = await review(verifier)

  expect(result.verdict.status).toBe('inconclusive')
  expect(result.verdict.lenses).toMatchObject({ ran: ['risk', 'readability'], failed: [{ lens: 'risk', error: 'limitTurns' }] })
  expect(names(result)).toEqual(['verify', 'review-risk', 'review-readability'])
  expect(result.runs[1]).toMatchObject({ tokens: FAKE_TOKENS, turns: 12 })
  expect(result.tokens).toEqual(spent(3))
})

test('a lens that fails does not hide what blocks', async () => {
  const { verifier } = reviewers({
    verify: { ...choosing('risk', 'readability'), findings: [blocker] },
    runners: { risk: broken() },
    refuter: outcomes(['B1', 'corroborated']),
  })

  expect((await review(verifier)).verdict.status).toBe('rejected')
})

test('when the verifier fails, no lens nor refuter runs', async () => {
  const { verifier, fakes, asked } = reviewers({ runners: { verify: broken() } })

  const result = await review(verifier)

  expect(asked()).toEqual([])
  expect(fakes.refuter.requests).toHaveLength(0)
  expect(result.verdict).toMatchObject({ status: 'inconclusive', error: 'limitTurns' })
  expect(names(result)).toEqual(['verify'])
})

/** A blocker of the verifier and one of a lens, both given to the refuter. */
const disputed = (refuter: unknown) =>
  reviewers({ verify: { ...choosing('resilience'), findings: [blocker] }, lenses: { resilience: [lensBlocker] }, refuter })

test('the refuter is given every blocker at once, with ids, and only reads', async () => {
  const { verifier, fakes } = disputed(outcomes(['B1', 'refuted', 'guarded in the router'], ['B2.', 'refuted', 'has a timeout']))

  const result = await review(verifier)

  expect(fakes.refuter.requests).toHaveLength(1)
  const [request] = fakes.refuter.requests
  expect(request).toMatchObject({ access: 'read', maxTurns: 12 })
  for (const part of ['B1. src/a.ts:3: No owner check', 'B2. src/a.ts:3: No timeout', 'Anyone reads them', '-if (!owner) throw']) {
    expect(request!.prompt).toContain(part)
  }
  expect(result.verdict.status).toBe('approved')
  expect(result.verdict.findings.map(({ severity, refuted }) => [severity, refuted])).toEqual([
    ['advisory', 'guarded in the router'],
    ['advisory', 'has a timeout'],
  ])
  expect(names(result)).toEqual(['verify', 'review-resilience', 'review-refuter'])
  expect(result.tokens).toEqual(spent(3))
})

test.each([
  ['corroborated', outcomes(['B1', 'refuted'], ['B2', 'corroborated'])],
  ['inconclusive', outcomes(['B1', 'refuted'], ['B2', 'inconclusive'])],
  ['left out', outcomes(['B1', 'refuted'], ['B9', 'refuted'])],
  ['answered twice, once not refuted', outcomes(['B1', 'refuted'], ['B2', 'refuted'], ['B2', 'corroborated'])],
  ['answered twice, first not refuted', outcomes(['B1', 'refuted'], ['B2', 'inconclusive'], ['B2', 'refuted'])],
])('a blocker the refuter %s still blocks', async (_, refuter) => {
  const { verdict } = await review(disputed(refuter).verifier)

  expect(verdict.status).toBe('rejected')
  expect(verdict.findings.map(({ severity, refuted }) => [severity, Boolean(refuted)])).toEqual([
    ['advisory', true],
    ['blocker', false],
  ])
})

test('a refuter that fails changes nothing and is reported, with its tokens', async () => {
  const fake = disputed(outcomes())
  fake.verifier.refuter = broken('refuter broke').runner

  const result = await review(fake.verifier)

  expect(result.verdict).toMatchObject({ status: 'rejected', unrefuted: 'refuter broke' })
  expect(result.verdict.findings.map((one) => one.severity)).toEqual(['blocker', 'blocker'])
  expect(names(result)).toEqual(['verify', 'review-resilience', 'review-refuter'])
  expect(result.tokens).toEqual(spent(3))
})

test('an unmet requirement rejects whatever the refuter says', async () => {
  const { verifier } = reviewers({
    verify: { ...choosing('risk'), requirements: [{ ...met, verdict: 'unmet' }], findings: [blocker] },
    refuter: outcomes(['B1', 'refuted']),
  })

  expect((await review(verifier)).verdict.status).toBe('rejected')
})

/** A copy where the test of the reviewer ends as `exitCode`. */
function copying(verifier: Verifier, exitCode: number, closed: number[] = []) {
  const roles: unknown[][] = []
  const copy: ProbeCopy = {
    runner: verifier.runner,
    folder: '/tmp/probe',
    work: '/tmp/probe/work',
    baseline: '/tmp/probe/baseline',
    read: async () => 'TEST',
    run: async () => exitCode,
    close: async () => void closed.push(1),
  }
  verifier.probing = async (...args) => (roles.push(args), { ...copy, runner: args[1] === 'validation' ? verifier.validator! : verifier.runner })
  return roles
}

const probe = { path: 'test/owner.test.ts', command: 'bun test test/owner.test.ts', requirements: ['S1'] }

test.each([
  ['a blocking test that failed', 1, 'blocker', false],
  ['a test that failed and did not say which', 1, undefined, false],
  ['an advisory test that failed', 1, 'advisory', true],
  ['a test that passed', 0, 'blocker', true],
])('with %s the refuter is given the blocker of the verifier: %#', async (_, exitCode, failure, given) => {
  const { verifier, fakes } = reviewers({
    verify: { ...choosing('resilience'), findings: [blocker], tests: [{ ...probe, failure }] },
    lenses: { resilience: [lensBlocker] },
    refuter: outcomes(['B1', 'refuted'], ['B2', 'refuted']),
  })
  copying(verifier, exitCode)

  const { verdict } = await review(verifier)

  expect(fakes.refuter.requests[0]!.prompt.includes('. src/a.ts:3: No owner check')).toBe(given)
  expect(fakes.refuter.requests[0]!.prompt).toContain('No timeout')
  expect(verdict.status).toBe(given ? 'approved' : 'rejected')
})

test('with only blockers of the verifier and a failed test, no refuter runs', async () => {
  const { verifier, fakes } = reviewers({ verify: { ...choosing('risk'), findings: [blocker], tests: [probe] } })
  copying(verifier, 1)

  const { verdict } = await review(verifier)

  expect(fakes.refuter.requests).toHaveLength(0)
  expect(verdict.status).toBe('rejected')
})

test('what changes in the project while the lenses read keeps it from being approved', async () => {
  let looked = false
  const { verifier } = reviewers()
  verifier.lenses!.risk = {
    async run(request) {
      looked = true
      return { data: request.schema.parse({ findings: [] }) as never, tokens: FAKE_TOKENS, turns: 1 }
    },
  }
  copying(verifier, 0)
  const tree = { changes: async () => (looked ? ['leak.txt'] : []), diff: async () => '' }

  const { verdict } = await reviewChange(verifier, fakeProject(['src/a.ts']), tree, input)

  expect(verdict).toMatchObject({ status: 'inconclusive', moved: ['leak.txt'] })
})

/** A first review that rejects with a lens blocker, one of the verifier refuted. */
async function rejected(fake: ReturnType<typeof reviewers>) {
  const { verdict } = await review(fake.verifier)
  expect(verdict.status).toBe('rejected')
  return verdict
}

const oneRefuted = (changed: Parameters<typeof reviewers>[0] = {}) =>
  reviewers({
    verify: { ...choosing('resilience'), findings: [blocker] },
    lenses: { resilience: [lensBlocker] },
    refuter: outcomes(['B1', 'refuted', 'guarded in the router'], ['B2', 'corroborated']),
    ...changed,
  })

test('a correction is checked by the validator, with no lens nor refuter, and what the lenses did stays shown', async () => {
  const fake = oneRefuted()
  const first = await rejected(fake)

  const result = await review(fake.verifier, { first })

  expect([fake.fakes.verify.requests.length, fake.fakes.resilience.requests.length, fake.fakes.refuter.requests.length]).toEqual([1, 1, 1])
  const [request] = fake.fakes.validator.requests
  expect(request).toMatchObject({ access: 'read', maxTurns: 12, readBudget: 60_000, about: 'second look' })
  expect(request!.prompt).toContain('B1. No timeout')
  expect(request!.prompt).not.toContain('No owner check')
  expect(request!.instructions).not.toContain('lensesReason')
  expect(names(result)).toEqual(['review-validator'])
  expect(result.tokens).toEqual(spent(1))
  expect(result.verdict.status).toBe('approved')
  expect(result.verdict.lenses).toEqual(first.lenses!)
  expect(result.verdict.findings).toMatchObject([{ problem: 'No owner check', severity: 'advisory', refuted: 'guarded in the router' }])
})

test('a blocker that stands keeps the lens that found it, and the refuted one is shown once after two checks', async () => {
  const unfixed = { requirements: [{ ...met, id: 'B1', verdict: 'unmet' }], findings: [] }
  const fake = oneRefuted({ validator: unfixed })
  const second = (await review(fake.verifier, { first: await rejected(fake) })).verdict

  const { verdict } = await review(fake.verifier, { first: second })

  expect(verdict.status).toBe('rejected')
  expect(verdict.findings.map(({ problem, lens, refuted }) => [problem, lens, Boolean(refuted)])).toEqual([
    ['No timeout', 'resilience', false],
    ['No owner check', undefined, true],
  ])
})

test('a lens that failed is not turned into an approval by the check of a correction', async () => {
  const fake = reviewers({
    verify: { ...choosing('risk', 'readability'), findings: [blocker] },
    runners: { risk: broken() },
    refuter: outcomes(['B1', 'corroborated']),
  })

  const { verdict } = await review(fake.verifier, { first: await rejected(fake) })

  expect(verdict.status).toBe('inconclusive')
  expect(verdict.lenses?.failed).toEqual([{ lens: 'risk', error: 'limitTurns' }])
})

test('without a validator the check of a correction is by the verifier, under its name', async () => {
  const runner = fakeRunner({ ...approval, findings: [blocker] }, fixed('B1'))
  const verifier: Verifier = { runner: runner.runner, maxTurns: 12 }

  const result = await review(verifier, { first: await rejected({ verifier, fakes: {} as never, asked: () => [] }) })

  expect(names(result)).toEqual(['verify'])
  expect(runner.requests).toHaveLength(2)
})

test('the copy of the first review is for the verifier, and that of a correction for the validator', async () => {
  const fake = oneRefuted()
  const closed: number[] = []
  const roles = copying(fake.verifier, 0, closed)
  const first = await rejected(fake)

  await review(fake.verifier, { first, from: 'abc123' })

  expect(roles.map(([from, role]) => [from, role])).toEqual([
    [undefined, undefined],
    ['abc123', 'validation'],
  ])
  expect(fake.fakes.validator.requests[0]!.access).toBe('probe')
  expect(closed).toEqual([1, 1])
})

test('a signal stops every agent of a review and of its copy', async () => {
  const signal = new AbortController().signal
  const fake = oneRefuted()
  const roles = copying(fake.verifier, 0)
  const verifier = stoppableVerifier(fake.verifier, signal)

  const first = (await review(verifier)).verdict
  await review(verifier, { first })

  for (const one of [fake.fakes.verify, fake.fakes.resilience, fake.fakes.refuter, fake.fakes.validator]) expect(one.requests[0]!.signal).toBe(signal)
  expect(roles.map(([, role]) => role)).toEqual([undefined, 'validation'])

  const reading = oneRefuted()
  await review(stoppableVerifier(reading.verifier, signal), { first: (await review(stoppableVerifier(reading.verifier, signal))).verdict })
  expect(reading.fakes.validator.requests[0]!.signal).toBe(signal)
})

test('stopped after the verifier, no lens starts and it is not approved', async () => {
  const stop = new AbortController()
  const verify = fakeRunner(choosing(...LENSES))
  const aborting: AgentRunner = {
    async run(request) {
      const response = await verify.runner.run(request)
      stop.abort()
      return response
    },
  }
  const fake = reviewers({ runners: { verify: { runner: aborting, requests: verify.requests } } })

  const result = await review(stoppableVerifier(fake.verifier, stop.signal))

  expect(fake.asked()).toEqual([])
  expect(result.verdict.status).toBe('inconclusive')
  expect(result.verdict.lenses).toMatchObject({ ran: [], failed: LENSES.map((lens) => ({ lens, error: 'Stopped.' })) })
  expect(names(result)).toEqual(['verify'])
})

test('stopped while the lenses read, no further lens nor the refuter starts', async () => {
  const stop = new AbortController()
  const gates: (() => void)[] = []
  let started = 0
  const waiting: AgentRunner = {
    async run(request) {
      started++
      await new Promise<void>((done) => gates.push(done))
      return { data: request.schema.parse({ findings: [lensBlocker] }) as never, tokens: FAKE_TOKENS, turns: 1 }
    },
  }
  const fake = reviewers({ verify: choosing(...LENSES) })
  fake.verifier.lenses = { risk: waiting, resilience: waiting, readability: waiting, reliability: waiting }

  const pending = review(stoppableVerifier(fake.verifier, stop.signal))
  await Bun.sleep(5)
  stop.abort()
  for (const open of gates) open()
  const { verdict } = await pending

  expect(started).toBe(3)
  expect(fake.fakes.refuter.requests).toHaveLength(0)
  expect(verdict.lenses?.failed).toEqual([{ lens: 'reliability', error: 'Stopped.' }])
  expect(verdict.status).toBe('rejected')
})

test('a lens nobody has is left out, and the review is not lost', () => {
  const report = (lenses: string[]) => Review.parse({ requirements: [], findings: [], lenses, lensesReason: 'a guard' })

  expect(chosenLenses(report(['security', 'risk', 'risk']))).toEqual({ lenses: ['risk'], reason: 'a guard' })
  expect(chosenLenses(report(['security'])).lenses).toEqual([...LENSES])
})

test('names and ids count whatever their case', async () => {
  expect(chosenLenses({ lenses: ['Risk', ' reliability'], lensesReason: 'a guard' }).lenses).toEqual(['risk', 'reliability'])

  const { verifier } = disputed(outcomes(['B1', 'refuted'], ['b1', 'corroborated'], ['B2', 'refuted']))
  expect((await review(verifier)).verdict.status).toBe('rejected')
})

test('a cut diff is not approved, even with every blocker refuted', async () => {
  const { verifier } = disputed(outcomes(['B1', 'refuted'], ['B2', 'refuted']))

  expect((await review(verifier, {}, { diff: 'x'.repeat(60_001) })).verdict.status).toBe('inconclusive')
})

test('stopped after the last lens, the refuter does not start and the blocker stands', async () => {
  const stop = new AbortController()
  const fake = reviewers({ verify: choosing('risk'), lenses: { risk: [lensBlocker] } })
  const inner = fake.fakes.risk.runner
  fake.verifier.lenses!.risk = {
    async run(request) {
      const response = await inner.run(request)
      stop.abort()
      return response
    },
  }

  const { verdict } = await review(stoppableVerifier(fake.verifier, stop.signal))

  expect(fake.fakes.refuter.requests).toHaveLength(0)
  expect(verdict.status).toBe('rejected')
})

test('a validator that fails leaves the blocker and its tokens are counted', async () => {
  const fake = oneRefuted()
  const first = await rejected(fake)
  fake.verifier.validator = broken('validator broke').runner

  const result = await review(fake.verifier, { first })

  expect(result.verdict).toMatchObject({ status: 'rejected', error: 'validator broke' })
  expect(names(result)).toEqual(['review-validator'])
  expect(result.tokens).toEqual(spent(1))
})

test('after a lens that breaks no other starts, and the review ends once those at work do', async () => {
  let release = () => {}
  let ended = false
  const slow: AgentRunner = {
    async run(request) {
      await new Promise<void>((done) => (release = done))
      ended = true
      return { data: request.schema.parse({ findings: [] }) as never, tokens: FAKE_TOKENS, turns: 1 }
    },
  }
  const fake = reviewers({ verify: choosing(...LENSES) })
  fake.verifier.lenses!.risk = {
    async run() {
      throw new Error('a bug')
    },
  }
  fake.verifier.lenses!.resilience = slow

  const result = review(fake.verifier).then(
    () => 'ended',
    (error: Error) => `${error.message}, ended: ${ended}`,
  )
  await Bun.sleep(5)
  release()

  expect(await result).toBe('a bug, ended: true')
  expect(fake.fakes.reliability.requests).toHaveLength(0)
})
