// The order of the phases. Each one gets only what it needs from the ones before.
import type { AgentRunner, Tokens } from './agent-runner.ts'
import { classify } from './phases/classify.ts'
import { reviewAll, type Review } from './phases/review.ts'
import type { Project } from './project.ts'
import type { Classification } from './schemas.ts'

export interface Findings {
  request: string
  classification: Classification
  reviews: Review[]
}

export interface FlowDependencies {
  project: Project
  classifier: AgentRunner
  reviewer: AgentRunner
  reviewTurns: number
  /** Returns where the findings were saved. */
  saveFindings(findings: Findings): Promise<string>
}

export interface FlowResult {
  classification: Classification
  reviews: Review[]
  tokens: Tokens
  findingsPath: string
}

export async function runFlow(dependencies: FlowDependencies, request: string): Promise<FlowResult> {
  const { project, classifier, reviewer, reviewTurns, saveFindings } = dependencies

  const classified = await classify(classifier, await project.list(), request)
  const classification = classified.data
  const { reviews, tokens } = await reviewAll(reviewer, project, request, classification.focuses, reviewTurns)
  const findingsPath = await saveFindings({ request, classification, reviews })

  return {
    classification,
    reviews,
    findingsPath,
    tokens: {
      input: classified.tokens.input + tokens.input,
      output: classified.tokens.output + tokens.output,
      total: classified.tokens.total + tokens.total,
    },
  }
}
