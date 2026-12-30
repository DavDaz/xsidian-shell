// The field of /login on the screen: what goes in it is never drawn.
import { afterEach, expect, test } from 'bun:test'
import { createAsk } from '../src/adapters/terminal.ts'
import { createScreen, type Screen } from '../src/adapters/tui/screen.ts'
import { FakeTerminal } from './fake-terminal.ts'

const ENTER = '\r'
const ESC = '\x1b'
const UP = '\x1b[A'
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`
// Letters that nothing else on the screen is made of, so one alone would show.
const KEY = 'QZXJ0987654321-QZXJ'

let opened: Screen[] = []
afterEach(async () => {
  for (const screen of opened) await screen.close()
  opened = []
})

function open() {
  const terminal = new FakeTerminal()
  const screen = createScreen(terminal, { interrupt: () => {} })
  opened.push(screen)
  return { terminal, screen }
}

test.each([
  ['typed key by key', async (terminal: FakeTerminal) => terminal.type(KEY)],
  ['pasted', async (terminal: FakeTerminal) => terminal.press(paste(KEY))],
])('a key %s is counted and never written to the terminal', async (_, give) => {
  const { terminal, screen } = open()
  const answer = screen.prompts.password({ message: 'API key (not shown)' })

  await give(terminal)

  expect(terminal.text()).toContain(`• (${KEY.length} characters)`)
  await terminal.press(ENTER)
  expect(await answer).toBe(KEY)
  expect(terminal.text()).toContain('> (hidden)')
  expect(terminal.written).not.toContain('QZXJ')
  expect(terminal.written).not.toContain('Q')
})

test('a paste that ends in a line break does not show what comes before it', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.password({ message: 'API key (not shown)' })

  await terminal.press(paste(`${KEY}\n`))
  await terminal.press(ENTER)

  expect(await answer).toBe(KEY)
  expect(terminal.written).not.toContain('QZXJ')
})

test('Esc cancels the field, and nothing of it is left', async () => {
  const { terminal, screen } = open()
  const answer = screen.prompts.password({ message: 'API key (not shown)' })

  await terminal.type(KEY)
  await terminal.press(ESC)

  expect(screen.prompts.isCancel(await answer)).toBe(true)
  expect(terminal.text()).toContain('> cancelled')
  expect(terminal.written).not.toContain('QZXJ')
})

test('the up arrow does not bring back what the field was given, nor a key written after /login', async () => {
  const { terminal, screen } = open()
  const first = screen.read()
  await terminal.type('first message')
  await terminal.press(ENTER)
  await first
  const answer = screen.prompts.password({ message: 'API key (not shown)' })
  await terminal.type('hidden-one')
  await terminal.press(ENTER)
  await answer

  const second = screen.read()
  await terminal.press(paste(`/login ${KEY}`), ENTER)
  expect(await second).toBe(`/login ${KEY}`)

  const third = screen.read()
  await terminal.press(UP, ENTER)
  expect(await third).toBe('first message')
})

const SHAPED = 'ABSKQmVkcm9ja0FQSUtleS1tYWRlLXVw'

test.each([SHAPED, '/login=made-up', '/loginmade-up', '/logout made-up'])('the up arrow does not bring back %s', async (message) => {
  const { terminal, screen } = open()
  const first = screen.read()
  await terminal.type('first message')
  await terminal.press(ENTER)
  await first

  const second = screen.read()
  await terminal.press(paste(message), ENTER)
  await second

  const third = screen.read()
  await terminal.press(UP, ENTER)
  expect(await third).toBe('first message')
})

test('a key is not taken as the answer to a question, and the field is emptied', async () => {
  const { terminal, screen } = open()
  let answered: string | undefined
  const answer = createAsk(true, screen.prompts)({ question: 'Which screen?', options: [] }).then((value) => (answered = value))

  await terminal.press(paste(SHAPED), ENTER)

  expect(answered).toBeUndefined()
  expect(terminal.onScreen()).toContain('/login')
  expect(terminal.onScreen()).not.toContain(SHAPED)
  await terminal.type('budgets')
  await terminal.press(ENTER)
  expect(await answer).toBe('budgets')
})
