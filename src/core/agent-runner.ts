import type { z } from 'zod'
import type { Triage } from './schemas.ts'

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
  /** What it works on, to be shown with what it does. The model is not told. */
  about?: string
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
  /** What its result is known by. */
  id: string
  name: string
  input: unknown
  /** The code did not let it run. */
  refused?: boolean
}

/** What a tool gave back. */
export interface ToolResult {
  id: string
  ok: boolean
  output: string
  /** It was refused or blocked, so it never ran. */
  notRun?: boolean
}

/** How a run ended. */
export interface RunEnd {
  tokens: Tokens
  turns: number
  ms?: number
  /** Why it failed. */
  error?: string
  /** The person stopped it. */
  stopped?: boolean
}

/** The older messages of a run, or of a conversation, made into a summary because the window was filling up. */
export interface Summarized {
  /** What the messages took, in tokens, and what they take now. */
  before: number
  after: number
  text: string
}

/** What is told of one run as it goes on. */
export interface RunWatch {
  /** What the model said before asking for a tool. */
  text(text: string): void
  /** What the model reasoned, told as soon as it is whole. Not every model gives it. */
  thought?(text: string): void
  /** It reasoned something its provider does not let be read. */
  hidden?(): void
  /** The model was asked, and what it does next is not known yet. */
  waiting?(): void
  call(call: ToolCall): void
  result(result: ToolResult): void
  summarized?(summary: Summarized): void
  end(end: RunEnd): void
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
  /** The high-risk items named by an agent it delegated to. */
  risks?: Triage['risks']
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

const EDITING = new Set(['edit_files', 'create_file'])

const READING_A_FILE = new Set(['read_file', 'search_code'])

const plain = (path: unknown) => (typeof path === 'string' ? path.replace(/^(\.\/)+/, '') : undefined)

/**
 * A model may keep reading until its turns run out. Once `writeBy` turns pass without an attempt to edit, only editing
 * is left. A failed attempt counts, so it can read again to fix it. The files in `unread` did not fit in the prompt, so
 * they can be read for `writeBy` turns more. Gives what judges each call of one run: why it is refused, or nothing.
 */
export function writingRule({ writeBy, unread }: Pick<AgentRequest<z.ZodType>, 'writeBy' | 'unread'>): (turn: number, call: Pick<ToolCall, 'name' | 'input'>) => string | undefined {
  const pending = new Set(unread?.map(plain))
  let tried = false
  return (turn, { name, input }) => {
    if (writeBy === undefined) return undefined
    if (EDITING.has(name)) {
      tried = true
      return undefined
    }
    if (tried || turn <= writeBy) return undefined
    const wanted = turn <= 2 * writeBy && READING_A_FILE.has(name) && pending.has(plain((input as { path?: unknown } | null)?.path))
    return wanted ? undefined : 'Stop reading: make the change now with what you have.'
  }
}

/** Runs an agent and returns schema-validated data. A phase gets a fresh one on each run. */
export interface AgentRunner {
  run<T extends z.ZodType>(request: AgentRequest<T>): Promise<AgentResponse<z.infer<T>>>
}

/** The tokens a conversation takes of the context window of its model. */
export interface ContextUse {
  used: number
  window: number
  /** Where the older messages are summarized. */
  summaryAt: number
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
