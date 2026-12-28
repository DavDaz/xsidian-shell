import { afterEach, expect, test } from 'bun:test'
import { createApprove, createAsk, createReview } from '../src/adapters/terminal.ts'
import { createScreen, type Screen } from '../src/adapters/tui/screen.ts'
import { FakeTerminal } from './fake-terminal.ts'

const ENTER = '\r'
const ALT_ENTER = '\x1b\r'
const CTRL_J = '\n'
const CTRL_C = '\x03'
const ESC = '\x1b'
const UP = '\x1b[A'
const DOWN = '\x1b[B'
/** Ctrl-C being let go, as a terminal with the Kitty protocol reports it. */
const CTRL_C_RELEASE = '\x1b[99;5:3u'

let opened: Screen[] = []
afterEach(async () => {
  for (const screen of opened) await screen.close()
  opened = []
})

function open() {
  const terminal = new FakeTerminal()
  let interrupted = 0
  const screen = createScreen(terminal, { interrupt: () => interrupted++ })
  opened.push(screen)
  return { terminal, screen, interrupted: () => interrupted }
}

test('shows what is printed, with its indentation and without control characters', async () => {
  const { terminal, screen } = open()

  screen.print('Diff:\n    indented\u001b[2J\u0007 line')
  await terminal.press()

  expect(terminal.text()).toContain('Diff:')
  expect(terminal.text()).toContain('    indented[2J line')
  expect(terminal.written).not.toContain('\u001b[2J line')
})

test('reads the message typed, on Enter', async () => {
  const { terminal, screen } = open()
  const message = screen.read()

  await terminal.type('where is the session checked?')
  await terminal.press(ENTER)

  expect(await message).toBe('where is the session checked?')
})

test.each([ALT_ENTER, CTRL_J])('adds a line with %p', async (newLine) => {
  const { terminal, screen } = open()
  const message = screen.read()

  await terminal.type('one')
  await terminal.press(newLine)
  await terminal.type('two')
  await terminal.press(ENTER)

  expect(await message).toBe('one\ntwo')
})

test('brings back an earlier message with the up arrow', async () => {
  const { terminal, screen } = open()
  const first = screen.read()
  await terminal.type('first message')
  await terminal.press(ENTER)
  await first

  const second = screen.read()
  await terminal.press(UP, ENTER)

  expect(await second).toBe('first message')
})

test('Ctrl-C clears the text, and leaves when there is none', async () => {
  const { terminal, screen } = open()
  const message = screen.read()

  await terminal.type('not this')
  await terminal.press(CTRL_C, CTRL_C_RELEASE)
  await terminal.type('this')
  await terminal.press(ENTER)
  expect(await message).toBe('this')

  const left = screen.read()
  await terminal.press(CTRL_C)
  expect(await left).toBeUndefined()
})

test('discards what is typed while it works, so it answers nothing unseen', async () => {
  const { terminal, screen, interrupted } = open()

  await terminal.type('early')
  await terminal.press(ENTER, ESC, CTRL_C_RELEASE)
  const message = screen.read()
  await terminal.type('later')
  await terminal.press(ENTER)

  expect(await message).toBe('later')
  expect(interrupted()).toBe(0)
})

test('Ctrl-C while working gives the terminal back and interrupts', async () => {
  const { terminal, interrupted } = open()

  await terminal.press(CTRL_C)

  expect(terminal.stopped).toBe(true)
  expect(interrupted()).toBe(1)
})

const colors = { message: 'Which format?', options: [{ value: 'csv', label: 'CSV' }, { value: 'xlsx', label: 'XLSX', hint: 'recommended' }] }

test('a list starts on its initial value and moves with the arrows', async () => {
  const { terminal, screen } = open()

  const initial = screen.prompts.select({ ...colors, initialValue: 'xlsx' })
  await terminal.press(ENTER)
  expect(await initial).toBe('xlsx')

  const moved = screen.prompts.select({ ...colors, initialValue: 'xlsx' })
  await terminal.press(DOWN, ENTER)
  expect(await moved).toBe('csv')

  const back = screen.prompts.select(colors)
  await terminal.press(UP, ENTER)
  expect(await back).toBe('xlsx')
})

test('keeps the question and the answer in sight', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.select({ ...colors, initialValue: 'csv' })

  await terminal.press()
  expect(terminal.text()).toContain('XLSX (recommended)')

  // What is drawn once it is answered.
  const written = await terminal.after(() => terminal.press(ENTER))
  await answer

  expect(written).toContain('Which format?')
  expect(written).toContain('> CSV')
})

