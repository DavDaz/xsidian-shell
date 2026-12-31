import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import type { AgentRequest, Conversation } from '../src/core/agent-runner.ts'
import { createBackground } from '../src/core/background.ts'
import { createChat, type ChatRun, type PlanChoice } from '../src/core/chat.ts'
import type { LargeInput, LargeResult } from '../src/core/large.ts'
import type { Offer } from '../src/core/commit.ts'
import { SavedChat } from '../src/core/saved-chat.ts'
import { ChatTurn } from '../src/core/schemas.ts'
import { snapshot } from '../src/core/phases/verify.ts'
import type { Judgment } from '../src/core/phases/judgment.ts'
import type { Outcome } from '../src/core/phases/work.ts'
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
  /** The project of an earlier one, to open it again. */
  reuse = undefined as string | undefined,
  commits = true,
} = {}) {
  const root = reuse ?? tempRepo({ 'a.ts': '1\n', 'b.ts': '1\n', 'AGENTS.md': 'Use tabs.\n' })
  if (!reuse) {
    git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(root, 'config', 'user.name', 't')
    git(root, 'config', 'user.email', 't@t')
    if (commits) git(root, 'commit', '--quiet', '-m', 'init')
  }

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
  const background = createBackground()
  const chat = createChat({
    conversation,
    reports: background,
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
  const report = (signal?: AbortSignal) => chat.report(run, signal)
  /** An explorer of the background that ended. */
  async function ended(label: string, text = `## explorer: ${label}\nreport of ${label}`) {
    background.start([{ label, since: await snapshot(new GitWorkspace(root, exclude)), run: async () => text }])
    await Bun.sleep(0)
  }

  return { root, chat, run, say, report, ended, background, commit, offered, inputs, requests, reviews: reviewer.requests, commands, baselines, steps, offers, asked, log, resets: () => resets }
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

test('with no report there is no turn that starts by itself', async () => {
  const { say, report, requests, ended, background } = await setup({ turns: [talking] })
  await say('look at the store')

  expect(await report()).toBeUndefined()
  expect(requests).toHaveLength(1)

  await ended('the store')
  await report()

  expect(await report()).toBeUndefined()
  expect(requests).toHaveLength(2)
  expect(background.waiting()).toEqual([])
})

test('a turn of reports has them all, marked as not of the person, and the review still has their message as R1', async () => {
  const { say, report, ended, requests, reviews, commit } = await setup({ turns: [talking, changing('a.ts', '2\n', risk)] })
  await say('make the store a two')
  await ended('the store')
  await ended('the routes')

  const outcome = await report()

  const prompt = requests[1]!.prompt
  for (const part of ['not words of the person', 'report of the store', 'report of the routes']) expect(prompt).toContain(part)
  expect(prompt).toContain('The person wrote nothing since your last message')
  expect(outcome).toMatchObject({ files: ['a.ts'], review: { status: 'approved' } })
  expect(reviews[0]!.prompt).toContain('R1')
  expect(reviews[0]!.prompt).toContain('make the store a two')
  for (const part of ['report of the store', 'wrote nothing']) expect(reviews[0]!.prompt).not.toContain(part)
  expect((await commit()).status).toBe('committed')
})

test('a turn of reports is not part of the request of a plan', async () => {
  const { say, report, ended, inputs } = await setup({ turns: [talking, talking, big], choice: 'plan' })
  await say('look at the store')
  await ended('the store')
  await report()

  await say('now add budgets')

  expect(inputs[0]!.request).toBe('look at the store\n\nnow add budgets')
})

test('a task found large in a turn of reports is offered as a plan of what the person asked', async () => {
  const { say, report, commit, ended, inputs, requests } = await setup({ turns: [changing('a.ts', '2\n'), big], choice: 'plan' })
  await say('add budgets')
  await commit()
  await ended('the store')

  await report()

  expect(inputs[0]!.request).toBe('add budgets')

  const here = await setup({ turns: [talking, big, talking], choice: 'here' })
  await here.say('add budgets')
  await here.ended('the store')
  await here.report()

  expect(here.requests[2]!.prompt).toContain('without a plan')
  expect(here.requests[2]!.prompt).not.toContain('report of the store')
  expect(requests).toHaveLength(2)
})

test('the reports go with the message of the person, before it, and only once', async () => {
  const { say, ended, requests, report } = await setup({ turns: [talking] })
  await ended('the store')

  await say('and what now?')
  await say('and then?')

  const [first, second] = requests.map((one) => one.prompt)
  expect(first!.indexOf('report of the store')).toBeGreaterThanOrEqual(0)
  expect(first!.indexOf('report of the store')).toBeLessThan(first!.indexOf('and what now?'))
  expect(second).not.toContain('report of the store')
  expect(await report()).toBeUndefined()
})

test('a report is told which files changed since it started', async () => {
  const { root, say, ended, requests } = await setup({ turns: [talking] })
  await ended('the store')
  write(root, 'b.ts', '2\n')
  await say('one')
  await ended('the routes')
  await say('two')

  expect(requests[0]!.prompt).toContain('Files that changed since it started: b.ts.')
  expect(requests[1]!.prompt).toContain('Files may have changed since it started')
})

test('the agent is told once that the person stopped one, with the next message and in no turn of its own', async () => {
  const { say, background, requests } = await setup({ turns: [talking] })
  background.start([{ label: 'the store', since: new Map(), run: (signal) => new Promise((done) => signal.addEventListener('abort', () => done(''))) }])
  background.stop(1)
  await Bun.sleep(0)
  expect(background.due()).toBe(false)

  await say('one')
  await say('two')

  expect(requests[0]!.prompt).toContain('## explorer: the store\nThe person stopped it')
  expect(requests[1]!.prompt).not.toContain('stopped it')
})

test('a turn stopped before the agent had the reports keeps them for the next message, and starts no other', async () => {
  const { report, say, ended, requests, background } = await setup({ turns: [talking], verify: ['true'] })
  await say('look')
  await ended('the store')
  const stop = new AbortController()
  stop.abort()

  await report(stop.signal)

  expect(requests.map((one) => one.prompt).join()).not.toContain('report of the store')
  expect([background.waiting().length, background.due()]).toEqual([1, false])
  await say('go on')
  expect(requests.at(-1)!.prompt).toContain('report of the store')
})

test('a turn that breaks before the agent had the reports keeps them, and one that breaks after does not give them again', async () => {
  let broken = false
  const early = await setup({ turns: [talking], verify: ['false'], another: async () => { if (broken) throw new Error('no terminal'); return undefined } })
  await early.ended('the store')
  broken = true

  await expect(early.report()).rejects.toThrow('no terminal')

  expect([early.background.waiting().length, early.background.due()]).toEqual([1, false])

  const failing: Turn = () => {
    throw new AgentError('Throttled', FAKE_TOKENS)
  }
  const late = await setup({ turns: [failing, talking] })
  await late.ended('the store')
  await late.say('go').catch(() => {})

  expect(late.requests[0]!.prompt).toContain('report of the store')
  expect(late.background.waiting()).toEqual([])
})

test('reset stops the explorers of the background and forgets their reports', async () => {
  const { chat, say, ended, background, requests } = await setup({ turns: [talking] })
  await ended('the store')
  let stopped = false
  background.start([
    { label: 'the routes', since: new Map(), run: (signal) => new Promise((done) => signal.addEventListener('abort', () => ((stopped = true), done('late')))) },
  ])

  chat.reset()
  await Bun.sleep(0)

  expect([stopped, background.running(), background.waiting()]).toEqual([true, [], []])
  await say('hello')
  expect(requests[0]!.prompt).not.toContain('report of')
})

test('a reset the conversation refuses keeps the reports', async () => {
  const { chat, ended, background } = await setup({
    turns: [talking],
    resetting: () => {
      throw new Error('no model')
    },
  })
  await ended('the store')

  expect(() => chat.reset()).toThrow('no model')

  expect(background.waiting()).toHaveLength(1)
})

test('what a turn of reports changes is left out of nothing: a failed check goes back to it, and a risk not judged stays', async () => {
  const unsure = { requirements: [{ id: 'R1', verdict: 'not_checked', reason: 'cannot' }], findings: [] }
  const { say, report, ended, reviews } = await setup({
    turns: [talking, changing('a.ts', '2\n', risk), changing('b.ts', '2\n')],
    reviews: [unsure, approval],
  })
  await say('change both')
  await ended('the store')
  await report()

  await say('and b')

  expect(reviews).toHaveLength(2)
  expect(reviews[1]!.prompt).toContain('a.ts')
  expect(reviews[1]!.prompt).toContain('item 2 (permissions)')
})

test('a report that ends while its message is worked on goes in no attempt of it, but in the turn after', async () => {
  let late: (() => void) | undefined
  const { say, report, requests } = await setup({
    turns: [
      (root) => {
        late?.()
        write(root, 'a.ts', '2\n')
        return answer('Changed a.ts')
      },
      changing('b.ts', '2\n'),
      talking,
    ],
    // Fails only between the two edits, so the message takes a second attempt.
    verify: ['test "$(cat a.ts)$(cat b.ts)" != 21'],
  }).then((made) => {
    late = () => void (made.background.start([{ label: 'the store', since: new Map(), run: async () => 'STORE REPORT' }]), (late = undefined))
    return made
  })

  await say('make them two')

  expect(requests).toHaveLength(2)
  expect(requests.map((one) => one.prompt).join()).not.toContain('STORE REPORT')
  await report()
  expect(requests[2]!.prompt).toContain('STORE REPORT')
})

test.each([
  ['blocks', [refusal], /blocks/],
  ['breaks', [], /broke/],
])('a risky change in a turn of reports is not committed when its review %s', async (_, reviews, why) => {
  const { say, ended, report, commit } = await setup({ turns: [talking, changing('a.ts', '2\n', risk)], reviews })
  await say('look around')
  await ended('one')
  await report().catch(() => {})

  expect(await commit()).toMatchObject({ status: 'unavailable', reason: expect.stringMatching(why) })
  expect(await report()).toBeUndefined()
})

test('a review of the screen tells each of its agents under its own name', async () => {
  const { say, run, steps } = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [{ ...approval, lenses: ['risk'], lensesReason: 'permissions' }] })
  const lens = fakeRunner({ findings: [] })
  run.verifier.lenses = { risk: lens.runner, resilience: lens.runner, readability: lens.runner, reliability: lens.runner }

  await say('only the owner may read them')

  expect(steps).toEqual(['chat', 'verify', 'review-risk'])
  expect(lens.requests).toHaveLength(1)
})

const judgment = (extra: Partial<Judgment> = {}): Judgment => ({
  status: 'approved',
  findings: [],
  checks: [],
  rounds: 0,
  files: [],
  corrections: [],
  moved: [],
  tokens: FAKE_TOKENS,
  ...extra,
})
const fixedBy = (files: string[], extra: Partial<Outcome> = {}): Outcome => ({ status: 'verified', summary: 'Fixed', checks: [], files, diff: '', commit: 'fix: check the owner', ...extra })

test('judges what is not committed, or with a clean tree the branch', async () => {
  const { chat, root } = await setup()
  const froms: (string | undefined)[] = []
  const judging = async (from?: string) => (froms.push(from), judgment())
  git(root, 'switch', '--quiet', '--create', 'feat/x')
  write(root, 'a.ts', '2\n')

  await chat.judge(undefined, judging)
  git(root, 'commit', '--quiet', '--all', '-m', 'one')
  await chat.judge(undefined, judging)
  await chat.judge('HEAD', judging)
  await expect(chat.judge('nowhere', judging)).rejects.toThrow('nowhere is not a commit or a branch that shares history with this one.')

  const show = (ref: string) => execFileSync('git', ['rev-parse', ref], { cwd: root, encoding: 'utf8' }).trim()
  expect(froms).toEqual([undefined, show('main'), show('HEAD')])
})

test('what a judgment corrected can be committed, whatever its verdict, and the agent is told', async () => {
  const { chat, root, say, commit, requests, log } = await setup({ turns: [() => answer('ok')] })
  await chat.judge(undefined, async () => {
    write(root, 'a.ts', 'fixed\n')
    return judgment({
      status: 'escalated',
      reason: 'Still blocking after 1 rounds: A1.',
      rounds: 1,
      files: ['a.ts'],
      corrections: [fixedBy(['a.ts'])],
      findings: [{ id: 'A1', judge: 'judge-a', file: 'a.ts', problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker', exists: true }],
    })
  })

  await say('what happened?')
  expect(requests[0]!.prompt).toContain('escalated')
  expect(requests[0]!.prompt).toContain('No owner check')
  expect(requests[0]!.prompt).toContain('a.ts')
  expect((await commit()).status).toBe('committed')
  expect(log()).toBe('fix: check the owner\n\na.ts')
})

test('a judgment that corrects nothing leaves nothing to commit', async () => {
  const { chat, root, commit } = await setup()
  write(root, 'a.ts', 'of the person\n')

  await chat.judge(undefined, async () => judgment())

  expect(await commit()).toEqual({ status: 'unavailable', reason: 'There is nothing xsidian-shell changed to commit.' })
})

test('a file the person had changed is asked about before it is committed with a correction', async () => {
  const { chat, root, commit, asked } = await setup()
  write(root, 'a.ts', 'of the person\n')
  await chat.judge(undefined, async () => {
    write(root, 'a.ts', 'fixed\n')
    return judgment({ rounds: 1, files: ['a.ts'], corrections: [fixedBy(['a.ts'])] })
  })

  expect(await commit(false)).toEqual({ status: 'left' })
  expect(asked).toEqual(['These files had changes before xsidian-shell touched them: a.ts. Commit them whole?'])
})

test('a correction that ended badly, or broke, is not committed', async () => {
  const { chat, root, commit } = await setup()
  await chat.judge(undefined, async () => {
    write(root, 'a.ts', 'half\n')
    return judgment({ status: 'escalated', reason: 'no', rounds: 1, files: ['a.ts'], corrections: [fixedBy(['a.ts'], { status: 'failed' })] })
  })
  expect(await commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('ended as failed') })

  const breaking = chat.judge(undefined, async () => {
    write(root, 'b.ts', 'half\n')
    throw new Error('boom')
  })
  await expect(breaking).rejects.toThrow('boom')
  expect(await commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('broke before it was checked whole') })
})

test.each([
  ['failed', ['test "$(cat b.ts)" != broken'], {}],
  ['incomplete', [] as string[], { done: false }],
])('a judgment does not make committable a change that ended as %s', async (status, verify, said) => {
  const { chat, root, say, commit } = await setup({ verify, turns: [(root) => (write(root, 'b.ts', 'broken\n'), answer('half', said))] })
  await say('change b')
  await chat.judge(undefined, async () => {
    write(root, 'a.ts', 'fixed\n')
    return judgment({ rounds: 1, files: ['a.ts'], corrections: [fixedBy(['a.ts'], { status: 'unverified' })] })
  })

  const refused = await chat.refusal()
  expect(refused).toContain(`ended as ${status}`)
  expect(await commit()).toEqual({ status: 'unavailable', reason: refused! })
})

test('a correction can be committed when the next one changed nothing', async () => {
  const { chat, root, commit, log } = await setup()
  await chat.judge(undefined, async () => {
    write(root, 'a.ts', 'fixed\n')
    const second = fixedBy([], { status: 'unchanged', commit: undefined })
    return judgment({ status: 'escalated', reason: 'no', rounds: 2, files: ['a.ts'], corrections: [fixedBy(['a.ts']), second] })
  })

  expect(await chat.refusal()).toBeUndefined()
  expect((await commit()).status).toBe('committed')
  expect(log()).toBe('fix: check the owner\n\na.ts')
})

test('with a clean tree and no default branch known, a judgment asks from where', async () => {
  const { chat, root } = await setup()
  git(root, 'branch', '--quiet', '-m', 'trunk')

  await expect(chat.judge(undefined, async () => judgment())).rejects.toThrow('Nothing is uncommitted and the default branch is not known. Say from where, such as /judge HEAD~1.')
})

const hash = (text: string) => createHash('sha256').update(text).digest('hex')

type Options = NonNullable<Parameters<typeof setup>[0]>

/** What a save writes, as it is read back. */
const kept = async (chat: Awaited<ReturnType<typeof setup>>['chat']) => SavedChat.parse(JSON.parse(JSON.stringify(await chat.save(hash))))

/** The program closed and opened again on the same project. `meanwhile`: what happens to it in between. */
async function reopened(first: Awaited<ReturnType<typeof setup>>, options: Options = {}, meanwhile?: (root: string) => void) {
  const saved = JSON.parse(JSON.stringify(await first.chat.save(hash))) as unknown
  meanwhile?.(first.root)
  const next = await setup({ turns: [talking], ...options, reuse: first.root })
  const restored = await next.chat.restore(SavedChat.parse(saved), hash)
  return { ...next, restored, saved: SavedChat.parse(saved) }
}

const commitByHand = (root: string, file: string, content: string) => {
  write(root, file, content)
  git(root, 'commit', '--quiet', '-m', 'by hand', '--', file)
}
const reading = 'read them again'
const movedReason = 'not as they were when the conversation was closed'
const blockedByReview = expect.objectContaining({ status: 'unavailable', reason: expect.stringContaining('the review blocks') })

test('saves what was said and what changed, with hashes and never the diff', async () => {
  const first = await setup({ turns: [changing('a.ts', 'two\n', { ...risk, commit: 'feat: two' })] })
  write(first.root, 'b.ts', 'mine\n')
  first.chat.answered('Which format?', 'CSV')
  await first.say('make it two')

  const saved = await first.chat.save(hash)

  expect(saved.words).toMatchObject({ said: ['Which format? CSV', 'make it two'], lastMessage: 'make it two', wanted: [], branch: 'main' })
  expect(saved.changes).toMatchObject({
    pending: ['a.ts'],
    theirs: [],
    broken: false,
    last: { status: 'unverified', commit: 'feat: two', review: 'approved' },
    branch: 'main',
  })
  expect(saved.changes.head).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: first.root, encoding: 'utf8' }).trim())
  expect(saved.changes.hashes.map(({ file }) => file)).toEqual(['a.ts', 'b.ts'])
  expect(JSON.stringify(saved)).not.toContain('+two')
  expect(SavedChat.parse(saved)).toEqual(saved)
})

