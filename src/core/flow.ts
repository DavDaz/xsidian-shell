// The flow: triage, let the code pick the route, take that step, until the route is final.
import { addTokens, type AgentRunner, type Tokens } from './agent-runner.ts'
import { projectContext } from './context.ts'
import { exploreAll, type Exploration } from './phases/explore.ts'
import { triage, type Answer } from './phases/triage.ts'
import type { Project } from './project.ts'
import { route, type Route } from './route.ts'
import type { Question, Triage } from './schemas.ts'

export interface Findings {
  request: string
  /** What asked for the exploration. */
  triage: Triage
  explorations: Exploration[]
}

export interface Step {
  name: 'triage' | 'explore'
  tokens: Tokens
  /** One entry per agent. */
  turns: number[]
}

export interface FlowDependencies {
  project: Project
  triager: AgentRunner
  explorer: AgentRunner
  limits: { triageTurns: number; exploreTurns: number }
  /** Undefined when the person cancels, or cannot be asked. */
  ask(question: Question): Promise<string | undefined>
  /** Returns where the findings were saved. */
  saveFindings(findings: Findings): Promise<string>
  /** Called as each step ends, so its cost is known even if a later one fails. */
  onStep(step: Step): void
}

export interface FlowResult {
  route: Route
  triage: Triage
  explorations: Exploration[]
  answers: Answer[]
  /** The question nobody answered. The flow stopped there. */
  unanswered?: Question
  findingsPath?: string
  tokens: Tokens
}

const ANY_CLARIFICATION: Question = { question: 'What do you want xsidian to do?', options: [] }

export async function runFlow(dependencies: FlowDependencies, request: string): Promise<FlowResult> {
  const { project, triager, explorer, limits, ask, saveFindings, onStep } = dependencies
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
    const { data, tokens, turns } = await triage(triager, request, input)
    record({ name: 'triage', tokens, turns: [turns] })
    return data
  }

  /** False when there is no answer. */
  async function answered(question: Question): Promise<boolean> {
    const answer = await ask(question)
    if (answer === undefined) return false
    answers.push({ question: question.question, answer })
    return true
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

    if (next.name === 'clarify') {
      const question = observed.openQuestions[0] ?? ANY_CLARIFICATION
      if (!(await answered(question))) return result(question)
      done.clarified = true
      observed = await triageAgain()
    } else if (next.name === 'explore') {
      const focuses = observed.focuses.length > 0 ? observed.focuses : [request]
      const explored = await exploreAll(explorer, project, request, focuses, limits.exploreTurns, context)
      explorations = explored.explorations
      record({ name: 'explore', tokens: explored.tokens, turns: explored.turns })
      findingsPath = await saveFindings({ request, triage: observed, explorations })
      done.explored = true
      observed = await triageAgain()
    } else if (next.name === 'ask') {
      for (const question of observed.openQuestions) {
        if (!(await answered(question))) return result(question)
      }
      done.decided = true
    } else {
      return result()
    }
  }
}
