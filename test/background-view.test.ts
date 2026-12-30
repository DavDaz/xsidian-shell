// What the screen does with the explorers of the background: when a turn starts by itself, what is shown of each one,
// and how one is stopped.
import { afterEach, expect, test } from 'bun:test'
import { createScreen, WOKEN, type Screen } from '../src/adapters/tui/screen.ts'
import type { RunWatch } from '../src/core/agent-runner.ts'
import { FakeTerminal } from './fake-terminal.ts'

const ENTER = '\r'
const ESC = '\x1b'
const CTRL_C = '\x03'
const ALT_A = '\x1ba'
const BACKSPACE = '\x7f'
const DOWN = '\x1b[B'
const CLEARS = '\x1b[3J'

const SPENT = { input: 40_000, output: 1_000, total: 41_000, cached: 0, cacheWrite: 0 }
const MODEL = 'global.amazon.ergo-1.0'
const done = { tokens: SPENT, turns: 2, ms: 3_000 }

let opened: Screen[] = []
afterEach(async () => {
  for (const screen of opened) await screen.close()
  opened = []
})

/** `quietMs`: how long after a key a turn may start. None here, but in the test of it. */
function open(columns = 90, rows = 30, quietMs = 0) {
  const terminal = Object.assign(new FakeTerminal(), { columns, rows })
  const screen = createScreen(terminal, { interrupt: () => {}, quietMs })
  opened.push(screen)
  return { terminal, screen }
}

/** Reads with reports that may wake it, and tells what came of the read. */
function reading(screen: Screen) {
  const report = { due: false }
  let got: unknown = 'still reading'
  void screen.read(() => report.due).then((value) => (got = value))
  const arrives = async () => {
    report.due = true
    screen.rouse()
    await Bun.sleep(40)
  }
  return { report, arrives, got: () => got }
}

function read(watch: RunWatch, path: string) {
  watch.call({ id: path, name: 'read_file', input: { path } })
  watch.result({ id: path, ok: true, output: `content of ${path}` })
}

test('a report that arrives while nothing is written starts a turn', async () => {
  const { screen, terminal } = open()
  const { arrives, got } = reading(screen)
  await terminal.press()
  expect(got()).toBe('still reading')

  await arrives()

  expect(got()).toBe(WOKEN)
})

test('a report already waiting when the message is read starts a turn at once', async () => {
  const { screen, terminal } = open()
  const message = screen.read(() => true)
  await terminal.press()

  expect(await message).toBe(WOKEN)
})

test('with something written nothing starts, and Enter sends it as it was', async () => {
  const { screen, terminal } = open()
  const { arrives, got } = reading(screen)
  await terminal.type('half a mess')

  await arrives()
  expect(got()).toBe('still reading')
  await terminal.type('age')
  await terminal.press(ENTER)

  expect(got()).toBe('half a message')
})

test.each([
  ['deleted', [BACKSPACE, BACKSPACE]],
  ['cleared with Ctrl-C', [CTRL_C]],
])('once all that was written is %s the turn starts', async (_, keys) => {
  const { screen, terminal } = open()
  const { arrives, got } = reading(screen)
  await terminal.type('no')
  await arrives()
  expect(got()).toBe('still reading')

  await terminal.press(...keys)

  expect(got()).toBe(WOKEN)
})

test('nothing starts while a question is open, and it does once it is answered and the message is read', async () => {
  const { screen, terminal } = open()
  const { arrives, got } = reading(screen)
  const answer = screen.prompts.confirm({ message: 'Run it?' })

  await arrives()
  expect(got()).toBe('still reading')
  await terminal.press(ENTER)

  expect(await answer).toBe(true)
  await terminal.press()
  expect(got()).toBe(WOKEN)
})

test('nothing starts under a view, and it does once the view is closed', async () => {
  const { screen, terminal } = open()
  const { arrives, got } = reading(screen)
  await terminal.press(ALT_A)

  await arrives()
  expect(got()).toBe('still reading')
  await terminal.press('q')

  expect(got()).toBe(WOKEN)
})

test('nothing starts without a report, whatever is pressed', async () => {
  const { screen, terminal } = open()
  const { got } = reading(screen)

  await terminal.type('a')
  await terminal.press(BACKSPACE, ALT_A, 'q')
  screen.rouse()
  await terminal.press()

  expect(got()).toBe('still reading')
})

test('one in the background has no window, and one line once it ends', async () => {
  const { screen, terminal } = open()
  screen.status(() => 'Context 25%')
  const message = screen.read()
  const watch = screen.watchAside(() => {})('explore', MODEL, 'map the store')
  await terminal.press()
  read(watch, 'one.ts')
  read(watch, 'two.ts')
  await terminal.press()

  for (const hidden of ['map the store', 'one.ts', 'Delegating']) expect(terminal.onScreen()).not.toContain(hidden)

  watch.end(done)
  await terminal.press()

  expect(terminal.onScreen()).toMatch(/✓ explorer · map the store · 2 steps · 41k tokens · ~\$\d+\.\d{3} · 3s\n/)
  expect(terminal.onScreen()).not.toContain('one.ts')
  expect(terminal.written).not.toContain(CLEARS)
  void message
})

