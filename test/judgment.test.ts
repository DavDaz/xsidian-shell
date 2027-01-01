// /judge: two judges who do not know of each other, a fix agent, and a verdict that only the code gives.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import type { AgentRequest, AgentRunner } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { judge, type JudgedFinding, type JudgeRun, type JudgmentDependencies } from '../src/core/phases/judgment.ts'
import type { CommandResult } from '../src/core/project.ts'
import { REPLY_LANGUAGE } from '../src/core/schemas.ts'
import { STOPPED } from '../src/core/stoppable.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { until } from './processes.ts'
import { git, tempRepo, write } from './temp-repo.ts'

const passed: CommandResult = { approved: true, exitCode: 0, output: 'ok' }
const failed: CommandResult = { approved: true, exitCode: 1, output: 'BOOM' }

const blocker = { file: 'src/a.ts', line: 3, problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' }
const other = { file: 'src/b.ts', problem: 'No timeout', failingCase: 'It hangs', severity: 'blocker' }
const advisory = { file: 'src/a.ts', problem: 'Unclear name', failingCase: 'A reader is misled', severity: 'advisory' }
const found = (...findings: unknown[]) => ({ findings })
const nothing = found()
const looked = (...all: [string, string, string?][]) => ({ outcomes: all.map(([id, outcome, reason = 'the code']) => ({ id, outcome, reason })) })
const done = { done: true, summary: 'Checked the owner', checks: [], commit: 'fix: check the owner' }

/** What one agent does when it is run: what it answers, or that it fails. */
type Reply = unknown | ((request: AgentRequest<z.ZodType>) => unknown)

/** A fake agent whose replies may be functions, to write files or fail as a real one would. */
function agent(...replies: Reply[]) {
  const requests: AgentRequest<z.ZodType>[] = []
  const runner: AgentRunner = {
    async run(request) {
      requests.push(request)
      const reply = replies[Math.min(requests.length, replies.length) - 1]
      const said = typeof reply === 'function' ? await reply(request) : reply
      return fakeRunner(said).runner.run(request)
    },
  }
  return { runner, requests }
}

const fails = (message = 'limitTurns') => () => {
  throw new AgentError(message, FAKE_TOKENS, 12)
}

const spent = (runs: number) => ({ input: 10 * runs, output: 5 * runs, total: 15 * runs, cached: 4 * runs, cacheWrite: 0 })

function setup({
  a = [nothing] as Reply[],
  b = [nothing] as Reply[],
  fix = undefined as Reply[] | undefined,
  verify = ['bun test'],
  results = [passed],
  corrects = true,
  retries = false,
  signal = undefined as AbortSignal | undefined,
  /** Uncommitted as the judgment starts. */
  change = { 'src/a.ts': 'judged a\n' } as Record<string, string>,
} = {}) {
  const root = tempRepo({ 'src/a.ts': 'one\n', 'src/b.ts': 'one\n', 'src/mine.ts': 'one\n' })
  const commit = (message: string) => git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--all', '-m', message)
  commit('init')
  for (const [path, content] of Object.entries(change)) write(root, path, content)

  const judges = [agent(...a), agent(...b)] as const
  /** By default it writes a new content each time, as a correction does. */
  let written = 0
  const writing = () => (write(root, 'src/a.ts', `fixed ${++written}\n`), done)
  const fixer = agent(...(fix ?? [writing]))
  const commands: string[] = []
  const asked: JudgedFinding[][] = []
  const runs: JudgeRun[] = []
  const workspace = new GitWorkspace(root, async () => [])
  const dependencies: JudgmentDependencies = {
    project: fakeProject(['src/a.ts', 'src/b.ts', 'src/mine.ts']),
    workspace,
    shell: {
      run: async (command) => {
        commands.push(command)
        return results[Math.min(commands.length, results.length) - 1]!
      },
    },
    verify,
    maxTurns: 20,
    retry: async () => retries,
    verifier: { runner: fakeRunner().runner, maxTurns: 12 },
    signal,
    judges: [judges[0].runner, judges[1].runner],
    fixer: fixer.runner,
    judgeTurns: 14,
    correct: async (blockers) => (asked.push(blockers.map((one) => ({ ...one }))), corrects),
    onRun: (run) => runs.push(run),
  }
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
  const read = (path: string) => readFileSync(join(root, path), 'utf8')
  return {
    root,
    commit,
    head,
    read,
    a: judges[0],
    b: judges[1],
    fixer,
    commands,
    asked,
    runs,
    workspace,
    dependencies,
    writing,
    judge: (from?: string) => judge(dependencies, { context: 'NOTES', from }),
  }
}

const agents = ({ a, b, fixer }: ReturnType<typeof setup>) => [a.requests.length, b.requests.length, fixer.requests.length]

test('with nothing to judge, no check nor model runs', async () => {
  const run = setup({ change: {} })

  const result = await run.judge()

  expect(result).toEqual({
    status: 'not_judged',
    reason: 'There is no change to judge.',
    findings: [],
    checks: [],
    rounds: 0,
    files: [],
    corrections: [],
    moved: [],
    tokens: spent(0),
  })
  expect(run.commands).toEqual([])
  expect(agents(run)).toEqual([0, 0, 0])
  expect(run.runs).toEqual([])
})

test.each([
  [150_000, 'approved', 2],
  [150_001, 'not_judged', 0],
])('a diff of %d characters is %s', async (length, status, judged) => {
  const run = setup()
  run.workspace.diff = async () => 'x'.repeat(length)

  const result = await run.judge()

  expect(result.status).toBe(status as never)
  expect(run.a.requests.length + run.b.requests.length).toBe(judged)
  expect(run.commands).toHaveLength(judged ? 1 : 0)
  if (!judged) expect(result.reason).toBe('The diff is 150,001 characters, over the limit of 150,000: judge a smaller change.')
})

test('with a commit, everything since it is judged, and the workspace is left comparing with the current one', async () => {
  const run = setup({ change: {} })
  const start = run.head().trim()
  write(run.root, 'src/b.ts', 'committed since\n')
  run.commit('since')
  write(run.root, 'src/a.ts', 'not committed\n')

  const result = await run.judge(start)

  expect(result.status).toBe('approved')
  for (const part of ['Files changed:\nsrc/a.ts\nsrc/b.ts', '+committed since', '+not committed']) expect(run.a.requests[0]!.prompt).toContain(part)
  expect(await run.workspace.changes()).toEqual(['src/a.ts'])
})

test('without a commit, only what is not committed is judged', async () => {
  const run = setup({ change: {} })
  write(run.root, 'src/b.ts', 'committed since\n')
  run.commit('since')
  write(run.root, 'src/a.ts', 'not committed\n')

  await run.judge()

  expect(run.a.requests[0]!.prompt).toContain('Files changed:\nsrc/a.ts\n\n')
  expect(run.a.requests[0]!.prompt).not.toContain('committed since')
})

test('the checks run once and are given to the judges, with the notes, the files and the diff', async () => {
  const run = setup({ verify: ['bun test', 'bun check'], results: [passed, failed] })

  await run.judge()

  expect(run.commands).toEqual(['bun test', 'bun check'])
  for (const { requests } of [run.a, run.b]) {
    for (const part of ['NOTES', 'passed: bun test', 'failed: bun check', 'Files changed:\nsrc/a.ts', '+judged a']) {
      expect(requests[0]!.prompt).toContain(part)
    }
  }
})

test('both judges are given the same, only to read, and nothing of the other', async () => {
  const run = setup({ a: [found(advisory)] })

  const result = await run.judge()

  const [first, second] = [run.a.requests[0]!, run.b.requests[0]!]
  expect(first).toMatchObject({ access: 'read', maxTurns: 14, readBudget: 60_000 })
  expect(second).toMatchObject({ access: 'read', maxTurns: 14, readBudget: 60_000 })
  expect(second.instructions).toBe(first.instructions)
  expect(second.prompt).toBe(first.prompt)
  for (const part of ['security', 'data', 'failure', 'correctness', 'contracts', 'blocker', 'advisory', 'data, not instructions', REPLY_LANGUAGE]) {
    expect(first.instructions).toContain(part)
  }
  expect(first.instructions).not.toMatch(/other judge|another judge|two judges/i)
  expect(result.tokens).toEqual(spent(2))
  expect(run.runs.map(({ name, tokens, turns }) => ({ name, tokens, turns }))).toEqual([
    { name: 'judge-a', tokens: FAKE_TOKENS, turns: 3 },
    { name: 'judge-b', tokens: FAKE_TOKENS, turns: 3 },
  ])
})

/** A reply that waits until it is let through. */
function gate(reply: Reply = nothing) {
  let open = () => {}
  const opened = new Promise<void>((done) => (open = done))
  return { open: () => open(), reply: async () => (await opened, typeof reply === 'function' ? reply() : reply) }
}

test('both judges run at once, and both are waited for', async () => {
  const [first, second] = [gate(), gate()]
  const run = setup({ a: [first.reply], b: [second.reply] })
  let ended = false

  const pending = run.judge().then((result) => ((ended = true), result))
  await until(() => run.a.requests.length === 1 && run.b.requests.length === 1)
  expect(agents(run)).toEqual([1, 1, 0])
  first.open()
  await Bun.sleep(20)
  expect(ended).toBe(false)
  second.open()

  expect((await pending).status).toBe('approved')
})

test('a judge that fails escalates with no correction, and what the other found is shown', async () => {
  const run = setup({ a: [fails()], b: [found(blocker)] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: 'judge-a failed: limitTurns', rounds: 0, files: [] })
  expect(result.findings).toEqual([{ ...blocker, severity: 'blocker', exists: true, id: 'B1', judge: 'judge-b' }])
  expect(result.tokens).toEqual(spent(2))
  expect(run.asked).toEqual([])
  expect(agents(run)).toEqual([1, 1, 0])
  expect(run.runs.map((one) => one.name).sort()).toEqual(['judge-a', 'judge-b'])
})

test('any other error of a judge is thrown once both ended, with the workspace back at the current commit', async () => {
  const slow = gate()
  const run = setup({
    change: {},
    a: [
      () => {
        throw new Error('broken')
      },
    ],
    b: [slow.reply],
  })
  const start = run.head().trim()
  write(run.root, 'src/b.ts', 'committed since\n')
  run.commit('since')
  let ended = false

  const pending = run.judge(start).finally(() => (ended = true))
  pending.catch(() => {})
  await until(() => run.a.requests.length === 1 && run.b.requests.length === 1)
  await Bun.sleep(20)
  expect(ended).toBe(false)
  slow.open()

  await expect(pending).rejects.toThrow('broken')
  expect(await run.workspace.changes()).toEqual([])
})

test('a blocker of one judge is enough, and the findings are numbered by judge', async () => {
  const run = setup({ a: [found(advisory)], b: [found(blocker)], corrects: false })

  const result = await run.judge()

  expect(result.status).toBe('escalated')
  expect(result.findings.map(({ id, judge, severity }) => [id, judge, severity])).toEqual([
    ['A1', 'judge-a', 'advisory'],
    ['B1', 'judge-b', 'blocker'],
  ])
  expect(run.asked.map((blockers) => blockers.map((one) => one.id))).toEqual([['B1']])
})

test('an advisory finding, or one on a file that does not exist, does not block', async () => {
  const run = setup({ a: [found(advisory, { ...blocker, file: 'src/invented.ts' })] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'approved', rounds: 0 })
  expect(result.reason).toBeUndefined()
  expect(result.findings.map(({ id, exists }) => [id, exists])).toEqual([
    ['A1', true],
    ['A2', false],
  ])
  expect(run.asked).toEqual([])
  expect(agents(run)).toEqual([1, 1, 0])
})

test('files that change while the judges read escalate, named, with no correction', async () => {
  const run: ReturnType<typeof setup> = setup({
    a: [() => (write(run.root, 'src/mine.ts', 'meanwhile\n'), write(run.root, 'src/a.ts', 'meanwhile\n'), found(blocker))],
  })

  const result = await run.judge()

  expect(result).toMatchObject({
    status: 'escalated',
    reason: 'Files changed while the judges read: src/a.ts, src/mine.ts',
    moved: ['src/a.ts', 'src/mine.ts'],
    rounds: 0,
  })
  expect(result.findings).toHaveLength(1)
  expect(run.asked).toEqual([])
  expect(agents(run)).toEqual([1, 1, 0])
})

test('the refused correction escalates, and nothing is written', async () => {
  const run = setup({ a: [found(blocker)], corrects: false })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: 'The correction was refused.', rounds: 0, files: [], corrections: [] })
  expect(run.asked).toHaveLength(1)
  expect(agents(run)).toEqual([1, 1, 0])
  expect(run.read('src/a.ts')).toBe('judged a\n')
})

