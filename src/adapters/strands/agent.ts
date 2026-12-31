// The only module that creates Bedrock models, and what gives the program its agents. It also opens the models of
// packages, and ends them.
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { BedrockModel, configureLogging, Message, Model, TextBlock, type InvokableTool, type JSONValue } from '@strands-agents/sdk'
import { z } from 'zod'
import { addTokens, type Access, type Actions, type AgentRequest, type AgentResponse, type AgentRunner, type Conversation, type RunWatch } from '../../core/agent-runner.ts'
import { AgentError, XsidianError } from '../../core/errors.ts'
import type { Project } from '../../core/project.ts'
import { bedrockError, keyAuth } from '../bedrock-auth.ts'
import { catalogModel } from '../catalog.ts'
import { namesProvider, type Effort } from '../config.ts'
import { clean, visible } from '../report.ts'
import { openSession, readMessages } from './session.ts'
import { withSkills, type Skill } from '../skills.ts'
import { createTools, type Writer } from './tools.ts'
import { answerRoom, DEFAULT_WINDOW, MAX_OUTPUT_TOKENS } from './window.ts'

export { countTokens } from './tokens.ts'

export interface ModelOptions {
  model: string
  /** How much it is asked to think, sent only when the model takes that level. */
  effort?: Effort
  region?: string
  profile?: string
  /** The key saved with /login, which Bedrock is then called with. */
  apiKey?: string
  /** A smaller window than the model has. For a model Strands does not know, its window. */
  contextWindow?: number
  /** The tokens at which a conversation is summarized, when it is before the end of the window. */
  compactAt?: number
  /** Gives a new model of a package, which is used instead of one of Bedrock. */
  create?: () => Model
}

type StrandsRequest<T extends z.ZodType> = AgentRequest<T> &
  ModelOptions & { tools?: InvokableTool<never, unknown>[]; watch?: RunWatch }

/** Makes what is told of one run. */
export type Watcher = (request: AgentRequest<z.ZodType>) => RunWatch

/** Runs, and says how it ended, whether it ended well or not. */
async function watched<T>(watch: RunWatch | undefined, signal: AbortSignal | undefined, run: () => Promise<AgentResponse<T>>): Promise<AgentResponse<T>> {
  try {
    const response = await run()
    watch?.end({ tokens: response.tokens, turns: response.turns, ms: response.ms })
    return response
  } catch (error) {
    const { tokens, turns, ms } = error instanceof AgentError ? error : { tokens: addTokens(), turns: 0, ms: undefined }
    const why = error instanceof Error ? error.message : String(error)
    watch?.end({ tokens, turns, ms, error: why, ...(signal?.aborted ? { stopped: true } : {}) })
    throw error
  }
}

/** Whether it changes something, so its calls go one at a time. */
const acts = (access: Access | undefined) => access === 'write' || access === 'probe'

/** The AgentRunner that phases use, bound to one Bedrock model. */
export function createStrandsRunner(
  options: ModelOptions,
  project: Project,
  model?: Model,
  writer?: Writer,
  watch?: Watcher,
  /** Guides an agent with access may read. */
  skills: Skill[] = [],
): AgentRunner {
  return {
    run: async (request) => {
      const actions: Actions = writer?.actions ?? { edits: 0, commands: [] }
      const access = request.access ?? 'none'
      const tools = createTools(access, project, request.readBudget, writer, request.given, actions, skills)
      const instructions = access === 'none' ? request.instructions : withSkills(request.instructions, skills)
      const seen = watch?.(request)
      const response = await watched(seen, request.signal, () => runAgent({ ...request, ...options, instructions, tools, watch: seen }, model))
      return request.access === 'write' ? { ...response, ...actions } : response
    },
  }
}

