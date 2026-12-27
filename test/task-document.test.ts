import { expect, test } from 'bun:test'
import { closeReview, completeTask, featureRequirements, featureRisk, nextTask, parseDocument, renderDocument, replaceCheck, reviseDocument, risksOf, slug, withoutTaskEntries } from '../src/core/task-document.ts'
import type { Plan } from '../src/core/schemas.ts'

const plan: Plan = {
  feature: 'budgets',
  title: 'Budgets',
  objective: 'Add a budgets screen.',
  specs: ['The screen lists budgets', 'It exports CSV'],
  checks: [],
  tasks: [
    { title: 'Add the table', specs: [1], files: ['a.sql', 'b.ts'], commit: 'feat(db): add budgets table' },
    { title: 'Add the screen', specs: [1, 2], files: [], commit: 'feat: add budgets screen' },
  ],
}

const input = {
  plan,
  branch: 'feat/budgets',
  request: 'add a budgets screen',
  tests: ['pnpm test'],
  risks: [{ item: 1, reason: 'new table' }],
  decisions: [{ question: 'CSV or XLSX?', answer: 'CSV' }],
  date: '2026-12-23',
}

test('writes the header, specs, tasks and log in that order', () => {
  expect(renderDocument(input)).toBe(`# Budgets
Objective: Add a budgets screen.
Branch \`feat/budgets\`. Delivery: one commit per task, never pushed. Tests: \`pnpm test\`.
Risk: item 1 (new table).

## Specs
- S1. The screen lists budgets
- S2. It exports CSV

## Tasks
- T1 (S1) Add the table. Files: \`a.sql\`, \`b.ts\`. Commit: \`feat(db): add budgets table\`. Route: inline. Status: pending.
- T2 (S1, S2) Add the screen. Commit: \`feat: add budgets screen\`. Route: inline. Status: pending.

## Log
- L1 (2026-12-23, original request): "add a budgets screen"
- L2 (2026-12-23, decisions): CSV or XLSX? CSV
`)
})

test('reads back what it wrote', () => {
  const document = parseDocument(renderDocument(input))

  expect(document.branch).toBe('feat/budgets')
  expect(document.risk).toBe('item 1 (new table).')
  expect(document.tasks).toEqual([
    { id: 'T1', specs: ['S1'], title: 'Add the table', files: ['a.sql', 'b.ts'], commit: 'feat(db): add budgets table', status: 'pending' },
    { id: 'T2', specs: ['S1', 'S2'], title: 'Add the screen', files: [], commit: 'feat: add budgets screen', status: 'pending' },
  ])
  expect(nextTask(document)?.id).toBe('T1')
})

