// The only module that creates Strands agents. An agent is a session: each run goes on from the ones before it, and
// the agent of a single run is a session used once.
import {
  Agent,
  BeforeModelCallEvent,
  BeforeToolCallEvent,
  InvokeModelStage,
  MaxTokensError,
  Message,
  TextBlock,
  type InvokableTool,
  type Model,
} from '@strands-agents/sdk'
import type { z } from 'zod'
import { addTokens, toolTurns, type AgentRequest, type AgentResponse, type ContextUse, type Tokens, type ToolCall } from '../../core/agent-runner.ts'
import { AgentError } from '../../core/errors.ts'
import { clean } from '../report.ts'
import { countTokens } from './tokens.ts'
import { createWindow, summariesOf } from './window.ts'

export type SessionRequest<T extends z.ZodType> = Pick<AgentRequest<T>, 'instructions' | 'prompt' | 'schema' | 'maxTurns' | 'writeBy' | 'unread' | 'signal'>

export interface Session {
  send<T extends z.ZodType>(request: SessionRequest<T>): Promise<AgentResponse<z.infer<T>>>
  context(): ContextUse
  /** Summarizes the older messages now, minding `focus`. What it spent, or undefined when none is old enough. */
  compact(focus?: string): Promise<Tokens | undefined>
  /** The messages so far, for another session to go on from. */
  history(): Message[]
}

export interface SessionOptions {
  /** Runs the tools of a turn one at a time. */
  sequential?: boolean
  onToolCall?: (call: ToolCall) => void
  /** What another session had said, and the room it took. */
  history?: { messages: Message[]; used: number }
}

/** What the hooks of an agent know about the run in course. */
interface Run {
  turn: number
  maxTurns: number
  schema: z.ZodType
  writeBy?: number
  unread: Set<string | undefined>
  /** Whether an edit was tried. */
  tried: boolean
}

/** The metrics of an agent add up every run, so one run is what they grew by. */
const since = (before: Tokens, after: Tokens): Tokens => ({
  input: after.input - before.input,
  output: after.output - before.output,
  total: after.total - before.total,
  cached: after.cached - before.cached,
  cacheWrite: after.cacheWrite - before.cacheWrite,
})

const EDITING = new Set(['edit_files', 'create_file'])

const READING_A_FILE = new Set(['read_file', 'search_code'])

const plain = (path: unknown) => (typeof path === 'string' ? path.replace(/^(\.\/)+/, '') : undefined)

/**
 * A model may keep reading until its turns run out. Once `writeBy` turns pass without
 * an attempt to edit, only editing is left. A failed attempt counts, so it can read again to fix it.
 * The files in `unread` did not fit in the prompt, so they can be read for `writeBy` turns more.
 */
function requireWriting(agent: Agent, names: Set<string>, current: () => Run): void {
  agent.addHook(BeforeToolCallEvent, (event) => {
    const run = current()
    const { writeBy } = run
    if (writeBy === undefined) return

    const { name, input } = event.toolUse
    const wanted = () =>
      run.turn <= 2 * writeBy && READING_A_FILE.has(name) && run.unread.has(plain((input as { path?: unknown } | null)?.path))
    if (EDITING.has(name)) run.tried = true
    else if (!run.tried && run.turn > writeBy && names.has(name) && !wanted()) event.cancel = 'Stop reading: make the change now with what you have.'
  })
}

/** The tool Strands adds to take the structured answer. */
const ANSWER_TOOL = 'strands_structured_output'

/**
 * Keeps the last two turns for the answer, so the agent gives what it has instead of hitting the limit and
 * losing its work. Asking was not enough in real runs, so the model is made to call the answer tool. The other
 * tools are still sent, to keep the cache, and refused if asked for. The first turn is never reserved.
 */