/** A new model for what `options` name. Whoever opens it closes it. */
export function openModel(options: ModelOptions): Model {
  if (!options.create) return bedrock(options)
  const failed = (why: string) => new AgentError(visible(`The package of ${options.model} could not give its model: ${why}`), addTokens())
  let model: Model | undefined
  try {
    model = options.create()
    // Strands would take anything else for no model, and use one of Bedrock.
    if (!(model instanceof Model)) throw new Error('it is not a Model of xsidian.Model')
    if (options.contextWindow) model.updateConfig({ contextWindowLimit: options.contextWindow })
    return model
  } catch (error) {
    if (model) void closeModel(model)
    throw failed((error as Error | undefined)?.message ?? String(error))
  }
}

const CLOSE_MS = 5_000

/** A model of a package may have to be ended. What that fails with, or never ending, is not the error of what used it. */
export async function closeModel(model: Model, ms = CLOSE_MS): Promise<void> {
  let timer: Timer | undefined
  try {
    const late = new Promise((done) => (timer = setTimeout(done, ms)))
    await Promise.race([(model as Model & { close?: () => unknown }).close?.(), late])
  } catch {
  } finally {
    clearTimeout(timer)
  }
}

/** The messages of a conversation as data, for them to outlive the program. */
export const SavedMessages = z.strictObject({
  messages: z.array(z.looseObject({ role: z.enum(['user', 'assistant']), content: z.array(z.json()) })),
  /** The tokens they take of the window. */
  used: z.number().nonnegative(),
  model: z.string(),
  /** Of the snapshot of Strands, which refuses one it would misread. */
  schemaVersion: z.string(),
})
export type SavedMessages = z.infer<typeof SavedMessages>

/** A conversation that can go on with another model. What was said stays. */
export interface StrandsConversation extends Conversation {
  /** Tests pass their own model. */
  use(options: ModelOptions, model?: Model): Promise<void>
  /** Where it is summarized from now on. Without `tokens`, near the end of the window. */
  summarizeAt(tokens: number | undefined): void
  /** What was said, or undefined when nothing was. */
  save(): SavedMessages | undefined
  /** Goes on from saved messages, with its own tools and model. An XsidianError leaves it as it was. */
  restore(saved: SavedMessages): void
  /** Ends its model. */
  close(): Promise<void>
}

/** The reasoning of a model is signed by it, and another one refuses it. */
function withoutReasoning(messages: Message[]): Message[] {
  return messages.map((message) => {
    const content = message.content.filter((block) => block.type !== 'reasoningBlock')
    if (content.length === message.content.length) return message
    // A message cannot be empty.
    return new Message({ role: message.role, content: content.length > 0 ? content : [new TextBlock('(no answer)')] })
  })
}

/** Strands does not summarize such a conversation, so it can neither be held here nor go on. */
function refuseStateful(model: Model, name: string, owned: boolean): void {
  if (!model.stateful) return
  if (owned) void closeModel(model)
  throw new XsidianError(`${visible(name)} keeps the conversation on its side, so xsidian-shell cannot go on with it: choose another model`)
}

function savedMessages(model: Model, saved: SavedMessages): Message[] {
  const unreadable = (why: string) => new XsidianError(`The saved conversation cannot be opened: ${clean(why).slice(0, 300)}`)
  const checked = SavedMessages.safeParse(saved)
  if (!checked.success) throw unreadable(z.prettifyError(checked.error))
  try {
    return readMessages(model, checked.data as Parameters<typeof readMessages>[1])
  } catch (error) {
    throw unreadable(error instanceof Error ? error.message : String(error))
  }
}

