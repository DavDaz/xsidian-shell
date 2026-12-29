import { expect, test } from 'bun:test'
import { AgentError } from '../src/core/errors.ts'
import { recheck, reviewChange, verify, type ProbeCopy, type Verifier, type VerifyInput } from '../src/core/phases/verify.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'

const input: VerifyInput = {
  context: 'NOTES',
  asked: 'Request:\nadd a route',
  requirements: [
    { id: 'S1', text: 'It lists budgets' },
    { id: 'S2', text: 'Only the owner can see them' },
  ],
  risks: 'item 2 (permissions)',
  checks: [{ command: 'bun test', status: 'passed' }],
  files: ['src/a.ts', 'src/deleted.ts'],
  diff: '-if (!owner) throw\n',
}
const met = (id: string) => ({ id, verdict: 'met', reason: 'seen' })
const all = [met('S1'), met('S2')]
const finding = { file: 'src/a.ts', line: 3, problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' }

function run(reply: unknown, changed: Partial<VerifyInput> = {}) {
  const fake = fakeRunner(reply)
  return { fake, result: verify(fake.runner, fakeProject(['src/a.ts']), { ...input, ...changed }, 12) }
}

test('a clean agent reads only, and gets what was asked, the risks, the checks and the diff', async () => {
  const { fake, result } = run({ requirements: all, findings: [] })

  const response = await result

  expect(fake.requests[0]).toMatchObject({ access: 'read', maxTurns: 12, readBudget: 60_000 })
  expect(fake.requests[0]?.instructions).toContain('only the part')
  for (const part of ['NOTES', 'add a route', 'S2. Only the owner', 'item 2 (permissions)', 'passed: bun test', 'src/deleted.ts', '-if (!owner) throw']) {
    expect(fake.requests[0]?.prompt).toContain(part)
  }
  expect(response.verdict.status).toBe('approved')
  expect(response.tokens).toEqual(FAKE_TOKENS)
  expect(response.turns).toBe(3)
})

test('the reviewer is told that the risk list does not limit what it reports', async () => {
  const { fake, result } = run({ requirements: all, findings: [] })

  await result

  const instructions = fake.requests[0]?.instructions
  expect(instructions).toContain('optional field')
  expect(instructions).toContain('it does not limit what you report')
  expect(instructions).not.toContain('short look')
  // Without a copy there is nothing to compare by running.
  expect(instructions).not.toContain('in both folders')
})

test.each([
  ['a blocker', { requirements: all, findings: [finding] }, 'rejected'],
  ['an unmet requirement without a finding', { requirements: [met('S1'), { ...met('S2'), verdict: 'unmet' }], findings: [] }, 'rejected'],
  ['an advisory finding', { requirements: all, findings: [{ ...finding, severity: 'advisory' }] }, 'approved'],
  ['a finding on a file that does not exist', { requirements: all, findings: [{ ...finding, file: 'src/ghost.ts' }] }, 'approved'],
  ['a finding on a file the change deleted', { requirements: all, findings: [{ ...finding, file: './src/deleted.ts' }] }, 'rejected'],
  ['a requirement not checked', { requirements: [met('S1'), { ...met('S2'), verdict: 'not_checked' }], findings: [] }, 'inconclusive'],
  ['a requirement left out', { requirements: [met('S1')], findings: [] }, 'inconclusive'],
  ['the same requirement twice, once unmet', { requirements: [...all, { ...met('S2.'), verdict: 'unmet' }], findings: [] }, 'rejected'],
])('the code decides: %s', async (_, reply, status) => {
  expect((await run(reply).result).verdict.status).toBe(status as never)
})

test('it says which files are not there and which requirements were left out', async () => {
  const { verdict } = await run({ requirements: [met('S1')], findings: [{ ...finding, file: 'src/ghost.ts' }] }).result

  expect(verdict.findings[0]?.exists).toBe(false)
  expect(verdict.requirements.map((one) => [one.id, one.verdict])).toEqual([
    ['S1', 'met'],
    ['S2', 'not_checked'],
  ])
})

test('a diff that does not fit is cut, and then nothing is approved', async () => {
  const { fake, result } = run({ requirements: all, findings: [] }, { diff: `${'x'.repeat(60_000)}END` })

  const { verdict } = await result

  expect(fake.requests[0]?.prompt).not.toContain('END')
  expect(fake.requests[0]?.prompt).toContain('cut')
  expect(verdict).toMatchObject({ status: 'inconclusive', cut: true })
})

test('a verifier that fails never approves, and its tokens are kept', async () => {
  const runner = {
    run: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS, 12)
    },
  }

  const { verdict, tokens, turns } = await verify(runner, fakeProject(), input, 12)

  expect(verdict).toMatchObject({ status: 'inconclusive', error: 'limitTurns' })
  expect(verdict.requirements.map((one) => one.verdict)).toEqual(['not_checked', 'not_checked'])
  expect([tokens, turns]).toEqual([FAKE_TOKENS, 12])
})

