import { expect, test } from 'bun:test'
import { consoleWatch, createApprove, createAsk, createBlocked, createConfirm, createCorrect, createLeftovers, createNewCommand, createNext, createOffer, createPlanOffer, createQuestions, createRetry, createReview, type ApprovePrompts, type Prompts, type ReviewPrompts } from '../src/adapters/terminal.ts'

const cancelled = Symbol('cancelled')

function fakePrompts(reply: string | symbol) {
  const shown: { kind: 'select' | 'text'; options: any }[] = []
  const prompts = {
    select: async (options: object) => (shown.push({ kind: 'select', options }), reply),
    text: async (options: object) => (shown.push({ kind: 'text', options }), reply),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as Prompts

  return { prompts, shown }
}

test('offers a list when there are options, starting on the recommended one', async () => {
  const { prompts, shown } = fakePrompts('XLSX')

  const answer = await createAsk(true, prompts)({ question: 'Format?', options: ['CSV', 'XLSX'], recommended: 2 })

  expect(answer).toBe('XLSX')
  expect(shown[0]?.kind).toBe('select')
  expect(shown[0]?.options.initialValue).toBe('XLSX')
  expect(shown[0]?.options.options).toEqual([
    { value: 'CSV', label: 'CSV' },
    { value: 'XLSX', label: 'XLSX', hint: 'recommended' },
  ])
})

test('asks for free text without options', async () => {
  const { prompts, shown } = fakePrompts('budgets')

  expect(await createAsk(true, prompts)({ question: 'Which screen?', options: [] })).toBe('budgets')
  expect(shown[0]?.kind).toBe('text')
})

test('gives no answer when the person cancels', async () => {
  expect(await createAsk(true, fakePrompts(cancelled).prompts)({ question: 'q', options: [] })).toBeUndefined()
})

test('does not ask when there is no terminal', async () => {
  const { prompts, shown } = fakePrompts('x')

  expect(await createAsk(false, prompts)({ question: 'q', options: [] })).toBeUndefined()
  expect(shown).toEqual([])
})

test('removes control characters from what it shows', async () => {
  const { prompts, shown } = fakePrompts('a')

  await createAsk(true, prompts)({ question: 'q\u001b[2J', options: ['a\u0007'] })

  expect(shown[0]?.options.message).toBe('q[2J')
  expect(shown[0]?.options.options[0]).toEqual({ value: 'a\u0007', label: 'a', hint: 'recommended' })
})

function fakeConfirm(reply: boolean | symbol) {
  const shown: any[] = []
  const prompts = {
    confirm: async (options: object) => (shown.push(options), reply),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ApprovePrompts

  return { prompts, shown }
}

test('approves a command only on an explicit yes, with no as the default', async () => {
  const { prompts, shown } = fakeConfirm(true)

  expect(await createApprove('/repo', true, prompts)('npm test')).toBe('once')
  expect(shown[0].initialValue).toBe(false)
  expect(shown[0].message).toContain('npm test')
  expect(await createApprove('/repo', true, fakeConfirm(false).prompts)('npm test')).toBe('no')
  expect(await createApprove('/repo', true, fakeConfirm(cancelled).prompts)('npm test')).toBe('no')
})

test('does not approve without a terminal', async () => {
  const { prompts, shown } = fakeConfirm(true)

  expect(await createApprove('/repo', false, prompts)('rm x', true)).toBe('no')
  expect(shown).toEqual([])
})

test('shows hidden characters escaped instead of removing them', async () => {
  const { prompts, shown } = fakeConfirm(true)

  await createApprove('/repo', true, prompts)('echo a\r\u001b[2K\u202e\ncat\tx')

  expect(shown[0].message).toContain('echo a\\u{d}\\u{1b}[2K\\u{202e}\ncat\tx')
})

test('recommends the first option when none is given, so there is always a default', async () => {
  const { prompts, shown } = fakePrompts('a')

  await createAsk(true, prompts)({ question: 'q', options: ['a', 'b'] })

  expect(shown[0]?.options.options).toEqual([
    { value: 'a', label: 'a', hint: 'recommended' },
    { value: 'b', label: 'b' },
  ])
})

function fakeReview(choice: string | symbol, comment: string | symbol = 'one task') {
  const shown: any[] = []
  const printed: string[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), choice),
    text: async () => comment,
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ReviewPrompts

  return { review: createReview(true, prompts, (text) => printed.push(text)), shown, printed }
}

const document = { path: 'odd/tasks/a.md', text: '# A\u001b[2J\n\n## Specs\n', canChange: true }

test('shows the document with its lines, then takes the decision', async () => {
  const { review, shown, printed } = fakeReview('approve')

  expect(await review(document)).toEqual({ kind: 'approve' })
  expect(printed.join('\n')).toContain('# A[2J\n\n## Specs')
  expect(shown[0].message).toContain('odd/tasks/a.md')
  expect(shown[0].initialValue).toBe('approve')
  expect(shown[0].options.map((option: { value: string }) => option.value)).toEqual(['approve', 'change', 'stop'])
})

test('asks what to change, and offers no change once work has started', async () => {
  expect(await fakeReview('change').review(document)).toEqual({ kind: 'change', comment: 'one task' })

  const { review, shown } = fakeReview('stop')
  await review({ ...document, canChange: false })
  expect(shown[0].options.map((option: { value: string }) => option.value)).toEqual(['approve', 'stop'])
})

test.each([
  ['the choice is cancelled', cancelled, 'x'],
  ['the comment is cancelled', 'change', cancelled],
])('stops when %s', async (_, choice, comment) => {
  expect(await fakeReview(choice, comment).review(document)).toEqual({ kind: 'stop' })
})

test('without a terminal nothing is approved or confirmed', async () => {
  expect(await createReview(false)(document)).toEqual({ kind: 'stop' })
  expect(await createConfirm(false)('Continue?', true)).toBe(false)
})

test('confirms with the default it is given, and cancelling is a no', async () => {
  const yes = fakeConfirm(true)
  expect(await createConfirm(true, yes.prompts)('Continue with \u001b[2JT2?', true)).toBe(true)
  expect(yes.shown[0]).toEqual({ message: 'Continue with [2JT2?', initialValue: true })
  expect(await createConfirm(true, fakeConfirm(cancelled).prompts)('Continue?', true)).toBe(false)
})

const task = { id: 'T1', specs: ['S1'], title: 'Add \u001b[2Jtable', files: [], commit: 'feat: x', status: 'pending' as const }

test('asks what to do with the files left in the tree, stopping by default', async () => {
  const shown: any[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), 'check'),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ReviewPrompts

  expect(await createLeftovers(true, prompts)(task, ['a.sql', 'b\u0007.ts'], false, true)).toBe('check')
  expect(shown[0].message).toContain('T1: Add [2Jtable')
  expect(shown[0].message).toContain('- a.sql\n- b.ts')
  expect(shown[0].initialValue).toBe('stop')
  expect(shown[0].options.map((option: { value: string }) => option.value)).toEqual(['check', 'continue', 'stop'])
})

