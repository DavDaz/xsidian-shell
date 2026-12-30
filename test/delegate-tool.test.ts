// `delegate` in the real loop: the agent of the screen, its delegates, and what `work()` sees of what a worker did.
import type { Message, Model, StreamOptions } from '@strands-agents/sdk'
import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createJobs } from '../src/adapters/jobs.ts'
import { createOpenFiles } from '../src/adapters/open-files.ts'
import type { Skill } from '../src/adapters/skills.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsConversation, createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { createCodingTools } from '../src/adapters/strands/coding-tools/index.ts'
import { createTodoList } from '../src/adapters/strands/coding-tools/todo.ts'
import type { RunEnd } from '../src/core/agent-runner.ts'
import { createBackground } from '../src/core/background.ts'
import { createChat, type ChatRun } from '../src/core/chat.ts'
import { fakeRunner } from './fake-runner.ts'
import { until } from './processes.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'
import { git, tempRepo } from './temp-repo.ts'

const tidy: Skill = { name: 'tidy', description: 'Tidies.', hidden: false, package: 'demo', documents: [], read: async () => 'Keep it small.' }

const answer = (input: object = {}): Call => ({ name: 'strands_structured_output', input: { done: true, summary: 'Done.', checks: [], commit: '', risks: [], ...input } })
const found = (report: string): Call => ({ name: 'strands_structured_output', input: { report } })
const explorers = (...labels: string[]): Call => ({
  name: 'delegate',
  input: { tasks: labels.map((label) => ({ agent: 'explorer', label, task: `Find ${label}` })) },
})
const worker: Call = { name: 'delegate', input: { tasks: [{ agent: 'worker', label: 'change the number', task: 'Make a two' }] } }

/** The task a delegate was given, from its first message. */
const taskOf = (messages: Message[]) => {
  const text = messages[0]!.content.map((block) => (block.type === 'textBlock' ? block.text : '')).join('')
  return /Your task:\n(.*)/.exec(text)?.[1]
}

/** Remembers the tools each turn was offered. */
class Delegate extends ScriptedModel {
  offered: { name: string; inputSchema?: unknown }[][] = []
  override async *stream(messages: Message[], options?: StreamOptions) {
    this.offered.push(options?.toolSpecs ?? [])
    yield* super.stream(messages, options)
  }
}

/** A model that never answers, until it is stopped. */
class Hanging extends ScriptedModel {
  override async *stream(_: Message[], options?: StreamOptions): ReturnType<Model['stream']> {
    await new Promise<void>((done) => options?.cancelSignal?.addEventListener('abort', () => done()))
    throw new Error('aborted')
  }
}

interface Setup {
  /** What the agent of the screen does, one call a turn. */
  calls: Call[]
  /** What a delegate does, given its task and the turn. */
  delegated?: (task: string, turn: number, root: string) => Call
  /** The model of a delegate, instead. */
  model?: () => ScriptedModel
}

