import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { openConversations } from '../src/adapters/conversations.ts'
import { createEnding, createSavedSession, openSaved, SavedSession } from '../src/adapters/saved-session.ts'
import { loadSettings } from '../src/adapters/settings.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsConversation } from '../src/adapters/strands/agent.ts'
import { createEditingTools } from '../src/adapters/strands/coding-tools/editing.ts'
import { createTodoList } from '../src/adapters/strands/coding-tools/todo.ts'
import { createBackground } from '../src/core/background.ts'
import { createChat, type ChatRun } from '../src/core/chat.ts'
import { fakeRunner } from './fake-runner.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'

const ANSWER = 'strands_structured_output'
const answer = (summary: string, extra: object = {}): Call => ({ name: ANSWER, input: { done: true, summary, checks: [], commit: '', risks: [], ...extra } })
const listing: Call = { name: 'todo', input: { action: 'write', tasks: [{ title: 'Check the owner', status: 'in_progress' }] } }
const editing: Call = { name: 'edit', input: { path: 'a.ts', edits: [{ oldText: '1', newText: '2' }] } }
const risky = answer('Changed a.ts.', { risks: [{ item: 2, reason: 'permissions' }] })
const refusal = {
  requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }],
  findings: [{ file: 'a.ts', problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' }],
}

/** A screen whose questions are answered in turn. */
function fakeFront() {
  const printed: string[] = []
  const answers: unknown[] = []
  const asked: { message: string; options?: { value: string; label: string; hint?: string }[]; initialValue?: unknown }[] = []
  const ask = async (question: (typeof asked)[number]) => {
    asked.push(question)
    const next = answers.shift()
    return typeof next === 'function' ? next(question.options) : next
  }
  let forgotten = 0
  return {
    printed,
    answers,
    asked,
    said: () => printed.join('\n'),
    forgotten: () => forgotten,
    front: {
      print: (text: string) => void printed.push(text),
      forgetAgents: () => void forgotten++,
      prompts: { select: ask, pick: ask, confirm: ask, isCancel: (value: unknown) => value === undefined } as never,
    },
  }
}

/** The nth option of a question. */
const option = (at: number) => (options: { value: string }[]) => options[at]!.value

function repository(): string {
  const root = tempRepo({ 'a.ts': '1\n', 'b.ts': '1\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  return root
}

/** The parts of the screen that a saved conversation is made of, as a new program builds them. */
async function program({
  root = repository(),
  home = tempDirectory(),
  turns = [answer('It is in a.ts.')] as Call[],
  reviews = [refusal] as unknown[],
  saving = true,
  model = 'demo/one',
} = {}) {
  const exclude = async () => []
  const workspace = new GitWorkspace(root, exclude)
  let todo = createTodoList()
  const left = [...turns]
  const scripted = new ScriptedModel(() => (left.length > 1 ? left.shift()! : left[0]!))
  const conversation = createStrandsConversation(
    { model },
    (actions) => {
      todo = createTodoList()
      return [...createEditingTools(workspace, actions), todo.tool as never]
    },
    scripted,
  )
  const background = createBackground()
  const chat = createChat({
    conversation,
    project: await GitProject.open(root, exclude),
    workspace,
    history: new GitHistory(root),
    tasks: () => todo.open(),
    reports: background,
  })
  const run: ChatRun = {
    shell: createShell(root, async () => 'once'),
    verify: [],
    maxTurns: 10,
    retry: async () => true,
    newCommand: async () => undefined,
    onBaseline: () => {},
    onStep: () => {},
    verifier: { runner: fakeRunner(...reviews).runner, maxTurns: 12 },
    correct: async () => false,
    offerPlan: async () => 'leave',
    large: async () => {
      throw new Error('no plan here')
    },
  }
  const commands: string[] = []
  const screen = fakeFront()
  const signals = Object.assign(new EventEmitter(), { exit: (code: number) => void exits.push(code) })
  const exits: number[] = []
  const ending = createEnding(signals as never, 50)
  const store = openConversations({ home, root, body: SavedSession })
  const session = createSavedSession({
    home,
    store,
    chat,
    conversation,
    todo: () => todo,
    jobs: { running: () => commands.map((command) => ({ command })) as never },
    background,
    model: () => model,
    saving,
    ending,
    front: screen.front,
  })
  return {
    root,
    home,
    scripted,
    conversation,
    chat,
    store,
    session,
    background,
    commands,
    signals,
    exits,
    ending,
    ...screen,
    todo: () => todo,
    say: (message: string) => session.during(() => chat.say(message, run)),
    commit: () => chat.commit({ offer: async () => ({ kind: 'here' }), confirm: async () => true }),
  }
}

const folder = (home: string) => join(home, '.xsidian-shell', 'conversations')
const files = (home: string) =>
  existsSync(folder(home)) ? readdirSync(folder(home)).flatMap((project) => readdirSync(join(folder(home), project)).map((name) => join(folder(home), project, name))) : []
const body = (path: string) => JSON.parse(readFileSync(path, 'utf8')).body
const rewrite = (path: string, change: (body: any) => void) => {
  const held = JSON.parse(readFileSync(path, 'utf8'))
  change(held.body)
  writeFileSync(path, JSON.stringify(held))
}

test('nothing is saved while nothing is said', async () => {
  const { session, home, printed } = await program()

  expect(await session.save()).toBe(true)

  expect(files(home)).toEqual([])
  expect(printed).toEqual([])
})

test('a message is saved with its messages, tasks and what was left running, titled by the first one', async () => {
  const { say, home, store, commands, background } = await program({ turns: [listing, answer('It is in a.ts.')] })
  commands.push('npm run dev')
  background.start([{ label: 'map the store', since: new Map(), run: () => new Promise(() => {}) }])
  background.start([{ label: 'map the routes', since: new Map(), run: async () => 'report' }])
  await Bun.sleep(0)

  await say(`where\n\tis it? ${'and more '.repeat(20)}`)

  const saved = body(files(home)[0]!)
  expect(saved.chat.words.said).toHaveLength(1)
  expect(saved.conversation.model).toBe('demo/one')
  expect(JSON.stringify(saved.conversation.messages)).toContain('It is in a.ts.')
  expect(saved.todo).toEqual({ tasks: [{ id: 1, title: 'Check the owner', status: 'in_progress' }], next: 2 })
  expect(saved.ended).toEqual({ commands: ['npm run dev'], explorers: ['map the store'], unread: [] })
  // The report was waiting as the message was sent, so the turn handed it over.
  const title = (await store.list()).saved[0]!.title
  expect(title).toStartWith('where is it? and more')
  expect([...title]).toHaveLength(60)
  expect(title).toEndWith('…')
})

test('a message that fails is saved too', async () => {
  const { say, home } = await program({ turns: [{ name: ANSWER, input: {}, text: 'no answer' }] })

  await say('where is it?').catch(() => {})

  expect(body(files(home)[0]!).chat.words.said).toEqual(['where is it?'])
})

test('a save that fails is said once for each reason, stops nothing, and is said again after one that worked', async () => {
  const { say, session, store, printed } = await program()
  const save = store.save
  let why = ''
  // As a full disk, which names another temporary file each time.
  store.save = async () => {
    throw new Error(`${why}: save-${crypto.randomUUID()}.tmp`)
  }
  const failures = () => printed.filter((text) => text.includes('was not saved'))

  why = 'disk is full'
  await say('one')
  await say('two')
  expect(await session.save()).toBe(false)
  expect(failures()).toHaveLength(1)
  expect(failures()[0]).toContain('disk is full')
  expect(failures()[0]).toContain('It goes on.')

  why = 'read-only disk'
  await session.save()
  expect(failures()).toHaveLength(2)

  store.save = save
  expect(await session.save()).toBe(true)
  store.save = async () => {
    throw new Error(`${why}: save-${crypto.randomUUID()}.tmp`)
  }
  await session.save()
  expect(failures()).toHaveLength(3)
})

test('a signal that arrives during a save ends the program once it is written', async () => {
  const { signals, exits, ending } = await program()
  let written = () => {}
  const saving = ending.holding(() => new Promise<void>((done) => (written = done)))

  signals.emit('SIGINT', 'SIGINT')
  ending.end(143)
  expect(exits).toEqual([])
  written()
  await saving

  expect(exits).toEqual([130])
  expect(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM') + signals.listenerCount('SIGHUP')).toBe(0)
})

test('a save that hangs does not hold the end of the program', async () => {
  const { signals, exits, ending } = await program()
  void ending.holding(() => new Promise<void>(() => {}))

  signals.emit('SIGHUP', 'SIGHUP')
  await Bun.sleep(120)

  expect(exits).toEqual([129])
})

test('with no save in course the program ends at once, and no signal is listened to', async () => {
  const { signals, exits, ending } = await program()

  expect(signals.listenerCount('SIGTERM')).toBe(0)
  ending.end(143)

  expect(exits).toEqual([143])
})

// S14, as far as it goes without a model.
test('after a review blocked a change, a new program goes on with the tasks and the history, and /commit refuses', async () => {
  const first = await program({ turns: [listing, editing, risky] })
  await first.say('only the owner may read them')
  expect(await first.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('the review blocks') })

  const next = await program({ root: first.root, home: first.home })
  await next.session.continueLast()

  expect(await next.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('the review blocks') })
  expect(next.todo().open()).toBe('[in_progress] #1 Check the owner')
  const shown = next.said()
  expect(shown).toContain('Going on with: only the owner may read them')
  expect(shown).toContain('You wrote:\n  - only the owner may read them')
  expect(shown).toContain('Last answer: Changed a.ts.')
  expect(shown).toContain('Tasks left:\n  [in_progress] #1 Check the owner')
  expect(shown).toContain('/commit would answer: Not committed: the review blocks what was changed.')
  expect(shown).not.toContain('moved')
  expect(next.forgotten()).toBe(1)

  await next.say('go on')
  expect(JSON.stringify(next.scripted.sent[0])).toContain('only the owner may read them')
  // And the same file goes on.
  expect(files(first.home)).toHaveLength(1)
})

test('a project that moved and another model are said as it is opened', async () => {
  const first = await program({ turns: [editing, answer('Changed a.ts.')] })
  await first.say('make it two')
  write(first.root, 'a.ts', '3\n')

  const next = await program({ root: first.root, home: first.home, model: 'demo/two' })
  await next.session.continueLast()

  expect(next.said()).toContain('The project moved since it was saved. Changed: a.ts. The agent is told with your next message.')
  expect(next.said()).toContain('It was held with demo/one, and goes on with demo/two.')
  expect(next.said()).toContain('/commit would answer: Not committed: files it changed are not as they were')
})

test('the agent is told once which commands and explorers ended, and which reports were lost', async () => {
  const first = await program()
  first.commands.push('npm run dev', 'tail -f log')
  first.background.start([{ label: 'map the store', since: new Map(), run: () => new Promise(() => {}) }])
  await first.say('serve it')
  first.background.start([{ label: 'map the routes', since: new Map(), run: async () => 'report' }])
  await Bun.sleep(0)
  await first.session.save()

  const next = await program({ root: first.root, home: first.home })
  // One that still runs in this program has not ended.
  next.commands.push('tail -f log')
  await next.session.continueLast()
  await next.say('and now?')
  await next.say('and then?')

  const told = JSON.stringify(next.scripted.sent[0]!.at(-1))
  expect(told).toContain('not running any more: npm run dev.')
  expect(told).not.toContain('tail -f log')
  expect(told).toContain('ended with no report: map the store.')
  expect(told).toContain('are lost: map the routes.')
  expect(JSON.stringify(next.scripted.sent.at(-1)!.at(-1))).not.toContain('npm run dev')
  expect(next.said()).toContain('Lost, as they were not handed over: the reports of map the routes.')
})

test('/continue lists the newest first, saves the one in course and opens the one picked', async () => {
  const one = await program()
  await one.say('first talk')
  const two = await program({ root: one.root, home: one.home })
  await Bun.sleep(2)
  await two.say('second talk')
  two.session.startNew()
  two.chat.reset()

  const next = await program({ root: one.root, home: one.home })
  await Bun.sleep(2)
  await next.say('third talk')
  next.answers.push(option(2), 'open')
  await next.session.continueMenu()

  expect(next.asked[0]!.options!.map(({ label }) => label)).toEqual(['third talk', 'second talk', 'first talk'])
  expect(next.asked[0]!.options![0]!.hint).toContain('this one')
  expect(next.asked[0]!.options![1]!.hint).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
  expect(next.asked[1]!.initialValue).toBe('open')
  await next.say('go on')
  expect(JSON.stringify(next.scripted.sent.at(-1))).toContain('first talk')
  expect(JSON.stringify(next.scripted.sent.at(-1))).not.toContain('third talk')
  expect((await next.store.list()).saved.map(({ title }) => title)).toEqual(['first talk', 'third talk', 'second talk'])
  expect(files(one.home)).toHaveLength(3)
})

test('/continue on the one in course does nothing, and with none saved says so', async () => {
  const none = await program()
  await none.session.continueMenu()
  expect(none.said()).toContain('No conversation of this project is saved.')
  expect(none.asked).toEqual([])

  await none.say('hello')
  none.answers.push(option(0), 'open')
  await none.session.continueMenu()

  expect(none.said()).toContain('That is the conversation you are in.')
  expect(none.forgotten()).toBe(0)
})

test.each([
  ['cancelled list', [undefined]],
  ['cancelled action', [option(0), undefined]],
  ['cancel picked', [option(0), 'cancel']],
  ['delete not confirmed', [option(0), 'delete', false]],
  ['delete cancelled', [option(0), 'delete', undefined]],
])('/continue with a %s changes nothing', async (_, answers) => {
  const one = await program()
  await one.say('first talk')
  const next = await program({ root: one.root, home: one.home })
  next.answers.push(...answers)

  await next.session.continueMenu()

  expect(files(one.home)).toHaveLength(1)
  expect(next.forgotten()).toBe(0)
  expect(next.conversation.save()).toBeUndefined()
})

test('/continue deletes one once it is confirmed', async () => {
  const one = await program()
  await one.say('first talk')
  const next = await program({ root: one.root, home: one.home })
  next.answers.push(option(0), 'delete', true)

  await next.session.continueMenu()

  expect(next.asked[2]).toMatchObject({ initialValue: false })
  expect(next.asked[2]!.message).toContain('first talk')
  expect(files(one.home)).toEqual([])
  expect(next.said()).toContain('Deleted.')
})

test('deleting the one in course says that the next message saves it again', async () => {
  const one = await program()
  await one.say('first talk')
  one.answers.push(option(0), 'delete', true)

  await one.session.continueMenu()

  expect(one.said()).toContain('Deleted. This conversation goes on, and is saved again with your next message.')
})

test.each([
  ['tasks', (saved: any) => (saved.todo = { tasks: [{ id: 1, title: 'x', status: 'blocked' }], next: 2 })],
  ['messages', (saved: any) => (saved.conversation.messages = [{ role: 'user', content: [{ unheardOf: {} }] }])],
])('one whose %s cannot be taken back replaces nothing and is left as it is', async (_, change) => {
  const other = await program()
  await other.say('broken talk')
  const [file] = files(other.home)
  rewrite(file!, change)
  const kept = readFileSync(file!, 'utf8')

  const next = await program({ root: other.root, home: other.home, turns: [listing, answer('Listed.')] })
  await next.say('my talk')
  const messages = JSON.stringify(next.conversation.save())
  next.answers.push(option(1), 'open')

  await expect(next.session.continueMenu()).rejects.toThrow(/cannot be opened/)

  expect(JSON.stringify(next.conversation.save())).toBe(messages)
  expect(next.todo().open()).toBe('[in_progress] #1 Check the owner')
  expect(next.forgotten()).toBe(0)
  await next.say('go on')
  expect(readFileSync(file!, 'utf8')).toBe(kept)
  expect((await next.store.list()).saved.map(({ title }) => title)).toEqual(['my talk', 'broken talk'])
})

test('broken files are named', async () => {
  const one = await program()
  await one.say('first talk')
  const [file] = files(one.home)
  writeFileSync(file!, '{')

  await one.session.continueMenu()

  expect(one.said()).toContain('broken or of another version, and are left as they are:')
  expect(one.said()).toContain(file!)
})

test('one that cannot be saved is not left behind for another', async () => {
  const one = await program()
  await one.say('first talk')
  const next = await program({ root: one.root, home: one.home })
  await next.say('second talk')
  next.answers.push(option(1), 'open')
  const save = next.store.save
  next.store.save = async () => {
    throw new Error('disk is full')
  }

  await next.session.continueMenu()

  next.store.save = save
  expect(next.said()).toContain('Not opened, as the conversation you are in could not be saved')
  expect(next.forgotten()).toBe(0)
  expect(JSON.stringify(next.conversation.save())).toContain('second talk')
})

test('--continue with nothing saved says so', async () => {
  const { session, said, forgotten } = await program()

  await session.continueLast()

  expect(said()).toContain('No conversation of this project is saved yet, so this is a new one.')
  expect(forgotten()).toBe(0)
})

test('/autosave off writes nothing more, keeps the files and is remembered', async () => {
  const { say, session, home, said } = await program()
  await say('first')
  const [file] = files(home)
  const kept = readFileSync(file!, 'utf8')

  await session.autosave('off')
  await say('second')

  expect(said()).toContain('Conversations are not saved from now on. Those saved before stay: /continue opens or deletes them.')
  expect(readFileSync(file!, 'utf8')).toBe(kept)
  expect((await loadSettings(home)).saveConversations).toBe(false)
  await session.autosave(undefined)
  expect(said()).toContain('Conversations are not saved. /autosave on saves them.')

  await session.autosave('ON')

  // At once, with what was said meanwhile.
  expect(body(file!).chat.words.said).toEqual(['first', 'second'])
  expect((await loadSettings(home)).saveConversations).toBeUndefined()
  await expect(session.autosave('maybe')).rejects.toThrow('Write /autosave on or /autosave off')
})

test('with saving off, opening another says that the one left was not saved', async () => {
  const one = await program()
  await one.say('first talk')
  const next = await program({ root: one.root, home: one.home, saving: false })
  await next.say('second talk')
  next.answers.push(option(0), 'open')

  await next.session.continueMenu()

  expect(next.said()).toContain('The one you were in was not saved, as saving is off.')
  expect(files(one.home)).toHaveLength(1)
})

test('old conversations that cannot be deleted are said, and nothing waits for it', async () => {
  const { session, home, printed } = await program()
  write(home, '.xsidian-shell/conversations', 'not a folder')
  const later: string[] = []

  session.tidy((text) => void later.push(text))
  await Bun.sleep(20)

  expect(later.join()).toContain('Old conversations could not be deleted:')
  expect(printed).toEqual([])
})

const blockedByReview = expect.objectContaining({ status: 'unavailable', reason: expect.stringContaining('the review blocks') })

/** A conversation whose change a review blocked, and the program that goes on after it. */
async function blocked() {
  const first = await program({ turns: [editing, risky] })
  await first.say('only the owner may read them')
  return first
}

test('a screen that opens fresh takes what /commit goes by from the newest conversation, and says it in a line', async () => {
  const first = await blocked()

  const next = await program({ root: first.root, home: first.home, turns: [answer('Hello.')] })
  await next.session.open(false)

  expect(next.printed).toEqual(['\nLeft to commit from before: a.ts. /commit would refuse it for now, and says why.'])
  expect(await next.commit()).toEqual(blockedByReview)
  await next.say('hello')
  const saved = files(first.home).map(body).find((one) => one.chat.words.said[0] === 'hello')
  expect(saved.chat.changes).toMatchObject({ pending: ['a.ts'], blocked: { files: ['a.ts'] } })
  // The words and the messages of the earlier one stay in it.
  expect(JSON.stringify(saved.conversation.messages)).not.toContain('only the owner')
})

test('what can be committed is said too, and nothing when nothing waits', async () => {
  const first = await program({ turns: [editing, answer('Changed a.ts.')] })
  const none = await program({ root: first.root, home: first.home })
  await none.session.open(false)
  expect(none.printed).toEqual([])
  await first.say('make it two')

  const next = await program({ root: first.root, home: first.home })
  await next.session.open(false)

  expect(next.printed).toEqual(['\nLeft to commit from before: a.ts. /commit commits it.'])
})

test('--continue says it with the conversation, and not twice', async () => {
  const first = await blocked()

  const next = await program({ root: first.root, home: first.home })
  await next.session.open(true)

  expect(next.said()).toContain('Going on with: only the owner may read them')
  expect(next.said()).not.toContain('Left to commit from before')
  expect(await next.commit()).toEqual(blockedByReview)
})

test('a commit with nothing said is kept for the next screen', async () => {
  const first = await program({ turns: [editing, answer('Changed a.ts.')] })
  await first.say('make it two')
  const second = await program({ root: first.root, home: first.home })
  await second.session.open(false)
  await second.session.during(second.commit)

  const third = await program({ root: first.root, home: first.home })
  await third.session.open(false)

  expect(third.printed).toEqual([])
  const [file] = files(first.home)
  expect(files(first.home)).toHaveLength(1)
  expect(body(file!).chat.words.said).toEqual(['make it two'])
  expect(body(file!).chat.changes.pending).toEqual([])
})

test('what another terminal saved since is not written over by one with nothing said', async () => {
  const first = await program({ turns: [editing, answer('Changed a.ts.')] })
  await first.say('make it two')
  const idle = await program({ root: first.root, home: first.home })
  await idle.session.open(false)
  const other = await program({ root: first.root, home: first.home, turns: [{ name: 'edit', input: { path: 'b.ts', edits: [{ oldText: '1', newText: '2' }] } }, risky] })
  await other.session.open(false)
  await Bun.sleep(2)
  await other.say('change b')

  await idle.session.during(async () => {})

  const next = await program({ root: first.root, home: first.home })
  await next.session.open(false)
  expect(await next.commit()).toEqual(blockedByReview)
})

test('when what was left to commit cannot be read, it is said and the screen opens', async () => {
  const { session, home, said } = await program()
  write(home, '.xsidian-shell/conversations', 'not a folder')

  await session.open(false)

  expect(said()).toContain('What was left to commit before could not be read:')
  expect(said()).toContain('is not a folder')
})

test('--continue with only a broken file does not say that none is saved', async () => {
  const one = await program()
  await one.say('first talk')
  const [file] = files(one.home)
  writeFileSync(file!, '{')

  const next = await program({ root: one.root, home: one.home })
  await next.session.open(true)

  expect(next.said()).toContain(file!)
  expect(next.said()).toContain('None of the saved conversations of this project can be read, so this is a new one.')
  expect(next.said()).not.toContain('No conversation of this project is saved')
  await next.session.continueMenu()
  expect(next.said()).not.toContain('No conversation of this project is saved')
})

test('a key is taken out of everything but the signature and the redacted content of a thought', async () => {
  const one = await program()
  await one.say('first talk')
  const kept = body(files(one.home)[0]!)
  const store = openSaved(one.home, one.root)
  // As base64 of binary may read.
  const proof = `ABSK${'A1b2'.repeat(8)}`
  const content = [
    { reasoning: { text: `I saw ${proof}`, signature: proof, redactedContent: proof } },
    { toolUse: { name: 'x', toolUseId: '1', input: { reasoning: { signature: proof }, signature: proof } } },
  ]

  await store.save(`use ${proof}`, { ...kept, conversation: { ...kept.conversation, messages: [{ role: 'assistant', content, metadata: { signature: proof } }] } })

  const written = files(one.home).map(body).find((held) => held.conversation.messages.length === 1)!
  expect(written.conversation.messages[0]).toEqual({
    role: 'assistant',
    content: [
      { reasoning: { text: 'I saw [API key]', signature: proof, redactedContent: proof } },
      { toolUse: { name: 'x', toolUseId: '1', input: { reasoning: { signature: '[API key]' }, signature: '[API key]' } } },
    ],
    metadata: { signature: '[API key]' },
  })
})

test.each([
  ['a call with nothing in it', (message: any) => (message.content = [{ toolUse: {} }])],
  ['a text that is not one', (message: any) => (message.content = [{ text: 5 }])],
  ['a thought that is not one', (message: any) => (message.content = [{ reasoning: 5 }])],
  ['metadata that is not one', (message: any) => (message.metadata = 5)],
  ['a result with a text that is not one', (message: any) => (message.content = [{ toolResult: { toolUseId: '1', status: 'success', content: [{ text: 5 }] } }])],
])('messages with %s are refused, and the conversation in use stays', async (_, change) => {
  const other = await program()
  await other.say('broken talk')
  rewrite(files(other.home)[0]!, (saved) => change(saved.conversation.messages[0]))
  const next = await program({ root: other.root, home: other.home })
  await next.say('my talk')
  const messages = JSON.stringify(next.conversation.save())
  next.answers.push(option(1), 'open')

  await expect(next.session.continueMenu()).rejects.toThrow(/cannot be opened/)

  expect(JSON.stringify(next.conversation.save())).toBe(messages)
  expect(next.forgotten()).toBe(0)
})

test('controls that turn the direction of a text are not printed from a saved conversation', async () => {
  const first = await program({ model: 'demo/\u202Eeno', turns: [editing, answer('Changed \u2067a.ts.')] })
  await first.say('make \u202Eit two')
  write(first.root, 'c\u202Ed.ts', 'x\n')

  const next = await program({ root: first.root, home: first.home })
  next.answers.push(option(0), 'delete', false)
  await next.session.continueMenu()
  await next.session.continueLast()

  const shown = next.said() + JSON.stringify(next.asked)
  expect(shown).not.toMatch(/\p{Bidi_Control}/u)
  expect(shown).toContain('make \\u{202e}it two')
  expect(shown).toContain('demo/\\u{202e}eno')
  expect(shown).toContain('c\\u{202e}d.ts')
  expect(shown).toContain('Changed \\u{2067}a.ts.')
})

/** A judgment whose correction of a.ts ended badly, on a screen where nothing is said. */
const judged = (screen: Awaited<ReturnType<typeof program>>) =>
  screen.session.during(() =>
    screen.chat.judge('HEAD', async () => {
      write(screen.root, 'a.ts', '2\n')
      const correction = { status: 'failed' as const, summary: 'fixed', checks: [], files: ['a.ts'], diff: '' }
      return { status: 'escalated', checks: [], moved: [], findings: [], rounds: 1, files: ['a.ts'], corrections: [correction], tokens: { input: 0, output: 0, total: 0, cached: 0, cacheWrite: 0 } }
    }),
  )

test('what a judgment left to commit is kept though nothing was said, and the next message goes in the same file', async () => {
  const first = await program()
  await judged(first)
  expect(files(first.home)).toHaveLength(1)

  const next = await program({ root: first.root, home: first.home })
  await next.session.open(false)

  expect(next.said()).toContain('Left to commit from before: a.ts. /commit would refuse it')
  expect(await next.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('ended as failed') })
  await first.say('what happened?')
  expect(files(first.home)).toHaveLength(1)
  expect((await first.store.list()).saved.map(({ title }) => title)).toEqual(['what happened?'])
})

test.each([
  ['the newest one, from a screen with nothing said', false],
  ['the one in course', true],
])('deleting %s keeps what /commit goes by', async (_, inCourse) => {
  const older = await program()
  await older.say('old talk')
  const first = await program({ root: older.root, home: older.home, turns: [editing, risky] })
  await first.session.open(false)
  await Bun.sleep(2)
  await first.say('only the owner may read them')
  const screen = inCourse ? first : await program({ root: older.root, home: older.home })
  if (!inCourse) await screen.session.open(false)
  screen.answers.push(option(0), 'delete', true)

  await screen.session.continueMenu()

  expect((await screen.store.list()).saved.map(({ title }) => title)).toEqual(['old talk'])
  const next = await program({ root: older.root, home: older.home })
  await next.session.open(false)
  expect(await next.commit()).toEqual(blockedByReview)
})

test('deleting the only conversation keeps what /commit goes by and none of what was said in it', async () => {
  const first = await blocked()
  first.answers.push(option(0), 'delete', true)

  await first.session.continueMenu()

  const [file] = files(first.home)
  expect(files(first.home)).toHaveLength(1)
  expect(readFileSync(file!, 'utf8')).not.toContain('only the owner')
  expect((await first.store.list()).saved.map(({ title }) => title)).toEqual(['(nothing said)'])
  const next = await program({ root: first.root, home: first.home })
  await next.session.open(false)
  expect(await next.commit()).toEqual(blockedByReview)
})

test('a verified change is not refused for the outcome of files already committed', async () => {
  const home = tempDirectory()
  const root = repository()
  const turns = (path: string, extra: object = {}): Call[] => [{ name: 'edit', input: { path, edits: [{ oldText: '1', newText: '2' }] } }, answer(`Changed ${path}.`, extra)]
  const mine = await program({ root, home, turns: turns('b.ts') })
  const other = await program({ root, home, turns: turns('a.ts', { done: false }) })
  await mine.say('change b')
  await other.say('change a')
  git(root, 'commit', '--quiet', '-m', 'by hand', '--', 'a.ts')

  mine.answers.push((options: { value: string; label: string }[]) => options.find((one) => one.label === 'change a')!.value, 'open')
  await mine.session.continueMenu()

  expect(await mine.chat.refusal()).toBeUndefined()
})

test('deleting with saving off does not lose what a review blocked', async () => {
  const home = tempDirectory()
  const root = repository()
  const risk = answer('Changed a.ts.', { risks: [{ item: 2, reason: 'permissions' }] })
  const first = await program({ root, home, turns: [editing, answer('Changed a.ts.')] })
  await first.say('one')
  const second = await program({ root, home, turns: [{ name: 'edit', input: { path: 'a.ts', edits: [{ oldText: '2', newText: '3' }] } }, risk] })
  await second.session.open(false)
  await second.say('two')
  expect(await second.chat.refusal()).toContain('the review blocks')

  const off = await program({ root, home, saving: false })
  await off.session.open(false)
  off.answers.push((options: { value: string; label: string }[]) => options.find((one) => one.label === 'two')!.value, 'delete', true)
  await off.session.continueMenu()

  const next = await program({ root, home, turns: [answer('Nothing to do.')], reviews: [{ requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [] }] })
  await next.session.open(false)
  await next.say('how are you')

  expect(await next.chat.refusal()).toContain('the review blocks')
})

test('--continue also says what is left to commit', async () => {
  const home = tempDirectory()
  const root = repository()
  const first = await program({ root, home, turns: [editing, answer('Changed a.ts.')] })
  await first.say('change a')

  const next = await program({ root, home })
  await next.session.open(true)

  expect(next.said()).toContain('Left to commit from before: a.ts.')
})

test('a conversation is not deleted when what /commit goes by cannot be kept', async () => {
  const home = tempDirectory()
  const root = repository()
  const first = await program({ root, home, turns: [editing, answer('Changed a.ts.')] })
  await first.say('change a')

  const next = await program({ root, home })
  await next.session.open(false)
  next.store.save = async () => {
    throw new Error('No space left on device')
  }
  next.answers.push(option(0), 'delete', true)
  await next.session.continueMenu()

  expect((await next.store.list()).saved.map((one) => one.title)).toEqual(['change a'])
  expect(next.said()).toContain('Not deleted')
  expect(next.said()).not.toContain('Deleted.')
})

test('deleting another conversation does not take the one in course to a new file', async () => {
  const home = tempDirectory()
  const root = repository()
  const mine = await program({ root, home, saving: false })
  const older = await program({ root, home, turns: [answer('One.')] })
  await older.say('one')
  mine.answers.push(option(0), 'open')
  await mine.session.continueMenu()
  const course = mine.store.current()
  for (const text of ['two', 'three']) {
    const other = await program({ root, home, turns: [editing, answer('Changed a.ts.')] })
    await other.say(text)
    git(root, 'checkout', '--quiet', '--', 'a.ts')
  }

  mine.answers.push((options: { value: string; label: string }[]) => options.find((one) => one.label === 'two')!.value, 'delete', true)
  await mine.session.continueMenu()
  await mine.store.list()

  expect(course).toBeDefined()
  expect(mine.store.current()).toBe(course!)
})

test('a deletion that fails half way does not make the one in course write over another', async () => {
  const home = tempDirectory()
  const root = repository()
  await (await program({ root, home })).say('old')
  const edit: Call = { name: 'edit', input: { path: 'b.ts', edits: [{ oldText: '1', newText: '2' }] } }
  const mine = await program({ root, home, turns: [edit, answer('Changed b.ts.'), answer('Fine.')] })
  await mine.say('mine')
  await (await program({ root, home, turns: [editing, answer('Changed a.ts.')] })).say('other')

  const { save } = mine.store
  mine.store.save = async () => {
    mine.store.save = save
    throw new Error('No space left on device')
  }
  mine.answers.push((options: { value: string; label: string }[]) => options.find((one) => one.label === 'old')!.value, 'delete', true)
  await mine.session.continueMenu()
  expect(mine.said()).toContain('Not deleted')
  await mine.say('more')

  expect((await mine.store.list()).saved.map((one) => one.title).sort()).toEqual(['mine', 'old', 'other'])
})