test.each([
  ['that failed says why', { error: 'Out of turns' }, '✗ explorer · map the store · 0 steps', ': Out of turns'],
  ['the person stopped is marked so', { error: 'Stopped.', stopped: true }, '– explorer · map the store · 0 steps', ''],
])('the line of one %s', async (_, how, line, why) => {
  const { screen, terminal } = open(120)
  const watch = screen.watchAside(() => {})('explore', MODEL, 'map the store')

  watch.end({ ...done, ...how })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain(line)
  expect(seen).toContain(why)
  if (!why) expect(seen).not.toContain('Stopped.')
})

test('one forgotten with /new leaves no line', async () => {
  const { screen, terminal } = open()
  const watch = screen.watchAside(() => {})('explore', MODEL, 'map the store')

  screen.forgetAgents()
  watch.end({ ...done, error: 'Stopped.', stopped: true })
  await terminal.press()

  expect(terminal.onScreen()).not.toContain('map the store')
})

test('the spinner is of the message alone: one in the background neither shows in it nor ends it', async () => {
  const { screen, terminal } = open()
  const held = Promise.withResolvers<void>()
  let aside: RunWatch | undefined
  let own: RunWatch | undefined
  const running = screen.interruptible(async () => {
    aside = screen.watchAside(() => {})('explore', MODEL, 'in the back')
    await held.promise
    own = screen.watch('explore', MODEL, 'in front')
    aside.end(done)
    await Bun.sleep(100)
    own.end(done)
  })
  await terminal.press()

  expect(terminal.onScreen()).toContain('Working… (Esc stops, Ctrl-C quits)')
  held.resolve()
  await Bun.sleep(40)
  await terminal.press()
  expect(terminal.onScreen()).toContain('explorer · 0s (')
  await running
})

test('the view of the agents lists it with all it does, and s stops it and no other', async () => {
  const { screen, terminal } = open(100)
  let stopped = 0
  const own = screen.watch('explore', MODEL, 'of the message')
  const aside = screen.watchAside(() => stopped++)('explore', MODEL, 'in the back')
  read(aside, 'back.ts')
  await terminal.press(ALT_A)

  // The newest, which is the one of the background, is pointed at.
  expect(terminal.onScreen()).toContain('2 active')
  expect(terminal.onScreen()).toContain('back.ts')
  expect(terminal.onScreen()).toContain('s stop · ')
  await terminal.press('s')
  expect(stopped).toBe(1)

  await terminal.press(DOWN)
  expect(terminal.onScreen()).not.toContain('s stop')
  await terminal.press('s')
  expect(stopped).toBe(1)

  await terminal.press('k')
  aside.end({ ...done, error: 'Stopped.', stopped: true })
  await terminal.press(ESC)
  await terminal.press(ALT_A)
  await terminal.press(DOWN)
  expect(terminal.onScreen()).not.toContain('s stop')
  await terminal.press('s')
  expect(stopped).toBe(1)
  own.end(done)
})

test.each([
  ['a message', 'x'],
  ['nothing', ''],
])('a report that arrives as Enter is pressed over %s does not take the place of it', async (_, written) => {
  const { screen, terminal } = open()
  const report = { due: false }
  const first = screen.read(() => report.due)
  await terminal.type(written)

  const pressed = terminal.press(ENTER)
  report.due = true
  screen.rouse()
  await pressed

  expect(await first).toBe(written)
})

test('nothing starts until a while after the last key, so what is deleted can be written again', async () => {
  const { screen, terminal } = open(90, 30, 300)
  const { arrives, got } = reading(screen)
  await terminal.type('ab')
  await arrives()

  await terminal.press(BACKSPACE, BACKSPACE)
  await Bun.sleep(100)
  expect(got()).toBe('still reading')
  await terminal.type('other')
  await Bun.sleep(400)
  expect(got()).toBe('still reading')

  await terminal.press(...Array(5).fill(BACKSPACE))
  await Bun.sleep(400)
  expect(got()).toBe(WOKEN)
})

test('one that ends under a question is told once it is answered, and the scrollback stays', async () => {
  const { screen, terminal } = open(80, 24)
  for (let line = 0; line < 60; line++) screen.print(`history ${line}`)
  const watch = screen.watchAside(() => {})('explore', MODEL, 'map the store')
  const answer = screen.prompts.confirm({ message: Array.from({ length: 40 }, (_, line) => `line ${line}`).join('\n') })
  await terminal.press()
  const from = terminal.written.length

  watch.end(done)
  screen.later('\nJob #1 ended')
  await terminal.press()
  expect(terminal.written.slice(from)).not.toContain(CLEARS)
  expect(terminal.text().slice(from)).not.toContain('Job #1 ended')

  await terminal.press(ENTER)
  await answer
  await terminal.press()
  expect(terminal.onScreen()).toContain('✓ explorer · map the store')
  expect(terminal.onScreen()).toContain('Job #1 ended')
})