function setup({ calls, delegated = () => found('Found it.'), model }: Setup) {
  const root = tempRepo({ 'a.ts': '1\n', 'b.ts': '1\n', 'AGENTS.md': 'Use tabs.\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  const exclude = async () => []
  const workspace = new GitWorkspace(root, exclude)
  const blocked: string[] = []
  const shell = createShell(root, async () => 'once', { onBlocked: (command) => blocked.push(command) })
  const chatting = new ScriptedModel(() => calls.shift() ?? answer())
  const models: Delegate[] = []
  const runs: { phase: string; about?: string; end?: RunEnd }[] = []
  const spent: [string, number][] = []
  const background = createBackground()
  /** What stops each agent of the background. */
  const stops: (() => void)[] = []
  let project: GitProject

  const conversation = createStrandsConversation(
    { model: 'unused' },
    (actions) =>
      createCodingTools(
        {
          files: createOpenFiles(root, exclude),
          workspace,
          shell,
          jobs: createJobs(shell),
          ask: async () => undefined,
          todo: createTodoList(),
          skills: [tidy],
          delegates: {
            get project() {
              return project
            },
            background,
            agent: (phase, writer, skills, stop) => {
              if (stop) stops.push(stop)
              const one = (model?.() as Delegate | undefined) ?? new Delegate((self) => delegated(taskOf(self.sent.at(-1)!)!, self.turns, root))
              models.push(one)
              return createStrandsRunner(
                { model: 'unused' },
                project,
                one,
                writer,
                (request) => {
                  const run: (typeof runs)[number] = { phase, about: request.about }
                  runs.push(run)
                  return { text: () => {}, call: () => {}, result: () => {}, end: (end) => void (run.end = end) }
                },
                skills,
              )
            },
            settings: () => ({ limits: { exploreTurns: 8, workTurns: 8 } }),
            spent: (phase, tokens) => spent.push([phase, tokens.total]),
          },
        },
        actions,
      ),
    chatting,
  )

  const open = async () => (project ??= await GitProject.open(root, exclude))
  const say = async (signal?: AbortSignal) => {
    await open()
    return conversation.run({ instructions: 'You converse.', prompt: 'go', schema: z.object({ done: z.boolean() }), maxTurns: 10, signal })
  }
  /** One message of the screen, with all it is checked with. */
  const message = async (run: Partial<ChatRun> = {}) => {
    await open()
    const chat = createChat({ conversation, project, workspace, history: new GitHistory(root), tasks: () => '' })
    const reply = await chat.say('make a two', {
      shell,
      verify: [],
      maxTurns: 10,
      retry: async () => false,
      verifier: { runner: undefined as never, maxTurns: 1 },
      correct: async () => false,
      newCommand: async () => undefined,
      onBaseline: () => {},
      onStep: () => {},
      offerPlan: async () => 'leave',
      large: async () => undefined as never,
      ...run,
    })
    return { reply, chat }
  }
  return { root, chatting, models, runs, spent, blocked, say, message, background, stops }
}

const names = (model: Delegate) => model.offered[0]!.map((one) => one.name).filter((name) => name !== 'strands_structured_output')

test('explorers run at once, and their reports come back under their labels', async () => {
  const { say, chatting, runs, models, spent } = setup({
    calls: [explorers('the store', 'the routes')],
    delegated: (task) => found(`report of ${task}`),
  })

  await say()

  expect(chatting.results[0]).toBe('## explorer: the store\nreport of Find the store\n\n## explorer: the routes\nreport of Find the routes')
  expect(runs.map(({ phase, about, end }) => [phase, about, end?.error])).toEqual([
    ['explore', 'the store', undefined],
    ['explore', 'the routes', undefined],
  ])
  expect(models).toHaveLength(2)
  expect(spent).toEqual([
    ['explore', 110],
    ['explore', 110],
  ])
})

test('a delegate cannot delegate, nor run anything in the background', async () => {
  const { say, models } = setup({
    calls: [explorers('the store'), worker],
    delegated: (task) => (task.startsWith('Find') ? found('ok') : answer()),
  })

  await say()

  expect(names(models[0]!)).toEqual(['list_files', 'search_code', 'read_file'])
  expect(names(models[1]!)).toEqual(['list_files', 'search_code', 'read_file', 'read_skill', 'create_file', 'edit_files', 'run_command'])
  expect(JSON.stringify(models[1]!.offered[0])).not.toContain('background')
})

test('the description says when to delegate, and that it never gets round a refusal', () => {
  const tool = createCodingTools({ todo: createTodoList() } as never, { edits: 0, commands: [] }).find((one) => one.name === 'delegate')!

  for (const part of ['explorer', 'worker', 'does not see this conversation', 'more than about 3 lookups', 'alone', 'several files or some 100 lines', 'Never delegate to get round a refusal or a blocked command']) {
    expect(tool.description).toContain(part)
  }
  expect(tool.toolSpec.inputSchema).toMatchObject({ properties: { tasks: { minItems: 1, maxItems: 3 } } })
})

test('what a worker did is in the actions of the message, also when it fails half way', async () => {
  const change: Call[] = [
    { name: 'run_command', input: { command: 'false' } },
    { name: 'edit_files', input: { edits: [{ path: 'a.ts', old_text: '1', new_text: '2' }] } },
    { name: 'run_command', input: { command: 'true' } },
  ]
  // Its last turns ask for no answer it can give, so it fails.
  const { say, chatting } = setup({
    calls: [worker],
    delegated: (_, turn) => change[turn - 1] ?? { name: '', input: {}, text: 'no answer' },
  })

  const response = await say()

  expect(response.edits).toBe(1)
  expect(response.commands).toEqual([
    { command: 'false', exitCode: 1, edits: 0 },
    { command: 'true', exitCode: 0, edits: 1 },
  ])
  expect(chatting.results[0]).toContain('FAILED: ')
  expect(chatting.results[0]).toContain('Files it changed: a.ts.')
})

test('when every one failed the tool fails, and their tokens are still told', async () => {
  const { say, chatting, spent } = setup({
    calls: [explorers('the store')],
    delegated: () => ({ name: '', input: {}, text: 'no answer' }),
  })

  await say()

  expect(chatting.results[0]).toStartWith('Error: ## explorer: the store\nFAILED: ')
  expect(spent).toHaveLength(1)
  expect(spent[0]![1]).toBeGreaterThan(0)
  const result = chatting.sent.at(-1)!.flatMap((one) => one.content).find((block) => block.type === 'toolResultBlock')!
  expect(result).toMatchObject({ status: 'error' })
})

test('a command a worker is blocked from does not run, and it is told why', async () => {
  const { say, models, blocked, root } = setup({
    calls: [worker],
    delegated: (_, turn) => (turn === 1 ? { name: 'run_command', input: { command: 'git commit --allow-empty -m x' } } : answer()),
  })

  const response = await say()

  expect(blocked).toEqual(['git commit --allow-empty -m x'])
  expect(models[0]!.results[0]).toContain('Blocked, so it did not run')
  expect(response.commands).toEqual([])
  expect(existsSync(join(root, '.git', 'refs', 'heads', 'main'))).toBe(true)
})

test('stopping stops the explorers at work, and each is told as stopped', async () => {
  const stop = new AbortController()
  const { say, runs } = setup({ calls: [explorers('the store', 'the routes')], model: () => new Hanging(() => answer()) })
  setTimeout(() => stop.abort(), 200)

  await expect(say(stop.signal)).rejects.toThrow('Stopped.')

  expect(runs.map((run) => run.end?.stopped)).toEqual([true, true])
})

test('stopping kills the command of a worker, and what it had done is kept', async () => {
  const stop = new AbortController()
  const { say, root } = setup({
    calls: [worker],
    delegated: (_, turn) =>
      turn === 1
        ? { name: 'edit_files', input: { edits: [{ path: 'a.ts', old_text: '1', new_text: '2' }] } }
        : { name: 'run_command', input: { command: 'sleep 5; touch late' } },
  })
  setTimeout(() => stop.abort(), 800)
  const started = performance.now()

  await expect(say(stop.signal)).rejects.toThrow('Stopped.')

  expect(performance.now() - started).toBeLessThan(4000)
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('2\n')
  expect(existsSync(join(root, 'late'))).toBe(false)
})

test('the reports are cut to the limits of a tool, each keeping its part, and cannot steer a terminal', async () => {
  const long = `\u001b[2J start\n${'x'.repeat(99)}\n`.repeat(2_000)
  const { say, chatting } = setup({ calls: [explorers('the store', 'the routes')], delegated: () => found(long) })

  await say()

  const [result] = chatting.results as [string]
  expect(Buffer.byteLength(result)).toBeLessThan(51_500)
  expect(result).not.toContain('\u001b')
  expect(result).toContain('## explorer: the store\n')
  expect(result).toContain('## explorer: the routes\n')
  expect(result.match(/\[Cut at the limit/g)).toHaveLength(2)
})

/** A worker that writes a test, sees it fail, makes the change and sees it pass. */
const testFirst: Call[] = [
  { name: 'create_file', input: { path: 'test.sh', content: 'grep -q 2 a.ts\n' } },
  { name: 'run_command', input: { command: 'sh test.sh' } },
  { name: 'edit_files', input: { edits: [{ path: 'a.ts', old_text: '1', new_text: '2' }] } },
]

test('what a worker changed is checked with the message, counts as test first and can be committed', async () => {
  const { message } = setup({
    calls: [worker, answer({ red: 'sh test.sh', checks: ['sh test.sh'] })],
    delegated: (_, turn) => testFirst[turn - 1] ?? answer(),
  })

  const { reply, chat } = await message()

  expect(reply).toMatchObject({ status: 'verified', files: ['a.ts', 'test.sh'], testFirst: { command: 'sh test.sh' } })
  expect(reply.checks.map(({ command, status }) => [command, status])).toEqual([['sh test.sh', 'passed']])
  const committed = await chat.commit({ offer: async () => ({ kind: 'here' }), confirm: async () => true })
  expect(committed).toMatchObject({ status: 'committed' })
})

test('what a worker that failed half way changed is checked, and counts as test first', async () => {
  const { message } = setup({
    calls: [worker, answer({ red: 'sh test.sh', checks: ['sh test.sh'] })],
    delegated: (_, turn) => testFirst[turn - 1] ?? { name: '', input: {}, text: 'no answer' },
  })
  const { runner, requests } = fakeRunner({ requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [] })

  const { reply } = await message({ verifier: { runner, maxTurns: 3 } })

  expect(reply).toMatchObject({ status: 'verified', files: ['a.ts', 'test.sh'], testFirst: { command: 'sh test.sh' } })
  // It named no risk, so it is reviewed.
  expect(requests).toHaveLength(1)
})

test('a high-risk item a worker named is reviewed, also when the answer leaves it out or a later attempt follows', async () => {
  const reviewed: string[] = []
  const { message } = setup({
    calls: [worker, answer({ risks: [{ item: 2, reason: 'mine' }] })],
    delegated: (_, turn) =>
      turn === 1
        ? { name: 'edit_files', input: { edits: [{ path: 'a.ts', old_text: '1', new_text: '2' }] } }
        : answer({ risks: [{ item: 1, reason: 'touches auth' }, { item: 2, reason: 'its own' }] }),
  })
  const verifier = {
    runner: { run: async ({ prompt }: { prompt: string }) => (reviewed.push(prompt), Promise.reject(new Error('reviewed'))) },
    maxTurns: 3,
  }

  await message({ verifier: verifier as never }).catch(() => {})

  // One the answer names too is said once, as the answer says it.
  expect(reviewed[0]).toContain('item 2 (mine), item 1 (touches auth)')
  expect(reviewed[0]).not.toContain('its own')

  const silent = setup({
    calls: [worker, answer()],
    delegated: (_, turn) =>
      turn === 1
        ? { name: 'edit_files', input: { edits: [{ path: 'a.ts', old_text: '1', new_text: '2' }] } }
        : answer({ risks: [{ item: 1, reason: 'touches auth' }] }),
  })
  reviewed.length = 0
  await silent.message({ verifier: verifier as never }).catch(() => {})
  expect(reviewed[0]).toContain('item 1 (touches auth)')
})

const apart = (...labels: string[]): Call => ({ name: 'delegate', input: { ...explorers(...labels).input, background: true } })

/** A model that reports once the test lets it. */
class Gated extends Delegate {
  private readonly open = Promise.withResolvers<void>()
  aborted = false
  streaming = false
  release = () => this.open.resolve()
  override async *stream(messages: Message[], options?: StreamOptions) {
    this.streaming = true
    options?.cancelSignal?.addEventListener('abort', () => (this.aborted = true))
    await Promise.race([this.open.promise, new Promise<void>((done) => options?.cancelSignal?.addEventListener('abort', () => done()))])
    if (this.aborted) throw new Error('aborted')
    yield* super.stream(messages, options)
  }
}

function gates() {
  const made: Gated[] = []
  return { made, model: () => (made.push(new Gated(() => found('Found it apart.'))), made.at(-1)!) }
}

test('explorers in the background are answered at once, and their reports wait, charged to no message', async () => {
  const { made, model } = gates()
  const { say, chatting, runs, spent, background } = setup({ calls: [apart('the store', 'the routes')], model })

  await say()

  expect(chatting.results[0]).toStartWith('Started in the background: #1 the store, #2 the routes.\n')
  for (const part of ['by itself', 'once', 'Do not wait', 'end your message']) expect(chatting.results[0]).toContain(part)
  await until(() => runs.length === 2)
  // They start in no fixed order.
  runs.sort((a, b) => b.about!.localeCompare(a.about!))
  expect(runs.map(({ phase, about, end }) => [phase, about, end])).toEqual([
    ['explore', 'the store', undefined],
    ['explore', 'the routes', undefined],
  ])
  expect(background.running().map((one) => one.label)).toEqual(['the store', 'the routes'])

  for (const one of made) one.release()
  await until(() => background.waiting().length === 2)

  expect(background.waiting().map((one) => one.text).sort()).toEqual(['## explorer: the routes\nFound it apart.', '## explorer: the store\nFound it apart.'])
  expect(spent).toEqual([])
  expect(runs.map((run) => run.end?.tokens.total)).toEqual([110, 110])
})

test('one in the background runs as any explorer does', async () => {
  const waited = setup({ calls: [explorers('the store')] })
  await waited.say()
  const left = setup({ calls: [apart('the store')] })
  await left.say()
  await until(() => left.background.waiting().length === 1)

  const seen = ({ models }: typeof left) => [models[0]!.prompts[0], models[0]!.sent[0]![0]!.content, models[0]!.offered[0]!.map((one) => one.name)]
  expect(seen(left)).toEqual(seen(waited))
})

test('stopping the message does not stop an explorer of the background, and its own stop does', async () => {
  const { made, model } = gates()
  const stop = new AbortController()
  const { say, background, stops, runs } = setup({ calls: [apart('the store', 'the routes')], model })

  await say(stop.signal)
  await until(() => made.length === 2 && made.every((one) => one.streaming))
  stop.abort()
  await Bun.sleep(0)

  expect(made.map((one) => one.aborted)).toEqual([false, false])
  stops[0]!()
  await until(() => background.waiting().length === 1)
  expect(made.map((one) => one.aborted)).toEqual([true, false])
  expect(background.waiting()[0]).toMatchObject({ label: 'the store', stopped: true })
  expect(runs.find((run) => run.about === 'the store')!.end?.stopped).toBe(true)
  await background.reset()
})

test('a worker cannot work in the background, and then nothing is run', async () => {
  const { say, chatting, models, background } = setup({
    calls: [{ name: 'delegate', input: { tasks: [{ agent: 'worker', label: 'change the number', task: 'Make a two' }], background: true } }],
  })

  await say()

  expect(chatting.results[0]).toContain('Only explorers work in the background')
  expect([models, background.running()]).toEqual([[], []])
})

test('a fourth explorer in the background, over several calls, is an error and starts nothing', async () => {
  const { model } = gates()
  const { say, chatting, models, background } = setup({ calls: [apart('one', 'two'), apart('three', 'four')], model })

  await say()

  expect(chatting.results[1]).toContain('Nothing was started')
  expect(chatting.results[1]).toContain('at most 3')
  expect(models).toHaveLength(2)
  expect(background.running().map((one) => one.label)).toEqual(['one', 'two'])
  await background.reset()
})

test('the description says when to leave explorers in the background', () => {
  const tool = createCodingTools({ todo: createTodoList() } as never, { edits: 0, commands: [] }).find((one) => one.name === 'delegate')!

  for (const part of ['background', 'something useful to do or tell meanwhile', 'otherwise wait', 'old']) expect(tool.description).toContain(part)
  expect(tool.toolSpec.inputSchema).toMatchObject({ properties: { background: { type: 'boolean' } } })
  expect((tool.toolSpec.inputSchema as { required: string[] }).required).toEqual(['tasks'])
})
