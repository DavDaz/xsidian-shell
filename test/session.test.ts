import { expect, test } from 'bun:test'
import { WOKEN } from '../src/adapters/tui/screen.ts'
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
    agents: () => void done.push('agents'),
    jobs: () => void done.push('jobs'),
    doctor: async () => void done.push('doctor'),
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

test('/agents shows the agents, and sends nothing to a model', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/agents'), actions)

  expect(done).toEqual(['agents'])
})

test('/jobs shows the jobs, and sends nothing to a model', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/jobs'), actions)

  expect(done).toEqual(['jobs'])
})

test('the help names the keys of the views', async () => {
  const screen = fakeScreen('/help')

  await runSession(screen, fakeActions().actions)

  expect(screen.printed.join('\n')).toContain('Alt+A opens /agents and Alt+J /jobs, also while one works.')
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

test('completes the commands of /help, which speaks of no extension', async () => {
  const screen = fakeScreen('/help')
  await runSession(screen, fakeActions().actions)
  const help = screen.printed.join('\n')

  const offered = completions()

  expect(offered.map((command) => command.name)).toEqual(['help', 'new', 'compact', 'model', 'agents', 'jobs', 'commit', 'doctor', 'resume', 'exit'])
  for (const { name } of offered) expect(help).toContain(`\n/${name}`)
  expect(offered.find((command) => command.name === 'model')?.description).toBe('[text] chooses the model of every agent, from a list to search')
  expect(help).not.toContain('extension')
})

test('a read that a report woke starts the turn of the reports, and one that fails does not end the session', async () => {
  const reads: (string | symbol)[] = [WOKEN, WOKEN, '/exit']
  const printed: string[] = []
  const asked: unknown[] = []
  let turns = 0
  const due = () => true
  const { done, actions } = fakeActions({
    reports: {
      due,
      go: async () => {
        if (turns++ === 0) throw new XsidianError('No model.')
      },
    },
  })

  await runSession({ print: (text) => void printed.push(text), read: async (wakes) => (asked.push(wakes), reads.shift() as string) }, actions)

  expect([turns, done, printed]).toEqual([2, [], ['\nNo model.']])
  expect(asked).toEqual([due, due, due])
})
