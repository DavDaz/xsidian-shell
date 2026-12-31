// The only module that creates Strands agents. An agent is a session: each run goes on from the ones before it, and
// the agent of a single run is a session used once.
import {
  AfterToolCallEvent,
  Agent,
  BeforeModelCallEvent,
  BeforeToolCallEvent,
  ContentBlockEvent,
  InvokeModelStage,
  MaxTokensError,
  Message,
  TextBlock,
  type InvokableTool,
  type JSONValue,
  type Model,
} from '@strands-agents/sdk'
import { z } from 'zod'
import { addTokens, toolTurns, writingRule, type AgentRequest, type AgentResponse, type ContextUse, type RunWatch, type Tokens } from '../../core/agent-runner.ts'
import { AgentError } from '../../core/errors.ts'
import { clean, visible } from '../report.ts'
import { countTokens } from './tokens.ts'
import { NotRun, worked } from './tools.ts'
import { createWindow, summariesOf } from './window.ts'

export type SessionRequest<T extends z.ZodType> = Pick<AgentRequest<T>, 'instructions' | 'prompt' | 'schema' | 'maxTurns' | 'writeBy' | 'unread' | 'signal'> & {
  /** What is told of this run as it goes on. */
  watch?: RunWatch
}

export interface Session {
  send<T extends z.ZodType>(request: SessionRequest<T>): Promise<AgentResponse<z.infer<T>>>
  context(): ContextUse
  /** Summarizes the older messages now, minding `focus`. What it spent, or undefined when none is old enough. */
  compact(focus?: string): Promise<Tokens | undefined>
  /** The messages so far, for another session to go on from. */
  history(): Message[]
  /** The messages so far as data, which `readMessages` reads back. */
  save(): SavedSnapshot
}

/** The messages as a snapshot of Strands has them, and the version it reads them by. */
export interface SavedSnapshot {
  schemaVersion: string
  messages: JSONValue
}

export interface SessionOptions {
  /** Runs the tools of a turn one at a time. */
  sequential?: boolean
  /** What another session had said, and the room it took. */
  history?: { messages: Message[]; used: number }
  /** The tokens at which it is summarized, when it is before the end of the window. */
  compactAt?: number
}

/** What the hooks of an agent know about the run in course. */
interface Run {
  turn: number
  maxTurns: number
  schema: z.ZodType
  writing: ReturnType<typeof writingRule>
  watch?: RunWatch
  /** What the model said in this turn, told only if it goes on to use a tool. */
  said: string[]
  /** A hidden thought of this turn was told. */
  hid: boolean
}

/** The metrics of an agent add up every run, so one run is what they grew by. */
const since = (before: Tokens, after: Tokens): Tokens => ({
  input: after.input - before.input,
  output: after.output - before.output,
  total: after.total - before.total,
  cached: after.cached - before.cached,
  cacheWrite: after.cacheWrite - before.cacheWrite,
})

