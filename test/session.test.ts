import { expect, test } from 'bun:test'
import { createCompletion } from '../src/adapters/tui/complete.ts'
import { WOKEN } from '../src/adapters/tui/screen.ts'
import { completions, runSession, type Actions } from '../src/adapters/tui/session.ts'
import { XsidianError } from '../src/core/errors.ts'

/** A screen that sends these messages and then is left. */
function fakeScreen(...messages: string[]) {
  const printed: string[] = []
  const given: string[] = []
  return {
    printed,
    /** What had been printed each time the queue was given back. */
    given,
    print: (text: string) => void printed.push(text),
    read: async () => messages.shift(),
    giveBack: () => void given.push(printed.at(-1)!),
  }
}

function fakeActions(overrides: Partial<Actions> = {}) {
  const done: string[] = []
  const actions: Actions = {
    say: async (text) => void done.push(`say ${text}`),
    commit: async () => void done.push('commit'),
    compact: async (focus) => void done.push(`compact ${focus ?? ''}`.trim()),
    autocompact: async (at) => void done.push(`autocompact ${at ?? ''}`.trim()),
    reset: () => void done.push('reset'),
    resume: async (feature) => void done.push(`resume ${feature ?? ''}`.trim()),
    model: async (query) => void done.push(`model ${query ?? ''}`.trim()),
    login: async (to) => void done.push(`login ${to ?? ''}`.trim()),
    logout: async () => void done.push('logout'),
    agents: () => void done.push('agents'),
    commands: async () => void done.push('commands'),
    jobs: () => void done.push('jobs'),
    continue: async () => void done.push('continue'),
    autosave: async (to) => void done.push(`autosave ${to ?? ''}`.trim()),
    doctor: async () => void done.push('doctor'),
    judge: async (from) => void done.push(`judge ${from ?? ''}`.trim()),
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

test('/judge is told from where, and sends no message', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/judge', '/judge main'), actions)

  expect(done).toEqual(['judge', 'judge main'])
})

test('/autocompact is told what was written after it', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/autocompact', '/autocompact 150k', '/autocompact off'), actions)

  expect(done).toEqual(['autocompact', 'autocompact 150k', 'autocompact off'])
})

test('/agents shows the agents, and sends nothing to a model', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/agents'), actions)

  expect(done).toEqual(['agents'])
})

test('/commands opens the menu of the commands, and sends nothing to a model', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/commands'), actions)

  expect(done).toEqual(['commands'])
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
  // Once, after the error was said: the message that went well gives nothing back.
  expect(screen.given).toEqual(['\nNo credentials.'])
})

test('the help says what becomes of a message sent while it works', async () => {
  const screen = fakeScreen('/help')

  await runSession(screen, fakeActions().actions)
  const help = screen.printed.join('\n').replace(/\s+/g, ' ')

  expect(help).toContain('While it works, Enter queues the message, which is sent when the turn ends.')
  expect(help).toContain('Esc stops it and puts the queued messages back')
  expect(help).toContain('Ctrl-C clears the text first')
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

  expect(offered.map((command) => command.name)).toEqual(['help', 'new', 'compact', 'model', 'commands', 'login', 'logout', 'agents', 'autocompact', 'jobs', 'commit', 'judge', 'continue', 'autosave', 'doctor', 'resume', 'exit'])
  for (const { name } of offered) expect(help).toContain(`\n/${name}`)
  expect(offered.find((command) => command.name === 'model')?.description).toBe('[text] chooses the model of the conversation, for this session')
  expect(help).not.toContain('extension')
})

test('/a still completes to /agents', async () => {
  const found = await createCompletion(completions).getSuggestions(['/a'], 0, 2, { signal: new AbortController().signal })

  expect(found?.items[0]?.value).toBe('agents')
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

  let given = 0
  await runSession({ print: (text) => void printed.push(text), read: async (wakes) => (asked.push(wakes), reads.shift() as string), giveBack: () => void given++ }, actions)

  expect([turns, done, printed, given]).toEqual([2, [], ['\nNo model.'], 1])
  expect(asked).toEqual([due, due, due])
})

test('/login and /logout send nothing to a model', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/login', '/login bedrock', '/logout'), actions)

  expect(done).toEqual(['login', 'login bedrock', 'logout'])
})

test('a key written after /login is neither shown nor used', async () => {
  const screen = fakeScreen('/login made-up-key', '/login bedrock made-up-key')
  const { done, actions } = fakeActions()

  await runSession(screen, actions)
  const shown = screen.printed.join('\n')

  expect(done).toEqual([])
  expect(shown).toContain('> /login …')
  expect(shown).toContain('/login takes no key')
  expect(shown).not.toContain('made-up-key')
})

const SHAPED = 'ABSKQmVkcm9ja0FQSUtleS1tYWRlLXVw'

test.each([
  SHAPED,
  `use ${SHAPED} to deploy`,
  `/resume ${SHAPED}`,
  `/model ${SHAPED}`,
  `/login=${SHAPED}`,
  'export AWS_BEARER_TOKEN_BEDROCK=MadeUpValue0123456789',
])('a message that holds a key is neither shown nor used: %s', async (message) => {
  const screen = fakeScreen(message)
  const { done, actions } = fakeActions()

  await runSession(screen, actions)
  const shown = screen.printed.join('\n')

  expect(done).toEqual([])
  expect(shown).toContain('it was not sent, shown or kept')
  expect(shown).toContain('/login')
  expect(shown).not.toContain(SHAPED)
  expect(shown).not.toContain('made-up-value')
})

test.each(['/login=made-up', '/loginmade-up', '/logout=made-up', '/logout made-up'])('%s does nothing and shows nothing of what followed', async (message) => {
  const screen = fakeScreen(message)
  const { done, actions } = fakeActions()

  await runSession(screen, actions)
  const shown = screen.printed.join('\n')

  expect(done).toEqual([])
  expect(shown).toContain('takes no key')
  expect(shown).not.toContain('made-up')
})

test('/continue and /autosave send nothing to a model', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('/continue', '/autosave', '/autosave off'), actions)

  expect(done).toEqual(['continue', 'autosave', 'autosave off'])
})

test('the help says that the conversation is saved, how to go on with it and how to stop saving', async () => {
  const screen = fakeScreen('/help')
  await runSession(screen, fakeActions().actions)
  const help = screen.printed.join('\n').replace(/\s+/g, ' ')

  expect(help).toContain('It is saved after each message, unless /autosave off says otherwise, and /continue opens it again.')
  expect(help).not.toContain('until /new or leaving')
})

test('the word continue is still a message, as it is what one writes to have the agent go on', async () => {
  const { done, actions } = fakeActions()

  await runSession(fakeScreen('continue', 'Continue'), actions)

  expect(done).toEqual(['say continue', 'say Continue'])
})
