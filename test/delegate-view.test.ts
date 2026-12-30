// What the screen shows of delegating: a window for each agent, one clock for all, and one card once they are done.
import { visibleWidth } from '@earendil-works/pi-tui'
import { afterEach, expect, test } from 'bun:test'
import { createScreen, type Screen } from '../src/adapters/tui/screen.ts'
import { agentWindow } from '../src/adapters/tui/steps.ts'
import type { RunWatch } from '../src/core/agent-runner.ts'
import { FakeTerminal } from './fake-terminal.ts'

const CTRL_O = '\x0f'
const SPENT = { input: 40_000, output: 1_000, total: 41_000, cached: 0, cacheWrite: 0 }
const MODEL = 'global.amazon.ergo-1.0'

let opened: Screen[] = []
afterEach(async () => {
  for (const screen of opened) await screen.close()
  opened = []
})

function open(columns = 80) {
  const terminal = new FakeTerminal()
  terminal.columns = columns
  const screen = createScreen(terminal, { interrupt: () => {} })
  opened.push(screen)
  return { terminal, screen }
}

function read(watch: RunWatch, path: string) {
  watch.call({ id: path, name: 'read_file', input: { path } })
  watch.result({ id: path, ok: true, output: `content of ${path}` })
}

/** Two explorers at work, each with four steps. */
function twoExplorers(screen: Screen) {
  const store = screen.watch('explore', MODEL, 'map the store')
  const routes = screen.watch('explore', MODEL, 'map the routes')
  for (const step of ['1', '2', '3', '4']) {
    read(store, `store${step}.ts`)
    read(routes, `route${step}.ts`)
  }
  return { store, routes }
}

const done = { tokens: SPENT, turns: 2, ms: 3_000 }

test('an explorer has a window that says who it is, and one line once it ends', async () => {
  const { terminal, screen } = open(100)
  const watch = screen.watch('explore', MODEL, 'map the store')
  for (const path of ['one.ts', 'two.ts', 'three.ts', 'four.ts']) read(watch, path)
  await terminal.press()

  expect(terminal.onScreen()).toContain('╭─ ◐ Delegating explorer · map the store · ergo-1.0 ─')
  for (const path of ['two.ts', 'three.ts', 'four.ts']) expect(terminal.onScreen()).toContain(path)

  watch.end(done)
  await terminal.press()

  expect(terminal.onScreen()).toContain('✓ explorer · map the store · ergo-1.0 · 4 steps · 41k tokens')
  expect(terminal.onScreen()).not.toContain('╭')
})

test('while several work each window shows only its last step', async () => {
  const { terminal, screen } = open()
  const { routes } = twoExplorers(screen)
  await terminal.press()

  const seen = terminal.onScreen()
  for (const shown of ['store4.ts', 'route4.ts', '… 3 earlier steps']) expect(seen).toContain(shown)
  for (const hidden of ['store3.ts', 'route3.ts']) expect(seen).not.toContain(hidden)

  // Alone again, it has room for three.
  routes.end(done)
  await terminal.press()
  expect(terminal.onScreen()).toContain('store2.ts')
  expect(terminal.onScreen()).not.toContain('route4.ts')
})

test('one that failed while others worked keeps the one step it showed', async () => {
  const { terminal, screen } = open()
  const { store, routes } = twoExplorers(screen)

  store.end({ ...done, error: 'Out of turns' })
  routes.end(done)
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('Out of turns')
  expect(seen).toContain('store4.ts')
  expect(seen).not.toContain('store3.ts')
})

test.each([
  ['in order', [0, 1, 2]],
  ['the other way round', [2, 1, 0]],
  ['the middle one first', [1, 0, 2]],
])('the spinner counts the agents at work, whichever end first: %s', async (_, order) => {
  const { terminal, screen } = open()
  const held = Promise.withResolvers<void>()
  const labels = ['the store', 'the routes', 'the tests']
  let watches: RunWatch[] = []
  const running = screen.interruptible(async () => {
    watches = labels.map((label) => screen.watch('explore', MODEL, label))
    await held.promise
  })
  await terminal.press()
  expect(terminal.onScreen()).toContain('3 agents · 0s (Ctrl+O expands, Esc stops')

  watches[order[0]!]!.end(done)
  await terminal.press()
  expect(terminal.onScreen()).toContain('2 agents · 0s (')

  watches[order[1]!]!.end(done)
  await terminal.press()
  expect(terminal.onScreen()).toContain('explorer · 0s (')
  expect(terminal.onScreen()).not.toContain(' agents · ')

  watches[order[2]!]!.end(done)
  await terminal.press()
  expect(terminal.onScreen()).toContain('Working… (Esc stops, Ctrl-C quits)')
  held.resolve()
  await running
})

test('the clock of several is that of the first, and then that of the one left', async () => {
  const { terminal, screen } = open()
  const held = Promise.withResolvers<void>()
  let first: RunWatch | undefined
  let second: RunWatch | undefined
  const running = screen.interruptible(async () => {
    first = screen.watch('explore', MODEL, 'the store')
    await Bun.sleep(1_100)
    second = screen.watch('explore', MODEL, 'the routes')
    await held.promise
  })
  await Bun.sleep(1_200)
  await terminal.press()
  expect(terminal.onScreen()).toContain('2 agents · 1s (')

  first!.end(done)
  await terminal.press()
  expect(terminal.onScreen()).toContain('explorer · 0s (')

  second!.end(done)
  held.resolve()
  await running
})

