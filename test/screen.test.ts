import { afterEach, expect, test } from 'bun:test'
import { resetCapabilitiesCache, setCapabilities } from '@earendil-works/pi-tui'
import { createApprove, createAsk, createReview } from '../src/adapters/terminal.ts'
import { createScreen, type Screen } from '../src/adapters/tui/screen.ts'
import type { RunWatch } from '../src/core/agent-runner.ts'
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

test('a question that comes while a message is written goes back to it', async () => {
  const { terminal, screen } = open()
  const message = screen.read()
  await terminal.type('half')

  const sure = screen.prompts.confirm({ message: 'Sure?' })
  await terminal.press(ENTER)
  expect(await sure).toBe(true)

  await terminal.type(' written')
  await terminal.press(ENTER)
  expect(await message).toBe('half written')
})

test('a question asked during another is answered first, and then the other comes back', async () => {
  const { terminal, screen } = open()
  const first = screen.prompts.confirm({ message: 'First?' })
  const second = screen.prompts.confirm({ message: 'Second?' })

  await terminal.press(ENTER)
  expect(await second).toBe(true)
  await terminal.press(DOWN, ENTER)
  expect(await first).toBe(false)
})

const TAB = '\t'
const commands = [
  { name: 'help', description: 'shows this' },
  { name: 'new', description: 'forgets the conversation' },
  { name: 'model', description: 'chooses the model' },
  { name: 'exit', description: 'leaves' },
]

/** A screen reading a message, with the commands it can complete. */
function completing() {
  const opened = open()
  opened.screen.complete(() => commands)
  return { ...opened, message: opened.screen.read() }
}

test('a slash lists the commands, and typing narrows them to those that start so', async () => {
  const { terminal } = completing()

  await terminal.type('/')
  for (const { name, description } of commands) {
    expect(terminal.onScreen()).toContain(name)
    expect(terminal.onScreen()).toContain(description)
  }

  await terminal.type('ne')
  expect(terminal.onScreen()).toContain('forgets the conversation')
  expect(terminal.onScreen()).not.toContain('chooses the model')
})

test('Enter runs the command pointed at', async () => {
  const { terminal, message } = completing()

  await terminal.type('/mo')
  await terminal.press(ENTER)

  expect(await message).toBe('/model')
})

test('the arrows move along the commands', async () => {
  const { terminal, message } = completing()

  await terminal.type('/')
  await terminal.press(DOWN, ENTER)

  expect(await message).toBe('/new')
})

test('Tab completes the command, so more can be written after it', async () => {
  const { terminal, message } = completing()

  await terminal.type('/mod')
  await terminal.press(TAB)
  await terminal.type('sonnet')
  await terminal.press(ENTER)

  expect(await message).toBe('/model sonnet')
})

test('a command not written from its start is not completed', async () => {
  const { terminal, message } = completing()

  await terminal.type('/nw')
  await terminal.press(ENTER)

  expect(await message).toBe('/nw')
})

test('a path is sent as it was written', async () => {
  const { terminal, message } = completing()

  await terminal.type('/api/users fails')
  await terminal.press(ENTER)

  expect(await message).toBe('/api/users fails')
})

test('Tab outside a command does nothing', async () => {
  const { terminal, message } = completing()

  await terminal.type('look at src')
  await terminal.press(TAB, ENTER)

  expect(await message).toBe('look at src')
})

test('Esc closes the list and leaves the text, and Ctrl-C clears it', async () => {
  const { terminal, message } = completing()

  await terminal.type('/ne')
  await terminal.press(ESC)
  expect(terminal.onScreen()).not.toContain('forgets the conversation')

  await terminal.press(CTRL_C)
  await terminal.type('hello')
  await terminal.press(ENTER)
  expect(await message).toBe('hello')
})

test('a question does not complete commands', async () => {
  const { terminal, screen } = open()
  screen.complete(() => commands)
  const answer = screen.prompts.text({ message: 'What?' })

  await terminal.type('/ne')
  await terminal.press(ENTER)

  expect(await answer).toBe('/ne')
})

test('what a command is called cannot rewrite the terminal', async () => {
  const { terminal, screen } = open()
  screen.complete(() => [{ name: 'gentle:status', description: 'bad\u001b[2J\nnews' }])
  void screen.read()

  await terminal.type('/ge')

  expect(terminal.written).not.toContain('bad\u001b[2J')
  expect(terminal.onScreen()).toContain('bad[2J news')
})

test('shows an answer with its format, without the signs', async () => {
  const { terminal, screen } = open()

  screen.say('## Plan\nuse **bold** and `code`\n\n1. one\n3. three\n\nThe $HOME and $PATH stay, and \\*this\\* too.')
  await terminal.press()

  const shown = terminal.onScreen()
  expect(shown).toContain('Plan\n')
  expect(shown).not.toContain('## Plan')
  expect(shown).toContain('use bold and code')
  expect(shown).toContain('1. one')
  expect(shown).toContain('3. three')
  expect(shown).toContain('The $HOME and $PATH stay, and \\*this\\* too.')
})