test('saving changes nothing of what a later commit does', async () => {
  const { root, chat, say, commit } = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal] })
  await say('read them all')
  write(root, 'a.ts', '1\n')

  await chat.save(hash)
  write(root, 'a.ts', '2\n')

  expect(await commit()).toEqual(blockedByReview)
})

test('with the project as it was, everything goes on', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', { commit: 'feat: two' })] })
  await first.say('make it two')

  const next = await reopened(first, { turns: [talking] })

  expect(next.restored).toEqual({ moved: [], elsewhere: false })
  await next.say('where is it?')
  expect(next.requests[0]?.prompt).toBe('where is it?')
  expect(await next.commit()).toMatchObject({ status: 'committed', message: 'feat: two' })
  expect(next.log()).toBe('feat: two\n\na.ts')
})

test('what the person had changed first, and the doubt of the review, are kept', async () => {
  const first = await setup({ turns: [changing('a.ts', 'mine\n2\n', risk)], verify: ['test -f a.ts'], reviews: [{ requirements: [], findings: [] }] })
  write(first.root, 'a.ts', 'mine\n')
  await first.say('add a line')

  const next = await reopened(first)

  expect(await next.commit(false)).toMatchObject({ status: 'left' })
  expect(next.asked[0]).toContain('a.ts')
  await next.commit()
  expect(next.offers[0]).toMatchObject({ initial: 'leave', doubt: 'The review could not tell everything.' })
})