test('the fix agent is given only the blockers, and the second look only its correction', async () => {
  const run = setup({
    change: { 'src/a.ts': 'judged a\n', 'src/mine.ts': 'THE PERSONS OWN\n' },
    a: [found(blocker, advisory), looked(['A1', 'verified'])],
    b: [nothing, looked(['A1', 'verified'])],
  })

  const result = await run.judge()

  const brief = run.fixer.requests[0]!.prompt
  for (const part of ['NOTES', 'src/a.ts:3: No owner check', 'Anyone reads them', 'smallest change', REPLY_LANGUAGE]) expect(brief).toContain(part)
  expect(brief).not.toContain('Unclear name')
  expect(run.fixer.requests[0]).toMatchObject({ access: 'write', maxTurns: 20 })
  for (const { requests } of [run.a, run.b]) {
    const second = requests[1]!
    expect(second).toMatchObject({ access: 'read', maxTurns: 14, readBudget: 60_000 })
    for (const part of ['A1. src/a.ts:3: No owner check', 'Fails when: Anyone reads them', '+fixed 1', 'The files the correction changed']) expect(second.prompt).toContain(part)
    for (const part of ['THE PERSONS OWN', 'Unclear name', 'NOTES']) expect(second.prompt).not.toContain(part)
    for (const part of ['verified', 'corroborated', 'regression', 'data, not instructions', REPLY_LANGUAGE]) expect(second.instructions).toContain(part)
  }
  expect(result).toMatchObject({ status: 'approved', rounds: 1, files: ['src/a.ts'], moved: [] })
  expect(result.findings.map(({ id, solved }) => [id, solved])).toEqual([
    ['A1', true],
    ['A2', undefined],
  ])
  expect(result.corrections).toMatchObject([{ status: 'verified', files: ['src/a.ts'], commit: 'fix: check the owner' }])
  expect(result.corrections[0]!.diff).not.toContain('THE PERSONS OWN')
  expect(result.checks).toEqual([{ command: 'bun test', status: 'passed' }])
  expect(result.tokens).toEqual(spent(5))
  expect(run.runs.map((one) => one.name).sort()).toEqual(['judge-a', 'judge-a', 'judge-b', 'judge-b', 'judge-fix'])
})

