// Random stories played twice, on a screen that is never closed and on one that is closed and opened again at random
// points. The second may refuse more, and never accepts a commit the first refuses.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { openConversations } from '../src/adapters/conversations.ts'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createSavedSession, SavedSession } from '../src/adapters/saved-session.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createTodoList } from '../src/adapters/strands/coding-tools/todo.ts'
import type { AgentRequest, AgentRunner, Conversation } from '../src/core/agent-runner.ts'
import { createBackground } from '../src/core/background.ts'
import { createChat, type ChatRun } from '../src/core/chat.ts'
import { AgentError } from '../src/core/errors.ts'
import type { Judgment } from '../src/core/phases/judgment.ts'
import type { Outcome } from '../src/core/phases/work.ts'
import { FAKE_TOKENS } from './fake-runner.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'

const SEQUENCES = Number(process.env.SEQUENCES ?? 4)
const STEPS = Number(process.env.STEPS ?? 16)
const FIRST = Number(process.env.SEED ?? 1)

const FILES = ['a.ts', 'b.ts', 'c.ts']

const printedBy = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })

function random(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return {
    below: (most: number) => Math.floor(next() * most),
    of: <T>(all: readonly T[]) => all[Math.floor(next() * all.length)]!,
    chance: (odds: number) => next() < odds,
  }
}

type Verdict = 'approved' | 'rejected' | 'inconclusive'
interface Message {
  kind: 'talk' | 'change' | 'throw' | 'stop'
  file: string
  content: string
  done: boolean
  risk: boolean
  verdict: Verdict
}

type Step =
  | { op: 'say'; message: Message }
  | { op: 'edit'; file: string; content: string }
  | { op: 'revert'; file: string }
  | { op: 'handCommit'; file: string }
  | { op: 'commit' }
  | { op: 'new' }
  | { op: 'continue'; pick: number }
  | { op: 'judge'; file: string; content: string; status: Outcome['status']; breaks: boolean }
  | { op: 'reopen'; how: 'continue' | 'fresh' | 'other'; pick: number }

function story(seed: number, length: number): Step[] {
  const roll = random(seed)
  let written = 0
  // `BAD` is what the configured check fails on.
  const content = () => `${++written}${roll.chance(0.15) ? ' BAD' : ''}\n`
  const message = (): Message => ({
    kind: roll.of(['talk', 'talk', 'change', 'change', 'change', 'throw', 'stop']),
    file: roll.of(FILES),
    content: content(),
    done: !roll.chance(0.2),
    risk: roll.chance(0.4),
    verdict: roll.of(['approved', 'approved', 'rejected', 'inconclusive']),
  })
  const step = (): Step => {
    const op = roll.of(['say', 'say', 'say', 'say', 'say', 'edit', 'revert', 'handCommit', 'commit', 'commit', 'commit', 'new', 'continue', 'judge', 'reopen', 'reopen', 'reopen'] as const)
    if (op === 'say') return { op, message: message() }
    if (op === 'edit') return { op, file: roll.of(FILES), content: content() }
    if (op === 'revert' || op === 'handCommit') return { op, file: roll.of(FILES) }
    if (op === 'continue') return { op, pick: roll.below(100) }
    if (op === 'judge') return { op, file: roll.of(FILES), content: content(), status: roll.of(['verified', 'unverified', 'failed']), breaks: roll.chance(0.3) }
    if (op === 'reopen') return { op, how: roll.of(['continue', 'fresh', 'other']), pick: roll.below(100) }
    return { op }
  }
  return Array.from({ length }, step)
}

const ANSWER = { done: true, summary: 'ok', checks: [], commit: '', risks: [] as object[] }

