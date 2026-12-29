import { afterEach, expect, test } from 'bun:test'
import { resetCapabilitiesCache, setCapabilities } from '@earendil-works/pi-tui'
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

/** A component as an extension would give one. */
function drawn(lines: string[], keys: string[] = []) {
  let disposed = false
  return {
    render: () => lines,
    invalidate: () => {},
    handleInput: (data: string) => void keys.push(data),
    dispose: () => void (disposed = true),
    disposed: () => disposed,
  }
}

test('a question asked during another is answered first, and then the other comes back', async () => {
  const { terminal, screen } = open()
  const first = screen.prompts.confirm({ message: 'First?' })
  const second = screen.prompts.confirm({ message: 'Second?' })

  await terminal.press(ENTER)
  expect(await second).toBe(true)
  await terminal.press(DOWN, ENTER)
  expect(await first).toBe(false)
})

test('a question is cancelled by its signal', async () => {
  const { screen } = open()
  const controller = new AbortController()
  const answer = screen.prompts.select({ message: 'Pick', options: [{ value: 'a', label: 'A' }], signal: controller.signal })

  controller.abort()

  expect(screen.prompts.isCancel(await answer)).toBe(true)
})

test('a window takes the keys until it is done, and then what was being written is there', async () => {
  const { terminal, screen } = open()
  const message = screen.read()
  await terminal.type('half')
  const keys: string[] = []
  let finish!: (value: string) => void
  const closed = screen.window<string>((_, done) => {
    finish = done
    return drawn(['in the window'], keys)
  })

  await terminal.press('a', ESC)
  expect(keys).toEqual(['a', ESC])
  expect(terminal.onScreen()).toContain('in the window')

  finish('chosen')
  expect(await closed).toBe('chosen')
  await terminal.type(' written')
  expect(terminal.onScreen()).not.toContain('in the window')
  await terminal.press(ENTER)
  expect(await message).toBe('half written')
})

test('Ctrl-C closes a window that ignores it, and nothing else', async () => {
  const { terminal, screen, interrupted } = open()
  const window = drawn(['stuck'])
  const closed = screen.window(() => window)

  await terminal.press(CTRL_C)

  expect(await closed).toBeUndefined()
  expect(window.disposed()).toBe(true)
  expect(interrupted()).toBe(0)
})

test('a question asked from a window goes back to it', async () => {
  const { terminal, screen } = open()
  const keys: string[] = []
  void screen.window(() => drawn(['in the window'], keys))
  await terminal.press()

  const sure = screen.prompts.confirm({ message: 'Sure?' })
  await terminal.press(ENTER)
  expect(await sure).toBe(true)

  await terminal.press('b')
  expect(keys).toEqual(['b'])
})

test('a window over the rest takes the keys, and gives them back', async () => {
  const { terminal, screen } = open()
  const message = screen.read()
  const keys: string[] = []
  let shown = false
  const closed = screen.window(() => drawn(['over it all'], keys), { options: { width: 20 }, onHandle: () => (shown = true) })

  await terminal.press('x')
  expect(keys).toEqual(['x'])
  expect(shown).toBe(true)
  expect(terminal.onScreen()).toContain('over it all')

  await terminal.press(CTRL_C)
  await closed
  await terminal.type('mine')
  await terminal.press(ENTER)
  expect(await message).toBe('mine')
  expect(keys).toEqual(['x'])
})

test('a part of an extension that is too wide or fails does not bring the screen down', async () => {
  const { terminal, screen } = open()
  screen.panel('wide', () => drawn(['w'.repeat(200)]))
  const closed = screen.window(() => ({
    render: (): string[] => {
      throw new Error('broken drawing')
    },
    invalidate: () => {},
    handleInput: () => {
      throw new Error('broken key')
    },
  }))

  await terminal.press('a')

  expect(terminal.text()).toContain('www')
  expect(terminal.text()).toContain('could not be drawn')
  await terminal.press(CTRL_C)
  expect(await closed).toBeUndefined()
})

test('a window that cannot be made says why, and leaves the screen as it was', async () => {
  const { terminal, screen } = open()
  const message = screen.read()

  await expect(screen.window(() => Promise.reject(new Error('cannot be made')))).rejects.toThrow('cannot be made')

  await terminal.type('mine')
  await terminal.press(ENTER)
  expect(await message).toBe('mine')
})