test('what was said and answered before reaches the next review', async () => {
  const first = await setup({ turns: [talking] })
  first.chat.answered('Which format?', 'CSV')
  await first.say('only the owner may read them')

  const next = await reopened(first, { turns: [changing('a.ts', '2\n', risk)] })
  await next.say('do it')

  expect(next.reviews[0]?.prompt).toContain('only the owner may read them')
  expect(next.reviews[0]?.prompt).toContain('Which format? CSV')
})

test('a pending file that moved is not committed until a message has it checked and reviewed', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n')] })
  await first.say('make it two')

  const next = await reopened(first, {}, (root) => write(root, 'a.ts', '3\n'))

  expect(next.restored).toEqual({ moved: ['a.ts'], elsewhere: false })
  expect(await next.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining(movedReason) })
  expect(next.offers).toEqual([])

  // The agent names no risk, and it is reviewed all the same.
  const outcome = await next.say('go on')
  expect(next.requests[0]?.prompt).toContain('a.ts')
  expect(next.requests[0]?.prompt).toContain(reading)
  expect(outcome).toMatchObject({ files: ['a.ts'], review: { status: 'approved' } })
  expect(next.reviews[0]?.prompt).toContain('+++ b/a.ts')
  expect(next.reviews[0]?.prompt).toContain('item 6')
  expect((await next.commit()).status).toBe('committed')
})

