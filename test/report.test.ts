import { expect, test } from 'bun:test'
import { colorsOnly, formatBaseline, formatCall, formatChange, formatCodeWarning, formatCommit, formatCompactAt, formatContext, formatError, formatExtensions, formatExtensionsSection, formatFinal, formatHeader, formatJudgment, formatInstalled, formatJobEnded, formatNotes, formatLarge, formatOffered, formatPackages, formatReply, formatReport, formatSkillsSection, formatSpent, formatStep, formatTask, formatTokens, formatUpdate, formatUpdatesSection } from '../src/adapters/report.ts'
import type { Skill } from '../src/adapters/skills.ts'
import { AgentError, XsidianError } from '../src/core/errors.ts'
import type { FlowResult } from '../src/core/flow.ts'
import { FAKE_TOKENS } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

const finding = {
  summary: 'One controller',
  files: [
    { path: 'src/a.ts', reason: 'controller', exists: true },
    { path: 'src/ghost.ts', reason: 'service', exists: false },
  ],
  conventions: ['one module per feature'],
  questions: ['CSV or XLSX?'],
}

function result(overrides: Partial<FlowResult> = {}): FlowResult {
  return {
    route: { name: 'small', reason: 'Because.' },
    triage: triageData({ summary: 'Add an alias' }),
    explorations: [],
    answers: [],
    tokens: FAKE_TOKENS,
    ...overrides,
  }
}

test('a small change that could not start says why', () => {
  expect(formatReport(result({ blocked: 'There is no terminal.' }))).toBe(
    [
      'Route: small. Because.',
      '',
      'Add an alias',
      '',
      'Risk: none',
      'There is no terminal.',
    ].join('\n'),
  )
})

type Large = NonNullable<FlowResult['large']>

const task = { specs: ['S1'], files: [], commit: 'feat: x' }

function large(overrides: Partial<Large> = {}, onScreen = false): string {
  const result_: Large = {
    status: 'paused',
    feature: 'budgets',
    path: 'odd/tasks/budgets.md',
    risk: 'none.',
    tasks: [
      { ...task, id: 'T1', title: 'Add the table', status: 'done' },
      { ...task, id: 'T2', title: 'Add the screen', status: 'pending' },
    ],
    unpassed: [],
    skippedHooks: [],
    tokens: FAKE_TOKENS,
    ...overrides,
  }
  return formatLarge(result_, onScreen)
}

test('a paused feature lists its tasks and how to continue', () => {
  expect(large()).toBe(
    [
      'Feature: odd/tasks/budgets.md\n- T1 done: Add the table\n- T2 pending: Add the screen',
      'Run `xsidian-shell resume budgets` to continue. Nothing was pushed.',
    ].join('\n\n'),
  )
})

test('a finished one says so, with the skipped hooks', () => {
  const report = large({ status: 'finished', risk: 'item 1 (new table).', skippedHooks: ['pre-commit'] })

  expect(report).toContain('All tasks are done. To change something, run `xsidian-shell resume budgets` on this branch. Nothing was pushed.')
  expect(report).toContain('Commit hooks not run: pre-commit.')
  expect(report).not.toContain('Nobody')
  expect(report).not.toContain('to continue')
})

test('says what a task waits for, and does not call a dropped one done', () => {
  const dropped = { ...task, id: 'T1', title: 'Old', status: 'dropped' as const, note: 'L3' }
  const blocked = { ...task, id: 'T2', title: 'Pay', status: 'blocked' as const, note: 'no \u001b[2Jkey' }

  expect(large({ tasks: [dropped, blocked] })).toContain('- T1 dropped (L3): Old\n- T2 blocked (no [2Jkey): Pay')
  expect(large({ status: 'finished', tasks: [dropped] })).toContain('All tasks are done or dropped. To change something, run `xsidian-shell resume budgets` on this branch. Nothing was pushed.')
})

test('one that could not start says only why', () => {
  const report = large({ status: 'blocked', reason: 'There is nothing to resume.', feature: undefined, path: undefined, tasks: [], risk: undefined })

  expect(report).toBe('There is nothing to resume.')
})

test('a stopped one gives the reason before the next step', () => {
  expect(large({ status: 'failed', reason: 'T2 still fails its checks.' })).toContain(
    'T2 still fails its checks.\nRun `xsidian-shell resume budgets` to continue.',
  )
})

test('the flow report ends with the feature', () => {
  const report = formatReport(
    result({
      route: { name: 'large', reason: 'Because.' },
      large: {
        status: 'paused',
        reason: 'The document is not approved yet.',
        feature: 'budgets',
        path: 'odd/tasks/budgets.md',
        tasks: [],
        unpassed: [],
        skippedHooks: [],
        tokens: FAKE_TOKENS,
      },
    }),
  )

  expect(report).toContain('Feature: odd/tasks/budgets.md')
  expect(report).toContain('not approved')
})

test('shows what a task did, like a small change', () => {
  const report = formatTask(
    { ...task, id: 'T1', title: 'Add the table', status: 'pending' },
    { status: 'verified', summary: 'Added it', checks: [{ command: 'bun test', status: 'passed' }], files: ['a.ts'], diff: '+x\n' },
  )

  expect(report).toBe(['T1: Add the table', 'Added it', '- passed: bun test', 'Verified: every check passed.', 'Diff:\n+x'].join('\n\n'))
})

test('an answer is only the route and the answer, keeping its lines', () => {
  const report = formatReport(
    result({ route: { name: 'answer', reason: 'Because.' }, triage: triageData({ summary: 'First line\n  - second' }) }),
  )

  expect(report).toBe(['Route: answer. Because.', '', 'First line\n  - second'].join('\n'))
})