/** An AgentRunner that remembers: one session until it is reset. Its tools say in `actions` what they did. */
export function createStrandsConversation(
  options: ModelOptions,
  tools: (actions: Actions) => InvokableTool<never, unknown>[],
  model?: Model,
  watch?: Watcher,
  /** Guides it is told of. Reading them is one of its tools. */
  skills: Skill[] = [],
): StrandsConversation {
  const actions: Actions = { edits: 0, commands: [] }
  let chosen = options
  let current = model ?? openModel(options)
  /** Whether it is one of a package opened here, so it is ended here. */
  let owned = !model && options.create !== undefined
  refuseStateful(current, options.model, owned)
  let closing: Promise<unknown> = Promise.resolve()
  const release = () => {
    if (owned) closing = Promise.all([closing, closeModel(current)])
    owned = false
  }
  let own = tools(actions)
  // Edits and approvals must not overlap.
  const open = (history?: { messages: Message[]; used: number }) => openSession(current, own, { sequential: true, history, compactAt: chosen.compactAt })
  let session = open()

  return {
    // Its tools are its own, and reading or writing is what the person asks of it, so the rest of a request does not apply.
    run: async (request) => {
      const { instructions, prompt, schema, maxTurns, signal } = request
      actions.edits = 0
      actions.commands = []
      actions.risks = []
      const seen = watch?.(request)
      const response = await watched(seen, signal, () => session.send({ instructions: withSkills(instructions, skills), prompt, schema, maxTurns, signal, watch: seen })).catch(
        (error: unknown) => {
          if (error instanceof AgentError) error.risks = actions.risks
          throw error
        },
      )
      return { ...response, ...actions }
    },
    context: () => session.context(),
    compact: (focus) => session.compact(focus),
    reset: () => {
      // A package may keep the conversation in its model, so a new one forgets it. Opened first: if that fails, the
      // one in use stays.
      if (owned) {
        const next = openModel(chosen)
        release()
        current = next
        owned = true
      }
      // With new tools: what they keep, such as the list of tasks, is forgotten too.
      own = tools(actions)
      session = open()
    },
    // With the same tools, as the conversation goes on.
    use: async (options, given) => {
      const next = given ?? openModel(options)
      refuseStateful(next, options.model, !given && options.create !== undefined)
      const history = { messages: withoutReasoning(session.history()), used: session.context().used }
      release()
      current = next
      chosen = options
      owned = !given && options.create !== undefined
      session = open(history)
    },
    // The window of a session is fixed, so another one goes on with the same model and tools.
    summarizeAt: (tokens) => {
      chosen = { ...chosen, compactAt: tokens }
      session = open({ messages: session.history(), used: session.context().used })
    },
    save: () => (session.history().length === 0 ? undefined : { ...(session.save() as Pick<SavedMessages, 'messages' | 'schemaVersion'>), used: session.context().used, model: chosen.model }),
    restore: (saved) => {
      const messages = savedMessages(current, saved)
      session = open({ messages: saved.model === chosen.model ? messages : withoutReasoning(messages), used: saved.used })
    },
    close: async () => {
      release()
      await closing
    },
  }
}

/** Where the warnings of Strands go. It writes them to the console, which would break a screen. */
export function logWarningsTo(write: (text: string) => void): void {
  const line = (...parts: unknown[]) => write(clean(parts.map(String).join(' ')))
  configureLogging({ debug: () => {}, info: () => {}, warn: line, error: line })
}

/** The tokens of thought of an older Claude, which takes no level. */
const BUDGETS: Partial<Record<Effort, number>> = { low: 2_048, medium: 8_192, high: 16_384 }

type EffortFields = Record<string, JSONValue> & { thinking?: { type: string; display?: string; budget_tokens?: number } }

/** What asks a model of Bedrock for that effort, in the shape its family takes. */
function effortFields(model: string, effort: Effort): EffortFields | undefined {
  // An id of a profile or a region names the same model.
  const id = model.replace(/^(us-gov|us|eu|apac|au|jp|ca|in|global)\./, '')
  if (id.startsWith('anthropic.')) {
    const [, major, minor = 0] = /claude-[a-z]+-(\d)(?:-(\d)(?!\d))?/.exec(id) ?? []
    // The newer ones think without giving the text unless asked for it.
    if (Number(major) * 10 + Number(minor) >= 46) return { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort } }
    const budget = BUDGETS[effort]
    return budget ? { thinking: { type: 'enabled', budget_tokens: budget }, anthropic_beta: ['interleaved-thinking-2025-05-14'] } : undefined
  }
  if (id.startsWith('openai.') && !id.startsWith('openai.gpt-oss')) return { reasoning: { effort } }
  return { reasoning_effort: effort === 'off' ? 'none' : effort }
}

