// /judge: two agents that only read judge a change, neither knowing of the other, an agent corrects what blocks and
// both look again, at most twice. The verdict is the code's. It commits nothing.
import type { z } from 'zod'
import { addTokens, type AgentRunner, type Tokens } from '../agent-runner.ts'
import type { Workspace } from '../project.ts'
import { JUDGE_PHASES, LensReport, REPLY_LANGUAGE, SecondLook, type JudgePhase } from '../schemas.ts'
import { since } from '../since.ts'
import { STOPPED, stoppableRunner, stoppableShell } from '../stoppable.ts'
import { baseline, type Check } from './checks.ts'
import { answersAbout, DATA, listProblems, read, reading } from './lenses.ts'
import { blocks, checkLines, differences, located, READ_BUDGET, snapshot, type CheckedFinding, type ReviewRun } from './verify.ts'
import { again, problems, work, type Outcome, type WorkDependencies } from './work.ts'

/** As a whole feature: a diff that does not fit is not judged. */
const MAX_DIFF = 150_000
const MAX_ROUNDS = 2
const [JUDGE_A, JUDGE_B, FIXER] = JUDGE_PHASES
type Judge = typeof JUDGE_A | typeof JUDGE_B
const JUDGES = [
  { name: JUDGE_A, letter: 'A' },
  { name: JUDGE_B, letter: 'B' },
] as const

const judgeInstructions = (maxTurns: number) =>
  `You judge a change made to a project. You change nothing.
${reading(maxTurns)}

Make one exhaustive sweep of the whole change, looking for real problems in all of these:
- security: secrets, permissions, guards, outside input.
- data: stored data lost, corrupted or converted without validation.
- failure: errors, retries, timeouts, partial writes, concurrency.
- correctness: wrong logic, boundaries, behavior that other code relies on.
- contracts: interfaces, commands, messages and documents that others depend on.

findings: problems this change caused, each with the file, the line and a case that fails. Not what was there before, and not style. blocker: the change must not be accepted like this. advisory: everything else. None when there is none.

${DATA}`

const secondInstructions = (maxTurns: number) =>
  `The problems listed below keep a change from being accepted, and a correction was made for them. Say of each one whether it still happens, by reading the code. You change nothing.
${reading(maxTurns)}

outcomes: one for each problem, with its id. verified: the code shows that it no longer happens. corroborated: it still happens, or you could not tell. regression: what the correction changed for it broke something, said in the reason. Report no other problem.

${DATA}`

function fixBrief(context: string, standing: JudgedFinding[], made: number): string {
  return [
    context,
    `A change to this project was judged and cannot be accepted like this.${again(made)} Fix only these problems, each with the smallest change that fixes it. Advisory findings are not given to you: they are not your business.\n${problems({ status: 'rejected', requirements: [], findings: standing })}`,
    REPLY_LANGUAGE,
  ]
    .filter(Boolean)
    .join('\n\n')
}

export type JudgeRun = Omit<ReviewRun, 'name'> & { name: JudgePhase }

export interface JudgedFinding extends CheckedFinding {
  id: string
  judge: Judge
  /** A blocker that both judges saw solved. */
  solved?: true
}

export type JudgmentDependencies = Pick<
  WorkDependencies,
  'project' | 'workspace' | 'shell' | 'verify' | 'format' | 'maxTurns' | 'retry' | 'verifier' | 'signal'
> & {
  judges: [AgentRunner, AgentRunner]
  fixer: AgentRunner
  judgeTurns: number
  /** Whether to correct what blocks. Asked once. */
  correct(blockers: JudgedFinding[]): Promise<boolean>
  onRun(run: JudgeRun): void
}

export interface Judgment {
  status: 'approved' | 'escalated' | 'not_judged'
  /** Why it is not approved. */
  reason?: string
  /** `after`: what the last look said of a blocker that stands. */
  findings: JudgedFinding[]
  /** What the commands last did. */
  checks: Check[]
  /** Approved with no check at all. */
  unchecked?: true
  /** The corrections made. */
  rounds: number
  /** What the corrections changed, not committed. */
  files: string[]
  /** What each correction did, in order. */
  corrections: Outcome[]
  /** Files that changed while the judges read. */
  moved: string[]
  tokens: Tokens
}