async function rejected() {
  const reply = { requirements: [met('S1'), { ...met('S2'), verdict: 'unmet' }], findings: [finding] }
  return (await run(reply).result).verdict
}

test('the second check asks only about what blocked', async () => {
  const first = await rejected()
  const fake = fakeRunner({ requirements: [met('S2'), met('B1')], findings: [] })

  const { verdict } = await recheck(fake.runner, fakeProject(['src/a.ts']), input, first, 12)

  expect(fake.requests[0]?.prompt).toContain('B1. No owner check')
  expect(fake.requests[0]?.prompt).toContain('S2. Only the owner')
  expect(fake.requests[0]?.prompt).not.toContain('S1. It lists budgets')
  expect(verdict.status).toBe('approved')
  expect(verdict.requirements.map((one) => [one.id, one.verdict])).toEqual([
    ['S1', 'met'],
    ['S2', 'met'],
  ])
  expect(verdict.findings).toEqual([])
})

test('the second check is told to look at the correction only, and which tests the first review wrote', async () => {
  const wrote = { command: 'bun test x', requirements: ['S2'], content: 'TEST', passed: false }
  const tests = [{ ...wrote, path: 'test/owner.test.ts' }, { ...wrote, path: 'test/name.test.ts', advisory: true as const }]
  const first = { ...(await rejected()), tests }
  const fake = fakeRunner({ requirements: [met('S2'), met('B1')], findings: [] })

  await recheck(fake.runner, fakeProject(['src/a.ts']), input, first, 12)

  const prompt = fake.requests[0]?.prompt
  expect(prompt).toContain('check of a correction')
  expect(prompt).toContain('what the correction could have broken')
  expect(prompt).toContain('test/owner.test.ts')
  // The correction was not given it.
  expect(prompt).not.toContain('test/name.test.ts')
})

test('the second check names no test when the first review wrote none, and the first check is not called one', async () => {
  const first = await rejected()
  const fake = fakeRunner({ requirements: [met('S2'), met('B1')], findings: [] })
  const firstCheck = run({ requirements: all, findings: [] })

  await recheck(fake.runner, fakeProject(['src/a.ts']), input, first, 12)
  await firstCheck.result

  expect(fake.requests[0]?.prompt).not.toContain('previous review wrote')
  expect(firstCheck.fake.requests[0]?.prompt).not.toContain('check of a correction')
})

test.each([
  ['a blocker is not fixed', { requirements: [met('S2'), { ...met('B1'), verdict: 'unmet' }], findings: [] }],
  ['a blocker is not confirmed', { requirements: [met('S2')], findings: [] }],
  ['a requirement is still unmet', { requirements: [{ ...met('S2'), verdict: 'unmet' }, met('B1')], findings: [] }],
  ['the fix broke something', { requirements: [met('S2'), met('B1')], findings: [{ ...finding, problem: 'Now it throws' }] }],
])('still rejected when %s', async (_, reply) => {
  const first = await rejected()

  const { verdict } = await recheck(fakeRunner(reply).runner, fakeProject(['src/a.ts']), input, first, 12)

  expect(verdict.status).toBe('rejected')
})

test('still rejected when the second check fails, with the first blockers standing', async () => {
  const first = await rejected()
  const runner = {
    run: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS)
    },
  }

  const { verdict } = await recheck(runner, fakeProject(['src/a.ts']), input, first, 12)

  expect(verdict).toMatchObject({ status: 'rejected', error: 'limitTurns' })
  expect(verdict.findings.map((one) => one.problem)).toEqual(['No owner check'])
})

test.each([
  ['a blocker is still there', { requirements: [met('S2'), { ...met('B1'), verdict: 'unmet' }], findings: [] }, true],
  ['a requirement is still unmet', { requirements: [{ ...met('S2'), verdict: 'unmet' }, met('B1')], findings: [] }, true],
  ['it cannot tell', { requirements: [met('S2'), { ...met('B1'), verdict: 'not_checked' }], findings: [] }, false],
  ['only something new blocks', { requirements: [met('S2'), met('B1')], findings: [{ ...finding, problem: 'Now it throws' }] }, false],
])('the same problem persists when %s', async (_, reply, persists) => {
  const first = await rejected()

  const { verdict } = await recheck(fakeRunner(reply).runner, fakeProject(['src/a.ts']), input, first, 12)

  expect(Boolean(verdict.persists)).toBe(persists)
})

