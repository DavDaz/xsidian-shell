// The view of /jobs and Alt+J: the commands left running, what each printed and stopping one.
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import { createJobs, type Jobs } from '../src/adapters/jobs.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createScreen, type Screen } from '../src/adapters/tui/screen.ts'
import { shownJobs } from '../src/adapters/tui/jobs.ts'
import { FakeTerminal } from './fake-terminal.ts'
import { gone, pidIn, until } from './processes.ts'
import { tempDirectory } from './temp-repo.ts'

const ENTER = '\r'
const ESC = '\x1b'
const ALT_A = '\x1ba'
const ALT_J = '\x1bj'
const UP = '\x1b[A'
const DOWN = '\x1b[B'
const LEAVES = '\x1b[?1049l'

let opened: Screen[] = []
let started: Jobs[] = []
afterEach(async () => {
  for (const jobs of started.splice(0)) await jobs.close()
  for (const screen of opened.splice(0)) await screen.close()
})

function open(columns = 90, rows = 16) {
  const terminal = Object.assign(new FakeTerminal(), { columns, rows })
  let interrupted = 0
  const screen = createScreen(terminal, { interrupt: () => interrupted++ })
  opened.push(screen)
  const root = tempDirectory()
  const jobs = createJobs(createShell(root, async () => 'once', { graceMs: 100 }))
  started.push(jobs)
  screen.listJobs(shownJobs(jobs))
  const start = (command: string) => jobs.start(command)
  /** Draws until the screen says it. */
  const sees = async (text: string) => {
    await until(() => terminal.onScreen().includes(text))
    return terminal.onScreen()
  }
  return { terminal, screen, jobs, root, start, sees, interrupted: () => interrupted }
}

/** One that ended well, one that goes on and one that failed, in that order. */
async function three({ start, jobs }: ReturnType<typeof open>) {
  await start('echo first-output')
  await start('echo second-output; sleep 30')
  await start('echo third-output; exit 3')
  await until(() => jobs.running().length === 1)
}

test('says so when there is no job', async () => {
  const { terminal, screen } = open()

  screen.jobs()
  await terminal.press(DOWN, UP, 's', ENTER)

  expect(terminal.onScreen()).toContain('Jobs · 0 active · 0 finished')
  expect(terminal.onScreen()).toContain('No background jobs.')
})

test('lists the jobs, those running first and then the newest, beside all the first one printed', async () => {
  const opening = open()
  const { terminal, screen, sees } = opening
  await three(opening)

  screen.jobs()
  await terminal.press()

  const seen = await sees('second-output')
  expect(seen).toContain('Jobs · 1 active · 2 finished')
  const [running, failed, ended] = ['◐ #2 echo', '✗ #3 echo', '✓ #1 echo'].map((row) => seen.indexOf(row))
  expect(running).toBeGreaterThan(-1)
  expect(failed).toBeGreaterThan(running!)
  expect(ended).toBeGreaterThan(failed!)
  for (const part of ['Job #2', 'running for', '$ echo second-output; sleep 30', 's stop', '↑↓ job']) expect(seen).toContain(part)
  expect(seen).not.toContain('third-output\n')

  await terminal.press(DOWN)
  expect(await sees('Job #3')).toContain('ended with exit code 3')
})

test('s stops the job pointed at and no other', async () => {
  const { terminal, screen, start, jobs, root, sees } = open()
  await start('echo $$ > one; sleep 30')
  await start('echo $$ > two; sleep 30')
  const [one, two] = [await pidIn(join(root, 'one')), await pidIn(join(root, 'two'))]
  screen.jobs()
  await terminal.press(DOWN)

  // The newest is first, so the one below it is the first.
  await terminal.press('s')
  await gone(one!)

  expect(await sees('Jobs · 1 active · 1 finished')).toContain('stopped after')
  expect(jobs.running().map((job) => job.id)).toEqual([2])
  expect(process.kill(two!, 0)).toBe(true)
  // The person did it, so the agent is to be told.
  expect(jobs.news()).toContain('#1 stopped after')
})

test('s does nothing in the view of the agents, whose keys do not name it', async () => {
  const { terminal, screen, start, jobs } = open()
  await start('sleep 30')
  screen.watch('work', 'demo/one', 'T1').call({ id: 'a', name: 'read', input: { path: 'a.ts' } })

  screen.agents()
  await terminal.press('s')

  expect(terminal.onScreen()).toContain('↑↓ agent')
  expect(terminal.onScreen()).not.toContain('s stop')
  expect(jobs.running()).toHaveLength(1)
})

