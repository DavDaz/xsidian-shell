import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import type { AgentRequest, Conversation } from '../src/core/agent-runner.ts'
import { createChat, type ChatRun } from '../src/core/chat.ts'
import type { Offer } from '../src/core/commit.ts'
import { AgentError } from '../src/core/errors.ts'
import type { Step } from '../src/core/flow.ts'
import type { z } from 'zod'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { git, tempRepo, write } from './temp-repo.ts'

const approval = { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [] }
const blocker = { file: 'a.ts', problem: 'No owner check', failingCase: 'Anyone reads them', severity: 'blocker' }
const refusal = { requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [blocker] }
const answer = (summary: string, extra: object = {}) => ({ done: true, summary, checks: [], risks: [], ...extra })
const risk = { risks: [{ item: 2, reason: 'permissions' }] }

/** What the agent does with one message: change files, then answer. */
type Turn = (root: string, request: AgentRequest<z.ZodType>) => object

async function setup({
  turns = [] as Turn[],
  verify = [] as string[],
  reviews = [approval] as unknown[],
  corrects = false,
  another = async (): Promise<string | undefined> => undefined,
  tasks = (): string => '',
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
      return { data: request.schema.parse(turn(root, request)) as never, tokens: FAKE_TOKENS, turns: 2 }
    },
    context: () => ({ used: 0, window: 1 }),
    compact: async () => undefined,
    reset: () => void resets++,
  }
  const exclude = async () => []
  const reviewer = fakeRunner(...reviews)
  const commands: string[] = []
  const baselines: number[] = []
  const steps: Step['name'][] = []
  const shell = createShell(root, async () => 'once', { onRun: (command) => commands.push(command) })
  const run: ChatRun = {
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

  return { root, chat, run, say, commit, requests, reviews: reviewer.requests, commands, baselines, steps, offers, asked, log, resets: () => resets }
}

const changing =
  (file: string, content: string, extra: object = {}): Turn =>
  (root) => {
    write(root, file, content)
    return answer(`Changed ${file}`, extra)
  }
const talking: Turn = () => answer('It is in a.ts.')

test('a question is answered and nothing is checked or reviewed', async () => {
  const { say, requests, commands, reviews, steps } = await setup({ turns: [talking], verify: ['test -f a.ts'] })

  const outcome = await say('where is it?')

  expect(outcome).toMatchObject({ status: 'unchanged', summary: 'It is in a.ts.', files: [], tokens: FAKE_TOKENS })
  expect(requests[0]?.prompt).toContain('where is it?')
  expect(requests[0]?.instructions).toContain('Use tabs.')
  expect(requests[0]?.instructions).toContain('Use read to examine files')
  expect(requests[0]?.instructions).toContain('language of their request')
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