/** The chat of the screen calls delegate. */
function delegating(screen: Screen, agents: string[] = ['explorer', 'explorer']) {
  const chat = screen.watch('chat', MODEL)
  const labels = ['map the store', 'map the routes']
  chat.call({ id: 'd', name: 'delegate', input: { tasks: agents.map((agent, at) => ({ agent, label: labels[at], task: 'LONG TASK' })) } })
  return chat
}

test('the card of delegate is drawn once, under the windows, with the reports on Ctrl+O', async () => {
  const { terminal, screen } = open()
  const chat = delegating(screen)
  await terminal.press()
  expect(terminal.onScreen()).not.toContain('delegate')

  const { store, routes } = twoExplorers(screen)
  store.end(done)
  routes.end(done)
  chat.result({ id: 'd', ok: true, output: '## explorer: map the store\nTHE REPORT \u001b[2J' })
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('╭─ ✓ delegate explorer: map the store, map the routes ─')
  expect(seen.indexOf('delegate explorer:')).toBeGreaterThan(seen.indexOf('✓ explorer · map the routes'))
  expect(seen).not.toContain('THE REPORT')
  expect(seen).not.toContain('LONG TASK')

  await terminal.press(CTRL_O)
  expect(terminal.onScreen()).toContain('THE REPORT')
  expect(terminal.written).not.toContain('\u001b[2J THE')
  expect(terminal.written).not.toContain('REPORT \u001b[2J')
})

test.each([
  ['that failed', (chat: RunWatch) => chat.result({ id: 'd', ok: false, output: 'FAILED: Stopped.' }), '✗ delegate explorer', 'FAILED: Stopped.'],
  ['left without a result', (chat: RunWatch) => chat.end(done), '– delegate explorer', ''],
])('a call of delegate %s is still told', async (_, ends, head, why) => {
  const { terminal, screen } = open()
  const chat = delegating(screen)

  ends(chat)
  chat.end(done)
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain(head)
  expect(seen).toContain(why)
  expect(seen.split('delegate explorer').length).toBe(2)
})

test('a refused call of delegate is told as one', async () => {
  const { terminal, screen } = open()
  const chat = screen.watch('chat', MODEL)

  chat.call({ id: 'd', name: 'delegate', input: { tasks: [{ agent: 'worker', label: 'add the store' }] }, refused: true })
  chat.result({ id: 'd', ok: false, output: 'No turns left' })
  await terminal.press()

  expect(terminal.onScreen()).toContain('✗ delegate worker: add the store (refused)')
})

test.each([1, 4, 12, 20, 40, 80])('at %p columns no window of several is wider than the terminal', (width) => {
  const seen = { open: () => false, changed: () => {}, crowded: () => true }
  const { part, watch } = agentWindow({ phase: 'explore', model: MODEL, about: `map ${'漢字'.repeat(30)}` }, seen)
  read(watch, `${'x'.repeat(200)}.ts`)
  read(watch, `${'🎉'.repeat(90)}.ts`)

  for (const line of part.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width)
  watch.end({ ...done, error: 'z'.repeat(200) })
  for (const line of part.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width)
})

test('three explorers that fail out of order do not clear the scrollback of a small terminal', async () => {
  const { terminal, screen } = open(80)
  terminal.rows = 24
  for (let line = 0; line < 60; line++) screen.print(`history ${line}`)
  screen.status(() => 'Context 25%')
  const held = Promise.withResolvers<void>()
  let watches: RunWatch[] = []
  const running = screen.interruptible(async () => {
    watches = ['one', 'two', 'three'].map((label) => screen.watch('explore', MODEL, label))
    await held.promise
  })
  for (const [index, watch] of watches.entries()) for (const step of ['1', '2', '3', '4']) read(watch, `${index}-${step}.ts`)
  await terminal.press()
  const from = terminal.written.length

  for (const watch of watches.reverse()) {
    watch.end({ ...done, error: 'The model returned no structured output. '.repeat(5) })
    await terminal.press()
  }

  expect(terminal.written.slice(from)).not.toContain('\x1b[3J')
  expect(terminal.onScreen()).toContain('The model returned no structured output.')
  // All of it is there with everything open.
  await terminal.press(CTRL_O)
  expect(terminal.onScreen().match(/no structured output/g)!.length).toBeGreaterThan(3)
  held.resolve()
  await running
})

test('while several work the message being written is shown once something is typed', async () => {
  const { terminal, screen } = open(80)
  const held = Promise.withResolvers<void>()
  let watches: RunWatch[] = []
  const running = screen.interruptible(async () => {
    watches = ['one', 'two'].map((label) => screen.watch('explore', MODEL, label))
    await held.promise
  })
  await terminal.type('next one')
  expect(terminal.onScreen()).toContain('next one')
  await terminal.press('\r')

  for (const watch of watches) watch.end(done)
  held.resolve()
  await running
  expect(await screen.read()).toBe('next one')
})