test('a blocker that stands says why it is still there', async () => {
  const first = await rejected()
  const reply = { requirements: [met('S2'), { id: 'B1', verdict: 'unmet', reason: 'the check is on the wrong route' }], findings: [] }

  const { verdict } = await recheck(fakeRunner(reply).runner, fakeProject(['src/a.ts']), input, first, 12)

  expect(verdict.findings).toMatchObject([{ problem: 'No owner check', after: 'the check is on the wrong route' }])
})

test('a fix does not approve what the first check could not tell', async () => {
  const reply = { requirements: [{ ...met('S1'), verdict: 'not_checked' }, met('S2')], findings: [finding] }
  const first = (await run(reply).result).verdict

  const { verdict } = await recheck(fakeRunner({ requirements: [met('B1')], findings: [] }).runner, fakeProject(['src/a.ts']), input, first, 12)

  expect(verdict.status).toBe('inconclusive')
})

test('the limit of the diff can be raised, and past it nothing is approved', async () => {
  const fits = run({ requirements: all, findings: [] }, { diff: `${'x'.repeat(60_000)}END`, maxDiff: 100_000 })
  expect((await fits.result).verdict.status).toBe('approved')
  expect(fits.fake.requests[0]?.prompt).toContain('END')

  const cut = run({ requirements: all, findings: [] }, { diff: `${'x'.repeat(100_000)}END`, maxDiff: 100_000 })
  expect((await cut.result).verdict).toMatchObject({ status: 'inconclusive', cut: true })
  expect(cut.fake.requests[0]?.prompt).not.toContain('END')
})

const probe = { path: 'test/owner.test.ts', command: 'bun test test/owner.test.ts', requirements: ['S2'] }
const reply = { requirements: all, findings: [], tests: [probe] }

/** A copy where each command ends as `exits` says, and the others are refused. `files` are the ones found in it. */
function copying({
  answer = reply as unknown,
  exits = { [probe.command]: 1 } as Record<string, number>,
  files = { [probe.path]: 'TEST' } as Record<string, string>,
} = {}) {
  const inCopy = fakeRunner(answer)
  const closed: number[] = []
  const froms: (string | undefined)[] = []
  const ran: string[] = []
  const copy: ProbeCopy = {
    runner: inCopy.runner,
    folder: '/tmp/probe',
    work: '/tmp/probe/work',
    baseline: '/tmp/probe/baseline',
    read: async (path) => files[path],
    run: async (command) => (ran.push(command), exits[command]),
    close: async () => void closed.push(1),
  }
  const reading = fakeRunner(answer)
  const verifier: Verifier = { runner: reading.runner, maxTurns: 12, probeTurns: 20, probing: async (from) => (froms.push(from), copy) }
  return { verifier, inCopy, reading, closed, froms, ran }
}

/** A tree whose changes go through the given states, one each time it is looked at. */
function tree(...states: Record<string, string>[]) {
  let looked = 0
  let current = states[0] ?? {}
  return {
    changes: async () => {
      current = states[Math.min(looked++, states.length - 1)] ?? {}
      return Object.keys(current)
    },
    diff: async (except: string[] = []) =>
      Object.entries(current)
        .filter(([file]) => !except.includes(file))
        .map(([file, content]) => `${file}:${content};`)
        .join(''),
  }
}

const review = (fake: ReturnType<typeof copying>, workspace = tree({ 'src/a.ts': 'x' }), from?: string) =>
  reviewChange(fake.verifier, fakeProject(['src/a.ts']), workspace, input, { from })

test('in a copy the reviewer may run commands, and is told where the project was before', async () => {
  const fake = copying()

  const { verdict } = await review(fake, undefined, 'abc123')

  const [request] = fake.inCopy.requests
  expect(request).toMatchObject({ access: 'probe', maxTurns: 20 })
  expect(request?.instructions).toContain('18 turns')
  expect(request?.instructions).toContain('straight into a test file')
  expect(request?.instructions).toContain('nothing outside this folder')
  expect(request?.instructions).toContain('sets no variables')
  expect(request?.instructions).toContain('a file of its own')
  expect(request?.instructions).toContain('Leave out every case that a test of the project already checks')
  expect(request?.instructions).toContain('A case that fails is never left out')
  expect(request?.instructions).toContain('in both folders')
  expect(request?.instructions).toContain('Do not delete your temporary folders')
  expect(request?.prompt).toContain('/tmp/probe/baseline')
  expect(request?.instructions).toContain('temporary copy')
  expect(request?.instructions).not.toContain('You change nothing')
  expect([fake.froms, fake.closed, fake.reading.requests.length]).toEqual([['abc123'], [1], 0])
  expect(verdict.unprobed).toBeUndefined()
})

test('the program runs each test it proposes in the copy, and reads it from there', async () => {
  const fake = copying()

  const { verdict } = await review(fake)

  expect(fake.ran).toEqual([probe.command])
  expect(verdict.tests).toEqual([{ ...probe, content: 'TEST', passed: false }])
  expect(verdict.testsLeft).toBeUndefined()
})