test('promises no check when there is no command to run', async () => {
  const shown: any[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), 'check'),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ReviewPrompts

  await createLeftovers(true, prompts)(task, ['a.sql'], false, false)
  await createLeftovers(true, prompts)(task, ['a.sql'], false, true)

  expect(shown.map((options) => options.options[0].label)).toEqual(['Yes, commit them unchecked', 'Yes, check and commit them'])
})

test.each([
  ['cancelled', true, cancelled],
  ['there is no terminal', false, 'check'],
])('leaves the files alone when %s', async (_, interactive, reply) => {
  const prompts = { select: async () => reply, isCancel: (value: unknown) => value === cancelled } as unknown as ReviewPrompts

  expect(await createLeftovers(interactive, prompts)(task, ['a.sql'], false, true)).toBe('stop')
})

test('asks what to do with a blocked task, offering to go on only when there is another', async () => {
  const shown: any[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), 'skip'),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ReviewPrompts
  const blocked = { ...task, status: 'blocked' as const, note: 'no \u001b[2Jkey' }

  expect(await createBlocked(true, prompts)(blocked, { ...task, id: 'T2' })).toBe('skip')
  await createBlocked(true, prompts)(blocked)

  expect(shown[0].message).toContain('T1: Add [2Jtable')
  expect(shown[0].message).toContain('no [2Jkey')
  expect(shown[0].initialValue).toBe('stop')
  expect(shown.map((one) => one.options.map((option: { value: string }) => option.value))).toEqual([
    ['start', 'skip', 'stop'],
    ['start', 'stop'],
  ])
})