test('a link of an answer shows where it goes, and only a web one can be opened', async () => {
  const { terminal, screen } = open()
  setCapabilities({ images: null, trueColor: true, hyperlinks: true })
  try {
    screen.say('[docs](https://example.com) [hosts](file:///etc/hosts)')
    await terminal.press()

    expect(terminal.onScreen()).toContain('docs (https://example.com)')
    expect(terminal.onScreen()).toContain('hosts (file:///etc/hosts)')
    expect(terminal.written).toContain('\x1b]8;;https://example.com')
    expect(terminal.written).not.toContain('\x1b]8;;file:')
  } finally {
    resetCapabilitiesCache()
  }
})

test('an answer cannot rewrite the terminal, and fits a narrow one', async () => {
  const { terminal, screen } = open()
  terminal.columns = 12

  screen.say('gone\u001b[2J\u001b]52;c;aGk=\u0007\n\n| first column | second column |\n|---|---|\n| > > > > deep | b |\n\n> > > > > > > quoted')
  await terminal.press()

  expect(terminal.written).not.toContain('\u001b[2J\u001b]')
  expect(terminal.written).not.toContain('\u001b]52')
  expect(terminal.onScreen()).toContain('quoted'.slice(0, 1))
})

test('what is printed is colored by what it says', async () => {
  const { terminal, screen } = open()

  screen.print('Verified: every check passed.')
  await terminal.press()

  expect(terminal.written).toContain('\x1b[32mVerified: every check passed.')
})

const CTRL_O = '\x0f'
const SPENT = { input: 40_000, output: 1_000, total: 41_000, cached: 0, cacheWrite: 0 }
const MODEL = 'global.amazon.ergo-1.0'

/** A call of a run that has already ended well. */
function read(watch: RunWatch, path: string, output = `content of ${path}`) {
  watch.call({ id: path, name: 'read_file', input: { path } })
  watch.result({ id: path, ok: true, output })
}

test('the chat shows what the agent says with its format, and whether each tool worked', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('chat', MODEL)

  watch.text('Looking at **budgets**.')
  read(watch, 'src/a.ts')
  watch.call({ id: '2', name: 'bash', input: { command: 'bun test' } })
  watch.result({ id: '2', ok: false, output: 'BOOM' })
  watch.end({ tokens: SPENT, turns: 2 })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('Looking at budgets.')
  expect(seen).toContain('✓ read_file src/a.ts')
  expect(seen).toContain('✗ bash bun test')
  expect(seen).not.toContain('BOOM')
  expect(seen).not.toContain('╭')
})

test('a worker has a window with its name, its task and only its last 3 steps', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('work', MODEL, 'T2 Add the table')

  watch.text('Reading first.')
  for (const path of ['one.ts', 'two.ts', 'three.ts', 'four.ts']) read(watch, path)
  watch.call({ id: 'last', name: 'edit_files', input: { edits: [{ path: 'five.ts' }] } })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('◐ worker · T2 Add the table · ergo-1.0')
  expect(seen).toContain('… 2 earlier steps')
  expect(seen).not.toContain('two.ts')
  expect(seen).toContain('✓ read_file three.ts')
  expect(seen).toContain('✓ read_file four.ts')
  expect(seen).toContain('· edit_files five.ts')
  expect(seen).not.toContain('Reading first.')
})

test('a window that ended well is one line with what it took', async () => {
  const { terminal, screen } = open()
  terminal.columns = 100
  const watch = screen.watch('verify', MODEL, 'review')
  read(watch, 'one.ts')
  read(watch, 'two.ts')

  watch.end({ tokens: SPENT, turns: 3, ms: 72_000 })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('✓ reviewer · review · ergo-1.0 · 2 steps · 41k tokens · ~$0.043 · 1m12s')
  expect(seen).not.toContain('one.ts')
  expect(seen).not.toContain('╭')
})

test.each([
  ['that failed', { error: 'ValidationException: too long' }, '✗ planner', 'ValidationException: too long'],
  ['the person stopped', { error: 'Stopped.', stopped: true }, '– planner', 'Stopped.'],
])('a window %s says why and keeps its last steps', async (_, how, header, why) => {
  const { terminal, screen } = open()
  const watch = screen.watch('plan', MODEL, 'planning')
  read(watch, 'one.ts')
  watch.call({ id: '2', name: 'read_file', input: { path: 'two.ts' } })

  watch.end({ tokens: SPENT, turns: 1, ...how })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain(header)
  expect(seen).toContain(why)
  expect(seen).toContain('✓ read_file one.ts')
  expect(seen).toContain('– read_file two.ts')
})

