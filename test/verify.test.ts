import { expect, test } from 'bun:test'
import { AgentError } from '../src/core/errors.ts'
import { recheck, verify, type VerifyInput } from '../src/core/phases/verify.ts'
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
