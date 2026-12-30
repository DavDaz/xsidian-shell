import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import type { AgentRequest, Conversation } from '../src/core/agent-runner.ts'
import { createChat, type ChatRun, type PlanChoice } from '../src/core/chat.ts'
import type { LargeInput, LargeResult } from '../src/core/large.ts'
import type { Offer } from '../src/core/commit.ts'
import { ChatTurn } from '../src/core/schemas.ts'
import { AgentError } from '../src/core/errors.ts'
import type { Step } from '../src/core/flow.ts'
import type { z } from 'zod'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { git, tempRepo, write } from './temp-repo.ts'

const approval = { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [] }
const blocker = { file: 'a.ts', problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' }
const refusal = { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [blocker] }
const answer = (summary: string, extra: object = {}) => ({ done: true, summary, checks: [], commit: '', risks: [], ...extra })
const risk = { risks: [{ item: 2, reason: 'permissions' }] }

/** What the agent does with one message: change files, then answer. `delegated`: the risks a worker of its own named. */
type Turn = (root: string, request: AgentRequest<z.ZodType>) => object & { delegated?: Risks }
type Risks = { item: number; reason: string }[]

async function setup({
  turns = [] as Turn[],
  verify = [] as string[],
  reviews = [approval] as unknown[],
  corrects = false,
  another = async (): Promise<string | undefined> => undefined,
  tasks = (): string => '',
  jobs = undefined as (() => string) | undefined,
  choice = 'leave' as PlanChoice,
  planning = async (): Promise<LargeResult> => planned(),
  resetting = (): void => {},
} = {}) {
  const root = tempRepo({ 'a.ts': '1\n', 'b.ts': '1\n', 'AGENTS.md': 'Use tabs.\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')

  const requests: AgentRequest<z.ZodType>[] = []
  let resets = 0
  const conversation: Conversation = {
    async run(request) {
      requests.push(request)
      const turn = turns[Math.min(requests.length, turns.length) - 1]!
      const { delegated, ...said } = turn(root, request)
      return { data: request.schema.parse(said) as never, tokens: FAKE_TOKENS, turns: 2, ...(delegated ? { risks: delegated } : {}) }
    },
    context: () => ({ used: 0, window: 1, summaryAt: 1 }),
    compact: async () => undefined,
    reset: () => {
      resetting()
      resets++
    },
  }
  const exclude = async () => []
  const reviewer = fakeRunner(...reviews)
  const commands: string[] = []
  const baselines: number[] = []
  const steps: Step['name'][] = []
  const shell = createShell(root, async () => 'once', { onRun: (command) => commands.push(command) })
  const offered: { reply: string; uncommitted: string[] }[] = []
  const inputs: LargeInput[] = []
  const run: ChatRun = {
    offerPlan: async (reply, uncommitted) => (offered.push({ reply, uncommitted }), choice),
    large: async (input) => (inputs.push(input), planning()),
    shell,
    verify,
    maxTurns: 20,
    retry: async () => true,
    newCommand: another,
    onBaseline: (checks) => baselines.push(checks.length),
    onStep: (step) => steps.push(step.name),
    verifier: { runner: reviewer.runner, maxTurns: 12 },
    correct: async () => corrects,
  }
  const chat = createChat({
    conversation,
    project: await GitProject.open(root, exclude),
    workspace: new GitWorkspace(root, exclude),
    history: new GitHistory(root),
    tasks,
    jobs,
  })
  const log = () => execFileSync('git', ['show', '--name-only', '--format=%s', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const offers: Offer[] = []
  const asked: string[] = []
  const commit = (confirms = true) =>
    chat.commit({
      offer: async (offer) => (offers.push(offer), { kind: 'here' }),
      confirm: async (question) => (asked.push(question), confirms),
    })
  const say = (message: string, signal?: AbortSignal) => chat.say(message, run, signal)

  return { root, chat, run, say, commit, offered, inputs, requests, reviews: reviewer.requests, commands, baselines, steps, offers, asked, log, resets: () => resets }
}

const planned = (): LargeResult => ({
  status: 'paused',
  reason: 'Stopped here.',
  feature: 'budgets',
  path: 'odd/tasks/budgets.md',
  tasks: [
    { id: 'T1', specs: ['S1'], title: 'Add the table', files: [], commit: 'feat: a', status: 'done' },
    { id: 'T2', specs: ['S1'], title: 'List them', files: [], commit: 'feat: b', status: 'pending' },
  ],
  unpassed: [],
  skippedHooks: [],
  tokens: FAKE_TOKENS,
})
const big: Turn = () => answer('It takes several sessions.', { large: { summary: 'Add budgets, as in a.ts.', risks: [{ item: 1, reason: 'a migration' }] } })

const changing =
  (file: string, content: string, extra: object = {}): Turn =>
  (root) => {
    write(root, file, content)
    return answer(`Changed ${file}`, extra)
  }
const talking: Turn = () => answer('It is in a.ts.')

test('the agent has to give the message of the commit, for all that is not committed', () => {
  const { commit: _, ...without } = answer('Done.')

  expect(ChatTurn.safeParse(without).success).toBe(false)
  expect(ChatTurn.shape.commit.description).toContain('not committed yet')
})

test('a question is answered and nothing is checked or reviewed', async () => {
  const { say, requests, commands, reviews, steps } = await setup({ turns: [talking], verify: ['test -f a.ts'] })

  const outcome = await say('where is it?')

  expect(outcome).toMatchObject({ status: 'unchanged', summary: 'It is in a.ts.', files: [], tokens: FAKE_TOKENS })
  expect(requests[0]?.prompt).toContain('where is it?')
  expect(requests[0]?.instructions).toContain('Use tabs.')
  expect(requests[0]?.instructions).toContain('Use read to examine files')
  expect(requests[0]?.instructions).toContain('language of their request')
  expect(requests[0]?.instructions).toContain('see the new ones fail')
  expect(requests[0]?.instructions).toContain('one test for each rule that was asked')
  expect(requests[0]?.instructions).toContain('Add no other cases')
  expect(requests[0]?.instructions).toContain('update the help text and the documents of the project that describe it')
  expect(requests[0]?.instructions).not.toContain('do not run it again')
  expect(requests[0]?.instructions).toContain('delegate gives work to a fresh agent and waits')
  expect(requests[0]?.instructions).toContain('never delegate what was refused or blocked')
  // Before the first message only.
  expect(commands).toEqual(['test -f a.ts'])
  expect(reviews).toEqual([])
  expect(steps).toEqual(['chat'])
})

test('a change is checked, and only what this message changed is its own', async () => {
  const { root, say, commands } = await setup({ turns: [changing('a.ts', '2\n')], verify: ['test -f a.ts'] })
  write(root, 'b.ts', 'mine\n')

  const outcome = await say('make it two')

  expect(outcome).toMatchObject({ status: 'verified', files: ['a.ts'] })
  expect(outcome.diff).toContain('+2')
  expect(outcome.diff).not.toContain('mine')
  expect(commands).toEqual(['test -f a.ts', 'test -f a.ts'])
})

test('a question on a tree with changes of the person says nothing changed', async () => {
  const { root, say } = await setup({ turns: [talking] })
  write(root, 'b.ts', 'mine\n')

  expect(await say('where is it?')).toMatchObject({ status: 'unchanged', files: [], diff: '' })
})

test('a failed check goes back to the agent', async () => {
  const { say, requests } = await setup({ turns: [changing('a.ts', '2\n'), changing('a.ts', '3\n')], verify: ['grep -q "[13]" a.ts'] })

  const outcome = await say('change it')

  expect(outcome.status).toBe('verified')
  expect(requests).toHaveLength(2)
  expect(requests[1]?.prompt).toContain('grep -q "[13]" a.ts')
})

test('the checks before a message run again only when the files changed in between', async () => {
  const { root, say, baselines } = await setup({ turns: [talking], verify: ['test -f a.ts'] })

  await say('one')
  await say('two')
  expect(baselines).toEqual([1])

  write(root, 'b.ts', 'mine\n')
  await say('three')
  expect(baselines).toEqual([1, 1])
})

test('a change with a risk is reviewed against what the person wrote', async () => {
  const { say, reviews, steps } = await setup({ turns: [talking, changing('a.ts', '2\n', risk)] })

  await say('only the owner may read them')
  const outcome = await say('hazlo')

  expect(outcome.review?.status).toBe('approved')
  expect(reviews[0]?.prompt).toContain('only the owner may read them')
  expect(reviews[0]?.prompt).toContain('hazlo')
  expect(reviews[0]?.prompt).toContain('item 2 (permissions)')
  // The requirement is shown to the person, so it is their message and nothing else.
  expect(outcome.review?.requirements[0]?.text).toBe('hazlo')
  expect(steps).toEqual(['chat', 'chat', 'verify'])
})

test('says which risks the agent named for its change', async () => {
  const { say } = await setup({ turns: [changing('a.ts', '2\n', risk), changing('b.ts', '2\n')] })

  expect((await say('only the owner may read them')).risks).toEqual(risk.risks)
  expect((await say('and b')).risks).toEqual([])
})

const delegated = [{ item: 1, reason: 'stored data' }]
/** Has a worker change a.ts, and then fails. */
const stopped: Turn = (root) => {
  write(root, 'a.ts', '2\n')
  throw Object.assign(new AgentError('Out of turns', FAKE_TOKENS, 2), { risks: delegated })
}

test('what a risky worker left unreviewed is in the next review, until one concludes', async () => {
  const { say, reviews, chat, commit } = await setup({
    turns: [stopped, changing('b.ts', '2\n'), changing('b.ts', '3\n'), changing('b.ts', '4\n')],
    // The first one says nothing of the requirement, so it does not conclude.
    reviews: [{ requirements: [], findings: [] }, approval],
  })

  await say('do it')
  expect(reviews).toHaveLength(0)
  expect((await commit()).status).toBe('unavailable')
  chat.reset()

  for (const [index, message] of ['go on', 'and that'].entries()) {
    expect((await say(message)).risks).toEqual(delegated)
    expect(reviews).toHaveLength(index + 1)
    expect(reviews[index]!.prompt).toContain('item 1 (stored data)')
    expect(reviews[index]!.prompt).toContain('+++ b/a.ts')
    expect(reviews[index]!.prompt).toContain('+++ b/b.ts')
  }

  expect((await say('and this')).risks).toEqual([])
  expect(reviews).toHaveLength(2)
})

test.each([
  ['did not finish', { ...risk, done: false }, []],
  ['fails its check', risk, ['test ! -f b.ts || grep -q 1 a.ts || grep -q 3 b.ts']],
])('a risk the agent named is kept when its change %s', async (_, extra, verify) => {
  const { say, reviews, run, commit } = await setup({ turns: [changing('a.ts', '2\n', extra), changing('b.ts', '3\n')], verify })
  run.retry = async () => false
  await say('do it')
  expect(reviews).toHaveLength(0)
  expect((await commit()).status).toBe('unavailable')

  expect((await say('and b')).risks).toEqual(risk.risks)

  expect(reviews[0]!.prompt).toContain('+++ b/a.ts')
  expect((await commit()).status).toBe('committed')
})

test('a message that only talks has it reviewed too, so it can be committed', async () => {
  const { say, reviews, commit, log } = await setup({ turns: [stopped, talking] })
  await say('do it')

  expect(await say('what happened?')).toMatchObject({ files: ['a.ts'], review: { status: 'approved' } })

  expect(reviews[0]!.prompt).toContain('+++ b/a.ts')
  expect((await commit()).status).toBe('committed')
  expect(log()).toContain('a.ts')
})

test('one the person commits without a review that concluded is theirs from then on', async () => {
  const { root, say, reviews, commit } = await setup({ turns: [stopped, talking], reviews: [{ requirements: [], findings: [] }] })
  await say('do it')
  await say('what happened?')
  expect((await commit()).status).toBe('committed')
  write(root, 'a.ts', 'mine\n')

  expect(await say('and now?')).toMatchObject({ status: 'unchanged', files: [] })

  expect(reviews).toHaveLength(1)
  expect((await commit()).status).toBe('unavailable')
})

test.each([
  ['a worker named the risk', { delegated }],
  ['the agent named it', risk],
])('when the reviewer breaks nothing is committed until it is reviewed, and what was of the person is still told: %s', async (_, extra) => {
  const { root, say, run, reviews, commit, asked } = await setup({ turns: [changing('a.ts', '2\n'), changing('b.ts', '3\n', extra), talking] })
  await say('first')
  write(root, 'b.ts', 'mine\n')
  const { verifier } = run
  run.verifier = { ...verifier!, runner: { run: () => Promise.reject(new TypeError('broken')) } }
  expect(await say('do it').catch((error) => error)).toBeInstanceOf(TypeError)
  expect((await commit()).status).toBe('unavailable')
  run.verifier = verifier

  await say('what happened?')

  expect(reviews[0]!.prompt).toContain('+++ b/b.ts')
  expect((await commit()).status).toBe('committed')
  expect(asked[0]).toContain('b.ts')
})

test('a second message that breaks, and changes nothing, does not let the first be committed', async () => {
  const breaks = () => {
    throw new TypeError('broken')
  }
  const { say, commit } = await setup({
    turns: [
      changing('b.ts', '2\n'),
      (root) => {
        write(root, 'a.ts', '2\n')
        return breaks()
      },
      breaks,
      talking,
    ],
  })
  await say('first')
  await say('second').catch(() => {})
  expect((await commit()).status).toBe('unavailable')
  await say('third').catch(() => {})

  expect((await commit()).status).toBe('unavailable')

  // Judged now, once.
  expect(await say('what happened?')).toMatchObject({ files: ['a.ts'] })
  expect((await say('and now?')).files).toEqual([])
  expect((await commit()).status).toBe('committed')
})

test('a large task is still offered as a plan with something left to review', async () => {
  const { say, offered } = await setup({ turns: [stopped, big] })
  await say('do it')

  await say('add budgets')

  expect(offered).toHaveLength(1)
})

test('a risky change that was undone is not reviewed later', async () => {
  const { root, say, reviews } = await setup({ turns: [stopped, changing('b.ts', '2\n')] })
  await say('do it')
  write(root, 'a.ts', '1\n')

  expect((await say('go on')).risks).toEqual([])
  expect(reviews).toHaveLength(0)
})

test('a fix of a failed check does not take away a risk already named', async () => {
  const { say } = await setup({ turns: [changing('a.ts', '2\n', risk), changing('a.ts', '3\n')], verify: ['grep -q "[13]" a.ts'] })

  expect((await say('change it')).risks).toEqual(risk.risks)
})

test('an agent that did not answer named no risk, not even none', async () => {
  const { say } = await setup({
    turns: [
      (root) => {
        write(root, 'a.ts', '2\n')
        throw new AgentError('limitTurns', FAKE_TOKENS)
      },
    ],
  })

  const outcome = await say('change it')

  expect(outcome.files).toEqual(['a.ts'])
  expect(outcome.risks).toBeUndefined()
})

test('the answers to its questions reach the reviewer too', async () => {
  const { chat, say, reviews } = await setup({ turns: [changing('a.ts', '2\n', risk)] })

  chat.answered('Which format?', 'CSV')
  await say('export them')

  expect(reviews[0]?.prompt).toContain('Which format? CSV')
})

test('the open tasks go with each message', async () => {
  const { say, requests } = await setup({ turns: [talking], tasks: () => '[pending] #1 write the docs' })

  await say('go on')

  expect(requests[0]?.prompt).toContain('[pending] #1 write the docs')
})

test('the jobs go with each message, after the open tasks, and nothing is said when there are none', async () => {
  let news = 'Background jobs:\n#1 running for 1s: npm run dev'
  const { say, requests } = await setup({ turns: [talking], tasks: () => '[pending] #1 write the docs', jobs: () => news })

  await say('go on')
  news = ''
  await say('and on')

  expect(requests[0]?.prompt).toEndWith('[pending] #1 write the docs\n\nBackground jobs:\n#1 running for 1s: npm run dev')
  expect(requests[1]?.prompt).not.toContain('Background jobs')
  expect(requests[1]?.prompt).toEndWith('[pending] #1 write the docs')
})

test('commits what the agent changed, and nothing else', async () => {
  const { root, say, commit, log, asked } = await setup({ turns: [changing('a.ts', '2\n', { commit: 'feat: two' })] })
  write(root, 'b.ts', 'mine\n')
  await say('make it two')

  const committed = await commit()

  expect(committed).toMatchObject({ status: 'committed', message: 'feat: two', branch: 'main' })
  expect(log()).toBe('feat: two\n\na.ts')
  expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe('mine\n')
  expect(asked).toEqual([])
  expect(await commit()).toMatchObject({ status: 'unavailable' })
})

test('asks before committing a file that had changes of the person', async () => {
  const { root, say, commit, asked, log } = await setup({ turns: [changing('a.ts', 'mine\n2\n')] })
  write(root, 'a.ts', 'mine\n')
  await say('add a line')

  expect(await commit(false)).toMatchObject({ status: 'left' })

  expect(asked[0]).toContain('a.ts')
  expect(log()).toStartWith('init')
})

test('never commits what a review blocks, until a later review approves it', async () => {
  const { say, commit, reviews, log } = await setup({
    turns: [changing('a.ts', '2\n', risk), changing('b.ts', '2\n'), changing('a.ts', '3\n')],
    reviews: [refusal, { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }, { id: 'R2', verdict: 'unmet', reason: 'still' }], findings: [] }, { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }, { id: 'R2', verdict: 'met', reason: 'fixed' }], findings: [] }],
  })
  expect((await say('read them all')).status).toBe('rejected')
  expect(await commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('review') })

  // No risk named, but what was blocked is checked.
  await say('rename it')
  expect(reviews[1]?.prompt).toContain('No owner check')
  expect(await commit()).toMatchObject({ status: 'unavailable' })

  await say('check the owner')
  expect(await commit()).toMatchObject({ status: 'committed' })
  expect(log()).toContain('a.ts\nb.ts')
})