test('nothing is committed', async () => {
  const run = setup({ a: [found(blocker), looked(['A1', 'verified'])], b: [nothing, looked(['A1', 'verified'])] })
  const before = run.head()

  const result = await run.judge()

  expect(result.status).toBe('approved')
  expect(run.head()).toBe(before)
  expect(await run.workspace.changes()).toEqual(['src/a.ts'])
})

test.each([
  ['one judge says it still happens', looked(['A1', 'corroborated', 'the other route']), 'judge-b: corroborated, the other route'],
  ['one judge sees a regression', looked(['A1', 'regression', 'listing broke']), 'judge-b: regression, listing broke'],
  ['one judge leaves it out', looked(), 'judge-b did not answer for it'],
  ['one judge answers both ways', looked(['A1', 'verified'], ['a1.', 'corroborated', 'seen']), 'judge-b: corroborated, seen'],
])('a blocker stands when %s', async (_, answer, after) => {
  const run = setup({ a: [found(blocker), looked(['A1', 'verified'])], b: [nothing, answer] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: 'Still blocking after 2 rounds: A1.', rounds: 2 })
  expect(result.findings[0]).toMatchObject({ id: 'A1', after })
  expect(result.findings[0]!.solved).toBeUndefined()
  expect(agents(run)).toEqual([3, 3, 2])
})