test.each([
  ['cancelled', true, cancelled],
  ['there is no terminal', false, 'start'],
])('does not start a blocked task when %s', async (_, interactive, reply) => {
  const prompts = { select: async () => reply, isCancel: (value: unknown) => value === cancelled } as unknown as ReviewPrompts

  expect(await createBlocked(interactive, prompts)(task)).toBe('stop')
})

test('shows the end of a failed check before asking for another attempt', async () => {
  const { prompts, shown } = fakeConfirm(true)
  const printed: string[] = []
  const output = Array.from({ length: 30 }, (_, index) => `line ${index}\u001b`).join('\n')

  const retry = createRetry(true, prompts, (text) => printed.push(text))

  expect(await retry({ command: 'npm test', status: 'failed', output })).toBe(true)
  expect(printed.join('\n')).toContain('line 29')
  expect(printed.join('\n')).not.toContain('line 9\n')
  expect(printed.join('\n')).not.toContain('\u001b')
  expect(shown[0]).toEqual({ message: 'Let the worker try to fix it?', initialValue: true })
})

test.each([
  ['refused', true, false],
  ['cancelled', true, cancelled],
  ['there is no terminal', false, true],
])('tries no more when %s', async (_, interactive, reply) => {
  const retry = createRetry(interactive, fakeConfirm(reply).prompts, () => {})

  expect(await retry({ command: 'x', status: 'failed', output: 'BOOM' })).toBe(false)
})

const blocking = {
  status: 'rejected' as const,
  requirements: [{ id: 'S1', text: 'Only admins', verdict: 'unmet' as const, reason: 'no check' }],
  findings: [
    { file: 'a.ts', line: 3, problem: 'Check removed\u001b', failingCase: 'Anyone reads', severity: 'blocker' as const, exists: true },
    { file: 'b.ts', problem: 'A nit', failingCase: 'none', severity: 'advisory' as const, exists: true },
  ],
}

test('shows what blocks the change before asking to spend a correction', async () => {
  const { prompts, shown } = fakeConfirm(true)
  const printed: string[] = []

  expect(await createCorrect(true, prompts, (text) => printed.push(text))(blocking)).toBe(true)

  const text = printed.join('\n')
  for (const part of ['S1', 'Only admins', 'a.ts:3', 'Check removed', 'Anyone reads']) expect(text).toContain(part)
  expect(text).not.toContain('A nit')
  expect(text).not.toContain('\u001b')
  expect(shown[0]).toEqual({ message: 'Let the worker correct it? If the same problem is still there, it tries once more.', initialValue: true })
})

test.each([
  ['refused', true, false],
  ['cancelled', true, cancelled],
  ['there is no terminal', false, true],
])('corrects nothing when %s', async (_, interactive, reply) => {
  expect(await createCorrect(interactive, fakeConfirm(reply).prompts, () => {})(blocking)).toBe(false)
})

test('says when checking the files also spends tokens on a review', async () => {
  const shown: any[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), 'check'),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ReviewPrompts

  await createLeftovers(true, prompts)(task, ['a.sql'], false, true)
  await createLeftovers(true, prompts)(task, ['a.sql'], true, true)

  expect(shown.map((options) => options.options[0].hint)).toEqual(['no model', 'then a review, which spends tokens'])
})

test('warns before a command that names paths outside the project', async () => {
  const { prompts, shown } = fakeConfirm(true)
  const approve = createApprove('/repo', true, prompts)

  await approve('ls /tmp')
  await approve('ls src')

  expect(shown[0].message).toBe('Run this command?\nls /tmp\nWarning: it names paths outside the project: /tmp')
  expect(shown[1].message).toBe('Run this command?\nls src')
})

function fakeApproval(choice: string | symbol) {
  const shown: any[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), choice),
    confirm: async (options: object) => (shown.push(options), true),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ApprovePrompts

  return { prompts, shown }
}