test('does not commit after a change that did not end well', async () => {
  const { say, commit } = await setup({ turns: [changing('a.ts', '2\n', { done: false })] })
  await say('change it')

  expect(await commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('incomplete') })
})

test('once stopped, nothing more is run', async () => {
  const stop = new AbortController()
  const { say, commands } = await setup({
    turns: [
      (root) => {
        write(root, 'a.ts', '2\n')
        stop.abort()
        throw new AgentError('Stopped.', FAKE_TOKENS)
      },
    ],
    verify: ['test -f a.ts'],
  })

  const outcome = await say('change it', stop.signal)

  expect(outcome).toMatchObject({ status: 'incomplete', error: 'Stopped.', files: ['a.ts'] })
  expect(commands).toEqual(['test -f a.ts'])
})

test('reset forgets what was said, but not the files it changed', async () => {
  const { chat, say, commit, reviews, resets } = await setup({ turns: [changing('a.ts', '2\n'), changing('b.ts', '2\n', risk)] })
  await say('the first thing')

  chat.reset()
  await say('the second thing')

  expect(resets()).toBe(1)
  expect(reviews[0]?.prompt).not.toContain('the first thing')
  expect(await commit()).toMatchObject({ status: 'committed' })
})

test('a reset the conversation refuses forgets nothing', async () => {
  const refuses = () => {
    throw new Error('no model')
  }
  const { chat, say, reviews } = await setup({ turns: [changing('a.ts', '2\n'), changing('b.ts', '2\n', risk)], resetting: refuses })
  await say('the first thing')

  expect(() => chat.reset()).toThrow('no model')
  await say('the second thing')

  expect(reviews[0]?.prompt).toContain('the first thing')
})

