// The order of the phases. Each one gets only what it needs from the ones before.
import type { AgentRunner, Tokens } from './agent-runner.ts'
import { classify } from './phases/classify.ts'
import type { Project } from './project.ts'
import type { Classification } from './schemas.ts'

export interface FlowDependencies {
  project: Project
  runner: AgentRunner
}

export interface FlowResult {
  classification: Classification
  tokens: Tokens
}

export async function runFlow({ project, runner }: FlowDependencies, request: string): Promise<FlowResult> {
  const { data, tokens } = await classify(runner, await project.list(), request)

  return { classification: data, tokens }
}