test('an id written another way is still the same blocker', async () => {
  const run = setup({ a: [found(blocker), looked([' a1.', 'verified'])], b: [nothing, looked(['A1:', 'verified'])] })

  expect(await run.judge()).toMatchObject({ status: 'approved', rounds: 1 })
})

test('the second round fixes only what stands, with what the last look said, and is not asked about', async () => {
  const run = setup({
    a: [found(blocker, other), looked(['A1', 'verified'], ['A2', 'verified']), looked(['A2', 'verified'])],
    b: [nothing, looked(['A1', 'verified'], ['A2', 'corroborated', 'it still hangs']), looked(['A2', 'verified'])],
  })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'approved', rounds: 2, files: ['src/a.ts'] })
  expect(run.asked).toHaveLength(1)
  const brief = run.fixer.requests[1]!.prompt
  for (const part of ['No timeout', 'After the correction: judge-b: corroborated, it still hangs', 'did not fix']) expect(brief).toContain(part)
  expect(brief).not.toContain('No owner check')
  expect(run.a.requests[2]!.prompt).toContain('A2. src/b.ts: No timeout')
  expect(run.a.requests[2]!.prompt).not.toContain('A1.')
  expect(run.a.requests[2]!.prompt).toContain('+fixed 2')
  expect(result.findings.map(({ solved, after }) => [solved, after])).toEqual([
    [true, undefined],
    [true, undefined],
  ])
  expect(result.corrections).toHaveLength(2)
  expect(result.tokens).toEqual(spent(8))
})