test('one that moved is still not committed after closing again', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n')] })
  await first.say('make it two')
  const second = await reopened(first, {}, (root) => write(root, 'a.ts', '3\n'))

  const third = await reopened(second)

  expect(third.restored.moved).toEqual([])
  expect(await third.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining(movedReason) })
})

test('what is blocked stays blocked with the project as it was, until a review finds it fixed', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal] })
  await first.say('read them all')

  const next = await reopened(first, {
    turns: [changing('a.ts', '3\n')],
    reviews: [{ requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }, { id: 'R2', verdict: 'met', reason: 'fixed' }], findings: [] }],
  })

  expect(await next.commit()).toEqual(blockedByReview)
  await next.say('check the owner')
  expect(next.reviews[0]?.prompt).toContain('No owner check')
  expect((await next.commit()).status).toBe('committed')
})

test('what is blocked stays blocked when its file moved too', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal] })
  await first.say('read them all')

  const next = await reopened(
    first,
    { reviews: [{ requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }, { id: 'R2', verdict: 'unmet', reason: 'still' }], findings: [] }] },
    (root) => write(root, 'a.ts', '3\n'),
  )

  expect((await next.commit()).status).toBe('unavailable')
  await next.say('go on')
  expect(next.reviews[0]?.prompt).toContain('No owner check')
  expect(await next.commit()).toEqual(blockedByReview)
})