test('Ctrl+O shows every step with all it gave, also of what ended, and closes it again', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('work', MODEL)
  watch.text('Reading first.')
  const long = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join('\n')
  read(watch, 'one.ts', long)
  for (const path of ['two.ts', 'three.ts', 'four.ts']) read(watch, path)
  watch.end({ tokens: SPENT, turns: 3 })
  const chat = screen.watch('chat', MODEL)
  read(chat, 'chat.ts', 'what the chat read')
  await terminal.press()
  expect(terminal.onScreen()).not.toContain('line 1')

  await terminal.press(CTRL_O)
  const opened = terminal.onScreen()
  for (const part of ['Reading first.', 'read_file one.ts', 'line 1', 'line 40', 'content of four.ts', 'what the chat read']) expect(opened).toContain(part)

  await terminal.press(CTRL_O)
  const closed = terminal.onScreen()
  expect(closed).not.toContain('line 40')
  expect(closed).not.toContain('what the chat read')
})

test('Ctrl+O keeps what is being written, and works over a question', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('chat', MODEL)
  read(watch, 'a.ts', 'INSIDE')
  const message = screen.read()

  await terminal.type('half ')
  await terminal.press(CTRL_O)
  await terminal.type('written')
  await terminal.press(ENTER)
  expect(await message).toBe('half written')
  expect(terminal.onScreen()).toContain('INSIDE')

  const answer = screen.prompts.confirm({ message: 'Go on?' })
  await terminal.press(CTRL_O)
  expect(terminal.onScreen()).not.toContain('INSIDE')
  await terminal.press(ENTER)
  expect(await answer).toBe(true)
})

test('nothing shown can steer the terminal or be wider than it', async () => {
  const { terminal, screen } = open()
  terminal.columns = 24
  const nasty = '\u001b[2J\u001b]0;title\u0007'
  const watch = screen.watch('work', MODEL, `T1 ${nasty} a very long title that does not fit`)
  watch.text(`said ${nasty}`)
  read(watch, `${nasty}a/very/long/path/that/does/not/fit.ts`, `out ${nasty} ${'x'.repeat(80)}`)
  await terminal.press(CTRL_O)

  watch.end({ tokens: SPENT, turns: 1, error: `bad ${nasty}` })
  await terminal.press()

  expect(terminal.written).not.toContain('\u001b[2J\u001b]0')
  expect(terminal.written).not.toContain('\u001b]0;title')
})

test('while an agent works the spinner says who it is', async () => {
  const { terminal, screen } = open()
  const held = Promise.withResolvers<void>()

  const running = screen.interruptible(async () => {
    const watch = screen.watch('work', MODEL, 'T1')
    await held.promise
    watch.end({ tokens: SPENT, turns: 1 })
  })
  await terminal.press()
  expect(terminal.onScreen()).toContain('worker · 0s (Ctrl+O expands, Esc stops')

  held.resolve()
  await running
  await terminal.press()
  expect(terminal.onScreen()).toContain('Working… (Ctrl-C quits)')
})

test('a line that fits is not cut when expanded, in the chat or in a window', async () => {
  const { terminal, screen } = open()
  read(screen.watch('chat', MODEL), 'a.ts', 'short chat line')
  read(screen.watch('work', MODEL), 'b.ts', 'short worker line')

  await terminal.press(CTRL_O)

  const seen = terminal.onScreen()
  expect(seen).toContain('short chat line')
  expect(seen).toContain('short worker line')
  expect(seen).not.toContain('…')
})

test('the status stays under what is written, asked or at work, as it is now', async () => {
  const { terminal, screen } = open()
  let spent = 1
  screen.status(() => `Spent ${spent}`)
  const last = () => terminal.onScreen().trimEnd().split('\n').at(-1)

  const message = screen.read()
  await terminal.type('hello')
  expect(last()).toBe('Spent 1')

  await terminal.press(ENTER)
  await message
  spent = 2
  screen.print('done')
  await terminal.press()
  expect(terminal.onScreen()).toContain('Working…')
  expect(last()).toBe('Spent 2')

  const answer = screen.prompts.confirm({ message: 'Go on?' })
  await terminal.press()
  expect(last()).toBe('Spent 2')
  await terminal.press(ENTER)
  await answer
})

test('a long status is cut to the terminal, and leaving takes it off', async () => {
  const { terminal, screen } = open()
  screen.status(() => 'x'.repeat(200))
  void screen.read()
  await terminal.press()
  expect(terminal.onScreen()).toContain(`${'x'.repeat(59)}…`)

  await screen.close()
  expect(terminal.onScreen()).not.toContain('xxx')
})
