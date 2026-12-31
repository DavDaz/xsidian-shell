// The view of /agents and Alt+A: the runs of the agents, and what the one pointed at did.
import { agentName } from '../src/adapters/tui/steps.ts'
import { afterEach, expect, test } from 'bun:test'
import { createScreen, type Screen } from '../src/adapters/tui/screen.ts'
import type { RunWatch } from '../src/core/agent-runner.ts'
import { FakeTerminal } from './fake-terminal.ts'

const ENTER = '\r'
const TAB = '\t'
const ESC = '\x1b'
const CTRL_C = '\x03'
const ALT_A = '\x1ba'
const UP = '\x1b[A'
const DOWN = '\x1b[B'
const PAGE_UP = '\x1b[5~'
const PAGE_DOWN = '\x1b[6~'
const ENTERS = '\x1b[?1049h'
const LEAVES = '\x1b[?1049l'
/** Clears the screen and what has scrolled away. */
const CLEARS = '\x1b[3J'

const SPENT = { input: 40_000, output: 1_000, total: 41_000, cached: 0, cacheWrite: 0 }
const MODEL = 'global.amazon.ergo-1.0'

let opened: Screen[] = []
afterEach(async () => {
  for (const screen of opened) await screen.close()
  opened = []
})

function open(columns = 100, rows = 30) {
  const terminal = Object.assign(new FakeTerminal(), { columns, rows })
  let interrupted = 0
  const screen = createScreen(terminal, { interrupt: () => interrupted++ })
  opened.push(screen)
  return { terminal, screen, interrupted: () => interrupted }
}

function read(watch: RunWatch, path: string, output = `content of ${path}`) {
  watch.call({ id: path, name: 'read_file', input: { path } })
  watch.result({ id: path, ok: true, output })
}

/** A planner and a reviewer that ended, and a worker that goes on. */
function three(screen: Screen) {
  const planner = screen.watch('plan', MODEL, 'budgets')
  read(planner, 'plan.ts')
  planner.end({ tokens: SPENT, turns: 1, ms: 72_000 })
  const worker = screen.watch('work', MODEL, 'T1 Add the table')
  worker.thought!('Which table?')
  worker.text('Reading first.')
  read(worker, 'table.ts')
  const reviewer = screen.watch('verify', MODEL, 'review')
  read(reviewer, 'review.ts')
  reviewer.end({ tokens: SPENT, turns: 1, ms: 5_000, error: 'Too long' })
  return worker
}