test('keeps panels above and below the message, until they are taken off', async () => {
  const { terminal, screen } = open()
  void screen.read()
  const under = drawn(['under it'])
  screen.panel('a', ['over it'])
  screen.panel('b', () => under, true)
  await terminal.type('typed')

  const shown = terminal.onScreen()
  expect(shown.indexOf('over it')).toBeGreaterThan(-1)
  expect(shown.indexOf('over it')).toBeLessThan(shown.indexOf('typed'))
  expect(shown.indexOf('typed')).toBeLessThan(shown.indexOf('under it'))

  screen.panel('a', undefined)
  screen.panel('b', undefined, true)
  await terminal.press()
  expect(terminal.onScreen()).not.toContain('over it')
  expect(terminal.onScreen()).not.toContain('under it')
  expect(under.disposed()).toBe(true)
})

test('a panel of text shows its first 10 lines', async () => {
  const { terminal, screen } = open()
  void screen.read()

  screen.panel('list', Array.from({ length: 12 }, (_, index) => `line ${index + 1}.`))
  await terminal.press()

  expect(terminal.onScreen()).toContain('line 10.')
  expect(terminal.onScreen()).not.toContain('line 11.')
  expect(terminal.onScreen()).toContain('2 more lines')
})

test('shows what every status says on one line', async () => {
  const { terminal, screen } = open()
  void screen.read()

  screen.status('b', 'second')
  screen.status('a', 'first')
  await terminal.press()
  expect(terminal.onScreen()).toContain('first  second')

  screen.status('a', undefined)
  await terminal.press()
  expect(terminal.onScreen()).not.toContain('first')
  expect(terminal.onScreen()).toContain('second')
})

test('of what an extension draws, only the colors are obeyed by the terminal', async () => {
  const { terminal, screen } = open()
  void screen.read()

  screen.panel('p', ['\x1b]52;c;aGk=\x07ok \x1b[31mred\x1b[39m'])
  screen.status('s', 'a\x1b[2Jb')
  void screen.window(() => drawn(['\x1b]52;c;aGk=\x07inside']))
  await terminal.press()

  expect(terminal.written).not.toContain('\x1b]52')
  expect(terminal.written).not.toContain('a\x1b[2Jb')
  expect(terminal.written).toContain('\x1b[31mred')
  expect(terminal.text()).toContain('inside')
})

test('what is written can be read and changed', async () => {
  const { terminal, screen } = open()
  screen.setDraft('from an extension')
  screen.pasteDraft(' and more')
  expect(screen.draft()).toBe('from an extension and more')

  const message = screen.read()
  await terminal.press(ENTER)
  expect(await message).toBe('from an extension and more')
})

test('the keys of extensions work while a message is written, and never in place of ours', async () => {
  const { terminal, screen } = open()
  const ran: string[] = []
  const key = (name: string) => ({ key: name, description: name, run: async () => void ran.push(name) })
  screen.shortcuts(() => ['ctrl+t', 'ctrl+c', 'escape', 'enter', 'ctrl+a', 'x', 'shift+x'].map(key))
  expect(screen.usableShortcuts().map((one) => one.key)).toEqual(['ctrl+t'])

  await terminal.press('\x14')
  expect(ran).toEqual([])

  const message = screen.read()
  await terminal.press('\x14', 'x')
  expect(ran).toEqual(['ctrl+t'])
  await terminal.press(ENTER)
  expect(await message).toBe('x')
})

test('clearing takes off the windows, panels and status', async () => {
  const { terminal, screen } = open()
  void screen.read()
  const panel = drawn(['a panel'])
  screen.panel('a', () => panel)
  screen.status('s', 'a status')
  const closed = screen.window(() => drawn(['a window']))
  await terminal.press()

  screen.clear()

  expect(await closed).toBeUndefined()
  await terminal.press()
  for (const gone of ['a panel', 'a status', 'a window']) expect(terminal.onScreen()).not.toContain(gone)
  expect(panel.disposed()).toBe(true)
})

test('a window over the rest that its extension hides stays hidden when something else changes', async () => {
  const { terminal, screen } = open()
  void screen.read()
  let handle!: { setHidden(hidden: boolean): void; isHidden(): boolean }
  void screen.window(() => drawn(['hidden away']), { onHandle: (given) => (handle = given) })
  await terminal.press()

  handle.setHidden(true)
  screen.status('s', 'changed')
  await terminal.press()

  expect(handle.isHidden()).toBe(true)
})

test('clearing what extensions drew leaves a question to be answered', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.confirm({ message: 'Still there?' })

  screen.clear()
  await terminal.press(ENTER)

  expect(await answer).toBe(true)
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

test('what an extension calls its command cannot rewrite the terminal', async () => {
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