test('shows each exploration, the failed ones and the files that do not exist', () => {
  const report = formatReport(
    result({ explorations: [{ focus: 'routes', finding }, { focus: 'guards', error: 'throttled' }] }),
  )

  expect(report).toContain(
    [
      '1. routes',
      '   One controller',
      '   - src/a.ts: controller',
      '   - src/ghost.ts: service (NOT FOUND)',
      '',
      '2. guards',
      '   FAILED: throttled',
    ].join('\n'),
  )
})

test('shows the decisions that were made', () => {
  const report = formatReport(result({ answers: [{ question: 'Which format?', answer: 'CSV' }] }))

  expect(report).toContain('Decisions:\n- Which format? CSV')
})

test('says what is missing when a question got no answer', () => {
  const report = formatReport(
    result({
      route: { name: 'ask', reason: 'Because.' },
      unanswered: { question: 'Which format?', options: ['CSV', 'XLSX'] },
    }),
  )

  expect(report).toContain('No answer to: Which format? (CSV / XLSX)')
  expect(report).toContain('in the request')
  expect(report).not.toContain('Risk:')
})

test('says what is missing when the request is still unclear', () => {
  const report = formatReport(
    result({
      route: { name: 'stop', reason: 'The request is still unclear.' },
      triage: triageData({ openQuestions: [{ question: 'Better how?', options: [] }] }),
    }),
  )

  expect(report).toContain('Missing: Better how?')
  expect(report).not.toContain('Risk:')
})

// The full findings are in findings.json; the terminal only needs the gist.
test('cuts a long exploration summary and leaves its questions out', () => {
  const report = formatReport(
    result({ explorations: [{ focus: 'routes', finding: { ...finding, summary: 'word '.repeat(200) } }] }),
  )

  expect(report).not.toContain('CSV or XLSX?')
  expect(report).toContain('…')
  expect(Math.max(...report.split('\n').map((line) => line.length))).toBeLessThan(320)
})

// File contents can steer the model, so its text must not control the terminal.
test('removes control characters from model text', () => {
  const report = formatReport(
    result({ triage: triageData({ summary: 'a\u001b[2Jb' }), explorations: [{ focus: 'f\u0007', error: 'x\u0007\ny' }] }),
  )

  expect(report).not.toMatch(/[\u0007\u001b]/)
  expect(report).toContain('a[2Jb')
  expect(report).toContain('FAILED: x y')
})

test('shows what each step spent', () => {
  expect(formatStep({ name: 'explore', turns: [9, 12], tokens: FAKE_TOKENS })).toBe(
    'explore   10 input (4 cached), 5 output, 15 total, turns: 9 + 12',
  )
})

test('the steps of the review agents line up among themselves', () => {
  const [risk, readability] = (['review-risk', 'review-readability'] as const).map((name) => formatStep({ name, turns: [3], tokens: FAKE_TOKENS }))

  expect(risk).toBe('review-risk        10 input (4 cached), 5 output, 15 total, turns: 3')
  expect(readability).toBe('review-readability 10 input (4 cached), 5 output, 15 total, turns: 3')
})

test('shows how much of the input came from cache', () => {
  expect(formatTokens({ input: 100, output: 20, total: 120, cached: 60, cacheWrite: 0 })).toBe('100 input (60 cached), 20 output, 120 total')
})

type Outcome = NonNullable<FlowResult['work']>

function done(overrides: Partial<Outcome> = {}, data = triageData()) {
  const work: Outcome = {
    status: 'verified',
    summary: 'Added it',
    checks: [{ command: 'bun test', status: 'passed' }],
    files: ['a.ts'],
    diff: '+const a = 1\u001b[2J\n',
    ...overrides,
  }
  return formatReport(result({ work, triage: data }))
}

test('a verified change shows what was done, the checks, the diff and the risk', () => {
  expect(done()).toBe(
    [
      'Route: small. Because.',
      'Added it',
      '- passed: bun test',
      'Verified: every check passed.',
      'Diff:\n+const a = 1[2J',
      'Risk: none',
    ].join('\n\n'),
  )
})

test.each([
  [{ status: 'unverified', checks: [] }, 'Not verified: there is no command'],
  [{ status: 'unverified', checks: [{ command: 'x', status: 'declined' }] }, 'Not verified: you refused'],
  [{ status: 'unverified', checks: [{ command: 'x', status: 'declined', reason: 'why' }] }, 'Not verified: a command was blocked.'],
  [{ status: 'unverified', checks: [{ command: 'x', status: 'declined', reason: 'why' }] }, '- blocked (why): x'],
  [{ status: 'unchanged', files: [], diff: '' }, 'Nothing was changed.'],
  [{ status: 'failed' }, 'FAILED: a check still fails.'],
  [{ status: 'incomplete', error: 'limitTurns' }, 'INCOMPLETE: the worker did not finish: limitTurns'],
] as const)('says when the change is not proven: %o', (outcome, message) => {
  const report = done(outcome as unknown as Partial<Outcome>)

  expect(report).toContain(message)
  expect(report).not.toContain('Verified:')
})

test('shows the end of the output of a failed check', () => {
  const output = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n')

  const report = done({ status: 'failed', checks: [{ command: 'x', status: 'failed', output }] })

  expect(report).toContain('- failed: x')
  expect(report).toContain('line 30')
  expect(report).not.toContain('line 10\n')
})

test('shows the risk of a change', () => {
  expect(done({}, triageData({ risks: [{ item: 2, reason: 'auth' }] }))).toContain('Risk: item 2 (auth)')
})

