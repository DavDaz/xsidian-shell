// The flow: triage, let the code pick the route, take that step, until the route is final. A change is then made.
import { addTokens, type AgentRunner, type Tokens } from './agent-runner.ts'
import { projectContext } from './context.ts'
import type { LargeInput, LargeResult } from './large.ts'
import { baseline, settle, type Check, type NewCommand } from './phases/checks.ts'
import { exploreAll, type Exploration } from './phases/explore.ts'
import { triage, type Answer } from './phases/triage.ts'
import { smallBrief, smallReview, work, type Outcome, type WorkDependencies } from './phases/work.ts'
import type { Project } from './project.ts'
import { route, type Route } from './route.ts'
import type { JudgePhase, Question, ReviewPhase, Triage } from './schemas.ts'

export interface Findings {
  request: string
  /** What asked for the exploration. */
  triage: Triage
  explorations: Exploration[]
}

export interface Step {
  name: 'triage' | 'explore' | 'plan' | 'work' | 'verify' | 'chat' | ReviewPhase | JudgePhase
  tokens: Tokens
  /** One entry per agent. */
  turns: number[]
  /** Calls made to each tool, on work steps. */
  tools?: Record<string, number>
  /** How long the step took. For explorers, the slowest one. */
  ms?: number
}

export interface FlowDependencies {
  project: Project
  triager: AgentRunner
  explorer: AgentRunner
  limits: { triageTurns: number; exploreTurns: number; workTurns: number }
  /** What the small route writes with. */
  writer: Pick<WorkDependencies, 'worker' | 'workspace' | 'shell' | 'verify' | 'format' | 'retry' | 'verifier' | 'correct'> & {
    /** Whether the person can be asked to approve commands. */
    interactive: boolean
    /** Asked for each configured command that fails before anything is changed. What it gives lasts this run. */
    newCommand: NewCommand
    /** Shows what the configured commands did before anything was changed. */
    onBaseline(checks: Check[]): void
  }
  /** Undefined when the person cancels, or cannot be asked. */
  ask(question: Question): Promise<string | undefined>
  /** Returns where the findings were saved. */
  saveFindings(findings: Findings): Promise<string>
  /** Called as each step ends, so its cost is known even if a later one fails. */
  onStep(step: Step): void
  /** The large route, which reports its own steps. */
  large(input: LargeInput): Promise<LargeResult>
}

export interface FlowResult {
  route: Route
  triage: Triage
  explorations: Exploration[]
  answers: Answer[]
  /** The question nobody answered. The flow stopped there. */
  unanswered?: Question
  /** What the worker did, on the small route. */
  work?: Outcome
  /** Why nothing was changed. */
  blocked?: string
  /** What the large route did. */
  large?: LargeResult
  findingsPath?: string
  tokens: Tokens
}

const ANY_CLARIFICATION: Question = { question: 'What do you want xsidian-shell to do?', options: [] }

export async function runFlow(dependencies: FlowDependencies, request: string): Promise<FlowResult> {
  const { project, triager, explorer, limits, writer, ask, saveFindings, onStep, large } = dependencies
  const listing = await project.list()
  const context = await projectContext(project)

  const done = { clarified: false, explored: false, decided: false }
  const answers: Answer[] = []
  const spent: Tokens[] = []
  let explorations: Exploration[] = []
  let findingsPath: string | undefined

  function record(step: Step): void {
    spent.push(step.tokens)
    onStep(step)
  }

  async function triageAgain(): Promise<Triage> {
    const input = { listing, context, answers, explorations, maxTurns: limits.triageTurns }
    const { data, tokens, turns, ms } = await triage(triager, request, input)
    record({ name: 'triage', tokens, turns: [turns], ms })
    return data
  }

  /** False when there is no answer. */
  async function answered(question: Question): Promise<boolean> {
    const answer = await ask(question)
    if (answer === undefined) return false
    answers.push({ question: question.question, answer })
    return true
  }

  /** With other work in the tree, the diff would not show only what xsidian-shell did. */
  async function dirtyTree(): Promise<string | undefined> {
    if ((await writer.workspace.changes()).length > 0) {
      return 'There are uncommitted changes. Commit or stash them and run xsidian-shell again.'
    }
  }

  async function doSmall(observed: Triage, before?: Check[]): Promise<Outcome> {
    const { worker, workspace, shell, format, retry, verifier, correct } = writer
    // What ran before the change, which may not be what was configured.
    const verify = before?.map((check) => check.command) ?? writer.verify
    const input = { request, context, answers, explorations, triage: observed }
    const { tokens, ...outcome } = await work(
      {
        project,
        worker,
        workspace,
        shell,
        verify,
        format,
        maxTurns: limits.workTurns,
        retry,
        // Counted from the outcome, which also has what a failed attempt spent.
        onAttempt: (tokens, turns, tools, ms) => onStep({ name: 'work', tokens, turns: [turns], tools, ms }),
        verifier,
        correct,
        onReview: (tokens, turns, tools, ms, name) => onStep({ name, tokens, turns: [turns], tools, ms }),
      },
      smallBrief(input),
      { review: smallReview(input), before },
    )
    spent.push(tokens)
    return outcome
  }

  let observed = await triageAgain()

  for (;;) {
    const next = route(observed, done)
    const result = (unanswered?: Question): FlowResult => ({
      route: next,
      triage: observed,
      explorations,
      answers,
      unanswered,
      findingsPath,
      tokens: addTokens(...spent),
    })

    // Said before asking or exploring, so nothing is spent on a change that cannot be made.
    const dirty = observed.intent === 'change' ? await dirtyTree() : undefined
    if (dirty) return { ...result(), blocked: dirty }

    if (next.name === 'clarify') {
      const question = observed.openQuestions[0] ?? ANY_CLARIFICATION
      if (!(await answered(question))) return result(question)
      done.clarified = true
      observed = await triageAgain()
    } else if (next.name === 'explore') {
      const focuses = observed.focuses.length > 0 ? observed.focuses : [request]
      const explored = await exploreAll(explorer, project, request, focuses, limits.exploreTurns, context)
      explorations = explored.explorations
      record({ name: 'explore', tokens: explored.tokens, turns: explored.turns, ms: explored.ms })
      findingsPath = await saveFindings({ request, triage: observed, explorations })
      done.explored = true
      observed = await triageAgain()
    } else if (next.name === 'ask') {
      for (const question of observed.openQuestions) {
        if (!(await answered(question))) return result(question)
      }
      done.decided = true
      // The size was judged with the decisions open, so it is judged again.
      observed = await triageAgain()
    } else if (next.name === 'small') {
      // Without a terminal, commands could not be approved.
      if (!writer.interactive) {
        return { ...result(), blocked: 'There is no terminal to approve commands, so xsidian-shell changes nothing.' }
      }
      const { shell, verify, workspace, newCommand, onBaseline } = writer
      let before: Check[] | undefined
      if (verify.length > 0) {
        const checks: Check[] = []
        for (const check of await baseline(shell, verify)) checks.push(await settle(shell, check, newCommand))
        before = checks
        onBaseline(before)
        // They would be taken for part of the change.
        const left = await workspace.changes()
        if (left.length > 0) return { ...result(), blocked: `The checks changed these files: ${left.join(', ')}. Remove or ignore them and run xsidian-shell again.` }
      }
      const outcome = await doSmall(observed, before)
      return { ...result(), work: outcome }
    } else if (next.name === 'large') {
      const done = await large({ request, context, answers, explorations, triage: observed })
      spent.push(done.tokens)
      return { ...result(), large: done }
    } else {
      return result()
    }
  }
}