test('a check can be approved for the whole run, with no as the default', async () => {
  const { prompts, shown } = fakeApproval('run')

  expect(await createApprove('/repo', true, prompts)('npm test', true)).toBe('run')

  expect(shown[0].initialValue).toBe('no')
  expect(shown[0].message).toBe('Run this command?\nnpm test')
  expect(shown[0].options.map((option: { value: string }) => option.value)).toEqual(['no', 'once', 'run'])
  // The screen stays open after a request, and the approval does not outlive it.
  expect(shown[0].options[2].hint).toBe('not asked again until this request ends')
  expect(await createApprove('/repo', true, fakeApproval(cancelled).prompts)('npm test', true)).toBe('no')
})

test('a command that names paths outside the project is never approved for the run', async () => {
  const { prompts, shown } = fakeApproval('run')

  expect(await createApprove('/repo', true, prompts)('ls /tmp', true)).toBe('once')

  expect(shown[0].options).toBeUndefined()
})

const unstarted = { command: '.venv/bin/python a.py', output: 'sh: .venv/bin/python: not found', unstartable: true }

test('asks for another command and shows why the one given did not start', async () => {
  const { prompts } = fakePrompts('  python3 a.py  ')
  const printed: string[] = []

  expect(await createNewCommand(true, prompts, (text) => void printed.push(text))(unstarted)).toBe('python3 a.py')
  expect(printed.join()).toContain('Could not start: .venv/bin/python a.py')
  expect(printed.join()).toContain('not found')
})

test('asks for another command when a check already fails, and says the same one runs it again', async () => {
  const { prompts, shown } = fakePrompts('make e2e')
  const printed: string[] = []

  await createNewCommand(true, prompts, (text) => void printed.push(text))({ command: 'make e2e', output: 'connection refused' })

  expect(printed.join()).toContain('Already fails, before any change: make e2e')
  expect(printed.join()).toContain('connection refused')
  expect(shown[0]?.options.message).toContain('The same one runs it again')
})

test.each([
  ['an empty answer', '', true],
  ['a cancel', cancelled, true],
  ['no terminal', 'python3 a.py', false],
])('keeps the command after %s', async (_, reply, interactive) => {
  expect(await createNewCommand(interactive, fakePrompts(reply).prompts, () => {})(unstarted)).toBeUndefined()
})

const offer = { message: 'fix: it', current: 'main', branch: 'fix/it', initial: 'branch' as const }

function offering(choice: string | symbol, typed: string | symbol = '') {
  const shown: any[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), choice),
    text: async (options: object) => (shown.push(options), typed),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as Prompts
  return { prompts, shown }
}

test('offers where to commit, starting on the given choice', async () => {
  const { prompts, shown } = offering('here')

  expect(await createOffer(true, prompts)(offer)).toEqual({ kind: 'here' })
  expect(shown[0].message).toBe('Commit this change?\nfix: it')
  expect(shown[0].options.map((option: { value: string }) => option.value)).toEqual(['branch', 'here', 'message', 'leave'])
  expect(shown[0].options.map((option: { label: string }) => option.label).join()).toContain('fix/it')
  expect(shown[0].initialValue).toBe('branch')
})

test('offers only what can be done, and says why leaving it comes first', async () => {
  const { prompts, shown } = offering('leave')

  await createOffer(true, prompts)({ message: 'fix: it', current: 'feat/x', initial: 'leave', doubt: 'It was not verified.' })

  expect(shown[0].message).toStartWith('It was not verified. Commit this change?')
  expect(shown[0].options.map((option: { value: string }) => option.value)).toEqual(['here', 'message', 'leave'])
})

test.each([
  ['docs: why', { kind: 'message', message: 'docs: why' }],
  [cancelled, { kind: 'message', message: 'fix: it' }],
])('asks for another message, and a cancel keeps the one there', async (typed, expected) => {
  const { prompts, shown } = offering('message', typed)

  expect(await createOffer(true, prompts)(offer)).toEqual(expected as never)
  expect(shown[1].initialValue).toBe('fix: it')
})