test('says why it stopped before asking', () => {
  const report = formatReport(result({ route: { name: 'ask', reason: 'Because.' }, blocked: 'There are uncommitted changes.' }))

  expect(report).toContain('There are uncommitted changes.')
})

test('shows which tools a step used', () => {
  expect(formatStep({ name: 'work', turns: [19], tokens: FAKE_TOKENS, tools: { read_file: 9, edit_files: 8 } })).toBe(
    'work      10 input (4 cached), 5 output, 15 total, turns: 19, tools: read_file 9, edit_files 8',
  )
})

test.each([
  [{ name: 'read_file', input: { path: 'a.ts' } }, '  · read_file a.ts'],
  [{ name: 'read_file', input: { path: 'a.ts', from: 401 } }, '  · read_file a.ts from 401'],
  [{ name: 'search_code', input: { text: 'note\n\u001b[2J' } }, '  · search_code note [2J'],
  [{ name: 'search_code', input: { text: 'note', path: 'a.ts' } }, '  · search_code note in a.ts'],
  [{ name: 'edit_files', input: { edits: [{ path: 'a.ts', old_text: 'x', new_text: 'y' }] } }, '  · edit_files a.ts'],
  [{ name: 'edit_files', input: { edits: [{ path: 'a.ts' }, { path: 'b\u001b.ts' }, { path: 'a.ts' }] } }, '  · edit_files a.ts, b.ts (3 edits)'],
  [{ name: 'edit_files', input: { edits: 'nonsense' } }, '  · edit_files'],
  [{ name: 'run_command', input: { command: 'ls' } }, '  · run_command ls'],
  [{ name: 'run_command', input: { command: 'ls \u202e\u001b\n x' } }, '  · run_command ls \\u{202e}\\u{1b} x'],
  [{ name: 'list_files', input: {} }, '  · list_files'],
  [{ name: 'read_file', input: { path: 'a.ts' }, refused: true }, '  · read_file a.ts (refused)'],
])('shows a tool call on one line: %o', (call, line) => {
  expect(formatCall(call)).toBe(line)
})

test.each([
  ['read', { path: 'a.ts', offset: 5 }, '  · read a.ts from 5'],
  ['grep', { pattern: 'x\u001b', path: 'src' }, '  · grep x in src'],
  ['find', { pattern: '*.ts' }, '  · find *.ts'],
  ['edit', { path: 'a.ts', edits: [{ oldText: 'a', newText: 'b' }] }, '  · edit a.ts'],
  ['write', { path: 'a.ts', content: 'secret' }, '  · write a.ts'],
  ['todo', { action: 'update', id: 2, status: 'done' }, '  · todo update'],
  ['ask_user_question', { questions: [{ header: 'Base' }, { header: 'Name' }] }, '  · ask_user_question Base, Name'],
])('shows a call of %s', (name, input, line) => {
  expect(formatCall({ name, input })).toBe(line)
})

const delegated = (...tasks: [string, string][]) => ({ tasks: tasks.map(([agent, label]) => ({ agent, label, task: 'LONG TASK' })) })

test.each([
  [delegated(['explorer', 'map the store'], ['explorer', 'map the routes']), '  · delegate explorer: map the store, map the routes'],
  [delegated(['worker', 'add \u001b[2Jthe\nstore']), '  · delegate worker: add [2Jthe store'],
  [delegated(['explorer', 'map'], ['worker', 'add'], ['explorer', 'find']), '  · delegate explorer: map, find; worker: add'],
  [{ tasks: 'nonsense' }, '  · delegate'],
  [{ tasks: [null] }, '  · delegate'],
])('shows who a call delegates to, and for what: %o', (input, line) => {
  expect(formatCall({ name: 'delegate', input })).toBe(line)
})

test('shows how long a step took and what it cost', () => {
  expect(formatStep({ name: 'work', turns: [20], tokens: FAKE_TOKENS, ms: 95_400 }, 0.2501)).toBe(
    'work      10 input (4 cached), 5 output, 15 total, turns: 20, 95s, ~$0.250',
  )
  expect(formatTokens(FAKE_TOKENS, 0.0004)).toBe('10 input (4 cached), 5 output, 15 total, ~$0.000')
})

test('lists the decisions nobody was asked about', () => {
  const openQuestions = [{ question: 'Which format?', options: ['CSV', 'JSON'], recommended: 2 }]

  expect(done({}, triageData({ openQuestions }))).toContain('Not asked, so the recommended option applies:\n- Which format? JSON')
})

const reviewedTask = { ...task, id: 'T1', title: 'Guard', status: 'pending' as const }
const outcome = { summary: 'Done', checks: [], files: ['a.ts'], diff: '' }

test('shows a rejection with each requirement, and every finding', () => {
  const report = formatTask(reviewedTask, {
    ...outcome,
    status: 'rejected',
    review: {
      status: 'rejected',
      requirements: [{ id: 'S1', text: 'Only admins', verdict: 'unmet', reason: 'no\ncheck' }],
      findings: [
        { file: 'a.ts', line: 3, problem: 'Check removed', failingCase: 'Anyone reads', severity: 'blocker', exists: true },
        { file: 'ghost.ts', problem: 'Bad', failingCase: 'x', severity: 'blocker', exists: false },
      ],
    },
  })

  expect(report).toContain(
    [
      'Review: rejected',
      '- S1 unmet: Only admins (no check)',
      '- blocker a.ts:3: Check removed. Fails when: Anyone reads',
      '- blocker ghost.ts: Bad. Fails when: x (NOT FOUND, so it does not block)',
    ].join('\n'),
  )
  expect(report).toContain('REJECTED: the review blocks it.')
})

