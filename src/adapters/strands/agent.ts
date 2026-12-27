// The only module that creates Strands agents and Bedrock models.
import {
  Agent,
  BedrockModel,
  BeforeModelCallEvent,
  BeforeToolCallEvent,
  configureLogging,
  InvokeModelStage,
  MaxTokensError,
  type InvokableTool,
  type Message,
  type Model,
} from '@strands-agents/sdk'
import type { z } from 'zod'
import { toolTurns, type Access, type Actions, type AgentRequest, type AgentResponse, type AgentRunner, type Tokens, type ToolCall } from '../../core/agent-runner.ts'
import { AgentError } from '../../core/errors.ts'
import type { Project } from '../../core/project.ts'
import { clean } from '../report.ts'
import { createTools, type Writer } from './tools.ts'

export interface ModelOptions {
  model: string
  region?: string
  profile?: string
}

type StrandsRequest<T extends z.ZodType> = AgentRequest<T> &
  ModelOptions & { tools?: InvokableTool<never, unknown>[]; onToolCall?: (call: ToolCall) => void }

/** Whether it changes something, so its calls go one at a time. */
const acts = (access: Access | undefined) => access === 'write' || access === 'probe'

/** The AgentRunner that phases use, bound to one Bedrock model. */
export function createStrandsRunner(
  options: ModelOptions,
  project: Project,
  model?: Model,
  writer?: Writer,
  onToolCall?: (call: ToolCall) => void,
): AgentRunner {
  return {
    run: async (request) => {
      const actions: Actions = { edits: 0, commands: [] }
      const tools = createTools(request.access ?? 'none', project, request.readBudget, writer, request.given, actions)
      const response = await runAgent({ ...request, ...options, tools, onToolCall }, model)
      return request.access === 'write' ? { ...response, ...actions } : response
    },
  }
}

/** Where the warnings of Strands go. It writes them to the console, which would break a screen. */
export function logWarningsTo(write: (text: string) => void): void {
  const line = (...parts: unknown[]) => write(clean(parts.map(String).join(' ')))
  configureLogging({ debug: () => {}, info: () => {}, warn: line, error: line })
}

/** Input is derived from the total, because some models report cached tokens outside inputTokens. */
export function countTokens(
  usage: { outputTokens: number; totalTokens: number; cacheReadInputTokens?: number; cacheWriteInputTokens?: number } | undefined,
): Tokens {
  const output = usage?.outputTokens ?? 0
  const total = usage?.totalTokens ?? 0

  return {
    input: total - output,
    output,
    total,
    cached: usage?.cacheReadInputTokens ?? 0,
    cacheWrite: usage?.cacheWriteInputTokens ?? 0,
  }
}

function bedrock({ model, region, profile }: ModelOptions): Model {
  return new BedrockModel({
    modelId: model,
    // Room to make every edit of a change in one answer: a real run was cut at 16,384. Only what is written is paid.
    maxTokens: 64_000,
    ...(region ? { region } : {}),
    ...(profile ? { clientConfig: { profile } } : {}),
  })
}

const EDITING = new Set(['edit_files', 'create_file'])

const READING_A_FILE = new Set(['read_file', 'search_code'])

const plain = (path: unknown) => (typeof path === 'string' ? path.replace(/^(\.\/)+/, '') : undefined)

/**
 * A model may keep reading until its turns run out. Once `writeBy` turns pass without
 * an attempt to edit, only editing is left. A failed attempt counts, so it can read again to fix it.
 * The files in `unread` did not fit in the prompt, so they can be read for `writeBy` turns more.
 */
function requireWriting(agent: Agent, tools: InvokableTool<never, unknown>[], writeBy: number, unread: string[] = []): void {
  const names = new Set(tools.map((tool) => tool.name))
  const missing = new Set(unread.map(plain))
  let turn = 0
  let tried = false

  agent.addHook(BeforeModelCallEvent, () => {
    turn++
  })
  agent.addHook(BeforeToolCallEvent, (event) => {
    const { name, input } = event.toolUse
    const wanted = () => turn <= 2 * writeBy && READING_A_FILE.has(name) && missing.has(plain((input as { path?: unknown } | null)?.path))
    if (EDITING.has(name)) tried = true
    else if (!tried && turn > writeBy && names.has(name) && !wanted()) event.cancel = 'Stop reading: make the change now with what you have.'
  })
}

/** The tool Strands adds to take the structured answer. */
const ANSWER_TOOL = 'strands_structured_output'

/**
 * Keeps the last two turns for the answer, so the agent gives what it has instead of hitting the limit and
 * losing its work. Asking was not enough in real runs, so the model is made to call the answer tool. The other
 * tools are still sent, to keep the cache, and refused if asked for. The first turn is never reserved.
 */
