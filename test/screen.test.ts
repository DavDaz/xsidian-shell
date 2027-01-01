import { afterEach, expect, spyOn, test } from 'bun:test'
import { resetCapabilitiesCache, setCapabilities, visibleWidth, type Component } from '@earendil-works/pi-tui'
import { createApprove, createAsk, createReview } from '../src/adapters/terminal.ts'
import { createScreen, WOKEN, type Screen } from '../src/adapters/tui/screen.ts'
import { agentWindow, speaking, type Seen } from '../src/adapters/tui/steps.ts'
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

/** `quietMs`: how long without keys before a question that came over what was being written can be answered. */
function open(quietMs = 100, rows = 30) {
  const terminal = Object.assign(new FakeTerminal(), { rows })
  let interrupted = 0
  const screen = createScreen(terminal, { interrupt: () => interrupted++, quietMs })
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

test('discards what is typed before the first message is read, so it answers nothing unseen', async () => {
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
    await Bun.sleep(QUIET * 2)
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

const QUIET = 100
const NOT_YET = 'Stop typing for a moment to answer'

test('a question that comes while a message is written is not answered by the keys of the message', async () => {
  const { terminal, screen } = open(QUIET)
  const message = screen.read()
  await terminal.type('half')

  let answer: unknown = 'open'
  const sure = screen.prompts.confirm({ message: 'Sure?' }).then((value) => (answer = value))
  await terminal.press('x', ENTER, ESC, DOWN)
  expect(answer).toBe('open')
  expect(terminal.onScreen()).toContain('Sure?')
  expect(terminal.onScreen()).toContain(NOT_YET)

  await Bun.sleep(QUIET * 2)
  expect(terminal.onScreen()).not.toContain(NOT_YET)
  await terminal.press(ENTER)
  // The one it starts on: the arrow pressed too soon moved nothing.
  expect(await sure).toBe(true)

  await terminal.type(' written')
  await terminal.press(ENTER)
  expect(await message).toBe('half written')
})

test('a question stops saying that it waits, also when its timer fires a moment early', async () => {
  let now = 0
  const clock = spyOn(performance, 'now').mockImplementation(() => now)
  try {
    const { terminal, screen } = open(QUIET)
    void screen.read()
    await terminal.type('half')
    void screen.prompts.confirm({ message: 'Sure?' })
    await terminal.press()
    expect(terminal.onScreen()).toContain(NOT_YET)

    // The timer sees a little of the wait left, and the next look sees none.
    now = QUIET
    clock.mockImplementationOnce(() => QUIET - 0.5)
    await Bun.sleep(QUIET * 2)

    expect(terminal.onScreen()).not.toContain(NOT_YET)
  } finally {
    clock.mockRestore()
  }
})

test('every key pressed too soon starts the wait for a question again', async () => {
  const { terminal, screen } = open(200)
  void screen.read()
  await terminal.type('half')

  let answer: unknown = 'open'
  void screen.prompts.confirm({ message: 'Sure?' }).then((value) => (answer = value))
  for (let press = 0; press < 8; press++) await terminal.press(ENTER)

  expect(answer).toBe('open')
})

test('a question over a message left half written waits too, however long ago the last key was', async () => {
  const { terminal, screen } = open(QUIET)
  void screen.read()
  await terminal.type('half')
  await Bun.sleep(QUIET * 2)

  let answer: unknown = 'open'
  void screen.prompts.confirm({ message: 'Sure?' }).then((value) => (answer = value))
  await terminal.press(ENTER)

  expect(answer).toBe('open')
})

test('a question of a turn waits also with nothing written, as a message may be about to be', async () => {
  const { terminal, screen } = open(QUIET)
  const message = screen.read()
  await terminal.press('a', ENTER)
  await message

  const answer = await screen.interruptible(async () => {
    let first: unknown = 'open'
    const asked = screen.prompts.confirm({ message: 'Run it?' }).then((value) => (first = value))
    await terminal.type('and')
    await terminal.press(ENTER)
    expect(first).toBe('open')
    await Bun.sleep(QUIET * 2)

    // Another one that comes over it waits too.
    let second: unknown = 'open'
    const over = screen.prompts.confirm({ message: 'And this?' }).then((value) => (second = value))
    await terminal.press(ENTER)
    expect(second).toBe('open')
    await Bun.sleep(QUIET * 2)
    await terminal.press(ENTER)
    expect(await over).toBe(true)
    await terminal.press(ENTER)
    return asked
  })

  expect(answer).toBe(true)
})

test.each([['queued', true], ['slow to ask', false]])('a question of a command %s waits, outside a turn too', async (_, queued) => {
  const { terminal, screen } = open(QUIET)
  const first = screen.read()
  await terminal.type('/commit')
  await terminal.press(ENTER)
  await first
  if (queued) {
    await terminal.type('/logout')
    await terminal.press(ENTER)
  }
  await Bun.sleep(QUIET * 2)
  if (queued) expect(await screen.read()).toBe('/logout')

  let answer: unknown = 'open'
  const sure = screen.prompts.confirm({ message: 'Sure?' }).then((value) => (answer = value))
  await terminal.type('and')
  await terminal.press(ENTER)
  expect(answer).toBe('open')

  await Bun.sleep(QUIET * 2)
  await terminal.press(ENTER)
  expect(await sure).toBe(true)
  // The next one of the same command is expected.
  const next = screen.prompts.confirm({ message: 'And this?' })
  await terminal.press(ENTER)
  expect(await next).toBe(true)
})

test('a draft that may hold a key is not put after what was queued, where it would be sent', async () => {
  const { terminal, screen } = open(QUIET)
  const first = screen.read()
  await terminal.press('a', ENTER)
  await first
  let finish = () => {}
  const running = screen.interruptible(() => new Promise<void>((resolve) => (finish = resolve)))
  await terminal.type('queued')
  await terminal.press(ENTER)
  await terminal.type('/login made-up')
  await terminal.press(ESC)
  finish()
  await running

  const message = screen.read()
  await terminal.press(ENTER)
  expect(await message).toBe('queued')
})

test('Ctrl-C cancels a question that still waits, and keeps the message', async () => {
  const { terminal, screen } = open(QUIET)
  const message = screen.read()
  await terminal.type('half')

  const sure = screen.prompts.confirm({ message: 'Sure?' })
  await terminal.press(CTRL_C)
  expect(screen.prompts.isCancel(await sure)).toBe(true)

  await terminal.press(ENTER)
  expect(await message).toBe('half')
})

test('a question that a command just sent asks can be answered at once', async () => {
  const { terminal, screen } = open(5_000)
  const message = screen.read()
  await terminal.type('/model')
  await terminal.press(ENTER)
  await message

  const sure = screen.prompts.confirm({ message: 'Sure?' })
  await terminal.press(ENTER)
  expect(await sure).toBe(true)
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
function read(watch: RunWatch, path: string, output = `content of ${path}`, name = 'read_file') {
  watch.call({ id: path, name, input: { path } })
  watch.result({ id: path, ok: true, output })
}

test('the chat shows what the agent says with its format, and whether each tool worked', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('chat', MODEL)

  watch.text('Looking at **budgets**.')
  watch.call({ id: '1', name: 'read', input: { path: 'src/a.ts' } })
  watch.result({ id: '1', ok: true, output: 'CONTENT' })
  watch.call({ id: '2', name: 'bash', input: { command: 'bun test' } })
  watch.result({ id: '2', ok: false, output: 'BOOM' })
  watch.end({ tokens: SPENT, turns: 2 })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('Looking at budgets.')
  expect(seen).toContain('▎ ✓ ≡ read src/a.ts')
  expect(seen).toContain(' ✗ $ bun test')
  expect(seen).not.toContain('CONTENT')
  expect(seen).toContain('BOOM')
  expect(seen).not.toContain('Delegating')
})

/** The lines of the card with this in its head, from its top rule to its foot. */
function cardOf(shown: string, head: string): string[] {
  const lines = shown.split('\n')
  const from = lines.findIndex((line) => line.startsWith('╭') && line.includes(head))
  const to = lines.findIndex((line, index) => index > from && line.startsWith('╰'))
  return from < 0 ? [] : lines.slice(from, to + 1)
}

const YELLOW = '\x1b[33m'
const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const DIM = '\x1b[2m'
const PURPLE = '\x1b[35m'

/** A call of the chat agent to run a command. */
function bash(watch: RunWatch, command = 'npm test') {
  watch.call({ id: command, name: 'bash', input: { command } })
  return (ok: boolean, output = '') => watch.result({ id: command, ok, output })
}

/** A call of the chat agent to write a file. */
function write(watch: RunWatch) {
  watch.call({ id: 'w', name: 'write', input: { path: 'a.ts' } })
  return (ok: boolean, output = '') => watch.result({ id: 'w', ok, output })
}

/** What a part of the history looks like, without colors nor the spaces at the end. */
const rows = (part: Component, width = 60) => colorless([...part.render(width)]).map((line) => line.trimEnd())

/** The chat, drawn without a screen: the last part it added. */
function chatting(more: Partial<Seen> = {}) {
  let expanded = false
  const parts: Component[] = []
  const watch = speaking((part) => parts.push(part), { open: () => expanded, changed: () => {}, ...more })
  return { watch, last: () => parts.at(-1)!, expand: () => void (expanded = true) }
}

test('a tool that writes is a card, yellow while it runs, green once it ends well and red when it fails', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('chat', MODEL)
  const end = write(watch)
  await terminal.press()

  const running = cardOf(terminal.onScreen(), '· + write a.ts')
  expect(running).toHaveLength(3)
  expect(running[1]).toMatch(/^│ running… +│$/)
  expect(terminal.written).toContain(`${YELLOW}╭`)

  end(true, 'all good')
  await terminal.press()
  const shown = cardOf(terminal.onScreen(), '✓ + write a.ts')
  expect(shown).toHaveLength(2)
  expect(shown[0]).toMatch(/^╭─ ✓ \+ write a\.ts ─+ ctrl\+o to expand ─╮$/)
  expect(terminal.onScreen()).not.toContain('all good')
  expect(terminal.written).toContain(`${GREEN}╭`)

  write(watch)(false, 'first\nsecond\nthird\n\nfourth\nfifth\n\n')
  await terminal.press()
  const failed = cardOf(terminal.onScreen(), '✗ + write a.ts')
  expect(failed.slice(1, -1).map((line) => line.slice(2, -2).trimEnd())).toEqual(['third', 'fourth', 'fifth'])
  expect(terminal.written).toContain(`${RED}╭`)
})

test('a tool that gave nothing has nothing to expand', async () => {
  const { terminal, screen } = open()

  write(screen.watch('chat', MODEL))(true)
  await terminal.press(CTRL_O)

  expect(cardOf(terminal.onScreen(), '✓ + write a.ts')).toHaveLength(2)
  expect(terminal.onScreen()).not.toContain('ctrl+o to')
})

test('a tool left without a result is a dim card with nothing to expand', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('chat', MODEL)
  write(watch)
  await terminal.press()

  watch.end({ tokens: SPENT, turns: 1, stopped: true, error: 'Stopped.' })
  await terminal.press()

  const shown = cardOf(terminal.onScreen(), '– + write a.ts')
  expect(shown).toHaveLength(2)
  expect(shown[0]).not.toContain('ctrl+o')
  expect(terminal.written).toContain(`${DIM}╭`)
})

test('Ctrl+O shows everything a tool gave inside its card', async () => {
  const { terminal, screen } = open()
  write(screen.watch('chat', MODEL))(true, 'alpha\n  beta')

  await terminal.press(CTRL_O)

  const shown = cardOf(terminal.onScreen(), '✓ + write a.ts')
  expect(shown[0]).toContain('ctrl+o to collapse')
  expect(shown.slice(1, -1).map((line) => line.slice(2, -2).trimEnd())).toEqual(['alpha', '  beta'])
  for (const line of shown.slice(1, -1)) expect(line).toMatch(/^│ .* │$/)
})

test('a tool that only looks is one line with a bar of the color of its state', () => {
  const { watch, last, expand } = chatting()
  const look = (id: string) => watch.call({ id, name: 'grep', input: { pattern: 'x' } })

  look('1')
  expect(rows(last())).toEqual(['▎ · ⌕ grep x'])
  expect(last().render(60)[0]).toStartWith(`${YELLOW}▎`)

  watch.result({ id: '1', ok: true, output: 'one\ntwo' })
  expect(rows(last())).toEqual([`▎ ✓ ⌕ grep x${' '.repeat(32)}ctrl+o to expand`])
  expect(last().render(60)[0]).toStartWith(`${GREEN}▎`)

  look('2')
  watch.result({ id: '2', ok: false, output: 'a\nb\nc\nd' })
  expect(rows(last()).slice(1)).toEqual(['▎ b', '▎ c', '▎ d'])
  for (const line of last().render(60)) expect(line).toStartWith(`${RED}▎`)

  expand()
  expect(rows(last()).slice(1)).toEqual(['▎ a', '▎ b', '▎ c', '▎ d'])
})

test('a long look stays on one line, and Ctrl+O shows it whole', () => {
  const { watch, last, expand } = chatting()
  const pattern = 'x'.repeat(100)
  watch.call({ id: '1', name: 'grep', input: { pattern } })
  watch.result({ id: '1', ok: true, output: 'found' })

  expect(rows(last())).toHaveLength(1)
  expect(rows(last())[0]).toContain('…')

  expand()
  expect(rows(last()).join('').replace(/[^x]/g, '')).toBe(pattern)
})

test('a long look that gave nothing is shown whole with Ctrl+O too', () => {
  const { watch, last, expand } = chatting()
  const pattern = 'x'.repeat(100)
  watch.call({ id: '1', name: 'grep', input: { pattern } })
  watch.result({ id: '1', ok: true, output: '' })

  expect(rows(last())).toHaveLength(1)
  expand()
  expect(rows(last()).join('').replace(/[^x]/g, '')).toBe(pattern)
})

test('a command is a block with the last 5 lines it gave and what it took', () => {
  let now = 1000
  const { watch, last, expand } = chatting({ now: () => now })
  const end = bash(watch)
  expect(rows(last())).toEqual(['', ' · $ npm test', '', ' running…', ''])

  now = 2640
  end(true, '1\n2\n3\n\n4\n5\n6\n7')
  const [, title, ...rest] = rows(last())
  expect(title).toMatch(/^ ✓ \$ npm test +ctrl\+o to expand$/)
  expect(rest).toEqual(['', ' … 2 earlier lines', ' 3', ' 4', ' 5', ' 6', ' 7', '', ' Took 1.6s', ''])

  expand()
  expect(rows(last()).slice(3)).toEqual([' 1', ' 2', ' 3', '', ' 4', ' 5', ' 6', ' 7', '', ' Took 1.6s', ''])
})

test.each([
  ['refused', { refused: true }, {}],
  ['left in the background', {}, { background: true }],
])('a command %s does not say what it took', (_, call, input) => {
  const { watch, last } = chatting()

  watch.call({ id: '1', name: 'bash', input: { command: 'x', ...input }, ...call })
  watch.result({ id: '1', ok: !('refused' in call), output: 'said' })

  expect(rows(last()).join('\n')).toContain('said')
  expect(rows(last()).join('\n')).not.toContain('Took')
})

test('what a command took leaves out the time a question was open', async () => {
  const { terminal, screen } = open()
  const end = bash(screen.watch('chat', MODEL))
  const answer = screen.prompts.confirm({ message: 'Run it?' })
  await Bun.sleep(400)
  await terminal.press(ENTER)
  await answer

  end(true, 'out')
  await terminal.press()

  const took = Number(/Took (\d+\.\d)s/.exec(terminal.onScreen())?.[1])
  expect(took).toBeLessThan(0.3)
})

test('a block is painted behind every column, also after what resets the color', () => {
  const { watch, last } = chatting({ fill: () => '\x1b[48;5;22m' })

  bash(watch)(true, 'y'.repeat(200))

  for (const line of last().render(60)) {
    expect(visibleWidth(line)).toBe(60)
    expect(line).toStartWith('\x1b[48;5;22m')
    expect(line).toEndWith('\x1b[49m')
    expect(line).not.toMatch(/\x1b\[0?m(?!\x1b\[48;5;22m)/)
  }
})

/** The answer of a terminal to what its background is. */
const background = (rgb: string) => [`\x1b]11;rgb:${rgb}\x07`, '\x1b[?62c']

test.each([
  ['dark', background('1010/1010/1818'), true],
  ['light', background('ffff/ffff/f0f0'), false],
  ['that does not say what color it is', [], false],
])('on a terminal %s a command is painted or not', async (_, answer, painted) => {
  const { terminal, screen } = open()
  await terminal.press(...answer)

  bash(screen.watch('chat', MODEL))(true, 'out')
  await terminal.press()

  expect(terminal.onScreen()).toContain('✓ $ npm test')
  expect(terminal.written.includes('\x1b[48;')).toBe(painted)
})

test('Thinking... shows while the model is waited for, and leaves nothing in the history', async () => {
  const { terminal, screen } = open()
  const held = Promise.withResolvers<void>()
  const message = screen.read()
  await terminal.type('go')
  await terminal.press(ENTER)
  await message
  const running = screen.interruptible(() => held.promise)
  const watch = screen.watch('chat', MODEL)

  watch.waiting!()
  await terminal.press()
  expect(terminal.onScreen()).toContain('Thinking...')
  expect(terminal.written.split('\n').find((line) => line.includes('Thinking...'))).toContain('\x1b[3m')

  const end = bash(watch)
  await terminal.press()
  expect(terminal.onScreen()).not.toContain('Thinking...')

  end(true)
  watch.waiting!()
  await terminal.press()
  expect(terminal.onScreen()).toContain('Thinking...')

  watch.end({ tokens: SPENT, turns: 2 })
  await terminal.press()
  expect(terminal.onScreen()).not.toContain('Thinking...')
  held.resolve()
  await running
})

test('a hidden thought says so in the chat, and in the window of an agent once opened', () => {
  const { watch, last } = chatting()
  watch.hidden!()
  expect(rows(last())).toEqual(['[Reasoning redacted]'])
  expect(last().render(60)[0]).toContain('\x1b[3m')

  const window = delegated()
  window.watch.hidden!()
  expect(colorless(window.drawn()).join('\n')).not.toContain('redacted')
  window.expand()
  expect(colorless(window.drawn()).join('\n')).toContain('[Reasoning redacted]')
})

test.each([
  ['read', { path: 'a.ts' }, '≡ read a.ts'],
  ['bash', { command: 'ls -a' }, '$ ls -a'],
  ['grep', { pattern: 'x' }, '⌕ grep x'],
  ['find', { pattern: '*.ts' }, '⌖ find *.ts'],
  ['ls', { path: 'src' }, '☷ ls src'],
  ['edit', { path: 'a.ts' }, '✎ edit a.ts'],
  ['write', { path: 'a.ts' }, '+ write a.ts'],
  ['todo', { action: 'update' }, 'todo update'],
  ['constructor', {}, 'constructor'],
])('a call of %s has its glyph', async (name, input, title) => {
  const { terminal, screen } = open()

  screen.watch('chat', MODEL).call({ id: '1', name, input })
  await terminal.press()

  expect(terminal.onScreen()).toContain(` · ${title}`)
})

test('the card of a refused call says so', async () => {
  const { terminal, screen } = open()

  screen.watch('chat', MODEL).call({ id: '1', name: 'bash', input: { command: 'rm x' }, refused: true })
  await terminal.press()

  expect(terminal.onScreen()).toContain('$ rm x (refused)')
})

test('a long command is shown whole, on rows inside its block', async () => {
  const { terminal, screen } = open()
  terminal.columns = 40
  const command = `find . -name ${'deep/'.repeat(20)}x -exec rm -rf {} + && echo done`
  const end = bash(screen.watch('chat', MODEL), command)
  await terminal.press()
  const said = () => terminal.onScreen().split('Took')[0]!.replace(/ctrl\+o to expand|running…|\s/g, '')

  expect(said()).toBe(`·$${command}`.replace(/ /g, ''))

  end(true)
  await terminal.press()
  expect(said()).toBe(`✓$${command}`.replace(/ /g, ''))
  expect(terminal.onScreen()).not.toContain('…')
})

/** Every part of a chat and a window, as a narrow or a wide terminal would get it. */
function everyPart(open: boolean, ended: boolean): Component[] {
  const parts: Component[] = []
  const seen = { open: () => open, changed: () => {} }
  const chat = speaking((part) => parts.push(part), seen)
  const { part, watch } = agentWindow({ phase: 'work', model: MODEL, about: `T1 ${'漢字'.repeat(30)}` }, seen)
  for (const run of [chat, watch]) {
    run.text(`said ${'w'.repeat(200)} 🎉`)
    bash(run, `echo ${'漢'.repeat(90)} ${'x'.repeat(200)}`)(false, `${'🎉'.repeat(60)}\n${'y'.repeat(300)}`)
    bash(run, 'sleep 1')
    write(run)(false, 'y'.repeat(300))
    read(run, `${'漢'.repeat(90)}.ts`)
    run.call({ id: 'g', name: 'grep', input: { pattern: 'x'.repeat(200) } })
    run.result({ id: 'g', ok: false, output: '漢'.repeat(90) })
    run.hidden!()
    if (ended) run.end({ tokens: SPENT, turns: 1, error: 'z'.repeat(200) })
  }
  return [...parts, part]
}

test.each([1, 4, 11, 12, 20, 40, 60, 100])('at %p columns no card is wider than the terminal', (width) => {
  for (const open of [false, true])
    for (const ended of [false, true])
      for (const line of everyPart(open, ended).flatMap((part) => part.render(width))) expect(visibleWidth(line)).toBeLessThanOrEqual(width)
})

/** A window of a worker, drawn without a screen. */
function delegated() {
  let expanded = false
  const { part, watch } = agentWindow({ phase: 'work', model: MODEL, about: 'T1 Add the table' }, { open: () => expanded, changed: () => {} })
  const drawn = (width = 60) => part.render(width).slice(1)
  return { watch, drawn, expand: () => void (expanded = true) }
}

const colorless = (lines: string[]) => lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''))

test.each([
  ['at work', undefined, '◐'],
  ['that failed', { error: 'Too long' }, '✗'],
  ['the person stopped', { error: 'Stopped.', stopped: true }, '–'],
])('a window %s is a closed purple card that says who it is delegated to', (_, how, mark) => {
  const { watch, drawn } = delegated()
  read(watch, 'one.ts')
  if (how) watch.end({ tokens: SPENT, turns: 1, ...how })

  const lines = drawn()

  expect(colorless(lines)[0]).toStartWith(`╭─ ${mark} Delegating worker · T1 Add the table · ergo-1.0 ─`)
  for (const line of lines) {
    expect(line).toStartWith(PURPLE)
    expect(visibleWidth(line)).toBe(60)
  }
  expect(colorless(lines).at(0)).toEndWith('╮')
  for (const line of colorless(lines).slice(1, -1)) expect(line).toMatch(/^│ .* │$/)
  expect(colorless(lines).at(-1)).toMatch(/^╰─+╯$/)
})

test('the head of an expanded window never changes, and its frame stays purple as it ends', () => {
  const { watch, drawn, expand } = delegated()
  expand()
  watch.call({ id: '1', name: 'read_file', input: { path: 'one.ts' } })
  const head = () => drawn(40).filter((line, index) => index < 2)
  const running = head()

  watch.result({ id: '1', ok: false, output: 'BOOM' })
  watch.end({ tokens: SPENT, turns: 3, ms: 72_000, error: 'Too long' })

  expect(head()).toEqual(running)
  expect(colorless(running).join('\n')).toContain('Delegating worker')
  expect(colorless(running)[0]).not.toContain('◐')
  for (const line of drawn(40)) expect(line).toStartWith(PURPLE)
  const foot = colorless(drawn(100)).at(-1)
  expect(foot).toMatch(/^╰─ ✗ 1 step · 41k tokens · ~\$0\.043 · 1m12s ─+╯$/)
})

test('a window that ended well is one line that names the agent in purple, without a frame', () => {
  const { watch, drawn } = delegated()

  watch.end({ tokens: SPENT, turns: 1 })

  const lines = drawn(100)
  expect(lines).toHaveLength(1)
  expect(lines[0]).toContain(`${PURPLE}worker\x1b[39m · T1 Add the table`)
  expect(lines[0]).not.toContain('Delegating')
})

test('the chat shows all it thinks, in italics and with a color, and nothing in it steers the terminal', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('chat', MODEL)
  const thoughts = Array.from({ length: 12 }, (_, index) => `Thought ${index + 1}.`).join('\n\n')

  watch.thought!(`${thoughts}\u001b]0;title\u0007`)
  watch.text('Done.')
  await terminal.press()

  for (const part of ['Thought 1.', 'Thought 12.', 'Done.']) expect(terminal.onScreen()).toContain(part)
  const line = (text: string) => terminal.written.split('\n').find((one) => one.includes(text))!
  expect(line('Thought 1.')).toContain('\x1b[3m')
  expect(line('Thought 1.')).toContain('\x1b[36m')
  expect(line('Done.')).not.toContain('\x1b[3m')
  expect(terminal.written).not.toContain('\u001b]0;title')
})

test('what a worker thinks is in its window once opened with Ctrl+O', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('work', MODEL)
  watch.thought!('The table goes first.')
  read(watch, 'one.ts')
  await terminal.press()
  expect(terminal.onScreen()).not.toContain('The table goes first.')

  await terminal.press(CTRL_O)

  expect(terminal.onScreen()).toContain('The table goes first.')
})