test('says why a review is inconclusive', () => {
  const report = formatTask(reviewedTask, {
    ...outcome,
    status: 'verified',
    review: { status: 'inconclusive', requirements: [], findings: [], cut: true, error: 'limitTurns' },
  })

  expect(report).toContain('Review: inconclusive')
  expect(report).toContain('The reviewer failed: limitTurns')
  expect(report).toContain('The diff was too large')
})

test('does not double the period of a problem that ends with one', () => {
  const report = formatTask(reviewedTask, {
    ...outcome,
    status: 'rejected',
    review: {
      status: 'rejected',
      requirements: [],
      findings: [{ file: 'a.ts', problem: 'Check removed.', failingCase: 'Anyone reads', severity: 'blocker', exists: true }],
    },
  })

  expect(report).toContain('a.ts: Check removed. Fails when: Anyone reads')
})

test('says what a failed step spent, with its turns and tools', () => {
  const error = { tokens: FAKE_TOKENS, turns: 4, tools: { read_file: 3 }, ms: 7_400 }

  expect(formatSpent(error)).toBe(`Spent by the failed step: ${formatTokens(FAKE_TOKENS)}, turns: 4, tools: read_file 3, 7s`)
  expect(formatSpent({ tokens: FAKE_TOKENS, turns: 0 })).toBe(`Spent by the failed step: ${formatTokens(FAKE_TOKENS)}`)
})

const oldFailure = { command: 'a', status: 'failed' as const, output: 'BOOM' }

test('shows what the checks did before the change', () => {
  expect(formatBaseline([oldFailure, { command: 'b', status: 'passed' }])).toBe('Checks before the change:\n- failed: a\nBOOM\n- passed: b')
})

test('a command that did not start is told apart from one that fails', () => {
  expect(formatBaseline([{ ...oldFailure, unstartable: true }])).toBe('Checks before the change:\n- could not start: a\nBOOM')
})

test('a failure that was there before is told apart, and is why the change is not verified', () => {
  const report = formatTask(
    { ...task, id: 'T1', title: 'Add it', status: 'pending' },
    { status: 'unverified', summary: '', checks: [{ ...oldFailure, before: true }], files: ['a'], diff: '' },
  )

  expect(report).toContain('- already failed before: a\nBOOM')
  expect(report).toContain('Not verified: a check already failed before the change.')
})

test('a format command that did not pass is told, with what it printed', () => {
  const report = formatTask(
    { ...task, id: 'T1', title: 'Add the table', status: 'pending' },
    {
      status: 'verified',
      summary: 'Added it',
      checks: [{ command: 'bun test', status: 'passed' }],
      files: ['a.ts'],
      diff: '',
      format: { command: 'prettier --write', status: 'failed', output: 'No parser' },
    },
  )

  expect(report).toContain('Not formatted:\n- failed: prettier --write\nNo parser')
})

test('a commit says where it is, how to go back and which hooks did not run', () => {
  const text = formatCommit({
    status: 'committed',
    message: 'fix: it',
    branch: 'fix/it',
    previous: 'main',
    left: ['report.xml'],
    skippedHooks: ['pre-commit'],
  })

  expect(text).toBe(
    'Committed on fix/it: fix: it\nLeft out: report.xml\nYou are on fix/it: `git switch main` goes back. Nothing was pushed.\nCommit hooks not run: pre-commit.',
  )
})

test.each([
  [{ status: 'left' as const }, 'Not committed. The changes stay in the tree.'],
  [{ status: 'unavailable' as const, reason: 'Git does not know.' }, 'Git does not know.'],
  [{ status: 'failed' as const, reason: 'git commit failed', branch: 'fix/it' }, 'Not committed: git commit failed\nThe changes stay in the tree, on fix/it.'],
  [{ status: 'failed' as const, reason: 'git switch failed' }, 'Not committed: git switch failed\nThe changes stay in the tree.'],
])('tells a change that was not committed: %p', (committed, text) => {
  expect(formatCommit(committed)).toBe(text)
})

test.each([
  [{ command: 'bun test a' }, 'Test first: `bun test a` failed before the change.'],
  [{ command: 'x \u202e' }, 'Test first: `x \\u{202e}` failed before the change.'],
  [{ missing: 'Only documentation.\n' }, 'Test first: not shown: Only documentation.'],
])('says whether the test was seen to fail: %o', (testFirst, line) => {
  expect(done({ testFirst })).toContain(line)
})

test('says nothing about the test when nothing changed', () => {
  expect(done({ status: 'unchanged', files: [], diff: '', testFirst: { missing: 'x' } })).not.toContain('Test first')
})

test('an error meant for the person is only its message', () => {
  expect(formatError(new XsidianError('No Git repository.'))).toBe('No Git repository.')
})

test('a failed model run also says what it spent', () => {
  const error = new AgentError('No answer.', FAKE_TOKENS, 3)

  expect(formatError(error)).toBe(`No answer.\n${formatSpent(error)}`)
})

test('any other error names itself', () => {
  expect(formatError(new TypeError('boom'))).toBe('Error (TypeError): boom')
  expect(formatError('text')).toBe('Error (Error): text')
})

