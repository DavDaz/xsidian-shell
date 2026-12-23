import type { z } from 'zod'

/** What the agent may do in the project. Writing arrives with the worker phase. */
export type Access = 'none' | 'read'

export interface AgentRequest<T extends z.ZodType> {
  /** Defaults to none: the agent gets no tools. */
  access?: Access
  instructions: string
  prompt: string
  schema: T
  maxTurns: number
}

export interface Tokens {
  input: number
  output: number
  total: number
  /** The part of `input` that was read from the prompt cache. */
  cached: number
}

export function addTokens(...all: Tokens[]): Tokens {
  return all.reduce(
    (sum, next) => ({
      input: sum.input + next.input,
      output: sum.output + next.output,
      total: sum.total + next.total,
      cached: sum.cached + next.cached,
    }),
    { input: 0, output: 0, total: 0, cached: 0 },
  )
}

export interface AgentResponse<T> {
  data: T
  tokens: Tokens
}

/** Runs one phase on a fresh agent and returns schema-validated data. */
export interface AgentRunner {
  run<T extends z.ZodType>(request: AgentRequest<T>): Promise<AgentResponse<z.infer<T>>>
}