test('what is blocked is let go when its files have no changes', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal] })
  await first.say('read them all')

  const next = await reopened(first, {}, (root) => write(root, 'a.ts', '1\n'))

  expect(await next.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('nothing xsidian-shell changed') })
  expect((await next.chat.save(hash)).changes.blocked).toBeUndefined()
})

test('a pending file undone by hand is told to the agent and holds nothing else back', async () => {
  const first = await setup({
    turns: [
      (root) => {
        write(root, 'a.ts', '2\n')
        write(root, 'b.ts', '2\n')
        return answer('Changed both')
      },
    ],
  })
  await first.say('make them two')

  const next = await reopened(first, {}, (root) => write(root, 'a.ts', '1\n'))

  expect(next.restored).toEqual({ moved: ['a.ts'], elsewhere: false })
  expect((await next.commit()).status).toBe('committed')
  expect(next.log()).toEndWith('\n\nb.ts')
})

test('a pending file committed by hand leaves nothing to commit', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n')] })
  await first.say('make it two')

  const next = await reopened(first, {}, (root) => commitByHand(root, 'a.ts', '2\n'))

  expect(next.restored).toEqual({ moved: ['a.ts'], elsewhere: true })
  expect(await next.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('nothing xsidian-shell changed') })
})

test('a file of the person that moved is told, and is not taken for one of the agent', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n')] })
  await first.say('make it two')

  const next = await reopened(first, {}, (root) => write(root, 'b.ts', 'mine\n'))

  expect(next.restored).toEqual({ moved: ['b.ts'], elsewhere: false })
  expect(await next.say('where is it?')).toMatchObject({ status: 'unchanged', files: [] })
  expect(next.requests[0]?.prompt).toContain('b.ts')
  expect(next.requests[0]?.prompt).toContain(reading)
  expect(next.reviews).toEqual([])
  expect((await next.commit()).status).toBe('committed')
  expect(next.log()).toEndWith('\n\na.ts')
})