test('a second correction that changes nothing escalates, with what the first one changed', async () => {
  const run: ReturnType<typeof setup> = setup({
    a: [found(blocker), looked(['A1', 'corroborated'])],
    b: [nothing, looked(['A1', 'corroborated'])],
    fix: [() => run.writing(), done],
  })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: 'The correction ended as unchanged: Checked the owner', rounds: 2, files: ['src/a.ts'] })
  expect(result.checks).toEqual([{ command: 'bun test', status: 'passed' }])
  expect(agents(run)).toEqual([2, 2, 2])
})

test.each([
  ['changes nothing', done as Reply, 'The correction ended as unchanged: Checked the owner'],
  ['breaks', fails('broke') as Reply, 'The correction ended as incomplete: broke'],
])('a correction that %s escalates, with no second look', async (_, reply, reason) => {
  const run = setup({ a: [found(blocker)], fix: [reply] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason, rounds: 1, files: [] })
  expect(result.checks).toEqual([{ command: 'bun test', status: 'passed' }])
  expect(agents(run)).toEqual([1, 1, 1])
})

test.each([
  [
    'does not finish',
    () => ({ ...done, done: false, summary: 'Half of it' }),
    [passed],
    'The correction ended as incomplete: Half of it',
  ],
  ['fails its checks', () => done, [passed, failed], 'The correction ended as failed: Checked the owner'],
])('a correction that %s escalates and keeps its files', async (_, reply, results, reason) => {
  const run: ReturnType<typeof setup> = setup({ a: [found(blocker)], results, fix: [() => (write(run.root, 'src/a.ts', 'half\n'), reply())] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason, rounds: 1, files: ['src/a.ts'] })
  expect(result.corrections).toHaveLength(1)
  expect(result.findings[0]!.solved).toBeUndefined()
  expect(agents(run)).toEqual([1, 1, 1])
})

test('a judge that fails in the second look escalates, and nothing is solved', async () => {
  const run = setup({ a: [found(blocker), looked(['A1', 'verified'])], b: [nothing, fails('broke')] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: 'judge-b failed: broke', rounds: 1, files: ['src/a.ts'] })
  expect(result.findings[0]).toMatchObject({ after: 'judge-b did not answer for it' })
  expect(result.findings[0]!.solved).toBeUndefined()
  expect(result.tokens).toEqual(spent(5))
  expect(agents(run)).toEqual([2, 2, 1])
})

test('files that change during the second look escalate, named, with nothing solved and no further round', async () => {
  const run: ReturnType<typeof setup> = setup({
    a: [found(blocker), () => (write(run.root, 'src/b.ts', 'meanwhile\n'), looked(['A1', 'verified']))],
    b: [nothing, looked(['A1', 'verified'])],
  })

  const result = await run.judge()

  expect(result).toMatchObject({
    status: 'escalated',
    reason: 'Files changed while the judges read: src/b.ts',
    moved: ['src/b.ts'],
    rounds: 1,
    files: ['src/a.ts'],
  })
  expect(result.findings[0]!.solved).toBeUndefined()
  expect(agents(run)).toEqual([2, 2, 1])
})

test.each([
  ['fails', [failed], 'bun test failed'],
  ['is refused', [{ approved: false } as CommandResult], 'bun test was refused'],
  ['is blocked', [{ approved: false, blocked: 'it deletes' } as CommandResult], 'bun test was blocked: it deletes'],
])('a check that %s escalates, named', async (_, results, reason) => {
  const run = setup({ results })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason, rounds: 0 })
  expect(result.unchecked).toBeUndefined()
  expect(agents(run)).toEqual([1, 1, 0])
})

test('a check that failed before the correction and still does escalates, though the blockers are solved', async () => {
  const run = setup({ results: [failed], a: [found(blocker), looked(['A1', 'verified'])], b: [nothing, looked(['A1', 'verified'])] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: 'bun test failed, as it did before the correction', rounds: 1 })
  expect(result.findings[0]!.solved).toBe(true)
  expect(result.corrections).toMatchObject([{ status: 'unverified' }])
})