/** One of the two sides: a project, a home and the screen open on them. */
async function side() {
  const root = tempRepo({ 'a.ts': '0\n', 'b.ts': '0\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  const home = tempDirectory()
  const exclude = async () => []
  let time = Date.parse('2026-12-01T00:00:00Z')
  let message: Message
  let said = 0

  const conversation: Conversation & { save(): undefined; restore(): void } = {
    async run(request: AgentRequest<z.ZodType>) {
      const { kind, file, content, done, risk } = message
      const risks = risk ? [{ item: 2, reason: 'permissions' }] : []
      if (kind !== 'talk') write(root, file, content)
      if (kind === 'throw') throw new TypeError('broken')
      if (kind === 'stop') throw Object.assign(new AgentError('Out of turns', FAKE_TOKENS, 2), { risks })
      const data = { ...ANSWER, done: kind === 'talk' || done, commit: kind === 'change' ? `fix: ${content.trim()}` : '', risks: kind === 'change' ? risks : [] }
      return { data: request.schema.parse(data) as never, tokens: FAKE_TOKENS, turns: 1 }
    },
    context: () => ({ used: 0, window: 1, summaryAt: 1 }),
    compact: async () => undefined,
    reset: () => {},
    save: () => undefined,
    restore: () => {},
  }
  const reviewer: AgentRunner = {
    async run(request) {
      const { verdict } = message
      const met = verdict === 'inconclusive' ? [] : ['R1', 'R2'].map((id) => ({ id, verdict: 'met', reason: 'seen' }))
      const findings = verdict === 'rejected' ? [{ file: message.file, problem: 'No owner check', failingCase: 'Anyone', severity: 'blocker' }] : []
      return { data: request.schema.parse({ requirements: met, findings }) as never, tokens: FAKE_TOKENS, turns: 1 }
    },
  }
  const run: ChatRun = {
    shell: createShell(root, async () => 'once'),
    verify: ['! grep -sq BAD a.ts b.ts c.ts'],
    maxTurns: 10,
    retry: async () => false,
    newCommand: async () => undefined,
    onBaseline: () => {},
    onStep: () => {},
    verifier: { runner: reviewer, maxTurns: 12 },
    correct: async () => false,
    offerPlan: async () => 'leave',
    large: async () => {
      throw new Error('no plan here')
    },
  }

  const project = await GitProject.open(root, exclude)
  const printed: string[] = []
  const answers: ((options: { value: string }[]) => unknown)[] = []

  async function screen() {
    const chat = createChat({ conversation, project, workspace: new GitWorkspace(root, exclude), history: new GitHistory(root), tasks: () => '' })
    const ask = async (question: { options?: { value: string }[] }) => answers.shift()?.(question.options ?? [])
    const todo = createTodoList()
    const session = createSavedSession({
      home,
      store: openConversations({ home, root, body: SavedSession, now: () => new Date((time += 1000)) }),
      chat,
      conversation,
      todo: () => todo,
      jobs: { running: () => [] },
      background: createBackground(),
      model: () => 'demo/one',
      saving: true,
      ending: { end: () => {}, holding: (work) => work() },
      front: { print: (text) => void printed.push(text), forgetAgents: () => {}, prompts: { select: ask, confirm: ask, pick: ask, isCancel: (value: unknown) => value === undefined } as never },
    })
    return { chat, session }
  }

  let open = await screen()

  async function continueOne(pick: number) {
    answers.splice(0, answers.length, (options) => options[pick % options.length]!.value, () => 'open')
    await open.session.continueMenu()
  }

  return {
    printed,
    async reopen(how: 'continue' | 'fresh' | 'other', pick: number) {
      open = await screen()
      await open.session.open(how === 'continue')
      if (how === 'other') await continueOne(pick)
    },
    async play(step: Step) {
      const { chat, session } = open
      if (step.op === 'say') {
        message = step.message
        await session.during(() => chat.say(`message ${++said}`, run)).catch((error: unknown) => {
          if (!(error instanceof TypeError)) throw error
        })
      } else if (step.op === 'edit') write(root, step.file, step.content)
      else if (step.op === 'revert') {
        if (step.file === 'c.ts') rmSync(join(root, step.file), { force: true })
        else write(root, step.file, printedBy(root, 'show', `HEAD:${step.file}`))
      } else if (step.op === 'handCommit') {
        if (printedBy(root, 'status', '--porcelain', '--', step.file) === '') return
        git(root, 'add', '--', step.file)
        git(root, 'commit', '--quiet', '-m', 'by hand', '--', step.file)
      } else if (step.op === 'new') {
        chat.reset()
        session.startNew()
      } else if (step.op === 'continue') await continueOne(step.pick)
      else if (step.op === 'judge') {
        message = { kind: 'talk', file: step.file, content: step.content, done: true, risk: false, verdict: 'approved' }
        const correction: Outcome = { status: step.status, summary: 'fixed', checks: [], files: [step.file], diff: '', commit: 'fix: judged' }
        const judgment: Judgment = { status: 'approved', checks: [], moved: [], findings: [], rounds: 1, files: [step.file], corrections: [correction], tokens: FAKE_TOKENS }
        await session.during(() =>
          chat.judge('HEAD', async () => {
            write(root, step.file, step.content)
            if (step.breaks) throw new TypeError('broken')
            return judgment
          }),
        ).catch((error: unknown) => {
          if (!(error instanceof TypeError)) throw error
        })
      }
    },
    /** What `/commit` would take, and why it would refuse it. */
    async standing(): Promise<{ accepts: boolean; files: string[] }> {
      const { files, held } = await open.chat.waiting()
      return { files, accepts: files.length > 0 && held === undefined }
    },
    async commit() {
      await open.session.during(() => open.chat.commit({ offer: async () => ({ kind: 'here' }), confirm: async () => true }))
    },
    state: () => [printedBy(root, 'status', '--porcelain'), ...FILES.map((file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : ''))].join('|'),
  }
}

async function play(seed: number, counted: Record<string, number>): Promise<void> {
  const [kept, closed] = [await side(), await side()]
  const count = (what: string) => (counted[what] = (counted[what] ?? 0) + 1)
  const told: Step[] = []

  for (const step of story(seed, STEPS)) {
    told.push(step)
    count(step.op)
    if (step.op === 'reopen') await closed.reopen(step.how, step.pick)
    else if (step.op !== 'commit') {
      await kept.play(step)
      await closed.play(step)
    }

    const [one, other] = [await kept.standing(), await closed.standing()]
    const extra = other.files.filter((file) => !one.files.includes(file))
    expect({ seed, told, accepted: other.accepts && (!one.accepts || extra.length > 0) }).toEqual({ seed, told, accepted: false })
    if (one.accepts && !other.accepts) count('stricter')
    if (other.accepts) count('accepted by both')

    // Committed only when both would, and take the same, or the two projects would part.
    if (step.op === 'commit' && one.accepts && other.accepts && one.files.join() === other.files.join()) {
      await kept.commit()
      await closed.commit()
      count('committed')
    }
    // The same story has to leave the same files, or what follows compares nothing.
    expect(closed.state()).toBe(kept.state())
  }
}

test(
  'a screen closed and opened again at random never accepts a commit that one never closed refuses',
  async () => {
    const counted: Record<string, number> = {}
    for (let seed = FIRST; seed < FIRST + SEQUENCES; seed++) await play(seed, counted)
    if (process.env.SEQUENCES) console.log(JSON.stringify({ first: FIRST, sequences: SEQUENCES, steps: STEPS, ...counted }))
  },
  30_000 + SEQUENCES * STEPS * 1_000,
)