test('the screen names the notes of the project it reads, by their path', () => {
  expect(formatNotes({ name: 'AGENTS.md', cut: false }, '/home/ana/app', '/home/ana')).toBe('\n[Context]\n  ~/app/AGENTS.md')
  expect(formatNotes({ name: 'CLAUDE.md', cut: true }, '/srv/app', '/home/ana')).toBe(
    '\n[Context]\n  /srv/app/CLAUDE.md, only its start, as it is too long to send whole',
  )
  expect(formatNotes(undefined, '/srv/app', '/home/ana')).toBe('\n[Context]\n  none, as there is no AGENTS.md, CLAUDE.md or README.md')
})

test('the screen names the skills under a title, with what was left out', () => {
  expect(formatSkillsSection([made('a'), made('b')], [])).toBe('\n[Skills]\n  a, b')

  const long = [made('a', 'demo', { description: 'x'.repeat(5000) }), made('b', 'demo', { description: 'y'.repeat(5000) })]
  expect(formatSkillsSection(long, ['odd'])).toBe(
    '\n[Skills]\n  a\n  Too many to list them all, so these are left out: b\n  A package cannot be read: odd',
  )
})

test('the screen names the extensions under a title, with what they may do and which did not load', () => {
  expect(formatExtensionsSection(['demo', 'other'], ['bad: two\nlines\x1b[2J'])).toBe(
    '\n[Extensions]\n  demo, other\n  Their code runs with all your permissions.\n  Not loaded: bad: two lines[2J',
  )
  expect(formatExtensionsSection([], ['bad: broken'])).toBe('\n[Extensions]\n  Not loaded: bad: broken')
})

test('the screen says where it is and with which models', () => {
  expect(formatHeader('1.0.0', '/home/ana/work/app', '/home/ana', ['a', 'a', 'b'])).toBe(
    'xsidian-shell 1.0.0 · ~/work/app · a, b\nIt remembers the conversation, and /new forgets it. /help shows the commands.',
  )
  // Only the home folder is shortened, not one that starts with its name.
  expect(formatHeader('1.0.0', '/home/anabel/app', '/home/ana', ['a'])).toContain('· /home/anabel/app ·')
})

test('a feature says which checks did not pass, without their output', () => {
  const report = large({
    status: 'finished',
    unpassed: [
      { command: 'bun test', status: 'failed', output: 'BOOM', before: true },
      { command: 'bun lint', status: 'declined' },
    ],
  })

  expect(report).toContain('Checks that did not pass:\n- already failed before: bun test\n- declined: bun lint\n\n')
  expect(report).not.toContain('BOOM')
  expect(large()).not.toContain('did not pass')
})

const metS1 = { id: 'S1', text: 'It lists budgets', verdict: 'met' as const, reason: 'seen' }

test('the final review shows its verdict', () => {
  const report = formatFinal({ verdict: { status: 'approved', requirements: [metS1], findings: [] }, tokens: FAKE_TOKENS })

  expect(report).toBe('Final review of the whole feature\n\nReview: approved\n- S1 met: It lists budgets (seen)')
})

test('a correction of the feature is shown before what the review says of it', () => {
  const report = formatFinal({
    verdict: { status: 'approved', requirements: [metS1], findings: [] },
    correction: { status: 'verified', summary: 'Added the owner', checks: [], files: ['a.ts'], diff: '+owner' },
    tokens: FAKE_TOKENS,
  })

  for (const part of ['One correction:', 'Added the owner', 'Verified', '+owner']) expect(report).toContain(part)
  expect(report.indexOf('+owner')).toBeLessThan(report.indexOf('Review: approved'))
})

test('two corrections are named, and why a problem is still there', () => {
  const finding = { file: 'a.ts', problem: 'No owner check', failingCase: 'Anyone reads', severity: 'blocker' as const, exists: true, after: 'wrong route' }

  const report = formatFinal({
    verdict: { status: 'rejected', requirements: [metS1], findings: [finding] },
    correction: { status: 'verified', summary: 'Added the owner', checks: [], files: ['a.ts'], diff: '+owner' },
    twice: true,
    tokens: FAKE_TOKENS,
  })

  for (const part of ['Two corrections:', 'Fails when: Anyone reads. After the correction: wrong route']) expect(report).toContain(part)
})

const proposed = (path: string, passed: boolean) => ({ path, command: `bun test ${path}`, requirements: [], content: 'SECRET CONTENT', passed })
const reviewedWith = (review: object) =>
  formatTask(reviewedTask, { ...outcome, status: 'verified', review: { status: 'approved', requirements: [], findings: [], ...review } })

test('says which tests of the review were added and which were only proposed, without their content', () => {
  const report = reviewedWith({ tests: [proposed('a.test.ts', true), proposed('b.test.ts', false), proposed('c.test.ts', true)], added: ['a.test.ts'], testsLeft: ['d.test.ts'] })

  expect(report).toContain('Tests added by the review: a.test.ts')
  expect(report).toContain('Tests proposed, not added:\n- b.test.ts (failed): bun test b.test.ts\n- c.test.ts (passed): bun test c.test.ts')
  expect(report).toContain('Tests proposed that cannot be used: d.test.ts')
  expect(report).not.toContain('SECRET CONTENT')
})

test('says which failed test only shows an advisory finding', () => {
  const report = reviewedWith({ tests: [{ ...proposed('a.test.ts', false), advisory: true }] })

  expect(report).toContain('- a.test.ts (failed, advisory): bun test a.test.ts')
})

test('says when the review could run nothing, and what changed outside it', () => {
  expect(reviewedWith({ unprobed: 'no space' })).toContain('Nothing was run, the change was only read: no space')
  expect(reviewedWith({ status: 'inconclusive', moved: ['a.ts', 'b.ts'] })).toContain('Changed while it was reviewed, so it is not approved: a.ts, b.ts')
})

