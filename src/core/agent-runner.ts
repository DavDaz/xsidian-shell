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
}

export interface AgentResponse<T> {
  data: T
  tokens: Tokens
}

/** Runs one phase on a fresh agent and returns schema-validated data. */
export interface AgentRunner {
  run<T extends z.ZodType>(request: AgentRequest<T>): Promise<AgentResponse<z.infer<T>>>
}