test.each([ESC, CTRL_C])('%p cancels a question', async (key) => {
  const { terminal, screen, interrupted } = open()
  const answer = screen.prompts.select(colors)

  await terminal.press(key)

  expect(screen.prompts.isCancel(await answer)).toBe(true)
  expect(interrupted()).toBe(0)
})

test('shows a long option whole', async () => {
  const { terminal, screen } = open()
  terminal.columns = 30
  const label = `Yes, on a new branch: feat/${'very-long-name-'.repeat(4)}end`

  const answer = screen.prompts.select({ message: 'Commit?', options: [{ value: 'branch', label }] })
  await terminal.press()

  expect(terminal.text().replace(/\s/g, '')).toContain(label.replace(/\s/g, ''))
  await terminal.press(ENTER)
  await answer
})

test('a yes or no takes its default', async () => {
  const { terminal, screen } = open()

  const yes = screen.prompts.confirm({ message: 'Go on?' })
  await terminal.press(ENTER)
  const no = screen.prompts.confirm({ message: 'Go on?', initialValue: false })
  await terminal.press(ENTER)

  expect(await yes).toBe(true)
  expect(await no).toBe(false)
})

test('takes free text, starting from the value given', async () => {
  const { terminal, screen } = open()

  const answer = screen.prompts.text({ message: 'Commit message', initialValue: 'feat: add b' })
  await terminal.type(' screen')
  await terminal.press(ENTER)

  expect(await answer).toBe('feat: add b screen')
})

test('asks again while the text does not pass, and keeps what was typed', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.text({ message: 'Which screen?', validate: (value) => (value?.trim().includes(' ') ? undefined : 'Write two words') })

  await terminal.type('budgets')
  await terminal.press(ENTER)
  expect(terminal.text()).toContain('Write two words')

  await terminal.type(' screen')
  await terminal.press(ENTER)

  expect(await answer).toBe('budgets screen')
})

test('cancels free text with Esc', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.text({ message: 'Command to run instead?' })

  await terminal.press(ESC)

  expect(screen.prompts.isCancel(await answer)).toBe(true)
})

// The questions of xsidian-shell run on the screen as they are.
test('a command is approved only by choosing it', async () => {
  const { terminal, screen } = open()
  const approve = createApprove('/repo', true, screen.prompts)

  const byDefault = approve('rm -rf build')
  await terminal.press(ENTER)
  const chosen = approve('rm -rf build')
  await terminal.press(UP, ENTER)
  const cancelled = approve('rm -rf build')
  await terminal.press(ESC)

  expect([await byDefault, await chosen, await cancelled]).toEqual(['no', 'once', 'no'])
  expect(terminal.text()).toContain('rm -rf build')
})

test('the open questions of a request are answered on the screen', async () => {
  const { terminal, screen } = open()

  const answer = createAsk(true, screen.prompts)({ question: 'Format?', options: ['CSV', 'XLSX'], recommended: 2 })
  await terminal.press(ENTER)

  expect(await answer).toBe('XLSX')
})

test('a feature document is shown and a change to it can be asked for', async () => {
  const { terminal, screen } = open()
  const review = createReview(true, screen.prompts, screen.print)

  const decision = review({ path: 'odd/tasks/a.md', text: '# Feature\n- T1', canChange: true })
  await terminal.press(DOWN, ENTER)
  await terminal.type('add a test')
  await terminal.press(ENTER)

  expect(await decision).toEqual({ kind: 'change', comment: 'add a test' })
  expect(terminal.text()).toContain('- T1')
})

test('leaving takes the spinner off the screen', async () => {
  const { terminal, screen } = open()
  const message = screen.read()
  await terminal.type('/exit')
  await terminal.press(ENTER)
  await message
  expect(terminal.text()).toContain('Working')

  await screen.close()

  expect(terminal.lastFrame()).not.toContain('Working')
})

test('leaving keeps the last lines whole', async () => {
  const { terminal, screen } = open()
  const message = screen.read()
  await terminal.type('/exit')
  await terminal.press(ENTER)
  await message
  // The spinner is shown under this line when the screen is closed, as after /exit.
  screen.print('switch back')
  await terminal.press()

  await screen.close()

  expect(terminal.onScreen()).toContain('switch back')
  expect(terminal.onScreen()).not.toContain('Working')
})

test('closing gives the terminal back once', async () => {
  const { terminal, screen } = open()

  await screen.close()
  await screen.close()

  expect(terminal.stopped).toBe(true)
})

const SPACE = ' '