const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1};`).join('\n')

test('lists the runs, those at work first and then the newest, beside all the first one did', async () => {
  const { terminal, screen } = open()
  three(screen)

  screen.agents()
  await terminal.press()

  const seen = terminal.onScreen()
  expect(seen).toContain('Agents · 1 active · 2 finished')
  const [worker, reviewer, planner] = ['◐ worker · T1', '✗ reviewer · review', '✓ planner · budgets'].map((row) => seen.indexOf(row))
  expect(worker).toBeGreaterThan(-1)
  expect(reviewer).toBeGreaterThan(worker!)
  expect(planner).toBeGreaterThan(reviewer!)
  for (const part of ['ergo-1.0', 'Which table?', 'Reading first.', '✓ read_file table.ts', 'content of table.ts']) expect(seen).toContain(part)
  expect(seen).not.toContain('content of review.ts')
  expect(terminal.onScreen().split('\n').filter((line) => line.startsWith('│')).join('\n')).not.toContain('Delegating')
})

test('the arrows and j and k move along the runs, and stop at the ends', async () => {
  const { terminal, screen } = open()
  three(screen)
  screen.agents()

  await terminal.press(DOWN)
  expect(terminal.onScreen()).toContain('content of review.ts')
  expect(terminal.onScreen()).toContain('Too long')
  await terminal.press('j', 'j')
  expect(terminal.onScreen()).toContain('content of plan.ts')
  expect(terminal.onScreen()).toContain('1 step · 41k tokens · ~$0.043 · 1m12s')
  await terminal.press('k', UP, UP)
  expect(terminal.onScreen()).toContain('content of table.ts')
})

test('goes on with what the agent does, and keeps the run pointed at when it ends', async () => {
  const { terminal, screen } = open()
  const worker = three(screen)
  screen.agents()
  await terminal.press()

  read(worker, 'later.ts')
  await terminal.press()
  expect(terminal.onScreen()).toContain('content of later.ts')

  worker.end({ tokens: SPENT, turns: 2, ms: 1_000 })
  const other = screen.watch('verify', MODEL, 'again')
  read(other, 'other.ts')
  await terminal.press()
  expect(terminal.onScreen()).toContain('Agents · 1 active · 3 finished')
  expect(terminal.onScreen()).toContain('content of later.ts')
  expect(terminal.onScreen()).not.toContain('content of other.ts')
})

test('scrolls what an agent did, stays there while more comes, and f follows it again', async () => {
  const { terminal, screen } = open(100, 20)
  const worker = screen.watch('work', MODEL)
  read(worker, 'long.ts', lines(100))
  screen.agents()
  await terminal.press()
  expect(terminal.onScreen()).toContain('line 100;')

  await terminal.press(PAGE_UP)
  expect(terminal.onScreen()).not.toContain('line 100;')
  const held = terminal.onScreen()
  const first = /line \d+;/.exec(held)![0]
  read(worker, 'more.ts')
  await terminal.press()
  expect(/line \d+;/.exec(terminal.onScreen())![0]).toBe(first)

  await terminal.press('f')
  expect(terminal.onScreen()).toContain('content of more.ts')

  await terminal.press(PAGE_UP, PAGE_DOWN)
  read(worker, 'last.ts')
  await terminal.press()
  expect(terminal.onScreen()).toContain('content of last.ts')
})

test.each([ENTER, TAB, 'F'])('%p gives one run the whole width, where the arrows scroll, and Esc goes back', async (key) => {
  const { terminal, screen } = open(100, 20)
  three(screen)
  read(screen.watch('work', MODEL, 'long'), 'long.ts', lines(100))
  screen.agents()

  await terminal.press(key)
  expect(terminal.onScreen()).not.toContain('planner')
  expect(terminal.onScreen()).toContain('line 100;')
  await terminal.press(UP, 'k')
  expect(terminal.onScreen()).not.toContain('line 100;')
  await terminal.press(DOWN, 'j')
  expect(terminal.onScreen()).toContain('line 100;')

  await terminal.press(ESC)
  expect(terminal.onScreen()).toContain('planner')
  await terminal.press(ESC)
  expect(terminal.onScreen()).not.toContain('Agents ·')
})

test('a narrow terminal shows the list or the run, one at a time', async () => {
  const { terminal, screen } = open(40)
  three(screen)
  screen.agents()
  await terminal.press()
  expect(terminal.onScreen()).toContain('planner')
  expect(terminal.onScreen()).not.toContain('content of table.ts')

  await terminal.press(ENTER)
  expect(terminal.onScreen()).toContain('content of table.ts')
  expect(terminal.onScreen()).not.toContain('planner')
})

test.each([
  ['q', 'q'],
  ['Esc', ESC],
  ['Ctrl-C', CTRL_C],
  ['Alt+A', ALT_A],
])('%s closes it and leaves the history and what was being written as they were', async (_, key) => {
  const { terminal, screen, interrupted } = open()
  screen.print(lines(80))
  const message = screen.read()
  await terminal.type('half ')
  const before = terminal.onScreen()
  const from = terminal.written.length

  await terminal.press(ALT_A)
  expect(terminal.onScreen()).toContain('Agents ·')
  expect(terminal.onScreen()).not.toContain('line 80;')
  await terminal.press(key)

  expect(terminal.onScreen()).toBe(before)
  const written = terminal.written.slice(from)
  expect(written.split(ENTERS)).toHaveLength(2)
  expect(written.split(LEAVES)).toHaveLength(2)
  expect(written).not.toContain(CLEARS)
  await terminal.type('written')
  await terminal.press(ENTER)
  expect(await message).toBe('half written')
  expect(interrupted()).toBe(0)
})

test('opens while an agent works, and closing it stops nothing', async () => {
  const { terminal, screen, interrupted } = open()
  const held = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const running = screen.interruptible(async (given) => {
    signal = given
    screen.watch('work', MODEL, 'T1 Add the table')
    await held.promise
  })
  await terminal.press()
  expect(terminal.onScreen()).toContain('Alt+A agents')

  await terminal.press(ALT_A)
  expect(terminal.onScreen()).toContain('Agents · 1 active')
  screen.print('said meanwhile')
  await terminal.press(ESC)
  expect(terminal.onScreen()).toContain('said meanwhile')
  await terminal.press(ALT_A, CTRL_C)
  expect(signal?.aborted).toBe(false)
  expect(interrupted()).toBe(0)

  held.resolve()
  await running
})

test('a question that comes is announced, and no key of the view answers it', async () => {
  const { terminal, screen } = open()
  three(screen)
  screen.agents()
  let answered = false
  const answer = screen.prompts.confirm({ message: 'Run it?' }).then((value) => ((answered = true), value))

  await terminal.press()
  expect(terminal.onScreen()).toContain('A question is waiting')
  await terminal.press(ENTER, ESC, 'q')
  expect(answered).toBe(false)
  expect(terminal.onScreen()).toContain('Run it?')

  await terminal.press(ENTER)
  expect(await answer).toBe(true)
})

test('says so when no agent has worked, and the conversation is not one of them', async () => {
  const { terminal, screen } = open()
  read(screen.watch('chat', MODEL), 'chat.ts')
  screen.agents()
  await terminal.press(DOWN, UP, PAGE_UP, 'f', ENTER)

  expect(terminal.onScreen()).toContain('Agents · 0 active · 0 finished')
  expect(terminal.onScreen()).toContain('No agent has worked yet')
})

test('forgets the runs, as /new does', async () => {
  const { terminal, screen } = open()
  three(screen).end({ tokens: SPENT, turns: 1 })

  screen.forgetAgents()
  screen.agents()
  await terminal.press()

  expect(terminal.onScreen()).toContain('Agents · 0 active · 0 finished')
})

test.each([
  [24, 10],
  [60, 30],
  [8, 2],
  [1, 1],
])('nothing shown can steer the terminal or be larger than %p by %p', async (columns, rows) => {
  const { terminal, screen } = open(columns, rows)
  const nasty = '\u001b[2J\u001b]0;title\u0007'
  const watch = screen.watch('work', MODEL, `T1 ${nasty} 日本語 a very long title that does not fit`)
  watch.text(`said ${nasty}`)
  read(watch, `${nasty}a/very/long/path.ts`, `out ${nasty} ${'日本'.repeat(80)}\n${lines(50)}`)
  screen.agents()
  await terminal.press()

  for (const key of ['', ENTER]) {
    await terminal.press(...(key ? [key] : []))
    const shown = terminal.onScreen().split('\n')
    expect(shown.length).toBeLessThanOrEqual(rows)
    for (const line of shown) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns)
  }
  expect(terminal.written).not.toContain('\u001b]0;title')
})

test('follows the size of the terminal', async () => {
  const { terminal, screen } = open(100, 30)
  three(screen)
  screen.agents()
  await terminal.press()

  Object.assign(terminal, { columns: 40, rows: 12 })
  screen.print('something')
  await terminal.press()

  const shown = terminal.onScreen().split('\n')
  expect(shown).toHaveLength(12)
  expect(Math.max(...shown.map((line) => Bun.stringWidth(line)))).toBe(40)
})

test('leaving with it open gives the terminal back as it was', async () => {
  const { terminal, screen } = open()
  screen.print('kept')
  screen.agents()
  await terminal.press()

  await screen.close()

  expect(terminal.written.lastIndexOf(LEAVES)).toBeGreaterThan(terminal.written.lastIndexOf(ENTERS))
  expect(terminal.onScreen()).toContain('kept')
  expect(terminal.onScreen()).not.toContain('Agents ·')
})

test('asks the alternate screen for the same keys, where the terminal keeps them for each one', async () => {
  const { terminal, screen } = open()
  terminal.kittyProtocolActive = true
  screen.agents()
  await terminal.press('q')

  expect(terminal.written).toContain(`${ENTERS}\x1b[>7u`)
  expect(terminal.written).toContain(`\x1b[<u${LEAVES}`)
})

test('each review agent has its own name', () => {
  expect((['review-risk', 'review-resilience', 'review-readability', 'review-reliability', 'review-refuter', 'review-validator'] as const).map(agentName)).toEqual([
    'risk lens',
    'resilience lens',
    'readability lens',
    'reliability lens',
    'refuter',
    'validator',
  ])
})

test('each agent of /judge has its own name', () => {
  expect((['judge-a', 'judge-b', 'judge-fix'] as const).map(agentName)).toEqual(['judge A', 'judge B', 'judge fix'])
})
