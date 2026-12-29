import { expect, test } from 'bun:test'
import { completions, runSession, type Actions } from '../src/adapters/tui/session.ts'
import { XsidianError } from '../src/core/errors.ts'

/** A screen that sends these messages and then is left. */
function fakeScreen(...messages: string[]) {
  const printed: string[] = []
  return { printed, print: (text: string) => void printed.push(text), read: async () => messages.shift() }
}

function fakeActions(overrides: Partial<Actions> = {}) {
  const done: string[] = []
  const actions: Actions = {
    say: async (text) => void done.push(`say ${text}`),
    commit: async () => void done.push('commit'),
    compact: async (focus) => void done.push(`compact ${focus ?? ''}`.trim()),
    reset: () => void done.push('reset'),
    resume: async (feature) => void done.push(`resume ${feature ?? ''}`.trim()),
    model: async (query) => void done.push(`model ${query ?? ''}`.trim()),
    doctor: async () => void done.push('doctor'),
    commands: () => [],
    shortcuts: () => [],
    command: async (name, args) => void done.push(`command ${name} ${args}`.trim()),
    ...overrides,
  }
  return { done, actions }
}

test('does what each message asks, showing it, until the person leaves', async () => {
  const screen = fakeScreen('add a screen', '', '/doctor', '/resume budgets', '/resume')
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual(['say add a screen', 'doctor', 'resume budgets', 'resume'])
  expect(screen.printed.filter((text) => text.includes('> '))).toEqual(['\n> add a screen', '\n> /doctor', '\n> /resume budgets', '\n> /resume'])
})

test('/model asks for a model, with what was written after it', async () => {
  const screen = fakeScreen('/model', '/model sonnet')
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual(['model', 'model sonnet'])
})

test('/exit leaves before reading anything else', async () => {
  const screen = fakeScreen('/exit', 'add a screen')
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual([])
})

test('a request that fails is shown, and the screen stays', async () => {
  const screen = fakeScreen('add a screen', '/doctor')
  const { done, actions } = fakeActions({
    say: async () => {
      throw new XsidianError('No credentials.')
    },
  })

  await runSession(screen, actions)

  expect(screen.printed).toContain('\nNo credentials.')
  expect(done).toEqual(['doctor'])
})

test.each([
  ['/resum', 'Unknown command: /resum'],
  ['exit', 'write /exit'],
  ['Commit', 'write /commit'],
  ['/help', '/doctor'],
])('%p is answered without calling anything', async (message, said) => {
  const screen = fakeScreen(message)
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual([])
  expect(screen.printed.join('\n')).toContain(said)
})

test('one word is a message too', async () => {
  const screen = fakeScreen('hazlo')
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual(['say hazlo'])
})

test('/new, /compact and /commit act on the conversation', async () => {
  const screen = fakeScreen('/new', '/compact', '/compact the test names', '/commit')
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual(['reset', 'compact', 'compact the test names', 'commit'])
})

test('the help says that a large task is offered as a plan', async () => {
  const screen = fakeScreen('/help')

  await runSession(screen, fakeActions().actions)

  expect(screen.printed.join('\n')).toContain('plan in tasks')
})

const added = [{ name: 'gentle:status', description: 'Shows the status' }]

test('a command of an extension is run with what was written after it, and /help lists them', async () => {
  const screen = fakeScreen('/gentle:status all of it', '/help')
  const { done, actions } = fakeActions({ commands: () => added })

  await runSession(screen, actions)

  expect(done).toEqual(['command gentle:status all of it'])
  expect(screen.printed.join('\n')).toContain('/gentle:status  Shows the status')
})

test('/help lists the keys that extensions add', async () => {
  const screen = fakeScreen('/help')
  const { actions } = fakeActions({ shortcuts: () => [{ key: 'ctrl+t', description: 'Does a thing' }] })

  await runSession(screen, actions)

  expect(screen.printed.join('\n')).toContain('ctrl+t  Does a thing')
})

test('a message an extension sends is shown as its own, and said to be one', async () => {
  const sent: (string | { sent: string })[] = [{ sent: '/commit' }]
  const printed: string[] = []
  const { done, actions } = fakeActions()

  await runSession({ print: (text) => void printed.push(text), read: async () => sent.shift() }, actions)

  // Never taken for a command of ours.
  expect(done).toEqual(['say [Sent by an extension]\n/commit'])
  expect(printed).toContain('\n[extension] > /commit')
})

test('completes the commands of /help, then those extensions add that ours do not hide', async () => {
  const screen = fakeScreen('/help')
  await runSession(screen, fakeActions().actions)
  const help = screen.printed.join('\n')

  const offered = completions([...added, { name: 'help', description: 'not ours' }])

  expect(offered.map((command) => command.name)).toEqual(['help', 'new', 'compact', 'model', 'commit', 'doctor', 'resume', 'exit', 'gentle:status'])
  for (const { name } of offered.slice(0, -1)) expect(help).toContain(`\n/${name}`)
  expect(offered.find((command) => command.name === 'model')?.description).toBe('[text] chooses the model of every agent, from a list to search')
})