test('several options are marked with space, and Enter sends them', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.multiselect({ message: 'Which?', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }] })

  await terminal.press(SPACE, DOWN, DOWN, SPACE, ENTER)

  expect(await answer).toEqual(['a', 'c'])
  expect(terminal.text()).toContain('> A, C')
})

test('Enter with none marked takes the one pointed at', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.multiselect({ message: 'Which?', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] })

  await terminal.press(DOWN, ENTER)

  expect(await answer).toEqual(['b'])
})

test('Esc stops what can be stopped, and nothing else', async () => {
  const { terminal, screen, interrupted } = open()
  let signal: AbortSignal | undefined
  let finish = () => {}
  const running = screen.interruptible((given) => {
    signal = given
    return new Promise<string>((resolve) => (finish = () => resolve('done')))
  })

  await terminal.press()
  expect(terminal.text()).toContain('Esc stops')
  await terminal.press(ESC)
  expect(signal?.aborted).toBe(true)

  finish()
  expect(await running).toBe('done')
  expect(interrupted()).toBe(0)
})

test('Esc in a question cancels only the question', async () => {
  const { terminal, screen } = open()
  let signal: AbortSignal | undefined
  const answer = await screen.interruptible(async (given) => {
    signal = given
    const asked = screen.prompts.select(colors)
    await terminal.press(ESC)
    return asked
  })

  expect(screen.prompts.isCancel(answer)).toBe(true)
  expect(signal?.aborted).toBe(false)
})

const models = {
  message: 'Which model?',
  options: Array.from({ length: 30 }, (_, index) => ({ value: `model-${index}`, label: `Model ${index}`, hint: `vendor.model-${index}` })),
}

test('a long list is searched, a few of its options at a time', async () => {
  const { terminal, screen } = open()
  const picked = screen.prompts.pick({ ...models, initialValue: 'model-3' })
  await terminal.press()
  expect(terminal.text()).toContain('→ Model 3')
  expect(terminal.text()).not.toContain('Model 25')

  await terminal.type('25')
  await terminal.press(ENTER)

  expect(await picked).toBe('model-25')
})

test('a search starts from what was written, moves with the arrows and is cancelled with Esc', async () => {
  const { terminal, screen } = open()

  const second = screen.prompts.pick({ ...models, query: 'model-1' })
  await terminal.press(DOWN, ENTER)
  expect(await second).not.toBe('model-1')

  const cancelled = screen.prompts.pick(models)
  await terminal.press(ESC)
  expect(screen.prompts.isCancel(await cancelled)).toBe(true)
})

test('a search that matches nothing picks nothing', async () => {
  const { terminal, screen } = open()
  const picked = screen.prompts.pick(models)

  await terminal.type('zzz')
  await terminal.press(ENTER)
  expect(terminal.text()).toContain('Nothing matches')

  await terminal.press(ESC)
  expect(screen.prompts.isCancel(await picked)).toBe(true)
})

test('a message sent to it is read at once, and what was being written stays', async () => {
  const { terminal, screen } = open()
  const first = screen.read()
  await terminal.type('half')

  screen.send('from outside')
  expect(await first).toEqual({ sent: 'from outside' })

  const second = screen.read()
  await terminal.type(' written')
  await terminal.press(ENTER)
  expect(await second).toBe('half written')
})

test('what is sent while it works is read after, in order, unless it is dropped', async () => {
  const { terminal, screen } = open()
  screen.send('one')
  screen.send('two')
  expect(await screen.read()).toEqual({ sent: 'one' })
  expect(await screen.read()).toEqual({ sent: 'two' })

  screen.send('three')
  screen.drop()
  const next = screen.read()
  await terminal.type('mine')
  await terminal.press(ENTER)
  expect(await next).toBe('mine')
})

test('Esc drops what was sent, and what is still sent while it stops', async () => {
  const { terminal, screen } = open()
  const done = screen.interruptible(async (signal) => {
    screen.send('before')
    await new Promise((resolve) => signal.addEventListener('abort', resolve))
    screen.send('after')
  })
  await terminal.press(ESC)
  await done

  const next = screen.read()
  await terminal.type('mine')
  await terminal.press(ENTER)
  expect(await next).toBe('mine')
})

test('a question that comes while a message is written goes back to it', async () => {
  const { terminal, screen } = open()
  const message = screen.read()
  await terminal.type('half')

  const sure = screen.prompts.confirm({ message: 'Sure?' })
  screen.send('meanwhile')
  await terminal.press(ENTER)
  expect(await sure).toBe(true)

  expect(await message).toEqual({ sent: 'meanwhile' })
  const next = screen.read()
  await terminal.type(' written')
  await terminal.press(ENTER)
  expect(await next).toBe('half written')
})