test('stopped during the first checks, it asks for no other command', async () => {
  const stop = new AbortController()
  let asked = 0
  const { say } = await setup({ turns: [talking], verify: ['sleep 5'], another: async () => void asked++ as undefined })
  setTimeout(() => stop.abort(), 200)

  const outcome = await say('go', stop.signal)

  expect(outcome).toMatchObject({ status: 'incomplete', error: 'Stopped.' })
  expect(asked).toBe(0)
})

test('the checks run again when the configured commands change', async () => {
  const { chat, run, baselines } = await setup({ turns: [talking], verify: ['test -f a.ts'] })

  await chat.say('one', run)
  await chat.say('two', { ...run, verify: ['test -f b.ts'] })

  expect(baselines).toEqual([1, 1])
})

test('a large task is offered as a plan, and left when the person says so', async () => {
  const { say, offered, inputs, requests } = await setup({ turns: [big] })

  const outcome = await say('add budgets')

  expect(offered).toEqual([{ reply: 'It takes several sessions.', uncommitted: [] }])
  expect(outcome).toMatchObject({ status: 'unchanged', left: true })
  expect([inputs, requests.length]).toEqual([[], 1])
  expect(requests[0]?.instructions).toContain('several sessions')
})

test('a plan is made from the words of the person, not those of the agent', async () => {
  const { say, chat, inputs } = await setup({ turns: [talking, big], choice: 'plan' })
  await say('I want budgets, by month')
  chat.answered('Which currency?', 'EUR')

  const outcome = await say('do it')

  expect(inputs).toEqual([
    {
      request: 'I want budgets, by month\n\ndo it',
      context: expect.stringContaining('Use tabs.'),
      answers: [{ question: 'Which currency?', answer: 'EUR' }],
      explorations: [],
      triage: { summary: 'Add budgets, as in a.ts.', openQuestions: [], risks: [{ item: 1, reason: 'a migration' }] },
    },
  ])
  expect(outcome.large?.feature).toBe('budgets')
  expect(outcome.tokens.total).toBe(FAKE_TOKENS.total * 2)
})