test('Alt+J opens and closes it, and each of Alt+J and Alt+A switches from the other view', async () => {
  const { terminal, screen, interrupted } = open()
  screen.print('kept')
  const message = screen.read()
  await terminal.type('half ')

  await terminal.press(ALT_J)
  expect(terminal.onScreen()).toContain('Jobs ·')
  await terminal.press(ALT_A)
  expect(terminal.onScreen()).toContain('Agents ·')
  expect(terminal.onScreen()).not.toContain('Jobs ·')
  await terminal.press(ALT_J)
  expect(terminal.onScreen()).toContain('Jobs ·')
  await terminal.press(ALT_J)

  expect(terminal.onScreen()).toContain('kept')
  expect(terminal.onScreen()).not.toContain('Jobs ·')
  await terminal.type('written')
  await terminal.press(ENTER)
  expect(await message).toBe('half written')
  expect(interrupted()).toBe(0)
})

test('opens while an agent works, and closing it stops neither the agent nor a job', async () => {
  const { terminal, screen, start, jobs } = open()
  await start('sleep 30')
  const held = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const running = screen.interruptible(async (given) => {
    signal = given
    await held.promise
  })

  await terminal.press(ALT_J)
  expect(terminal.onScreen()).toContain('Jobs · 1 active')
  await terminal.press(ESC)

  expect(terminal.onScreen()).not.toContain('Jobs ·')
  expect(signal?.aborted).toBe(false)
  await terminal.press(ESC)
  expect(signal?.aborted).toBe(true)
  expect(jobs.running()).toHaveLength(1)
  held.resolve()
  await running
})

test('its time moves while it is open, with nothing else happening', async () => {
  const { terminal, screen, start, sees } = open()
  await start('sleep 30')

  screen.jobs()
  await terminal.press()
  expect(terminal.onScreen()).toContain('running for 0s')

  await sees('running for 1s')
  await terminal.press(ESC)
  const written = terminal.written.length
  await Bun.sleep(1200)
  expect(terminal.written.length).toBe(written)
  expect(terminal.written).toContain(LEAVES)
}, 10_000)

test('shows the whole command, wrapped and with its hidden characters escaped', async () => {
  const { terminal, screen, start, sees } = open(50, 30)
  await start(`sleep 30 # ${'word '.repeat(20)}‮END`)

  screen.jobs()
  await terminal.press(ENTER)

  const seen = await sees('\\u{202e}END')
  expect(seen.match(/word/g)!.length).toBeGreaterThanOrEqual(20)
  expect(seen).not.toContain('‮')
})

test('says that the start of a long output is not kept', async () => {
  const { terminal, screen, start, jobs, sees } = open(90, 20)
  await start(`head -c 400000 /dev/zero | tr '\\0' x; echo; echo END; sleep 30`)
  await until(() => jobs.list()[0]!.output().text.endsWith('END\n'))

  screen.jobs()
  await terminal.press(ENTER)
  await sees('END')
  // Page Up as often as it takes to be at its start.
  await terminal.press(...Array<string>(400).fill('\x1b[5~'))

  expect(terminal.onScreen()).toContain('(the start is not kept)')
}, 20_000)

test.each([
  [24, 10],
  [60, 30],
  [8, 2],
  [1, 1],
])('nothing a command says can steer the terminal or be larger than %p by %p', async (columns, rows) => {
  const { terminal, screen, start, jobs } = open(columns, rows)
  await start(`printf '\\033]0;title\\007\\033[2J\\033[31mred\\tTAB\\n10%%\\r99%%\\n'; printf '日本%.0s' $(seq 80); echo; sleep 30 # 日本語 \x1b]0;named\x07`)
  await until(() => jobs.list()[0]!.output().text.includes('日本'))
  screen.jobs()
  await terminal.press()

  for (const key of ['', ENTER]) {
    await terminal.press(...(key ? [key] : []))
    const shown = terminal.onScreen().split('\n')
    expect(shown.length).toBeLessThanOrEqual(rows)
    for (const line of shown) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns)
  }
  expect(terminal.written).not.toContain('\u001b]0;title')
  expect(terminal.written).not.toContain('\u001b]0;named')
  expect(terminal.written).not.toContain('\u001b[31mred')
})

test('shows of a line that was drawn over only what a terminal would show', async () => {
  const { terminal, screen, start, sees } = open()
  await start(`printf '10%%\\r55%%\\r99%%\\r\\n'; sleep 30`)

  screen.jobs()
  await terminal.press(ENTER)

  const seen = await sees('99%')
  expect(seen).not.toContain('55%99%')
  expect(seen).not.toContain('10%55%')
})