export function bedrock({ model, effort, region, profile, apiKey, contextWindow }: ModelOptions): Model {
  // One of a package, which is opened by what loaded it. AWS would not say why it refuses it.
  if (namesProvider(model)) throw new XsidianError(`${visible(model)} is not a model of Amazon Bedrock, and no installed package gives it: change it in --model or the configuration`)
  const listed = catalogModel(model)
  // Bedrock refuses a call that asks for a longer answer than the model gives.
  const most = Math.min(MAX_OUTPUT_TOKENS, listed?.maxTokens ?? MAX_OUTPUT_TOKENS)
  const fields = effort && listed?.efforts?.includes(effort) ? effortFields(model, effort) : undefined
  const created = new BedrockModel({
    modelId: model,
    // Only what is written is paid.
    maxTokens: most,
    ...(fields ? { additionalRequestFields: fields } : {}),
    ...(region ? { region } : {}),
    // The profile stays with a key, as the region may come from it.
    ...(profile || apiKey ? { clientConfig: { ...(profile ? { profile } : {}), ...keyAuth(apiKey) } } : {}),
  })
  // Strands does not know every model, and when both know one the smaller window is the safe one.
  const windows = [created.modelInfo.limits?.contextWindow, listed?.contextWindow].filter((size) => size !== undefined)
  const known = windows.length > 0 ? Math.min(...windows) : undefined
  // Without a window, Strands would warn and assume one.
  created.updateConfig({ contextWindowLimit: known ? Math.min(contextWindow ?? known, known) : (contextWindow ?? DEFAULT_WINDOW) })
  if (known) fitAnswers(created, known, most, fields)
  explainFailures(created, apiKey)
  return created
}

/** The errors of AWS, without the key and saying what to do about the credential. */
function explainFailures(model: BedrockModel, apiKey: string | undefined): void {
  const stream = model.stream.bind(model)
  model.stream = async function* (messages, options) {
    try {
      yield* stream(messages, options)
    } catch (error) {
      throw bedrockError(error, apiKey)
    }
  }
}

/** The region Strands uses when none is configured anywhere. */
const DEFAULT_REGION = 'us-west-2'

/** Where the requests of these models go, for the list of models to be asked there too. */
export async function bedrockRegion({ region, profile }: ModelOptions): Promise<string> {
  const client = new BedrockRuntimeClient({ ...(region ? { region } : {}), ...(profile ? { profile } : {}) })
  return client.config.region().catch(() => DEFAULT_REGION)
}

/** What an answer keeps for itself above a budget of thought. */
const LEAST_ANSWER = 8_192

/** Near the end of the window a full answer would not fit, and the call would be refused. */
function fitAnswers(model: BedrockModel, window: number, most: number, fields: EffortFields | undefined): void {
  const budget = fields?.thinking?.budget_tokens
  const stream = model.stream.bind(model)
  model.stream = async function* (messages, options) {
    const maxTokens = Math.min(most, answerRoom(window, await model.countTokens(messages, options)))
    // The budget is part of the answer, so with too little room above it no thinking is asked.
    model.updateConfig({ maxTokens, ...(budget ? { additionalRequestFields: maxTokens >= budget + LEAST_ANSWER ? fields : undefined } : {}) })
    yield* stream(messages, options)
  }
}

/** Runs one phase on a fresh agent and returns schema-validated data. Tests pass their own model. */
export async function runAgent<T extends z.ZodType>(request: StrandsRequest<T>, model?: Model): Promise<AgentResponse<z.infer<T>>> {
  // Of its own, as a model of a package may keep the state of a conversation.
  const used = model ?? openModel(request)
  try {
    const session = openSession(used, request.tools ?? [], { sequential: acts(request.access) })
    return await session.send(request)
  } finally {
    if (!model && request.create) await closeModel(used)
  }
}
