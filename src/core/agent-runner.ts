import type { z } from 'zod'

/** What the agent may do in the project. `probe` reads and runs commands, for a copy of it. */
export type Access = 'none' | 'read' | 'probe' | 'write'

export interface AgentRequest<T extends z.ZodType> {
  /** Defaults to none: the agent gets no tools. */
  access?: Access
  instructions: string
  prompt: string
  schema: T
  maxTurns: number
  /** Characters the tools may hand over in all. */
  readBudget?: number
  /** Turns a writing agent may take without trying to edit. After them it can no longer read. */
  writeBy?: number
  /** Files whose content is already in the prompt, so they are not read again. */
  given?: string[]
  /** Files that did not fit in the prompt. They can be read for as many turns again after `writeBy`. */
  unread?: string[]
  /** Stops the run, and the tool that is running. It then fails. */
  signal?: AbortSignal
}

export interface Tokens {
  input: number
  output: number
  total: number
  /** The part of `input` that was read from the prompt cache. */
  cached: number
  /** The part of `input` that was written to the prompt cache, which costs more than plain input. */
  cacheWrite: number
}

export function addTokens(...all: Tokens[]): Tokens {
  return all.reduce(
    (sum, next) => ({
      input: sum.input + next.input,
      output: sum.output + next.output,
      total: sum.total + next.total,
      cached: sum.cached + next.cached,
      cacheWrite: sum.cacheWrite + next.cacheWrite,
    }),
    { input: 0, output: 0, total: 0, cached: 0, cacheWrite: 0 },
  )
}

/** A tool the model asked for. */
export interface ToolCall {
  name: string
  input: unknown
  /** The code did not let it run. */
  refused?: boolean
}

/** A command an agent ran, and how many edits it had made by then. */
export interface CommandRun {
  command: string
  exitCode: number
  edits: number
}

/** What a writing agent did, in the order it did it. */
export interface Actions {
  edits: number
  commands: CommandRun[]
}

export interface AgentResponse<T> extends Partial<Actions> {
  data: T
  tokens: Tokens
  /** Model turns taken. Each one sends the whole conversation again. */
  turns: number
  /** Calls made to each tool. */
  tools?: Record<string, number>
  /** How long the run took. */
  ms?: number
}

/** The turns in which an agent may use its tools. The last 2 are kept for the answer, and there is always one to read in. */
export function toolTurns(maxTurns: number): number {
  return Math.max(1, maxTurns - 2)
}

/** Runs an agent and returns schema-validated data. A phase gets a fresh one on each run. */
export interface AgentRunner {
  run<T extends z.ZodType>(request: AgentRequest<T>): Promise<AgentResponse<z.infer<T>>>
}

/** The tokens a conversation takes of the context window of its model. */
export interface ContextUse {
  used: number
  window: number
}

/**
 * An AgentRunner that remembers: each run goes on from the ones before it. Its tools and its limits of reading are its
 * own, so of a request it takes the instructions, the prompt, the schema, the turns and the signal.
 */
export interface Conversation extends AgentRunner {
  context(): ContextUse
  /** Summarizes the older messages now, minding `focus`. What it spent, or undefined when none is old enough. */
  compact(focus?: string): Promise<Tokens | undefined>
  /** Forgets everything. */
  reset(): void
}