test('shows the lines a change rewrote in the plan', () => {
  expect(formatChange(['- S1. By\u001b[2J date', '- T1 (S1) x. Status: pending.'])).toBe('The plan changed:\n- S1. By[2J date\n- T1 (S1) x. Status: pending.')
})

const reply = { status: 'unchanged' as const, summary: 'It is in a.ts.\u001b[2J', checks: [], files: [], diff: '' }

test('what the agent answered is shown apart, so an answer that changed nothing leaves nothing to add', () => {
  expect(formatReply(reply)).toBe('')
  expect(formatReply({ ...changedReply, summary: 'Renamed the helper.' })).not.toContain('Renamed the helper.')
})

test('an answer that changed files shows how it was checked, and how to commit it', () => {
  const text = formatReply({ ...reply, status: 'verified', summary: 'Done.', files: ['a.ts'], diff: '+2', checks: [{ command: 'bun test', status: 'passed' }] })

  expect(text).toContain('- passed: bun test')
  expect(text).toContain('Verified: every check passed.')
  expect(text).toContain('Diff:\n+2')
  expect(text).toEndWith('/commit commits it.')
})

const changedReply = { ...reply, status: 'verified' as const, summary: 'Done.', files: ['a.ts'], diff: '+2' }

test('a change shows its risk before how to commit it, so one not reviewed is seen', () => {
  const risks = [{ item: 2, reason: 'permissions\u001b[2J' }]

  expect(formatReply({ ...changedReply, risks })).toEndWith('Risk: item 2 (permissions[2J)\n\n/commit commits it.')
  expect(formatReply({ ...changedReply, risks: [] })).toEndWith('Risk: none\n\n/commit commits it.')
})

test('no risk is shown for an answer that changed nothing, or when the agent named none', () => {
  expect(formatReply({ ...reply, risks: [] })).not.toContain('Risk:')
  expect(formatReply(changedReply)).not.toContain('Risk:')
})

test('a stopped message says so', () => {
  expect(formatReply({ ...reply, status: 'incomplete', summary: '', error: 'Stopped.' })).toBe('Stopped.')
  const changed = formatReply({ ...reply, status: 'incomplete', summary: '', error: 'Stopped.', files: ['a.ts'] })
  expect(changed).toContain('Stopped. Review any change before keeping it.')
  expect(changed).not.toContain('worker')
})

test('says how much of the window the conversation takes', () => {
  expect(formatContext({ used: 45_300, window: 1_048_568, summaryAt: 1_032_184 })).toBe('Context: 45k of 1,048k (4%)')
  expect(formatContext({ used: 0, window: 200_000, summaryAt: 183_616 })).toBe('Context: 0k of 200k (0%)')
})

test('on the screen a feature is continued with its command', () => {
  expect(large({}, true)).toContain('Run `/resume budgets` to continue.')
  expect(large({ status: 'finished' }, true)).toContain('run `/resume budgets` on this branch')
})

test('the reason an attempt was not finished ends in one full stop', () => {
  const report = formatReply({ status: 'incomplete', summary: '', checks: [], files: ['a.ts'], diff: '', error: 'limitTurns.' })

  expect(report).toContain('did not finish: limitTurns. Review')
})

test.each([
  [{ name: 'read_skill', input: { skill: 'tidy' } }, '  · read_skill tidy'],
  [{ name: 'read_skill', input: { skill: 'tidy', path: 'guides/a.md', from: 401 } }, '  · read_skill tidy guides/a.md from 401'],
  [{ name: 'read_skill', input: { skill: 'tidy', offset: 2001 } }, '  · read_skill tidy from 2001'],
])('says which skill a call reads: %o', (call, line) => {
  expect(formatCall(call)).toBe(line)
})

const made = (name: string, pkg = 'demo', extra: Partial<Skill> = {}): Skill => ({
  name,
  description: `Does ${name}.`,
  hidden: false,
  package: pkg,
  documents: [],
  read: async () => '',
  ...extra,
})

test('says what a package brought and what is not used', () => {
  expect(formatInstalled({ name: 'demo', version: '1.0.0', skills: ['a', 'b'], unused: [], unsaved: 0, unread: [] })).toBe('Installed demo 1.0.0\nSkills:  a, b')

  const text = formatInstalled({ name: 'demo', version: '1.0.0', skills: ['a'], unused: ['extensions', 'prompts'], unsaved: 3, unread: ['skills/b/SKILL.md'] })

  expect(text).toContain('Not used: extensions, prompts. xsidian-shell takes only the skills of a package, and runs none of its code')
  expect(text).toContain('Not saved: 3 files of the skills that are not documents')
  expect(text).toContain('skills/b/SKILL.md')
})

test('warns what the code of a package may do before it is saved', () => {
  expect(formatCodeWarning({ name: 'de\x1bmo', version: '1.0.0' })).toBe(
    'demo 1.0.0 brings code (extensions) that runs with all your permissions, past the checks of xsidian-shell. It is saved with its dependencies.',
  )
})

test('says the code of a package was saved, and when it runs', () => {
  const text = formatInstalled({ name: 'demo', version: '1.0.0', skills: [], unused: ['prompts'], unsaved: 0, unread: [], extensions: true })

  expect(text).toBe(
    'Installed demo 1.0.0\nExtensions: saved with their dependencies. A request, resume or the screen loads them from the next time\nNot used: prompts. xsidian-shell takes only the skills and the xsidian.extensions of a package',
  )
})

