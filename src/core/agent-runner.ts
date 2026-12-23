import type { z } from 'zod'

export interface AgentRequest<T extends z.ZodType> {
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