test.each([
  ['another commit', (root: string) => commitByHand(root, 'b.ts', '2\n')],
  ['another branch', (root: string) => git(root, 'switch', '--quiet', '--create', 'other')],
])('on %s with the pending files untouched, the agent is told and they can be committed', async (_, meanwhile) => {
  const first = await setup({ turns: [changing('a.ts', '2\n')] })
  await first.say('make it two')

  const next = await reopened(first, {}, meanwhile)

  expect(next.restored).toEqual({ moved: [], elsewhere: true })
  await next.say('where is it?')
  expect(next.requests[0]?.prompt).toContain('another commit or branch')
  expect(next.requests[0]?.prompt).toContain(reading)
  expect((await next.commit()).status).toBe('committed')
})

test('works in a repository without commits, and sees the first one', async () => {
  const first = await setup({ turns: [talking], commits: false })
  await first.say('hello')

  const same = await reopened(first)
  expect(same.saved.words.head).toBeUndefined()
  expect(same.restored).toEqual({ moved: [], elsewhere: false })

  const later = await reopened(same, {}, (root) => git(root, 'commit', '--quiet', '-m', 'init'))
  expect(later.restored.elsewhere).toBe(true)
})

test('a risk not judged yet is reviewed after opening again', async () => {
  const first = await setup({ turns: [stopped] })
  await first.say('do it')

  const next = await reopened(first)

  expect((await next.commit()).status).toBe('unavailable')
  expect((await next.say('go on')).risks).toEqual(delegated)
  expect(next.reviews[0]?.prompt).toContain('item 1 (stored data)')
  expect(next.reviews[0]?.prompt).toContain('+++ b/a.ts')
})

test('a change that broke is still not committed', async () => {
  const first = await setup({
    turns: [
      (root) => {
        write(root, 'a.ts', '2\n')
        throw new TypeError('broken')
      },
    ],
  })
  await first.say('do it').catch(() => {})

  const next = await reopened(first)

  expect(await next.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('broke') })
})

test('what the agent had not been told yet is told, with what moved', async () => {
  const first = await setup()
  await first.chat.large(async () => planned())

  const next = await reopened(first, {}, (root) => write(root, 'b.ts', 'mine\n'))
  await next.say('and now?')

  expect(next.requests[0]?.prompt).toContain('odd/tasks/budgets.md')
  expect(next.requests[0]?.prompt).toContain('b.ts')
})

test('opening another conversation does not let go of what this one has blocked', async () => {
  const other = await setup()
  const saved = await other.chat.save(hash)
  const { chat, say, commit } = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal], reuse: other.root })
  await say('read them all')

  chat.reset()
  await chat.restore(saved, hash)

  expect(await commit()).toEqual(blockedByReview)
})

test.each([
  ['the one opened', false, true],
  ['this one', true, false],
])('a change that did not end well in %s still holds the commit back', async (_, savedDone, currentDone) => {
  const other = await setup({ turns: [changing('a.ts', '2\n', { done: savedDone })] })
  await other.say('change a')
  const saved = await other.chat.save(hash)
  const { chat, say, commit } = await setup({ turns: [changing('b.ts', '2\n', { done: currentDone })], reuse: other.root })
  await say('change b')

  await chat.restore(saved, hash)

  expect(await commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('incomplete') })
})

test('what is told to the chat goes with the next message, after what it had to tell already, and once', async () => {
  const { chat, say, requests } = await setup({ turns: [talking] })
  await chat.large(async () => planned())

  chat.tell('A server ended.')
  await say('one')
  await say('two')

  expect(requests[0]!.prompt).toContain('odd/tasks/budgets.md')
  expect(requests[0]!.prompt).toContain('A server ended.\n\none')
  expect(requests[1]!.prompt).toBe('two')
})