function tooLarge(diff: string): string {
  const [length, limit] = [diff.length, MAX_DIFF].map((one) => one.toLocaleString('en-US'))
  return `The diff is ${length} characters, over the limit of ${limit}: judge a smaller change.`
}

const movedReason = (moved: string[]) => moved.length > 0 && `Files changed while the judges read: ${moved.join(', ')}`

function unpassed(check: Check): string {
  const { command } = check
  if (check.status === 'failed') return `${command} failed${check.before ? ', as it did before the correction' : ''}`
  return check.reason ? `${command} was blocked: ${check.reason}` : `${command} was refused`
}

interface Change {
  files: string[]
  diff: string
}

/** What changed since `from`. `only`: the files looked at, when not all. The workspace is left at the current commit. */
async function changeSince(workspace: Workspace, from: string | undefined, only?: string[]): Promise<Change> {
  await workspace.checkpoint(from)
  const all = await workspace.changes()
  const files = only ? all.filter((file) => only.includes(file)) : all
  const diff = await workspace.diff(all.filter((file) => !files.includes(file)))
  await workspace.checkpoint()
  return { files, diff }
}

async function judged(dependencies: JudgmentDependencies, context: string, asked: Change, from: string | undefined): Promise<Judgment> {
  const { project, workspace, verify, judges, judgeTurns, signal, onRun } = dependencies
  const shell = signal ? stoppableShell(dependencies.shell, signal) : dependencies.shell
  const runners = signal ? judges.map((runner) => stoppableRunner(runner, signal)) : judges
  const stopped = () => signal?.aborted === true

  const spent: Tokens[] = []
  const checks: Check[] = []
  const corrections: Outcome[] = []
  const moved: string[] = []
  let findings: JudgedFinding[] = []
  let latest: Check[] = checks
  let files: string[] = []
  let rounds = 0

  /** Without a reason it is approved. Once stopped, nothing is. */
  const end = (why?: string): Judgment => {
    const reason = stopped() ? STOPPED : why
    return {
      status: reason === undefined ? 'approved' : 'escalated',
      ...(reason === undefined ? {} : { reason }),
      findings,
      checks: latest,
      ...(reason === undefined && latest.length === 0 ? { unchecked: true as const } : {}),
      rounds,
      files,
      corrections,
      moved,
      tokens: addTokens(...spent),
    }
  }

  /** Both judges at once, on the same, and what stopped their answers from being enough. */
  async function look<T extends z.ZodType>(instructions: string, schema: T, prompt: string) {
    const before = await snapshot(workspace)
    const settled = await Promise.allSettled(
      JUDGES.map(async ({ name }, index) => {
        const answer = await read(runners[index]!, name, instructions, schema, { prompt, maxTurns: judgeTurns, readBudget: READ_BUDGET })
        spent.push(answer.run.tokens)
        onRun(answer.run)
        return answer
      }),
    )
    // Only once both ended: the other one would outlive the request.
    const answers = settled.map((one) => {
      if (one.status === 'rejected') throw one.reason
      return one.value
    })
    const changed = differences(before, await snapshot(workspace))
    moved.push(...changed)

    const failed = answers.flatMap(({ run, error }) => (error === undefined ? [] : [`${run.name} failed: ${error}`]))
    const trouble = [...failed, movedReason(changed)].filter(Boolean).join('. ')
    return { answers, changed, trouble }
  }

  if (stopped()) return end()
  // One at a time, so none starts once stopped.
  for (const command of verify) {
    if (stopped()) break
    checks.push(...(await baseline(shell, [command])))
  }
  if (stopped()) return end()

  // A check may rewrite what is judged. What it makes, such as a report, is not part of it.
  const change = await changeSince(workspace, from, asked.files)
  if (!change.diff) return end('The checks left no change to judge.')
  if (change.diff.length > MAX_DIFF) return end(tooLarge(change.diff))
  const brief = [context, `Checks of the project:\n${checkLines(checks)}`, `Files changed:\n${change.files.join('\n')}`, `Diff:\n${change.diff}`]
    .filter(Boolean)
    .join('\n\n')
  const first = await look(judgeInstructions(judgeTurns), LensReport, brief)
  for (const [index, { data }] of first.answers.entries()) {
    const { name, letter } = JUDGES[index]!
    const reported = (data?.findings ?? []).map((finding, number) => ({ ...finding, id: `${letter}${number + 1}`, judge: name }))
    findings.push(...(await located(project, change.files, reported)))
  }
  if (first.trouble) return end(first.trouble)

  let standing = findings.filter(blocks)
  if (standing.length > 0) {
    const seen = await snapshot(workspace)
    if (stopped() || !(await dependencies.correct(standing))) return end('The correction was refused.')
    // The question may wait for long, and no judge saw what changed meanwhile.
    const changed = differences(seen, await snapshot(workspace))
    moved.push(...changed)
    if (changed.length > 0) return end(`Files changed while the correction was asked about: ${changed.join(', ')}`)
  }

  /** The workspace as the corrections see it: only what they changed. */
  let corrected: typeof workspace | undefined

  while (standing.length > 0 && rounds < MAX_ROUNDS) {
    if (stopped()) return end()
    const tree = await snapshot(workspace)
    corrected ??= since(workspace, tree)

    const { tokens, ...outcome } = await work(
      {
        ...dependencies,
        shell,
        worker: dependencies.fixer,
        workspace: since(workspace, tree),
        onAttempt: (tokens, turns, tools, ms) => onRun({ name: FIXER, tokens, turns, tools, ms }),
        // Nothing is reviewed here: the judges look again.
        correct: async () => false,
        onReview: () => {},
      },
      fixBrief(context, standing, rounds),
      { expected: standing.map((finding) => finding.file), before: latest, about: 'correction' },
    )
    rounds++
    spent.push(tokens)
    corrections.push(outcome)
    files = await corrected.changes()
    // With nothing changed, what the checks said before still holds.
    if (outcome.files.length > 0) latest = outcome.checks
    if (outcome.status !== 'verified' && outcome.status !== 'unverified') {
      return end(`The correction ended as ${outcome.status}: ${outcome.error ?? outcome.summary}`)
    }
    if (stopped()) return end()

    const prompt = `Problems:\n${listProblems(standing)}\n\nThe files the correction changed, as they differ from the last commit:\n${await corrected.diff()}`
    const second = await look(secondInstructions(judgeTurns), SecondLook, prompt)
    for (const finding of standing) {
      const against = second.answers.flatMap(({ data, run }) => {
        const answers = answersAbout(data?.outcomes, finding.id)
        if (answers.length === 0) return [`${run.name} did not answer for it`]
        return answers.filter((one) => one.outcome !== 'verified').map((one) => `${run.name}: ${one.outcome}, ${one.reason}`)
      })
      // What moved under the judges is not what they answered about.
      if (against.length === 0 && second.changed.length === 0) {
        finding.solved = true
        delete finding.after
      } else finding.after = against.join('; ') || movedReason(second.changed) || undefined
    }
    standing = standing.filter((finding) => !finding.solved)
    if (second.trouble) return end(second.trouble)
  }

  if (standing.length > 0) return end(`Still blocking after ${rounds} rounds: ${standing.map((finding) => finding.id).join(', ')}.`)
  const bad = latest.filter((check) => check.status !== 'passed')
  return end(bad.length > 0 ? bad.map(unpassed).join('; ') : undefined)
}

const notJudged = (reason: string): Judgment => ({
  status: 'not_judged',
  reason,
  findings: [],
  checks: [],
  rounds: 0,
  files: [],
  corrections: [],
  moved: [],
  tokens: addTokens(),
})

/** Judges everything changed since `from`, or what is not committed. The workspace is left comparing with the current commit. */
export async function judge(dependencies: JudgmentDependencies, { context, from }: { context: string; from?: string }): Promise<Judgment> {
  const { workspace } = dependencies
  try {
    const change = await changeSince(workspace, from)
    if (!change.diff) return notJudged('There is no change to judge.')
    if (change.diff.length > MAX_DIFF) return notJudged(tooLarge(change.diff))
    return await judged(dependencies, context, change, from)
  } finally {
    await workspace.checkpoint()
  }
}