function reserveLastTurns(agent: Agent, tools: InvokableTool<never, unknown>[], maxTurns: number, schema: z.ZodType): void {
  const names = new Set(tools.map((tool) => tool.name))
  const lastToolTurn = toolTurns(maxTurns)
  let turn = 0

  agent.addHook(BeforeModelCallEvent, () => {
    turn++
  })
  // With the schema, a model that cannot be forced to call a tool is asked for it in its other ways.
  agent.addMiddleware(InvokeModelStage.Input, (context) =>
    turn > lastToolTurn ? { ...context, toolChoice: { tool: { name: ANSWER_TOOL } }, structuredOutputSchema: schema } : context,
  )
  agent.addHook(BeforeToolCallEvent, (event) => {
    if (turn > lastToolTurn && names.has(event.toolUse.name)) event.cancel = 'No turns left for tools: report now.'
  })
}

const MAX_REASON = 300

/** What the model did in its last turn, for a run that ended without an answer. */
function lastTurn(messages: Message[], last: Message | undefined): string {
  const at = messages.findLastIndex((message) => message.role === 'assistant')
  const answered = last?.role === 'assistant' ? last : messages[at]
  if (!answered) return ''

  const calls = answered.content.filter((block) => block.type === 'toolUseBlock')
  if (calls.length === 0) {
    const text = answered.content.map((block) => (block.type === 'textBlock' ? block.text : '')).join(' ')
    return `. Its last turn was text: ${text}`
  }

  const answer = calls.find((call) => call.name === ANSWER_TOOL)
  const rejection = messages
    .slice(at + 1)
    .flatMap((message) => message.content)
    .find((block) => block.type === 'toolResultBlock' && block.toolUseId === answer?.toolUseId)
  if (rejection?.type === 'toolResultBlock') {
    const why = rejection.content.map((part) => (part.type === 'textBlock' ? part.text : '')).join(' ')
    return `. Its last answer was not accepted: ${why}`
  }

  return `. Its last turn asked for: ${calls.map((call) => call.name).join(', ')}`
}

/** Without the tool Strands adds to take the structured answer. */
function toolCalls(agent: Agent, tools: InvokableTool<never, unknown>[]): Record<string, number> {
  const used = agent.metrics.toolMetrics
  return Object.fromEntries(tools.flatMap(({ name }) => (used[name] ? [[name, used[name].callCount]] : [])))
}

const CUT_ANSWER = 'Your last answer was cut at the output limit, so none of its tool calls ran. Go on with fewer edits per turn.'

/** Runs one phase on a fresh agent and returns schema-validated data. Tests pass their own model. */
export async function runAgent<T extends z.ZodType>(
  request: StrandsRequest<T>,
  model: Model = bedrock(request),
): Promise<AgentResponse<z.infer<T>>> {
  const tools = request.tools ?? []
  const agent = new Agent({
    model,
    systemPrompt: request.instructions,
    tools,
    printer: false,
    // Edits and approvals must not overlap.
    ...(acts(request.access) ? { toolExecutor: 'sequential' as const } : {}),
  })
  // Before the last turns, whose refusal says more.
  if (request.writeBy !== undefined) requireWriting(agent, tools, request.writeBy, request.unread)
  reserveLastTurns(agent, tools, request.maxTurns, request.schema)
  const names = new Set(tools.map((tool) => tool.name))
  agent.addHook(BeforeToolCallEvent, ({ toolUse: { name, input }, cancel }) => {
    if (names.has(name)) request.onToolCall?.({ name, input, ...(cancel ? { refused: true } : {}) })
  })

  const started = performance.now()
  const elapsed = () => performance.now() - started
  const fail = (message: string) =>
    new AgentError(message, countTokens(agent.metrics.accumulatedUsage), agent.metrics.cycleCount, toolCalls(agent, tools), elapsed())

  const invoke = (prompt: string, turns: number) =>
    agent.invoke(prompt, { structuredOutputSchema: request.schema, limits: { turns, structuredOutputAttempts: 3 } })

  const result = await invoke(request.prompt, request.maxTurns)
    .catch((error: unknown) => {
      // Once: what was read is kept, and giving up would lose all that was spent. An empty
      // cut answer is not kept in the history, so there is nothing to answer to.
      const left = request.maxTurns - agent.metrics.cycleCount
      if (!(error instanceof MaxTokensError) || left < 1 || agent.messages.at(-1)?.role !== 'assistant') throw error
      return invoke(CUT_ANSWER, left)
    })
    .catch((error: unknown) => {
      const { name, message } = error instanceof Error ? error : new Error(String(error))
      throw fail(`${name}: ${message}`)
    })

  // A valid structured response can end with stopReason 'toolUse', so check the data itself.
  if (result.structuredOutput === undefined) {
    const reason = clean(lastTurn(agent.messages, result.lastMessage)).slice(0, MAX_REASON)
    throw fail(`The model returned no structured output (stopReason: ${result.stopReason})${reason}`)
  }

  return {
    data: request.schema.parse(result.structuredOutput),
    tokens: countTokens(agent.metrics.accumulatedUsage),
    turns: agent.metrics.cycleCount,
    tools: toolCalls(agent, tools),
    ms: elapsed(),
  }
}