test('the request of a plan starts after the last message that changed files', async () => {
  const { say, chat, inputs } = await setup({ turns: [changing('a.ts', '2\n'), big], choice: 'plan' })
  chat.answered('Which number?', '2')
  await say('make it two')
  await chat.commit({ offer: async () => ({ kind: 'here' }), confirm: async () => true })

  await say('now add budgets')

  expect(inputs[0]).toMatchObject({ request: 'now add budgets', answers: [] })
})

test('told to do it here, the agent gets the same message and is not asked about again', async () => {
  const { say, offered, requests, inputs } = await setup({
    turns: [big, changing('a.ts', '2\n', { large: { summary: 'still large', risks: [] } })],
    choice: 'here',
    verify: ['test -f a.ts'],
  })

  const outcome = await say('add budgets')

  expect(requests[1]?.prompt).toContain('add budgets')
  expect(requests[1]?.prompt).toContain('without a plan')
  expect(outcome).toMatchObject({ status: 'verified', files: ['a.ts'] })
  expect(outcome.tokens.total).toBe(FAKE_TOKENS.total * 2)
  expect([offered.length, inputs.length]).toEqual([1, 0])
})

test('with uncommitted changes no plan is made', async () => {
  const { root, say, offered, inputs } = await setup({ turns: [big], choice: 'plan' })
  write(root, 'b.ts', 'mine\n')

  const outcome = await say('add budgets')

  expect(offered[0]?.uncommitted).toEqual(['b.ts'])
  expect(outcome.left).toBe(true)
  expect(inputs).toEqual([])
})

