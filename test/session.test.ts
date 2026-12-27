import { expect, test } from 'bun:test'
import { runSession, type Actions } from '../src/adapters/tui/session.ts'
import { XsidianError } from '../src/core/errors.ts'

/** A screen that sends these messages and then is left. */
function fakeScreen(...messages: string[]) {
  const printed: string[] = []
  return { printed, print: (text: string) => void printed.push(text), read: async () => messages.shift() }
}

function fakeActions(overrides: Partial<Actions> = {}) {
  const done: string[] = []
  const actions: Actions = {
    request: async (text) => void done.push(`request ${text}`),
    resume: async (feature) => void done.push(`resume ${feature ?? ''}`.trim()),
    doctor: async () => void done.push('doctor'),
    ...overrides,
  }
  return { done, actions }
}

test('does what each message asks, showing it, until the person leaves', async () => {
  const screen = fakeScreen('add a screen', '', '/doctor', '/resume budgets', '/resume')
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual(['request add a screen', 'doctor', 'resume budgets', 'resume'])
  expect(screen.printed.filter((text) => text.includes('> '))).toEqual(['\n> add a screen', '\n> /doctor', '\n> /resume budgets', '\n> /resume'])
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
    request: async () => {
      throw new XsidianError('No credentials.')
    },
  })

  await runSession(screen, actions)

  expect(screen.printed).toContain('\nNo credentials.')
  expect(done).toEqual(['doctor'])
})

test.each([
  ['/resum', 'Unknown command: /resum'],
  ['hola', 'at least two words'],
  ['/help', '/doctor'],
])('%p is answered without calling anything', async (message, said) => {
  const screen = fakeScreen(message)
  const { done, actions } = fakeActions()

  await runSession(screen, actions)

  expect(done).toEqual([])
  expect(screen.printed.join('\n')).toContain(said)
})