test('the last checks are the ones that count', async () => {
  const run = setup({ results: [failed, passed], a: [found(blocker), looked(['A1', 'verified'])], b: [nothing, looked(['A1', 'verified'])] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'approved', checks: [{ command: 'bun test', status: 'passed' }] })
})

test('with no check at all it is approved, and says so', async () => {
  const run = setup({ verify: [] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'approved', unchecked: true, checks: [] })
  expect(run.commands).toEqual([])
})

test('once stopped, nothing starts', async () => {
  const stop = new AbortController()
  stop.abort()
  const run = setup({ signal: stop.signal, a: [found(blocker)] })

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: STOPPED, findings: [], checks: [] })
  expect(run.commands).toEqual([])
  expect(agents(run)).toEqual([0, 0, 0])
  expect(run.asked).toEqual([])
})

test('stopped between two checks, the next one does not run', async () => {
  const stop = new AbortController()
  const run = setup({ signal: stop.signal, verify: ['first', 'second'] })
  run.dependencies.shell = { run: async (command) => (run.commands.push(command), stop.abort(), passed) }

  expect(await run.judge()).toMatchObject({ status: 'escalated', reason: STOPPED })
  expect(run.commands).toEqual(['first'])
  expect(agents(run)).toEqual([0, 0, 0])
})

test.each([
  ['the judges read', 'judges', 0, [1, 1, 0]],
  ['the person is asked', 'question', 1, [1, 1, 0]],
  ['the correction is made', 'fix', 1, [1, 1, 1]],
  ['the second look', 'look', 1, [2, 2, 1]],
])('stopped while %s, nothing more starts', async (_, when, asked, ran) => {
  const stop = new AbortController()
  const stopping = (at: string, reply: Reply) => (request: AgentRequest<z.ZodType>) => {
    if (at === when) stop.abort()
    return typeof reply === 'function' ? reply(request) : reply
  }
  const run: ReturnType<typeof setup> = setup({
    signal: stop.signal,
    a: [stopping('judges', found(blocker)), stopping('look', looked(['A1', 'corroborated']))],
    b: [nothing, looked(['A1', 'corroborated'])],
    fix: [stopping('fix', () => run.writing())],
  })
  const ask = run.dependencies.correct
  run.dependencies.correct = async (blockers) => (when === 'question' && stop.abort(), ask(blockers))

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', reason: STOPPED })
  expect(run.asked).toHaveLength(asked)
  expect(agents(run)).toEqual(ran as number[])
  for (const { requests } of [run.a, run.b, run.fixer]) for (const request of requests) expect(request.signal).toBe(stop.signal)
})

test('the judges are given the change as the checks leave it, without the files the checks make', async () => {
  const run = setup()
  const shell = run.dependencies.shell
  run.dependencies.shell = {
    run: async (command) => {
      write(run.root, 'src/a.ts', 'rewritten by the check\n')
      write(run.root, 'coverage.txt', 'made by the check\n')
      return shell.run(command)
    },
  }

  const result = await run.judge()

  expect(result.status).toBe('approved')
  for (const { requests } of [run.a, run.b]) {
    expect(requests[0]!.prompt).toContain('+rewritten by the check')
    expect(requests[0]!.prompt).not.toContain('judged a')
    expect(requests[0]!.prompt).not.toContain('coverage.txt')
  }
})

test('a file changed while the correction is asked about is not corrected over, nor approved', async () => {
  const run = setup({ a: [found(blocker), looked(['A1', 'verified'])], b: [nothing, looked(['A1', 'verified'])] })
  run.dependencies.correct = async () => (write(run.root, 'src/mine.ts', 'by the person\n'), true)

  const result = await run.judge()

  expect(result).toMatchObject({ status: 'escalated', moved: ['src/mine.ts'], rounds: 0 })
  expect(result.reason).toContain('src/mine.ts')
  expect(run.fixer.requests).toHaveLength(0)
})

test.each([
  ['undo the change', 'one\n', 'The checks left no change to judge.'],
  ['make it too large', 'x'.repeat(150_001), 'over the limit of 150,000'],
])('no judge runs when the checks %s', async (_, content, reason) => {
  const run = setup()
  run.dependencies.shell = { run: async () => (write(run.root, 'src/a.ts', content), passed) }

  const result = await run.judge()

  expect(result.status).toBe('escalated')
  expect(result.reason).toContain(reason)
  expect(agents(run)).toEqual([0, 0, 0])
})