test('what is held back is said only while there is something to commit', async () => {
  const { chat, say, root } = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal] })
  expect(await chat.held()).toBeUndefined()

  await say('read them all')
  expect(await chat.held()).toContain('the review blocks')

  write(root, 'a.ts', '1\n')
  expect(await chat.held()).toBeUndefined()
})

test('a restore that is prepared takes nothing until it is applied', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal] })
  await first.say('read them all')
  const saved = await first.chat.save(hash)
  const next = await setup({ turns: [talking], reuse: first.root })

  const apply = await next.chat.restoring(saved, hash)
  expect(await next.chat.held()).toBeUndefined()
  next.chat.reset()

  expect(apply()).toEqual({ moved: [], elsewhere: false })
  expect(await next.chat.held()).toContain('the review blocks')
})

test('opening an older conversation after a restart keeps what a later one had blocked', async () => {
  const first = await setup({ turns: [changing('a.ts', 'two\n'), changing('a.ts', 'three\n', risk)], reviews: [refusal] })
  await first.say('make it two')
  const older = await kept(first.chat)
  first.chat.reset()
  await first.say('make it three')
  expect(await first.commit()).toEqual(blockedByReview)
  const later = await kept(first.chat)

  const next = await setup({ turns: [talking], reuse: first.root })
  await next.chat.inherit(later.changes, hash)
  await next.chat.restore(older, hash)
  await next.say('have it checked')

  expect(await next.commit()).toEqual(blockedByReview)
})

test('going on with a conversation does not turn an unfinished change into one to commit', async () => {
  const unfinished: Turn = (root) => (write(root, 'a.ts', 'half\n'), answer('Half done.', { done: false }))
  const first = await setup({ turns: [unfinished] })
  await first.say('do it all')
  const next = await reopened(first, {}, (root) => write(root, 'a.ts', 'half\n// by hand\n'))
  await next.say('thanks')

  expect((await next.commit()).status).toBe('unavailable')
})

test('a restored change is not committed with the message of one already committed', async () => {
  const first = await setup({ turns: [changing('a.ts', 'two\n', { commit: 'fix: change a' })] })
  await first.say('change a')
  const saved = SavedChat.parse(await first.chat.save(hash))

  const next = await setup({ turns: [changing('b.ts', 'two\n', { commit: 'fix: change b' })], reuse: first.root })
  await next.say('change b')
  await next.commit()
  await next.chat.restore(saved, hash)

  expect(await next.commit()).toMatchObject({ status: 'committed', message: 'fix: change a' })
})

const solved = { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }, { id: 'R2', verdict: 'met', reason: 'fixed' }], findings: [] }

/** The program opened again as the screen opens: with what the newest saved conversation says of the project. */
async function opened(state: SavedChat, root: string, options: Options = {}) {
  const next = await setup({ turns: [talking], ...options, reuse: root })
  await next.chat.inherit(state.changes, hash)
  return next
}

test('as it opens it takes what /commit goes by and none of the words, and saves it whole', async () => {
  const first = await setup({ turns: [changing('a.ts', 'two\n', { ...risk, commit: 'feat: two' })], reviews: [refusal] })
  first.chat.answered('Which format?', 'CSV')
  await first.say('make it two')

  const next = await opened(await kept(first.chat), first.root)

  expect(await next.chat.waiting()).toEqual({ files: ['a.ts'], held: expect.stringContaining('the review blocks') })
  const saved = await next.chat.save(hash)
  expect(saved.words).toMatchObject({ said: [], lastMessage: '', wanted: [], decided: [] })
  expect(saved.words.note).toBeUndefined()
  expect(saved.changes).toMatchObject({ pending: ['a.ts'], blocked: { files: ['a.ts'] }, last: { status: 'rejected', commit: 'feat: two' } })
  await next.say('where is it?')
  expect(next.requests[0]?.prompt).toBe('where is it?')
})

test('what moved while closed is held back as it opens, with no conversation opened', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n')] })
  await first.say('make it two')
  const saved = await kept(first.chat)
  write(first.root, 'a.ts', '3\n')

  const next = await opened(saved, first.root)

  expect((await next.chat.waiting()).held).toContain(movedReason)
})

test('a block that a later review solved is not brought back by opening an older conversation', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', risk), changing('a.ts', '3\n')], reviews: [refusal, solved] })
  await first.say('read them all')
  const blockedThen = await kept(first.chat)
  first.chat.reset()
  await first.say('check the owner')

  const next = await opened(await kept(first.chat), first.root)
  await next.chat.restore(blockedThen, hash)

  expect((await next.commit()).status).toBe('committed')
})

test('the same is so in the program that solved it', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', risk), changing('a.ts', '3\n')], reviews: [refusal, solved] })
  await first.say('read them all')
  const blockedThen = await kept(first.chat)
  first.chat.reset()
  await first.say('check the owner')

  await first.chat.restore(blockedThen, hash)

  expect((await first.commit()).status).toBe('committed')
})