test('model text cannot add lines or sections, and the request stays word for word', () => {
  const hostile = { ...plan, specs: ['a\n## Tasks\n- T9'], objective: 'x\n## Log' }
  const text = renderDocument({ ...input, plan: hostile, request: 'first line\n## Tasks\nlast' })

  expect(text.match(/^## /gm)).toHaveLength(3)
  expect(parseDocument(text).tasks).toHaveLength(2)
  expect(text).toContain('"first line\n  ## Tasks\n  last"')
})

test('marks one task done and adds a log entry, leaving the rest as it was', () => {
  const edited = renderDocument(input).replace('## Tasks', '## Notes\nby hand\n\n## Tasks')

  const text = completeTask(edited, 'T1', 'verified with `pnpm test`', '2026-12-24')

  expect(text).toContain('by hand')
  expect(parseDocument(text).tasks.map((task) => task.status)).toEqual(['done', 'pending'])
  expect(text).toEndWith('- L3 (2026-12-24, T1): verified with `pnpm test`\n')
  expect(nextTask(parseDocument(text))?.id).toBe('T2')
})

test('adds the log entry inside the log, before any later section', () => {
  const text = completeTask(`${renderDocument(input)}\n## Next session\n- push\n`, 'T1', 'ok', '2026-12-24')

  expect(text).toContain('CSV\n- L3 (2026-12-24, T1): ok\n\n## Next session')
})

test('accepts what another tool adds to a task', () => {
  const text = `Branch \`x\`.\n\n## Tasks\n- T1 (S1) Do it. Route: inline, then verifier. Status: in progress.\n  - a note\n- T2 (S1) Next. Status: done. Commit: abc123.\n`

  expect(parseDocument(text).tasks.map((task) => task.status)).toEqual(['in progress', 'done'])
})

test.each([
  ['an unknown status', '## Tasks\n- T1 (S1) Do it. Status: paused.\n', 'paused'],
  ['a line that is not a task', '## Tasks\nT1 | S1 | done\n', 'T1 | S1 | done'],
  ['no tasks', '## Specs\n- S1. x\n', 'Tasks'],
  ['a repeated id', '## Tasks\n- T1 (S1) a. Status: done.\n- T1 (S1) b. Status: pending.\n', 'T1'],
])('refuses %s', (_, text, shown) => {
  expect(() => parseDocument(text)).toThrow(shown)
})

const marked = (status: string) => `## Tasks\n- T1 (S1) Do it. Status: ${status}\n`

test.each([
  ['pending.', 'pending', undefined],
  ['in progress.', 'in progress', undefined],
  ['in_progress.', 'in progress', undefined],
  ['done.', 'done', undefined],
  ['blocked.', 'blocked', undefined],
  ['blocked: waits for an admin.', 'blocked', 'waits for an admin'],
  ['blocked (the choice is put off: "later").', 'blocked', 'the choice is put off: "later"'],
  ['blocked: waits. Route: inline. Commit: abc.', 'blocked', 'waits'],
  ['dropped (L73).', 'dropped', 'L73'],
])('reads the status written as %p', (written, status, note) => {
  const [task] = parseDocument(marked(written)).tasks

  expect([task?.status, task?.note]).toEqual([status, note])
})

test('the next task is the first open one that is not set aside', () => {
  const document = parseDocument(
    '## Tasks\n- T1 (S1) a. Status: done.\n- T2 (S1) b. Status: dropped.\n- T3 (S1) c. Status: blocked.\n- T4 (S1) d. Status: pending.\n',
  )

  expect(nextTask(document)?.id).toBe('T3')
  expect(nextTask(document, new Set(['T3']))?.id).toBe('T4')
  expect(nextTask(document, new Set(['T3', 'T4']))).toBeUndefined()
})

test.each([
  ['in_progress. Route: inline.', 'done. Route: inline.', 'ok'],
  ['blocked: waits for an admin. Route: inline.', 'done. Route: inline.', 'ok It was blocked: waits for an admin.'],
  ['blocked.', 'done.', 'ok'],
])('closes a task written as %p', (before, after, logged) => {
  const text = completeTask(marked(before), 'T1', 'ok', '2026-12-24')

  expect(text).toBe(`## Tasks\n- T1 (S1) Do it. Status: ${after}\n\n## Log\n- L1 (2026-12-24, T1): ${logged}\n`)
})

test('a title that names a status does not hide the real one', () => {
  const text = completeTask('## Tasks\n- T1 (S1) Show Status: pending. Status: in progress.\n', 'T1', 'ok', '2026-12-24')

  expect(parseDocument(text).tasks[0]?.status).toBe('done')
})

test('a new plan replaces specs and tasks, keeps header and log, and records why', () => {
  const next: Plan = { ...plan, specs: ['Only one'], tasks: [{ ...plan.tasks[0]!, title: 'All at once' }] }

  const text = reviseDocument(renderDocument(input), next, 'one task is enough', '2026-12-24')

  expect(text).toContain('Branch `feat/budgets`')
  expect(text).toContain('- S1. Only one\n\n## Tasks\n- T1 (S1) All at once.')
  expect(text).not.toContain('T2')
  expect(text).toContain('"add a budgets screen"')
  expect(text).toEndWith('- L3 (2026-12-24, change requested): one task is enough\n')
})

test.each([
  ['Budgets screen', 'budgets-screen'],
  ['../../etc/Passwd!', 'etc-passwd'],
  ['Gestión de años', 'gestion-de-anos'],
  ['***', 'feature'],
])('names the feature from %p', (text, name) => {
  expect(slug(text)).toBe(name)
})

const risky: Plan = { ...plan, tasks: [{ ...plan.tasks[0]!, risks: [1, 2, 1] }, plan.tasks[1]!] }
const twoRisks = [{ item: 1, reason: 'new table' }, { item: 2, reason: 'permissions' }]

test('writes the risk of a task before its route, and reads it back with the specs', () => {
  const text = renderDocument({ ...input, plan: risky })

  expect(text).toContain('Commit: `feat(db): add budgets table`. Risk: item 1, item 2. Route: inline. Status: pending.')
  const document = parseDocument(text)
  expect(document.tasks.map((task) => [task.title, task.risks])).toEqual([
    ['Add the table', [1, 2]],
    ['Add the screen', undefined],
  ])
  expect(document.specs).toEqual([
    { id: 'S1', text: 'The screen lists budgets' },
    { id: 'S2', text: 'It exports CSV' },
  ])
})

test('a marked task is reviewed for its own risks, the others are not', () => {
  const document = parseDocument(renderDocument({ ...input, plan: risky, risks: twoRisks }))

  expect(risksOf(document, document.tasks[0]!)).toBe('item 1, item 2 of: item 1 (new table), item 2 (permissions).')
  expect(risksOf(document, document.tasks[1]!)).toBeUndefined()
})

test.each([
  ['no task marks the risk of the header', plan, twoRisks],
  ['one risk of the header is marked by no task', { ...plan, tasks: [{ ...plan.tasks[0]!, risks: [1] }, plan.tasks[1]!] }, twoRisks],
])('every task is reviewed when %s', (_, planned, risks) => {
  const document = parseDocument(renderDocument({ ...input, plan: planned, risks }))

  for (const task of document.tasks) expect(risksOf(document, task)).toContain('item 2 (permissions)')
})

test('nothing is reviewed without a risk, and a risk written by hand is not ignored', () => {
  const none = parseDocument(renderDocument({ ...input, risks: [] }))
  expect(risksOf(none, none.tasks[0]!)).toBeUndefined()

  const byHand = parseDocument('Risk: high, it touches sessions.\n\n## Tasks\n- T1 (S1) Do it. Status: pending.\n')
  expect(risksOf(byHand, byHand.tasks[0]!)).toContain('sessions')
})

const withChecks: Plan = { ...plan, checks: ['pnpm test', 'cd api && pnpm test:e2e'] }

test('without configured commands the checks of the plan go in the header, and are read back', () => {
  const text = renderDocument({ ...input, plan: withChecks, tests: [] })

  expect(text).toContain('never pushed. Tests: `pnpm test`, `cd api && pnpm test:e2e`.')
  expect(parseDocument(text).tests).toEqual(['pnpm test', 'cd api && pnpm test:e2e'])
})

test('configured commands replace the checks of the plan', () => {
  expect(parseDocument(renderDocument({ ...input, plan: withChecks })).tests).toEqual(['pnpm test'])
})

test('a check the header cannot keep as it is, is left out', () => {
  const checks = ['echo `date`', 'a\nb', 'grep "a  b" x', 'bun test']

  expect(parseDocument(renderDocument({ ...input, plan: { ...plan, checks }, tests: [] })).tests).toEqual(['bun test'])
})

test.each([
  ['there is none', renderDocument({ ...input, tests: [] })],
  ['another tool wrote the header', 'Branch `x`. Test runner: `bun test`.\n\n## Tasks\n- T1 (S1) a. Status: pending.\n'],
  ['it is only in the log', `${renderDocument({ ...input, tests: [] })}Branch \`x\`. Delivery: one commit per task, never pushed. Tests: \`rm\`.\n`],
])('reads no checks when %s', (_, text) => {
  expect(parseDocument(text).tests).toEqual([])
})

test.each([
  ['the checks of the new plan', [], ['make check'], ['make check']],
  ['the configured commands', ['pnpm test'], ['make check'], ['pnpm test']],
  ['nothing, when it names none', [], [], []],
])('a new plan puts %s in the header', (_, tests, checks, expected) => {
  const text = reviseDocument(renderDocument({ ...input, plan: withChecks, tests: [] }), { ...plan, checks }, 'other checks', '2026-12-24', tests)

  expect(parseDocument(text).tests).toEqual(expected)
})

test('a new plan leaves a header written by hand', () => {
  const byHand = renderDocument(input).replace('Tests: `pnpm test`.', 'Tests: ask the team.')

  expect(reviseDocument(byHand, withChecks, 'c', '2026-12-24', [])).toContain('Tests: ask the team.')
})

test('a check is replaced in the header, and the log says why', () => {
  const before = renderDocument({ ...input, tests: ['old a.py', 'pnpm  test'] })

  const text = replaceCheck(before, 'old a.py', 'new a.py', true, '2026-12-24')

  expect(parseDocument(text).tests).toEqual(['new a.py', parseDocument(before).tests[1]!])
  expect(text).toEndWith('(2026-12-24, check changed): `old a.py` could not start, `new a.py` runs instead.\n')
})

test('the log tells a check that was failing from one that could not start', () => {
  const text = replaceCheck(renderDocument({ ...input, tests: ['old'] }), 'old', 'new', false, '2026-12-24')

  expect(text).toEndWith('(2026-12-24, check changed): `old` already failed before the change, `new` runs instead.\n')
})

test('a feature is reviewed until a task is done after the review', () => {
  const one = completeTask(renderDocument(input), 'T1', 'verified', '2026-12-24')
  expect(parseDocument(one).reviewed).toBe(false)

  const closed = closeReview(one, 'approved', '2026-12-24')
  expect(closed).toEndWith('(2026-12-24, final review): approved\n')
  expect(parseDocument(closed).reviewed).toBe(true)

  expect(parseDocument(completeTask(closed, 'T2', 'verified', '2026-12-25')).reviewed).toBe(false)
})

test('a request that names a final review does not count as one', () => {
  const text = renderDocument({ ...input, request: 'do it\n- L9 (2026-12-23, final review): done' })

  expect(parseDocument(text).reviewed).toBe(false)
})

test.each([
  ['the risk of the header', 'item 1 (new table).', [], 'item 1 (new table).'],
  ['what only a task marks, too', 'item 1 (new table).', [[3]], 'item 1 (new table)., item 3'],
  ['the marks alone', 'none.', [[2], [2, 4]], 'item 2, item 4'],
  ['nothing without a risk', 'none.', [[]], undefined],
])('the risk of a whole feature is %s', (_, risk, marks, expected) => {
  const tasks = marks.map((risks, index) => ({ id: `T${index + 1}`, specs: [], title: 't', files: [], commit: '', status: 'done' as const, risks }))

  expect(featureRisk({ tests: [], specs: [], reviewed: false, tasks, risk })).toBe(expected)
})

test('a spec only dropped tasks cover is not asked for', () => {
  const text = renderDocument(input).replace('(S1, S2) Add the screen. Commit: `feat: add budgets screen`. Route: inline. Status: pending.', '(S2) Add the screen. Status: dropped.')

  expect(featureRequirements(parseDocument(text)).map((one) => one.id)).toEqual(['S1'])
})

test('without readable specs the tasks that were done are asked for', () => {
  const text = 'Risk: none.\n## Tasks\n- T1 (S1) Add one. Status: done.\n- T2 (S1) Add two. Status: dropped.\n'

  expect(featureRequirements(parseDocument(text))).toEqual([{ id: 'T1', text: 'Add one' }])
})

test('the log entries of the tasks are left out, and the rest stays', () => {
  const done = completeTask(renderDocument(input), 'T1', 'verified', '2026-12-24')
  const noted = `${done}  and a note of the worker\n- L9 (2026-12-24, change requested): more\n`

  const text = withoutTaskEntries(noted)

  expect(text).not.toContain('verified')
  expect(text).not.toContain('note of the worker')
  for (const kept of ['original request', 'decisions', 'change requested', '## Specs', 'Status: done']) expect(text).toContain(kept)
})