function requireWriting(agent: Agent, names: Set<string>, current: () => Run): void {
  agent.addHook(BeforeToolCallEvent, (event) => {
    const { name, input } = event.toolUse
    if (!names.has(name)) return
    const why = current().writing(current().turn, { name, input })
    if (why) event.cancel = why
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

const anyBlock = z.looseObject({})
/** The fields of a block, by the name that says what it is. Strands takes them as they come. */
const BLOCKS: Record<string, z.ZodType> = {
  text: z.string(),
  json: z.json(),
  toolUse: z.looseObject({ name: z.string(), toolUseId: z.string(), input: z.json().optional() }),
  toolResult: z.looseObject({ toolUseId: z.string(), status: z.enum(['success', 'error']), content: z.array(z.lazy(() => Block)) }),
  reasoning: z.looseObject({ text: z.string().optional(), signature: z.string().optional(), redactedContent: z.string().optional() }),
}
const Block: z.ZodType = z.record(z.string(), z.unknown()).superRefine((block, context) => {
  for (const [name, held] of Object.entries(block)) {
    const read = (BLOCKS[name] ?? anyBlock).safeParse(held)
    if (!read.success) context.addIssue({ code: 'custom', message: `a ${name} block is not one: ${z.prettifyError(read.error)}` })
  }
})
/** A block of a wrong shape would be taken, and break a later call. */
const Shaped = z.array(z.looseObject({ content: z.array(Block), trackingId: z.string().optional(), metadata: z.looseObject({}).optional() }))

/**
 * Read by an agent of their own: loading one empties its messages before it reads them, and keeps the blocks it does
 * not know, which no model would take. Throws when they cannot be read whole.
 */
export function readMessages(model: Model, { schemaVersion, messages }: SavedSnapshot): Message[] {
  const shaped = Shaped.safeParse(messages)
  if (!shaped.success) throw new Error(z.prettifyError(shaped.error))
  const agent = new Agent({ model, printer: false })
  agent.loadSnapshot({ scope: 'agent', schemaVersion, createdAt: new Date().toISOString(), data: { messages }, appData: {} })
  const blocks = agent.messages.flatMap((message) => message.content)
  const parts = blocks.flatMap((block) => (block.type === 'toolResultBlock' ? block.content : []))
  if ([...blocks, ...parts].some((block) => block.type === 'unknownBlock')) throw new Error('they hold content this version does not know')
  return agent.messages
}

export function openSession(model: Model, tools: InvokableTool<never, unknown>[], { sequential, history, compactAt }: SessionOptions = {}): Session {
  const window = createWindow(model, (summary) => run?.watch?.summarized?.(summary), compactAt)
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
    // An answer given as words is dropped by Strands and asked for again, so it is shown as the answer only.
    run.said = []
    run.hid = false
    run.watch?.waiting?.()
  })
  agent.addHook(ContentBlockEvent, ({ contentBlock }) => {
    if (contentBlock.type === 'textBlock' && contentBlock.text.trim()) run.said.push(contentBlock.text)
    if (contentBlock.type !== 'reasoningBlock') return
    const { text, redactedContent, signature, providerData } = contentBlock
    if (text?.trim()) run.watch?.thought?.(text)
    // A turn may hide several, which say no more than one.
    else if (!run.hid && (redactedContent || signature || providerData)) {
      run.hid = true
      run.watch?.hidden?.()
    }
  })
  // Before the last turns, whose refusal says more.
  requireWriting(agent, names, () => run)
  reserveLastTurns(agent, names, () => run)
  agent.addHook(BeforeToolCallEvent, ({ toolUse: { name, input, toolUseId }, cancel }) => {
    if (!names.has(name)) return
    for (const text of run.said.splice(0)) run.watch?.text(text)
    run.watch?.call({ id: toolUseId, name, input, ...(cancel ? { refused: true } : {}) })
  })
  agent.addHook(AfterToolCallEvent, ({ toolUse: { name, toolUseId }, result, error }) => {
    if (!names.has(name)) return
    const output = result.content.map((part) => (part.type === 'textBlock' ? part.text : part.type === 'jsonBlock' ? JSON.stringify(part.json) : '')).join('\n')
    run.watch?.result({ id: toolUseId, ok: result.status === 'success' && worked(name, output), output, ...(error instanceof NotRun ? { notRun: true } : {}) })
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
    context: () => ({ used, window: window.size, summaryAt: window.summaryAt }),
    history: () => agent.messages,

    save() {
      const { schemaVersion, data } = agent.takeSnapshot({ include: ['messages'] })
      // A copy of plain data: the snapshot shares the inputs of the calls with the messages in use.
      return { schemaVersion, messages: JSON.parse(JSON.stringify(data['messages'])) as JSONValue }
    },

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
        writing: writingRule(request),
        watch: request.watch,
        said: [],
        hid: false,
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
            // The error may be of a package, so it cannot steer the terminal.
            throw fail(signal?.aborted ? STOPPED : visible(`${name}: ${message}`))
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