test('says which packages bring code', () => {
  const text = formatPackages({ packages: [{ name: 'demo', version: '1.0.0', skills: [], extensions: ['index.ts'] }], broken: [] })

  expect(text).toBe('demo 1.0.0\n  extensions: code that requests and the screen run, with all your permissions')
})

test('says which packages have their code running, and which did not load', () => {
  expect(formatExtensions(['demo', 'other'], [])).toBe('Extensions: demo, other. Their code runs with all your permissions.')
  expect(formatExtensions(['demo'], ['bad: two\nlines\x1b[2J'])).toBe('Extensions: demo. Their code runs with all your permissions.\nNot loaded: bad: two lines[2J')
  expect(formatExtensions([], ['bad: broken'])).toBe('Not loaded: bad: broken')
})

test('says that nothing of a package without skills is used, as one installed before for its code', () => {
  const text = formatPackages({ packages: [{ name: 'demo', version: '1.0.0', skills: [] }], broken: [] })

  expect(text).toBe('demo 1.0.0\n  no skills, so nothing of it is used: remove it with xsidian-shell remove demo')
})

test('lists the packages with their skills, and why one is not offered', () => {
  const packages = [
    { name: 'demo', version: '1.0.0', skills: [made('a', 'demo', { description: 'x'.repeat(300) }), made('b', 'demo', { hidden: true })] },
    { name: 'other', version: '2.0.0', skills: [made('a', 'other')] },
  ]

  const text = formatPackages({ packages, broken: ['odd'] })

  expect(text).toContain('demo 1.0.0\n  a: xxx')
  expect(text).not.toContain('x'.repeat(200))
  expect(text).toContain('b: not offered, it asks to be called by name')
  expect(text).toContain('other 2.0.0\n  a: not offered, demo has one of that name')
  expect(text).toContain('odd cannot be read')
})

test('says how to add a package when there is none', () => {
  expect(formatPackages({ packages: [], broken: [] })).toContain('xsidian-shell add npm:')
})

test('names the skills a run is given, and the ones that did not fit', () => {
  expect(formatOffered([made('a'), made('b')], [])).toBe('Skills: a, b')

  const long = [made('a', 'demo', { description: 'x'.repeat(5000) }), made('b', 'demo', { description: 'y'.repeat(5000) })]
  expect(formatOffered(long, ['odd'])).toBe('Skills: a\nToo many to list them all, so these are left out: b\nA package cannot be read: odd')
})

test('keeps the colors and links of an answer, and nothing else the terminal would obey', () => {
  const link = '\x1b]8;;https://pi.dev\x07pi\x1b]8;;\x07'
  const colored = `\x1b[38;5;5m\x1b[2mok\x1b[0m ${link}`

  expect(colorsOnly(colored)).toBe(colored)
  expect(colorsOnly('a\x1b]52;c;aGk=\x07b\x1b[2J\x1b[?1049hc\x1bPq\x1b\\d\x1bce\rf\x1b')).toBe('abcdef')
})

test('a command left in the background says so on its card', () => {
  const call = (input: object) => formatCall({ name: 'bash', input })

  expect(call({ command: 'npm run dev', background: true })).toBe('  · bash npm run dev (in the background)')
  expect(call({ command: 'npm run dev', background: false })).toBe('  · bash npm run dev')
  expect(call({ command: 'npm run dev' })).toBe('  · bash npm run dev')
  expect(formatCall({ name: 'read', input: { path: 'a.ts', background: true } })).toBe('  · read a.ts')
})

test('a message that changed files ends by naming the jobs that still run', () => {
  const job = (id: number, command: string) => ({ id, command, end: undefined, elapsed: () => 0, output: () => ({ text: '', cut: false }) })
  const reply = { status: 'unverified' as const, files: ['a.ts'], checks: [], summary: '' }

  const one = formatReply(reply as never, [job(1, 'npm run dev')])
  expect(one.split('\n').at(-1)).toBe('Still running: #1 npm run dev. What it changes from now on is not checked.')
  expect(one).toStartWith(formatReply(reply as never))
  expect(formatReply(reply as never, [job(1, 'npm run dev'), job(3, 'tsc\n-w\u001b')]).split('\n').at(-1)).toBe(
    'Still running: #1 npm run dev, #3 tsc -w\\u{1b}. What they change from now on is not checked.',
  )
  expect(formatReply({ ...reply, files: [] } as never, [job(1, 'npm run dev')])).toBe('')
})

test('a job that ended is told on one line, with how long it ran', () => {
  const job = { id: 1, command: 'npm run dev', end: { exitCode: 1, stopped: false }, elapsed: () => 182_400, output: () => ({ text: '', cut: false }) }

  expect(formatJobEnded(job)).toBe('Job #1 ended with exit code 1 after 3m02s: npm run dev')
  expect(formatJobEnded({ ...job, command: 'a\nb\u001b[2J' })).toBe('Job #1 ended with exit code 1 after 3m02s: a b\\u{1b}[2J')
})

test('a call of delegate in the background says so', () => {
  const call = { name: 'delegate', input: { background: true, tasks: [{ agent: 'explorer', label: 'map the store', task: 'LONG' }] } }

  expect(formatCall(call)).toBe('  · delegate explorer: map the store (in the background)')
})

test('says where the conversation is summarized, and who chose it', () => {
  const use = { used: 0, window: 1_000_000, summaryAt: 150_000 }

  expect(formatCompactAt(use, { at: 150_000, from: 'chosen' })).toBe('Summarizes at 150k tokens, chosen with /autocompact.')
  expect(formatCompactAt(use, { at: 150_000, from: 'project' })).toBe('Summarizes at 150k tokens, as xsidian-shell.config.json says.')
  expect(formatCompactAt({ ...use, summaryAt: 983_616 }, { from: 'default' })).toBe('Summarizes at 983k tokens, near the end of the window.')
  // More than fits in this model.
  expect(formatCompactAt({ ...use, summaryAt: 33_616 }, { at: 150_000, from: 'chosen' })).toBe('Summarizes at 33k tokens, near the end of the window: the 150k chosen do not fit in this model.')
})