function reserveLastTurns(agent: Agent, names: Set<string>, current: () => Run): void {
  const reserved = () => current().turn > toolTurns(current().maxTurns)

  // With the schema, a model that cannot be forced to call a tool is asked for it in its other ways.
  agent.addMiddleware(InvokeModelStage.Input, (context) =>
    reserved() ? { ...context, toolChoice: { tool: { name: ANSWER_TOOL } }, structuredOutputSchema: current().schema } : context,
  )
  agent.addHook(BeforeToolCallEvent, (event) => {
    if (reserved() && names.has(event.toolUse.name)) event.cancel = 'No turns left for tools: report now.'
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

const CUT_ANSWER = 'Your last answer was cut at the output limit, so none of its tool calls ran. Go on with fewer edits per turn.'

/** Closes a turn in the history, when the run ended with a message of the user. */
const ANSWERED = '(end of that answer)'
const UNFINISHED = '(that did not finish)'
const STOPPED = 'Stopped.'

export function openSession(model: Model, tools: InvokableTool<never, unknown>[], { sequential, onToolCall, history }: SessionOptions = {}): Session {
  const window = createWindow(model)
  const summarized = summariesOf(model)
  const agent = new Agent({
    model,
    tools,
    printer: false,
    contextManager: window.manager,
    ...(sequential ? { toolExecutor: 'sequential' as const } : {}),
    ...(history ? { messages: history.messages } : {}),
  })
  const names = new Set(tools.map((tool) => tool.name))
  let run: Run
  /** The tokens the history takes of the window. */
  let used = history?.used ?? 0

  agent.addHook(BeforeModelCallEvent, () => {
    run.turn++
  })
  // Before the last turns, whose refusal says more.
  requireWriting(agent, names, () => run)
  reserveLastTurns(agent, names, () => run)
  agent.addHook(BeforeToolCallEvent, ({ toolUse: { name, input }, cancel }) => {
    if (names.has(name)) onToolCall?.({ name, input, ...(cancel ? { refused: true } : {}) })
  })

  const totals = () => countTokens(agent.metrics.accumulatedUsage)

  /** Without the tool Strands adds to take the structured answer. */
  const toolCalls = (): Record<string, number> => {
    const metrics = agent.metrics.toolMetrics
    return Object.fromEntries(tools.map(({ name }) => [name, metrics[name]?.callCount ?? 0]))
  }

  /** A user message is never left last: the next one would follow it, and providers want the two roles to take turns. */
  function close(note: string): void {
    if (agent.messages.at(-1)?.role === 'user') agent.messages.push(new Message({ role: 'assistant', content: [new TextBlock(note)] }))
  }

  return {
    context: () => ({ used, window: window.size }),
    history: () => agent.messages,

    async compact(focus) {
      const from = summarized.length
      if (!(await window.compact(agent, focus))) return undefined
      used = await model.countTokens(agent.messages, { systemPrompt: agent.systemPrompt, toolSpecs: agent.toolRegistry.toolSpecs() })
      return addTokens(...summarized.slice(from))
    },

    async send(request) {
      run = {
        turn: 0,
        maxTurns: request.maxTurns,
        schema: request.schema,
        writeBy: request.writeBy,
        unread: new Set(request.unread?.map(plain)),
        tried: false,
      }
      agent.systemPrompt = request.instructions
      const before = { tokens: totals(), cycles: agent.metrics.cycleCount, calls: toolCalls(), summaries: summarized.length }
      const started = performance.now()

      /** What this run alone took, whether it ends well or not. */
      const cost = () => {
        const calls = Object.entries(toolCalls()).map(([name, count]) => [name, count - before.calls[name]!] as const)
        return {
          tokens: addTokens(since(before.tokens, totals()), ...summarized.slice(before.summaries)),
          turns: agent.metrics.cycleCount - before.cycles,
          tools: Object.fromEntries(calls.filter(([, count]) => count > 0)),
          ms: performance.now() - started,
        }
      }
      const fail = (message: string) => {
        const { tokens, turns, tools, ms } = cost()
        return new AgentError(message, tokens, turns, tools, ms)
      }
      const { signal } = request
      if (signal?.aborted) throw fail(STOPPED)
      const invoke = (prompt: string, turns: number) =>
        agent.invoke(prompt, {
          structuredOutputSchema: request.schema,
          limits: { turns, structuredOutputAttempts: 3 },
          ...(signal ? { cancelSignal: signal } : {}),
        })

      let note = UNFINISHED
      try {
        const result = await invoke(request.prompt, request.maxTurns)
          .catch((error: unknown) => {
            // Once: what was read is kept, and giving up would lose all that was spent. An empty
            // cut answer is not kept in the history, so there is nothing to answer to.
            const left = request.maxTurns - (agent.metrics.cycleCount - before.cycles)
            if (!(error instanceof MaxTokensError) || left < 1 || agent.messages.at(-1)?.role !== 'assistant') throw error
            return invoke(CUT_ANSWER, left)
          })
          .catch((error: unknown) => {
            const { name, message } = error instanceof Error ? error : new Error(String(error))
            throw fail(signal?.aborted ? STOPPED : `${name}: ${message}`)
          })

        // A valid structured response can end with stopReason 'toolUse', so check the data itself.
        if (result.structuredOutput === undefined) {
          if (signal?.aborted) throw fail(STOPPED)
          const reason = clean(lastTurn(agent.messages, result.lastMessage)).slice(0, MAX_REASON)
          throw fail(`The model returned no structured output (stopReason: ${result.stopReason})${reason}`)
        }

        const data = request.schema.parse(result.structuredOutput)
        note = ANSWERED
        return { data, ...cost() }
      } finally {
        used = agent.metrics.projectedContextSize ?? used
        close(note)
      }
    },
  }
}