test.each([
  ['a cancel', cancelled, true],
  ['no terminal', 'here', false],
])('leaves the change after %s', async (_, choice, interactive) => {
  expect(await createOffer(interactive, offering(choice).prompts)(offer)).toEqual({ kind: 'leave' })
})

function fakeNext(choice: string | symbol, comment: string | symbol = ' by date ') {
  const shown: any[] = []
  const prompts = {
    select: async (options: object) => (shown.push(options), choice),
    text: async () => comment,
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ReviewPrompts

  return { next: createNext(true, prompts), shown }
}

const values = (shown: any) => shown.options.map((option: { value: string }) => option.value)

test('asks how to go on to the next task, continuing by default', async () => {
  const { next, shown } = fakeNext('continue')

  expect(await next('budgets', task)).toEqual({ kind: 'continue' })

  expect(shown[0].message).toBe('Continue with T1: Add [2Jtable?')
  expect([shown[0].initialValue, values(shown[0])]).toEqual(['continue', ['continue', 'change', 'stop']])
})

test('about a finished feature it offers a change, leaving it by default', async () => {
  const { next, shown } = fakeNext('stop')

  expect(await next('bud\u001bgets')).toEqual({ kind: 'stop' })

  expect(shown[0].message).toContain('budgets is finished')
  expect([shown[0].initialValue, values(shown[0])]).toEqual(['stop', ['stop', 'change']])
})

test('takes what should change in the words of the person', async () => {
  expect(await fakeNext('change').next('budgets', task)).toEqual({ kind: 'change', comment: 'by date' })
})

test.each([
  ['the choice is cancelled', cancelled, 'x'],
  ['the comment is cancelled', 'change', cancelled],
])('stops when %s at the question of how to go on', async (_, choice, comment) => {
  expect(await fakeNext(choice, comment).next('budgets', task)).toEqual({ kind: 'stop' })
})

test('without a terminal there is no going on', async () => {
  expect(await createNext(false)('budgets', task)).toEqual({ kind: 'stop' })
})

const asked = [
  { question: 'Which format?', header: 'Format', options: [{ label: 'CSV', description: 'plain' }, { label: 'XL\u001b[2JSX', description: 'sheet' }] },
  { question: 'Which columns?', header: 'Columns', multiSelect: true, options: [{ label: 'name', description: 'n' }, { label: 'total', description: 't' }] },
]

/** Prompts that answer each question with the next reply. */
function replying(...replies: unknown[]) {
  const shown: any[] = []
  const next = async (options: object) => (shown.push(options), replies.shift())
  const prompts = { select: next, multiselect: next, text: next, isCancel: (value: unknown) => value === cancelled }
  return { shown, prompts: prompts as never }
}

test('asks each question of the agent, safe to show, and gives back its own labels', async () => {
  const { prompts, shown } = replying(1, [0, 1])
  const answered: [string, string][] = []

  const answers = await createQuestions(prompts, (question, answer) => answered.push([question, answer]))(asked)

  expect(answers).toEqual([{ selected: ['XL\u001b[2JSX'] }, { selected: ['name', 'total'] }])
  expect(shown[0].options.map((option: { label: string }) => option.label)).toEqual(['CSV', 'XL[2JSX', 'Type something.'])
  expect(shown[0].options[0].hint).toBe('plain')
  expect(answered).toEqual([
    ['Which format?', 'XL[2JSX'],
    ['Which columns?', 'name, total'],
  ])
})

test('an answer can be typed, alone or besides what is marked', async () => {
  const { prompts } = replying(-1, 'JSON', [0, -1], 'and the date')

  const answers = await createQuestions(prompts, () => {})(asked)

  expect(answers).toEqual([
    { selected: [], typed: 'JSON' },
    { selected: ['name'], typed: 'and the date' },
  ])
})

test('cancelling one question cancels them all', async () => {
  const { prompts, shown } = replying(cancelled)

  expect(await createQuestions(prompts, () => {})(asked)).toBeUndefined()
  expect(shown).toHaveLength(1)
})

function fakePlan(choice: string | symbol) {
  const printed: string[] = []
  const said: string[] = []
  const asked: { message: string; initialValue?: string; options: { value: string; label: string }[] }[] = []
  const prompts = {
    select: async (options: (typeof asked)[number]) => (asked.push(options), choice),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ReviewPrompts
  return { printed, said, asked, offer: createPlanOffer(prompts, (text) => printed.push(text), (text) => said.push(text)) }
}

test('offers to plan a large task, after showing what the agent said', async () => {
  const { offer, printed, said, asked } = fakePlan('plan')

  expect(await offer('It takes **days**.', [])).toBe('plan')

  // As an answer, so the screen gives it its format.
  expect(said).toEqual(['It takes **days**.'])
  expect(printed).toEqual([])
  expect(asked[0]?.options.map((option) => option.value)).toEqual(['plan', 'here', 'leave'])
  expect(asked[0]?.initialValue).toBe('plan')
})

test('with uncommitted changes it says why there is no plan', async () => {
  const { offer, printed, asked } = fakePlan('here')

  expect(await offer('It takes days.', ['a.ts'])).toBe('here')

  expect(printed.join('\n')).toContain('a.ts')
  expect(printed.join('\n')).toContain('/commit for what xsidian-shell changed')
  expect(printed.join('\n')).toContain('discard')
  expect(asked[0]?.options.map((option) => option.value)).toEqual(['here', 'leave'])
  expect(asked[0]?.initialValue).toBe('leave')
})

test('cancelling the offer leaves it', async () => {
  expect(await fakePlan(cancelled).offer('It takes days.', [])).toBe('leave')
})

test.each([
  ['work', ['  · read_file a.ts', '  · read_skill tidy']],
  ['verify', ['  · read_file a.ts', '  · read_skill tidy']],
  ['review-risk', ['  · read_file a.ts', '  · read_skill tidy']],
  ['review-refuter', ['  · read_file a.ts', '  · read_skill tidy']],
  ['review-validator', ['  · read_file a.ts', '  · read_skill tidy']],
  ['judge-a', ['  · read_file a.ts', '  · read_skill tidy']],
  ['judge-b', ['  · read_file a.ts', '  · read_skill tidy']],
  ['judge-fix', ['  · read_file a.ts', '  · read_skill tidy']],
  ['plan', ['  · read_skill tidy']],
  ['triage', []],
  ['explore', []],
] as const)('the console shows the calls of %s as it always has, and nothing else of the run', (phase, lines) => {
  const printed: string[] = []
  const watch = consoleWatch((line) => printed.push(line), phase)

  watch.text('Looking.')
  watch.thought?.('Hm.')
  watch.call({ id: '1', name: 'read_file', input: { path: 'a.ts' } })
  watch.result({ id: '1', ok: true, output: 'secret content' })
  watch.call({ id: '2', name: 'read_skill', input: { skill: 'tidy' } })
  watch.end({ tokens: { input: 1, output: 1, total: 2, cached: 0, cacheWrite: 0 }, turns: 1 })

  expect(printed).toEqual([...lines])
})

// The ordinary text field shows what is in it, so no question takes a key there.
test.each<[string, (prompts: any) => Promise<unknown>]>([
  ['a question of a run', (prompts) => createAsk(true, prompts)({ question: 'q', options: [] })],
  ['a question of the agent', (prompts) => createQuestions(prompts, () => {})([{ question: 'q', header: 'h', options: [] }])],
  ['what should change', (prompts) => createNext(true, prompts)('budgets', undefined)],
  ['the command to run instead', (prompts) => createNewCommand(true, prompts, () => {})({ command: 'make', output: '' })],
  ['the commit message', (prompts) => createOffer(true, prompts)({ message: 'fix: it', current: 'feat/x', initial: 'leave' })],
])('%s does not take a key', async (_, ask) => {
  let validate: ((value: string) => string | Error | undefined) | undefined
  const prompts = {
    select: async ({ options }: { options: { value: unknown }[] }) => options.find((option) => ['change', 'message', -1].includes(option.value as never))?.value,
    text: async (question: { validate: typeof validate }) => {
      validate = question.validate
      return 'typed'
    },
    isCancel: () => false,
  }

  await ask(prompts)

  expect(validate?.('ABSKQmVkcm9ja0FQSUtleS1tYWRlLXVw')).toContain('/login')
  expect(validate?.('an ordinary answer')).toBeUndefined()
})