test('a review says which lenses ran and why, what failed, what found each finding and what was refuted', () => {
  const finding = { file: 'a.ts', line: 3, problem: 'No timeout', failingCase: 'It hangs', exists: true }
  const report = done({
    status: 'verified',
    review: {
      status: 'inconclusive',
      requirements: [],
      findings: [
        { ...finding, severity: 'blocker', lens: 'resilience' },
        { ...finding, severity: 'advisory', refuted: 'it has one\u001b[2J' },
      ],
      lenses: { ran: ['resilience', 'risk'], reason: 'it calls\nout\u001b[2J', failed: [{ lens: 'risk', error: 'Too\u001b[2J long' }] },
      unrefuted: 'limit\u001b[2J',
    },
  })

  expect(report).toContain('Lenses: resilience, risk. it calls out[2J')
  expect(report).toContain('The risk lens did not finish: Too[2J long')
  expect(report).toContain('- blocker (resilience) a.ts:3: No timeout. Fails when: It hangs')
  expect(report).toContain('- advisory a.ts:3: No timeout. Fails when: It hangs. Refuted: it has one[2J')
  expect(report).toContain('The refuter failed, so what it was given still blocks: limit[2J')
  expect(report).not.toContain('\u001b[2J a')
  expect(report.replace(/\+const a = 1.*/s, '')).not.toContain('\u001b')
})

test('a review without lenses says nothing of them', () => {
  const report = done({ review: { status: 'approved', requirements: [], findings: [] } })

  expect(report).not.toContain('ens')
  expect(report).toContain('Review: approved')
})

test('lenses that never started are not listed as run', () => {
  const report = done({ review: { status: 'inconclusive', requirements: [], findings: [], lenses: { ran: [], failed: [{ lens: 'risk', error: 'Stopped.' }] } } })

  expect(report).not.toContain('Lenses:')
  expect(report).toContain('The risk lens did not finish: Stopped.')
})

test('a judgment says its verdict last, and who found each problem', () => {
  const found = { file: 'a.ts', line: 3, problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' as const, exists: true }
  const judgment = {
    status: 'escalated' as const,
    reason: 'Still blocking after 2 rounds: B1.',
    findings: [
      { ...found, id: 'A1', judge: 'judge-a' as const, solved: true as const },
      { ...found, id: 'B1', judge: 'judge-b' as const, after: 'judge-a: corroborated, still there' },
    ],
    checks: [{ command: 'bun test', status: 'passed' as const }],
    rounds: 2,
    files: ['a.ts'],
    corrections: [],
    moved: [],
    tokens: { input: 0, output: 0, total: 0, cached: 0, cacheWrite: 0 },
  }

  const text = formatJudgment(judgment)

  expect(text).toContain('- A1 blocker, solved a.ts:3: No owner check. Fails when: Anyone reads them')
  expect(text).toContain('- B1 blocker a.ts:3: No owner check. Fails when: Anyone reads them. After the correction: judge-a: corroborated, still there')
  expect(text).toContain('- passed: bun test')
  expect(text).toContain('Corrected in 2 rounds: a.ts. /commit commits it.')
  expect(text.endsWith('JUDGMENT: ESCALATED\nStill blocking after 2 rounds: B1.')).toBe(true)
  expect(formatJudgment({ ...judgment, status: 'approved', reason: undefined, findings: [], checks: [], rounds: 0, files: [], unchecked: true })).toBe(
    'The judges found nothing.\n\nJUDGMENT: APPROVED\nNo check was run: there is no command to check it.',
  )
  const refused = formatJudgment(judgment, 'Not committed: the last change ended as failed.')
  expect(refused).toContain('Corrected in 2 rounds: a.ts. Not committed: the last change ended as failed.')
  expect(refused).not.toContain('/commit commits it')
  expect(formatJudgment({ ...judgment, reason: 'a\u202eb failed' })).toContain('a\\u{202e}b failed')
  expect(formatJudgment({ ...judgment, status: 'not_judged', reason: 'There is no change to judge.' })).toBe('There is no change to judge.')
})

test('says which packages have a new version and how to get it', () => {
  expect(formatUpdatesSection([{ name: 'demo', from: '1.0.0', to: '1.1.0\u001b[2J' }])).toBe(
    '\n[Updates]\n  demo 1.0.0 → 1.1.0[2J\n  To update, run: xsidian-shell update --extensions. It counts from the next time you open the screen',
  )
})

test('says what an update did with each package', () => {
  const installed = { name: 'demo', version: '1.1.0', skills: ['a'], unused: [], unsaved: 0, unread: [] }
  expect(formatUpdate({ name: 'demo', status: 'updated', from: '1.0.0', installed })).toBe('Updated demo 1.0.0 → 1.1.0\nSkills:  a')
  expect(formatUpdate({ name: 'demo', status: 'current', version: '1.1.0' })).toBe('demo 1.1.0 is up to date')
  expect(formatUpdate({ name: 'demo', status: 'failed', problem: 'npm has no demo' })).toBe('Not updated: demo: npm has no demo')
  expect(formatUpdate({ name: 'demo', status: 'fixed' })).toContain('xsidian-shell add npm:demo')
})