test('a worker has a window with its name, its task and only its last 3 steps', async () => {
  const { terminal, screen } = open()
  const watch = screen.watch('work', MODEL, 'T2 Add the table')

  watch.text('Reading first.')
  for (const path of ['one.ts', 'two.ts', 'three.ts', 'four.ts']) read(watch, path)
  watch.call({ id: 'last', name: 'edit_files', input: { edits: [{ path: 'five.ts' }] } })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('╭─ ◐ Delegating worker · T2 Add the table · ergo-1.0 ─')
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
  ['that failed', { error: 'ValidationException: too long' }, '✗ Delegating planner', 'ValidationException: too long'],
  ['the person stopped', { error: 'Stopped.', stopped: true }, '– Delegating planner', 'Stopped.'],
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
  read(chat, 'chat.ts', 'what the chat read', 'read')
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
  read(watch, 'a.ts', 'INSIDE', 'read')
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

test('a summary of the older messages is told, and Ctrl+O shows it', async () => {
  const { terminal, screen } = open()
  const summary = { before: 184_200, after: 22_900, text: '## Goal\nTags\u001b[2J for notes' }

  screen.watch('chat', 'one').summarized!(summary)
  await terminal.press()
  expect(terminal.onScreen()).toContain('╭─ Compacted · 184k → 22k tokens ─')
  expect(terminal.onScreen()).not.toContain('for notes')

  await terminal.press('\x0f')
  expect(terminal.onScreen()).toContain('Tags[2J for notes')
})

test('the window of an agent tells its summary too', async () => {
  const { terminal, screen } = open()
  screen.watch('work', 'one', 'T1').summarized!({ before: 184_200, after: 22_900, text: 'the goal' })

  await terminal.press('\x0f')

  expect(terminal.onScreen()).toContain('│ Compacted · 184k → 22k tokens')
  expect(terminal.onScreen()).toContain('the goal')
})

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`

/** A screen whose first message has been sent, so it works on it. */
async function busy(quietMs = 100, rows = 30) {
  const opened = open(quietMs, rows)
  const first = opened.screen.read()
  await opened.terminal.type('go')
  await opened.terminal.press(ENTER)
  await first
  const send = async (message: string) => {
    await opened.terminal.type(message)
    await opened.terminal.press(ENTER)
  }
  return { ...opened, send }
}

/** What the next read gives, or `open` while it waits for the person. */
function next(screen: Screen, due?: () => boolean) {
  let got: unknown = 'open'
  void screen.read(due).then((value) => (got = value))
  return async () => {
    await Bun.sleep(40)
    return got
  }
}

/** Something Esc can stop, held until `finish`. */
function stoppable(screen: Screen) {
  const held = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const running = screen.interruptible(async (given) => {
    signal = given
    await held.promise
  })
  const finish = async () => {
    held.resolve()
    await running
  }
  return { finish, aborted: () => signal!.aborted }
}

test('what is sent while it works is queued, and each read gives one in order, commands included', async () => {
  const { terminal, screen, send, interrupted } = await busy()
  screen.complete(() => commands)

  await send('one')
  await send('   ')
  await send('/mo')
  await send('three')

  expect(await next(screen)()).toBe('one')
  expect(await next(screen)()).toBe('/model')
  expect(await next(screen)()).toBe('three')
  const last = next(screen)
  expect(await last()).toBe('open')
  await terminal.press(UP, ENTER)
  expect(await last()).toBe('three')
  expect(interrupted()).toBe(0)
})

test('the queue is shown a row each, dim and cut to the width, at most 3 of them', async () => {
  const { terminal, screen, send } = await busy()
  await terminal.type('first line')
  await terminal.press(ALT_ENTER)
  await send('second line')
  await terminal.press(paste(`bell\u0007${'x'.repeat(80)}`), ENTER)
  await send('third')

  const shown = () => terminal.onScreen().split('\n')
  expect(shown()).toContain('first line')
  expect(shown()).toContain(`bell${'x'.repeat(55)}…`)
  expect(shown()).toContain('third')
  expect(terminal.onScreen()).not.toContain('second line')
  expect(terminal.onScreen()).not.toContain('more')
  expect(terminal.written).toContain('\x1b[2mfirst line')

  await send('fourth')
  await send('fifth')
  expect(shown()).toContain('+2 more')
  expect(shown()).not.toContain('fourth')
  expect(shown()).not.toContain('fifth')

  // One that has its turn leaves the queue.
  await next(screen)()
  expect(shown()).toContain('fourth')
  expect(shown()).toContain('+1 more')
})

test('a draft not sent stays when the turn ends, and the read goes on with it', async () => {
  const { terminal, screen } = await busy()
  await terminal.type('half')

  const message = next(screen, () => true)
  expect(await message()).toBe('open')
  expect(terminal.onScreen()).toContain('half')
  await terminal.type(' written')
  await terminal.press(ENTER)

  expect(await message()).toBe('half written')
})

test('nothing starts by itself while something is queued', async () => {
  const { screen, send } = await busy(0)
  await send('one')

  expect(await next(screen, () => true)()).toBe('one')
  expect(await next(screen, () => true)()).toBe(WOKEN)
})

const PASTED = Array.from({ length: 12 }, (_, index) => `pasted ${index + 1}`).join('\n')

test('Esc stops the work and puts the queue back before the draft', async () => {
  const { terminal, screen, send } = await busy()
  const work = stoppable(screen)
  await send('one')
  await send('two')
  await terminal.type('draft ')
  await terminal.press(paste(PASTED))

  await terminal.press(ESC)
  expect(work.aborted()).toBe(true)
  await work.finish()
  const message = next(screen)
  expect(await message()).toBe('open')
  await terminal.press(ENTER)

  expect(await message()).toBe(`one\ntwo\ndraft ${PASTED}`)
})

test('Esc with nothing queued leaves the editor as it was', async () => {
  const { terminal, screen } = await busy()
  const work = stoppable(screen)
  await terminal.press(paste(PASTED))

  await terminal.press(ESC)

  expect(work.aborted()).toBe(true)
  // Set again, it would no longer be folded.
  expect(terminal.onScreen()).toContain('[paste #1')
  await work.finish()
})

test('Esc with the commands listed closes the list and does not stop the work', async () => {
  const { terminal, screen } = await busy()
  screen.complete(() => commands)
  const work = stoppable(screen)
  await terminal.type('/ne')
  expect(terminal.onScreen()).toContain('forgets the conversation')

  await terminal.press(ESC)
  expect(terminal.onScreen()).not.toContain('forgets the conversation')
  expect(work.aborted()).toBe(false)

  await terminal.press(ESC)
  expect(work.aborted()).toBe(true)
  await work.finish()
})

test('a message sent while it stops is sent, even when the stopped turn fails', async () => {
  const { terminal, screen, send } = await busy()
  const work = stoppable(screen)
  await terminal.press(ESC)
  await send('next')

  await work.finish()
  screen.giveBack()

  expect(await next(screen)()).toBe('next')
  // The stop was of that turn, not of the ones after it.
  await send('later')
  screen.giveBack()
  const message = next(screen)
  expect(await message()).toBe('open')
  await terminal.press(ENTER)
  expect(await message()).toBe('later')
})

test('a turn that failed gives the queue back instead of sending it', async () => {
  const { terminal, screen, send } = await busy()
  await send('one')
  await terminal.type('draft')

  screen.giveBack()
  const message = next(screen)

  expect(await message()).toBe('open')
  await terminal.press(ENTER)
  expect(await message()).toBe('one\ndraft')
})

test('Ctrl-C while it works clears the text first, and keeps the queue', async () => {
  const { terminal, screen, send, interrupted } = await busy()
  await send('one')
  await terminal.type('not this')

  await terminal.press(CTRL_C, CTRL_C_RELEASE)

  expect(terminal.onScreen()).not.toContain('not this')
  expect(terminal.stopped).toBe(false)
  expect(interrupted()).toBe(0)
  expect(await next(screen)()).toBe('one')
})

test('Ctrl-C while it works with no text quits, and nothing queued is sent', async () => {
  const { terminal, screen, send, interrupted } = await busy()
  await send('one')

  await terminal.press(CTRL_C)

  expect(terminal.stopped).toBe(true)
  expect(interrupted()).toBe(1)
  expect(await next(screen)()).toBe('open')
})

const SHAPED = 'ABSKQmVkcm9ja0FQSUtleS1tYWRlLXVw'

test('a queued message that may hold a key is never shown, brought back or put back', async () => {
  const { terminal, screen } = await busy()
  const work = stoppable(screen)

  await terminal.press(paste(SHAPED), ENTER)
  await terminal.press(paste('/login made-up'), ENTER)
  expect(terminal.onScreen().split('\n').filter((line) => line === '…')).toHaveLength(2)
  await terminal.press(UP)
  expect(terminal.onScreen()).toContain('go')
  await terminal.press(CTRL_C, ESC)
  await work.finish()
  const message = next(screen)
  expect(await message()).toBe('open')
  await terminal.press(ENTER)

  expect(await message()).toBe('')
  expect(terminal.written).not.toContain(SHAPED)
  expect(terminal.written).not.toContain('made-up')
})

test('a queued message that may hold a key still has its turn, which refuses it', async () => {
  const { terminal, screen } = await busy()

  await terminal.press(paste(SHAPED), ENTER)

  expect(await next(screen)()).toBe(SHAPED)
})

test('a question that comes while a message is written during a turn takes none of its keys', async () => {
  const { terminal, screen, send } = await busy(QUIET)
  await send('one')
  await terminal.type('dra')

  let answer: unknown = 'open'
  const sure = screen.prompts.confirm({ message: 'Sure?' }).then((value) => (answer = value))
  await terminal.press('f', ENTER, ESC, DOWN)
  expect(answer).toBe('open')
  await Bun.sleep(QUIET * 2)
  await terminal.press(ENTER)
  expect(await sure).toBe(true)

  expect(await next(screen)()).toBe('one')
  const message = next(screen)
  await terminal.press(ENTER)
  expect(await message()).toBe('dra')
})

test('a question of a queued message waits while the person goes on writing', async () => {
  const { terminal, screen, send } = await busy(5_000)
  await send('/model')
  expect(await next(screen)()).toBe('/model')

  let answer: unknown = 'open'
  void screen.prompts.confirm({ message: 'Sure?' }).then((value) => (answer = value))
  await terminal.press(ENTER)

  expect(answer).toBe('open')
})

test('the bar moves over a draft of many lines and leaves the scrollback', async () => {
  const { terminal, screen, send } = await busy(100, 24)
  for (let line = 0; line < 60; line++) screen.print(`history ${line}`)
  screen.status(() => 'Context 25%')
  const work = stoppable(screen)
  for (const message of ['one', 'two', 'three', 'four']) await send(message)
  for (let line = 1; line <= 30; line++) await terminal.press(paste(`draft ${line}`), ALT_ENTER)
  await terminal.type('end')
  const from = terminal.written.length

  await Bun.sleep(300)

  expect(terminal.written.length).toBeGreaterThan(from)
  expect(terminal.written).not.toContain('\x1b[3J')
  const shown = terminal.onScreen()
  const places = ['+1 more', 'Working…', 'end', 'Context 25%'].map((part) => shown.lastIndexOf(part))
  expect(places).toEqual([...places].sort((a, b) => a - b))
  expect(places[0]).toBeGreaterThan(-1)
  await work.finish()
  await next(screen)()
  expect(terminal.written).not.toContain('\x1b[3J')
})

test('the bar over the message says that it waits for one, and stays still', async () => {
  const { terminal, screen } = open()
  void screen.read()
  await terminal.type('hello')

  const lines = terminal.onScreen().split('\n')
  const bar = lines.findIndex((line) => line.startsWith('─ ✿ Waiting for input ──'))
  expect(bar).toBeGreaterThan(-1)
  expect(lines[bar + 1]).toContain('hello')
  const before = terminal.written.length
  await Bun.sleep(200)
  expect(terminal.written.length).toBe(before)
})

test('the bar over the message moves while it works, and waits again after', async () => {
  const { terminal, screen } = await busy()
  const work = stoppable(screen)
  await terminal.type('draft')

  const lines = terminal.onScreen().split('\n')
  const bar = lines.findIndex((line) => /^─ [✿❀❁✾] Working… \(Esc stops, Ctrl-C quits\) ──/.test(line))
  expect(bar).toBeGreaterThan(-1)
  expect(lines[bar + 1]).toContain('draft')
  expect(terminal.onScreen()).not.toContain('Waiting for input')
  const before = terminal.written.length
  await Bun.sleep(200)
  expect(terminal.written.length).toBeGreaterThan(before)

  await work.finish()
  void screen.read()
  await terminal.press()
  expect(terminal.onScreen()).toContain('Waiting for input')
  expect(terminal.onScreen()).not.toContain('Working…')
})

test('a bar out of sight stays still, so the scrollback is not cleared', async () => {
  const { terminal, screen } = await busy(100, 6)
  for (let line = 0; line < 30; line++) screen.print(`history ${line}`)
  screen.status(() => 'Context 25%')
  const work = stoppable(screen)
  for (let line = 1; line <= 8; line++) await terminal.press(paste(`draft ${line}`), ALT_ENTER)
  const before = terminal.written.length

  await Bun.sleep(300)

  // Only the cursor is put where it was: no row is drawn, nor the scrollback cleared.
  expect(terminal.written.slice(before).replaceAll('\x1b[1G', '')).toBe('')
  await work.finish()
})

test('lends the terminal to another program, and then goes on with what was there', async () => {
  const { terminal, screen } = open()
  screen.print('Before')
  await terminal.press()

  const given = await screen.lend(async () => {
    expect(terminal.stopped).toBe(true)
    // What is printed meanwhile is not written over the other program.
    const written = terminal.written
    screen.print('Meanwhile')
    await Bun.sleep(50)
    expect(terminal.written).toBe(written)
    return 'done'
  })

  expect([given, terminal.stopped]).toEqual(['done', false])
  await terminal.press()
  expect(terminal.onScreen()).toContain('Before')
  expect(terminal.onScreen()).toContain('Meanwhile')
  const message = screen.read()
  await terminal.type('hi')
  await terminal.press(ENTER)
  expect(await message).toBe('hi')
})

test('takes the terminal back also when the other program fails', async () => {
  const { terminal, screen } = open()

  await expect(screen.lend(() => Promise.reject(new Error('no')))).rejects.toThrow('no')

  expect(terminal.stopped).toBe(false)
})