test.each([
  ['it failed and shows an advisory finding', 'advisory', 1, true],
  ['it passed', 'advisory', 0, undefined],
  ['it shows a blocker', 'blocker', 1, undefined],
  ['the reviewer did not say', undefined, 1, undefined],
])('a test is marked advisory only when it failed and shows one: %s', async (_, failure, exitCode, advisory) => {
  const answer = { ...reply, tests: [{ ...probe, failure }] }

  const { verdict } = await review(copying({ answer, exits: { [probe.command]: exitCode } }))

  expect(verdict.tests?.[0]?.advisory).toBe(advisory as true | undefined)
})

/** A proposed command that would run, so only the program can refuse it. */
const commanded = (command: string) => ({ answer: { ...reply, tests: [{ ...probe, command }] }, exits: { [command]: 0 } })

test.each([
  ['its command does not run', { exits: {} }],
  ['its command cannot start', { exits: { [probe.command]: 127 } }],
  ['its file is not in the copy', { files: {} }],
  ['its command only works in the copy', { answer: { ...reply, tests: [{ ...probe, command: 'cd /tmp/probe/work && bun test x' }] } }],
  ['its command sets a variable', commanded('DATABASE_URL=postgres://u:p@localhost/db_test bun test x')],
  ['its command sets a variable further on', commanded('cd api && env PORT=1 bun test x')],
])('a test is left out when %s', async (_, options) => {
  const { verdict } = await review(copying(options))

  expect(verdict.tests).toBeUndefined()
  expect(verdict.testsLeft).toEqual(['test/owner.test.ts'])
})

test('only 5 tests of 20,000 characters in all are run and kept', async () => {
  const many = Array.from({ length: 7 }, (_, index) => ({ path: `t${index}.ts`, command: `run ${index}`, requirements: [] }))
  const fake = copying({
    answer: { ...reply, tests: many },
    exits: Object.fromEntries(many.map(({ command }, index) => [command, index === 0 ? 0 : 1])),
    files: Object.fromEntries(many.map(({ path }, index) => [path, index === 1 ? 'x'.repeat(20_000) : 'x'])),
  })

  const { verdict } = await review(fake)

  expect(verdict.tests?.map((one) => one.path)).toEqual(['t0.ts', 't2.ts', 't3.ts', 't4.ts', 't5.ts'])
  expect(verdict.tests?.map((one) => one.passed)).toEqual([true, false, false, false, false])
  expect(verdict.testsLeft).toEqual(['t1.ts', 't6.ts'])
  expect(fake.ran).toHaveLength(5)
})

test('without a copy the review only reads, and says why', async () => {
  const fake = copying()
  fake.verifier.probing = async () => {
    throw new Error('no space')
  }

  const { verdict } = await review(fake)

  expect(fake.reading.requests[0]).toMatchObject({ access: 'read', maxTurns: 12 })
  expect(verdict).toMatchObject({ status: 'approved', unprobed: 'no space' })
  expect(verdict.tests).toBeUndefined()
})

test('a change to the real project during the review makes it inconclusive and names the files', async () => {
  const fake = copying()

  const { verdict } = await review(fake, tree({ 'src/a.ts': 'x' }, { 'src/a.ts': 'y', 'leak.txt': 'z' }))

  expect(verdict.status).toBe('inconclusive')
  expect(verdict.moved).toEqual(['leak.txt', 'src/a.ts'])
})

test('the copy is closed when the reviewer fails', async () => {
  const fake = copying()
  fake.verifier.probing = async () => ({
    runner: {
      run: async () => {
        throw new Error('boom')
      },
    },
    folder: '/tmp/probe',
    work: '/tmp/probe/work',
    baseline: '/tmp/probe/baseline',
    read: async () => undefined,
    run: async () => undefined,
    close: async () => void fake.closed.push(1),
  })

  await expect(review(fake)).rejects.toThrow('boom')
  expect(fake.closed).toEqual([1])
})

test('after a correction the tests of the first review are still known', async () => {
  const first = (await review(copying({ answer: { ...reply, requirements: [met('S1'), { ...met('S2'), verdict: 'unmet' }] } }))).verdict

  const { verdict } = await recheck(fakeRunner({ requirements: [met('S2')], findings: [] }).runner, fakeProject(['src/a.ts']), input, first, 12)

  expect(verdict.status).toBe('approved')
  expect(verdict.tests).toEqual(first.tests)
})

test('the report is in the language of the request, which a large change keeps in its log', async () => {
  const { fake, result } = run({ requirements: all, findings: [] })

  await result

  const instructions = fake.requests[0]?.instructions
  expect(instructions).toContain('in the language of their request')
  expect(instructions).toContain('Log of the feature document')
  expect(instructions).not.toContain('Answer in English')
})