test('what a conversation holds that the one in use never saw still holds the commit back', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', risk)], reviews: [refusal] })
  await first.say('read them all')
  const lost = await kept(first.chat)

  // Its file was deleted, or it was saved by another terminal: the next one opens without it.
  const next = await setup({ turns: [changing('b.ts', '2\n', { commit: 'fix: b' })], reuse: first.root })
  await next.say('change b')
  await next.chat.restore(lost, hash)

  expect((await next.commit()).status).toBe('unavailable')
})

test('a commit message that does not cover all that is restored is not used', async () => {
  const first = await setup({ turns: [changing('a.ts', 'two\n', { commit: 'fix: change a' })] })
  await first.say('change a')
  const saved = await kept(first.chat)
  const next = await setup({ turns: [changing('b.ts', 'two\n', { commit: 'fix: change b' })], reuse: first.root })
  await next.say('change b')

  await next.chat.restore(saved, hash)

  expect(await next.commit()).toMatchObject({ status: 'committed', message: 'chore: change a.ts and 1 more file' })
})

test('a change that broke before any other, edited by hand while closed, is not committed after a message that changes nothing', async () => {
  const broke: Turn = (root) => {
    write(root, 'a.ts', '2\n')
    throw new TypeError('broken')
  }
  const first = await setup({ turns: [broke] })
  await first.say('do it').catch(() => {})
  const next = await reopened(first, {}, (root) => write(root, 'a.ts', '3\n'))
  await next.say('thanks')

  expect(await next.commit()).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('the last change did not end well') })
})

test('an unfinished change stays so through a second closing, until the agent changes something', async () => {
  const unfinished: Turn = (root) => (write(root, 'a.ts', 'half\n'), answer('Half done.', { done: false }))
  const first = await setup({ turns: [unfinished] })
  await first.say('do it all')
  const second = await reopened(first, {}, (root) => write(root, 'a.ts', 'half\n// by hand\n'))

  const third = await reopened(second, { turns: [talking, changing('a.ts', 'whole\n', { commit: 'fix: finish' })] })
  await third.say('thanks')
  expect((await third.commit()).status).toBe('unavailable')
  await third.say('finish it')

  expect(await third.commit()).toMatchObject({ status: 'committed', message: 'fix: finish' })
})

test('a message that only has moved files checked keeps the message of the commit', async () => {
  const first = await setup({ turns: [changing('a.ts', '2\n', { commit: 'feat: two' })] })
  await first.say('make it two')
  const next = await reopened(first, {}, (root) => write(root, 'a.ts', '3\n'))

  await next.say('go on')

  expect(await next.commit()).toMatchObject({ status: 'committed', message: 'feat: two' })
})

test('a block on another file than the older conversation changed still holds its commit back after a restart', async () => {
  const first = await setup({ turns: [changing('b.ts', 'two\n'), changing('a.ts', 'three\n', risk)], reviews: [refusal] })
  await first.say('change b')
  const older = await kept(first.chat)
  first.chat.reset()
  await first.say('change a')
  expect(await first.commit()).toEqual(blockedByReview)

  const next = await opened(await kept(first.chat), first.root)
  await next.chat.restore(older, hash)

  expect(await next.commit()).toEqual(blockedByReview)
})

const doubt = { requirements: [], findings: [] }
/** A block on a.ts, and a last change, on b.ts, that could be committed by itself. */
const blockedThenOther = () => setup({ turns: [changing('a.ts', 'three\n', risk), changing('b.ts', 'two\n')], reviews: [refusal, doubt] })

test.each(['a.ts', 'b.ts'])('a block is not lifted by a message that only has %s, moved while closed, reviewed again', async (edited) => {
  const first = await blockedThenOther()
  await first.say('change a')
  await first.say('change b')

  const next = await reopened(
    first,
    { turns: [talking, changing('a.ts', 'four\n', { commit: 'fix: the owner' })], reviews: [solved] },
    (root) => write(root, edited, 'by hand\n'),
  )
  await next.say('have it checked')
  expect(await next.commit()).toEqual(blockedByReview)
  await next.say('fix it')

  expect(await next.commit()).toMatchObject({ status: 'committed', message: 'fix: the owner' })
})

test('what moved is still not finished by a review after the agent stopped short of it', async () => {
  const first = await blockedThenOther()
  await first.say('change a')
  await first.say('change b')
  const stops: Turn = (root) => {
    write(root, 'b.ts', 'half\n')
    throw new AgentError('Out of turns', FAKE_TOKENS, 2)
  }
  const next = await reopened(first, { turns: [stops, talking], reviews: [solved] }, (root) => write(root, 'a.ts', 'by hand\n'))
  await next.say('go on')

  await next.say('thanks')

  expect((await next.commit()).status).toBe('unavailable')
})
