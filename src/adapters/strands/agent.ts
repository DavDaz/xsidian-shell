// The only module that creates Bedrock models, and what gives the program its agents.
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { BedrockModel, configureLogging, Message, TextBlock, type InvokableTool, type Model } from '@strands-agents/sdk'
import type { z } from 'zod'
import type { Access, Actions, AgentRequest, AgentResponse, AgentRunner, Conversation, ToolCall } from '../../core/agent-runner.ts'
import { XsidianError } from '../../core/errors.ts'
import type { Project } from '../../core/project.ts'
import { catalogModel } from '../catalog.ts'
import { namesProvider } from '../config.ts'
import { clean, visible } from '../report.ts'
import { openSession } from './session.ts'
import { withSkills, type Skill } from '../skills.ts'
import { createTools, type Writer } from './tools.ts'
import { answerRoom, DEFAULT_WINDOW, MAX_OUTPUT_TOKENS } from './window.ts'

export { countTokens } from './tokens.ts'

export interface ModelOptions {
  model: string
  region?: string
  profile?: string
  /** A smaller window than the model has. For a model Strands does not know, its window. */
  contextWindow?: number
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
  /** Guides an agent with access may read. */
  skills: Skill[] = [],
): AgentRunner {
  return {
    run: async (request) => {
      const actions: Actions = { edits: 0, commands: [] }
      const access = request.access ?? 'none'
      const tools = createTools(access, project, request.readBudget, writer, request.given, actions, skills)
      const instructions = access === 'none' ? request.instructions : withSkills(request.instructions, skills)
      const response = await runAgent({ ...request, ...options, instructions, tools, onToolCall }, model)
      return request.access === 'write' ? { ...response, ...actions } : response
    },
  }
}

/** A conversation that can go on with another model. What was said stays. */
export interface StrandsConversation extends Conversation {
  /** Tests pass their own model. */
  use(options: ModelOptions, model?: Model): Promise<void>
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

/** An AgentRunner that remembers: one session until it is reset. Its tools say in `actions` what they did. */
export function createStrandsConversation(
  options: ModelOptions,
  tools: (actions: Actions) => InvokableTool<never, unknown>[],
  model: Model = bedrock(options),
  onToolCall?: (call: ToolCall) => void,
  /** Guides it is told of. Reading them is one of its tools. */
  skills: Skill[] = [],
): StrandsConversation {
  const actions: Actions = { edits: 0, commands: [] }
  let current = model
  let own = tools(actions)
  // Edits and approvals must not overlap.
  const open = (history?: { messages: Message[]; used: number }) => openSession(current, own, { sequential: true, onToolCall, history })
  let session = open()

  return {
    // Its tools are its own, and reading or writing is what the person asks of it, so the rest of a request does not apply.
    run: async ({ instructions, prompt, schema, maxTurns, signal }) => {
      actions.edits = 0
      actions.commands = []
      const response = await session.send({ instructions: withSkills(instructions, skills), prompt, schema, maxTurns, signal })
      return { ...response, ...actions }
    },
    context: () => session.context(),
    compact: (focus) => session.compact(focus),
    reset: () => {
      // With new tools: what they keep, such as the list of tasks, is forgotten too.
      own = tools(actions)
      session = open()
    },
    // With the same tools, as the conversation goes on.
    use: async (options, next = bedrock(options)) => {
      current = next
      session = open({ messages: withoutReasoning(session.history()), used: session.context().used })
    },
  }
}

/** Where the warnings of Strands go. It writes them to the console, which would break a screen. */
export function logWarningsTo(write: (text: string) => void): void {
  const line = (...parts: unknown[]) => write(clean(parts.map(String).join(' ')))
  configureLogging({ debug: () => {}, info: () => {}, warn: line, error: line })
}

export function bedrock({ model, region, profile, contextWindow }: ModelOptions): Model {
  // One of an extension of Pi, which only --model or the configuration can still name. AWS would not say why it refuses it.
  if (namesProvider(model)) throw new XsidianError(`${visible(model)} is not a model of Amazon Bedrock, the only ones xsidian-shell runs: change it in --model or the configuration`)
  const listed = catalogModel(model)
  // Bedrock refuses a call that asks for a longer answer than the model gives.
  const most = Math.min(MAX_OUTPUT_TOKENS, listed?.maxTokens ?? MAX_OUTPUT_TOKENS)
  const created = new BedrockModel({
    modelId: model,
    // Only what is written is paid.
    maxTokens: most,
    ...(region ? { region } : {}),
    ...(profile ? { clientConfig: { profile } } : {}),
  })
  // Strands does not know every model, and when both know one the smaller window is the safe one.
  const windows = [created.modelInfo.limits?.contextWindow, listed?.contextWindow].filter((size) => size !== undefined)
  const known = windows.length > 0 ? Math.min(...windows) : undefined
  // Without a window, Strands would warn and assume one.
  created.updateConfig({ contextWindowLimit: known ? Math.min(contextWindow ?? known, known) : (contextWindow ?? DEFAULT_WINDOW) })
  if (known) fitAnswers(created, known, most)
  return created
}

/** The region Strands uses when none is configured anywhere. */
const DEFAULT_REGION = 'us-west-2'

/** Where the requests of these models go, for the list of models to be asked there too. */
export async function bedrockRegion({ region, profile }: ModelOptions): Promise<string> {
  const client = new BedrockRuntimeClient({ ...(region ? { region } : {}), ...(profile ? { profile } : {}) })
  return client.config.region().catch(() => DEFAULT_REGION)
}

/** Near the end of the window a full answer would not fit, and the call would be refused. */
function fitAnswers(model: BedrockModel, window: number, most: number): void {
  const stream = model.stream.bind(model)
  model.stream = async function* (messages, options) {
    model.updateConfig({ maxTokens: Math.min(most, answerRoom(window, await model.countTokens(messages, options))) })
    yield* stream(messages, options)
  }
}

/** Runs one phase on a fresh agent and returns schema-validated data. Tests pass their own model. */
export function runAgent<T extends z.ZodType>(request: StrandsRequest<T>, model: Model = bedrock(request)): Promise<AgentResponse<z.infer<T>>> {
  const session = openSession(model, request.tools ?? [], { sequential: acts(request.access), onToolCall: request.onToolCall })
  return session.send(request)
}