test('nothing is offered when the message changed files, or was stopped', async () => {
  const changed = await setup({ turns: [changing('a.ts', '2\n', { large: { summary: 's', risks: [] } })] })
  await changed.say('add budgets')
  expect(changed.offered).toEqual([])

  const stop = new AbortController()
  const stopped = await setup({ turns: [(root, request) => (stop.abort(), big(root, request))] })
  await stopped.say('add budgets', stop.signal)
  expect(stopped.offered).toEqual([])
})

test('after a large change the next message says what happened, and the checks run again', async () => {
  const { say, requests, baselines } = await setup({ turns: [big, talking], choice: 'plan', verify: ['test -f a.ts'] })
  await say('add budgets')

  await say('what did you do?')
  await say('thanks')

  for (const part of ['odd/tasks/budgets.md', 'paused', 'Stopped here.', 'T1 done: Add the table', 'T2 pending: List them', 'read them again']) {
    expect(requests[1]?.prompt).toContain(part)
  }
  expect(requests[2]?.prompt).toStartWith('thanks')
  expect(requests[2]?.prompt).not.toContain('odd/tasks')
  expect(baselines).toEqual([1, 1])
})

test('a large change resumed by hand is told to the agent too', async () => {
  const { chat, say, requests } = await setup({ turns: [talking] })

  expect(await chat.large(async () => planned())).toEqual(planned())
  await say('what did you do?')

  expect(requests[0]?.prompt).toContain('odd/tasks/budgets.md')
})

test('a large change that fails is not forgotten', async () => {
  const { say, requests } = await setup({
    turns: [big, talking],
    choice: 'plan',
    planning: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS)
    },
  })

  await expect(say('add budgets')).rejects.toThrow('limitTurns')
  await say('what happened?')

  expect(requests[1]?.prompt).toContain('read them again')
})

test('a resume that fails is not forgotten either', async () => {
  const { chat, say, requests, baselines } = await setup({ turns: [talking], verify: ['test -f a.ts'] })
  await say('one')

  await expect(chat.large(async () => Promise.reject(new Error('cut')))).rejects.toThrow('cut')
  await say('two')

  expect(requests[1]?.prompt).toContain('read them again')
  expect(baselines).toEqual([1, 1])
})
