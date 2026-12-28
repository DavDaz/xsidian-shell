// A session of Pi with our tools and the extensions it is given: what the conversation of the screen is, and the agent
// of a step whose model an extension adds. Its answer is given with a tool: nothing else it writes is read.
import { basename, join } from 'node:path'
import { bedrockProviderModule } from '@earendil-works/pi-ai/bedrock-provider'
import { setBedrockProviderModule } from '@earendil-works/pi-ai/compat'
import {
  createAgentSession,
  DefaultResourceLoader,
  estimateTokens,
  initTheme,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
  type ExtensionAPI,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import { getKeybindings } from '@earendil-works/pi-tui'
import type { InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import { addTokens, toolTurns, writingRule, type AgentRequest, type AgentResponse, type ContextUse, type Tokens, type ToolCall } from '../../core/agent-runner.ts'
import { AgentError, XsidianError } from '../../core/errors.ts'
import type { ModelEntry } from '../catalog.ts'
import { clean, cleanLines, plain, visible } from '../report.ts'
import { bedrockRegion, type ModelOptions } from '../strands/agent.ts'
import { DATA_FOLDER, folder } from '../task-store.ts'
import type { Front } from '../terminal.ts'
import type { Shortcut, Stage } from '../tui/screen.ts'
import { toPiTool } from './tools.ts'
import { createUi } from './ui.ts'

// Pi imports Bedrock by a name a compiled program cannot follow, so it is given the module, as the program of Pi does.
setBedrockProviderModule(bedrockProviderModule)

export interface PiSessionOptions extends ModelOptions {
  /** The folder it works in. */
  root: string
  /** Where the person keeps what is theirs. */
  home: string
  /** The folders or files of the extensions, the only ones loaded. */
  extensions: string[]
  /** Ours. They win over those of an extension with the same name. */
  tools: InvokableTool<never, unknown>[]
  /** What an extension adds is neither shown to the model nor run: for the agents that plan and judge. */
  onlyOurTools?: boolean
  ui: Front
  /** The screen, for the extensions to draw on: only its conversation is given one. */
  stage?: Stage
  onToolCall?: (call: ToolCall) => void
  /**
   * Given what an extension sends to the agent on its own, which then does not reach the model: the program sends it
   * as a message, so what it changes is checked. Without it, it reaches the model as in Pi.
   */
  onSend?: (text: string) => void
}

export type PiRequest<T extends z.ZodType> = Pick<AgentRequest<T>, 'instructions' | 'prompt' | 'schema' | 'maxTurns' | 'writeBy' | 'unread' | 'signal'>

export interface PiSession {
  /** The model it runs on, as `provider/id`. */
  readonly model: string
  /** The extensions that did not load, and why. */
  readonly problems: string[]
  send<T extends z.ZodType>(request: PiRequest<T>): Promise<AgentResponse<z.infer<T>>>
  context(): ContextUse
  /** Summarizes the older messages now, minding `focus`. What it spent, or undefined when none is old enough. */
  compact(focus?: string): Promise<Tokens | undefined>
  /** Goes on with another model. */
  use(options: ModelOptions): Promise<void>
  /** The models that the extensions add. */
  offered(): Promise<ModelEntry[]>
  /** The commands that the extensions add. */
  commands(): { name: string; description?: string }[]
  /** Runs one of them. Its code runs with all the permissions of the person. */
  runCommand(name: string, args: string): Promise<void>
  /** The keys that the extensions add. */
  shortcuts(): Shortcut[]
  /** Tells the extensions that it ends, so what they started is closed. */
  close(): Promise<void>
}

/** No extension given to the session, nor Pi, has the model. */
export class UnknownModel extends XsidianError {
  readonly problems: string[]

  constructor(model: string, problems: string[]) {
    super(`No extension nor Pi knows the model ${visible(model)}${notLoaded(problems)}`)
    this.problems = problems
  }
}

export const notLoaded = (problems: string[]) => (problems.length > 0 ? `. Not loaded: ${problems.join('; ')}` : '')

const BEDROCK = 'amazon-bedrock'
/** The tool the answer is given with. Extensions add to the tools, so its name is one no package would take. */
const ANSWER = 'xsidian_answer'
const ASK_AGAIN = `Call ${ANSWER} now with your answer: what you write outside it is not read.`
const MAX_ASKS = 2
/** Where the instructions of a run go, in the prompt that Pi builds and other extensions may add to. */
const PLACEHOLDER = '[[xsidian-shell instructions]]'
const STOPPED = 'Stopped.'
const MAX_REASON = 300

type Resolve<I> = (input: I) => Promise<object | undefined>

/**
 * Pi only takes Bedrock as set up when it sees credentials in the environment or a file, and the role of a machine is
 * neither. The AWS SDK finds them, so it is left to it, with the region and the profile of the configuration.
 */
export function withAwsChain<I>(resolve: Resolve<I>, { region, profile }: { region?: string; profile?: string }): Resolve<I> {
  return async (input) => {
    const found = (await resolve(input)) as { env?: Record<string, string> } | undefined
    const set = { ...(region ? { AWS_REGION: region } : {}), ...(profile ? { AWS_PROFILE: profile } : {}) }
    const given = found ?? { auth: {}, source: 'AWS credential chain' }
    return Object.keys(set).length > 0 ? { ...given, env: { ...found?.env, ...set } } : given
  }
}

interface Usage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

const NO_TOKENS: Tokens = { input: 0, output: 0, total: 0, cached: 0, cacheWrite: 0 }

/** Pi counts the cache apart from the input, and here the input holds it. */
const toTokens = ({ input, output, cacheRead, cacheWrite }: Usage): Tokens => ({
  input: input + cacheRead + cacheWrite,
  output,
  total: input + cacheRead + cacheWrite + output,
  cached: cacheRead,
  cacheWrite,
})

/** What is known of the run in course. */
interface Run {
  instructions: string
  turn: number
  maxTurns: number
  writing: ReturnType<typeof writingRule>
  /** Why each call does not run, or nothing. */
  refusals: Map<string, string | undefined>
  answer?: unknown
  tokens: Tokens
  tools: Record<string, number>
}

const idle = (): Run => ({ instructions: '', turn: 0, maxTurns: 1, writing: writingRule({}), refusals: new Map(), tokens: NO_TOKENS, tools: {} })

type AgentSession = Awaited<ReturnType<typeof createAgentSession>>['session']

const textOf = (content: string | { type: string; text?: string }[] | undefined) =>
  typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n')

/**
 * Takes what an extension would send to the model on its own, outside any check, and gives it to `onSend`. What it says
 * to correct the turn in course stays with the turn, which is checked.
 */
function handOut(session: AgentSession, ui: Front, onSend: (text: string) => void): void {
  const sendUser = session.sendUserMessage.bind(session)
  const sendCustom = session.sendCustomMessage.bind(session)
  const corrects = (deliverAs: string | undefined) => session.isStreaming && deliverAs === 'steer'

  session.sendUserMessage = async (content, options) => {
    if (corrects(options?.deliverAs)) return sendUser(content, options)
    onSend(textOf(content))
  }
  session.sendCustomMessage = async (message, options) => {
    const text = textOf(message.content)
    // Without a way to be delivered, one said during a turn corrects it.
    if (options?.triggerTurn && options.deliverAs !== 'nextTurn' && !corrects(options.deliverAs ?? 'steer')) return onSend(text)
    if (message.display && text) ui.print(`\n${cleanLines(plain(text))}`)
    return sendCustom(message, options)
  }
}

export async function openPiSession(options: PiSessionOptions): Promise<PiSession> {
  const { root, home, extensions, onlyOurTools, ui, stage, onToolCall, onSend } = options
  // What extensions draw with reads it. The one of the terminal needs no files, which the compiled program has none of.
  if (stage) initTheme()
  const agentDir = await folder(join(await folder(join(home, DATA_FOLDER)), 'pi'))
  // Where extensions keep their settings, so none of them reads or writes those of a Pi of the person.
  process.env.PI_CODING_AGENT_DIR = agentDir

  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: join(agentDir, 'models.json') })
  const bedrock = modelRuntime.getProvider(BEDROCK)!
  const auth = bedrock.auth.apiKey!
  // Pi would pick a region of its own, and the code would go to another one without a word.
  const aws = { region: await bedrockRegion(options), profile: options.profile }
  modelRuntime.registerNativeProvider({
    ...bedrock,
    auth: { apiKey: { ...auth, resolve: withAwsChain(auth.resolve.bind(auth) as Resolve<unknown>, aws) as typeof auth.resolve } },
  })

  const ours = new Set(options.tools.map((tool) => tool.name))
  let run = idle()
  const reserved = () => run.turn > toolTurns(run.maxTurns)

  function judge(name: string, input: unknown): string | undefined {
    if (name === ANSWER) return undefined
    if (reserved()) return 'No turns left for tools: report now.'
    if (ours.has(name)) return run.writing(run.turn, { name, input })
    return onlyOurTools ? 'Only the tools of xsidian-shell can be used here.' : undefined
  }
  /** Decided once for each call: it is asked when the call is said and when it is about to run. */
  function refusal(id: string, name: string, input: unknown): string | undefined {
    if (!run.refusals.has(id)) run.refusals.set(id, judge(name, input))
    return run.refusals.get(id)
  }

  let api: ExtensionAPI
  const own = (pi: ExtensionAPI) => {
    api = pi
    // Loaded after the others, so what they added to the prompt stays.
    pi.on('before_agent_start', (event) => ({ systemPrompt: event.systemPrompt.replace(PLACEHOLDER, () => run.instructions) }))
    pi.on('tool_call', ({ toolCallId, toolName, input }) => {
      const reason = refusal(toolCallId, toolName, input)
      return reason ? { block: true, reason } : undefined
    })
  }

  const settingsManager = SettingsManager.inMemory()
  const nothing = () => ({ diagnostics: [] })
  const loader = new DefaultResourceLoader({
    cwd: root,
    agentDir,
    settingsManager,
    additionalExtensionPaths: extensions,
    // Only those: nothing of the project or of a Pi of the person.
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    skillsOverride: () => ({ ...nothing(), skills: [] }),
    promptsOverride: () => ({ ...nothing(), prompts: [] }),
    themesOverride: () => ({ ...nothing(), themes: [] }),
    systemPromptOverride: () => PLACEHOLDER,
    appendSystemPromptOverride: () => [],
    extensionFactories: [{ name: 'xsidian-shell', factory: own }],
  })
  await loader.reload()
  const problems = loader.getExtensions().errors.map(({ path, error }) => `${visible(path)}: ${clean(error).slice(0, MAX_REASON)}`)

  const { session } = await createAgentSession({
    cwd: root,
    agentDir,
    resourceLoader: loader,
    settingsManager,
    sessionManager: SessionManager.inMemory(root),
    modelRuntime,
    noTools: 'builtin',
    customTools: options.tools.map(toPiTool),
  })
  let closed = false
  if (onSend) handOut(session, ui, (text) => void (closed || onSend(text)))
  let toldOfSessions = false
  /** There is one conversation, so what would start or change one is answered as cancelled. */
  async function notThere(): Promise<{ cancelled: true }> {
    if (!toldOfSessions) ui.print('\nAn extension wants to change the saved sessions of Pi, which xsidian-shell does not have.')
    toldOfSessions = true
    return { cancelled: true }
  }
  await session.bindExtensions({
    mode: stage ? 'tui' : 'rpc',
    uiContext: createUi(ui, stage, () => closed),
    commandContextActions: {
      waitForIdle: () => session.waitForIdle(),
      newSession: notThere,
      fork: notThere,
      navigateTree: notThere,
      switchSession: notThere,
      reload: async () => void (await notThere()),
    },
    onError: ({ extensionPath, error }) => ui.print(`\nExtension ${visible(basename(extensionPath))}: ${clean(error).slice(0, MAX_REASON)}`),
  })

  async function close(): Promise<void> {
    if (closed) return
    closed = true
    const runner = session.extensionRunner
    if (runner.hasHandlers('session_shutdown')) await runner.emit({ type: 'session_shutdown', reason: 'quit' })
    session.dispose()
    await modelRuntime.dispose()
    stage?.clear()
  }

  let model = ''
  let window = 0
  /** A name is only read as `provider/id` when there is such a provider: a Bedrock id may hold a slash. */
  function find(name: string) {
    const slash = name.indexOf('/')
    const prefix = name.slice(0, slash)
    const [provider, id] = slash > 0 && modelRuntime.getProvider(prefix) ? [prefix, name.slice(slash + 1)] : [BEDROCK, name]
    const known = modelRuntime.getModel(provider, id)
    if (known) return known
    throw new UnknownModel(name, problems)
  }
  async function use({ model: name, contextWindow }: ModelOptions): Promise<void> {
    const known = find(name)
    window = Math.min(contextWindow ?? known.contextWindow, known.contextWindow)
    await session.setModel({ ...known, contextWindow: window })
    model = `${known.provider}/${known.id}`
  }
  // The providers of the extensions are known once the session is bound to them.
  await use(options).catch(async (error: unknown) => {
    await close()
    throw error
  })

  session.subscribe((event: AgentSessionEvent) => {
    if (event.type === 'turn_start') {
      run.turn++
      // Refusing its tools did not make it answer.
      if (run.turn > run.maxTurns) void session.abort()
    } else if (event.type === 'tool_execution_start' && event.toolName !== ANSWER) {
      run.tools[event.toolName] = (run.tools[event.toolName] ?? 0) + 1
      const refused = refusal(event.toolCallId, event.toolName, event.args) !== undefined
      onToolCall?.({ name: event.toolName, input: event.args, ...(refused ? { refused } : {}) })
    } else if (event.type === 'message_end' && event.message.role === 'assistant') {
      run.tokens = addTokens(run.tokens, toTokens(event.message.usage))
    } else if (event.type === 'compaction_end' && event.result?.usage) {
      run.tokens = addTokens(run.tokens, toTokens(event.result.usage))
    }
  })

  const answerTool = (schema: z.ZodType): ToolDefinition => ({
    name: ANSWER,
    label: ANSWER,
    description: 'Gives your answer to the person, in this form. Call it once, when you are done: nothing is read from outside it.',
    parameters: z.toJSONSchema(schema, { io: 'input' }) as ToolDefinition['parameters'],
    async execute(_, input) {
      const checked = schema.safeParse(input)
      if (!checked.success) throw new Error(`The answer does not fit:\n${z.prettifyError(checked.error)}`)
      run.answer = checked.data
      return { content: [{ type: 'text', text: 'Answered.' }], details: {}, terminate: true }
    },
  })

  let expected: z.ZodType | undefined
  /** Gives the session the answer tool of this schema. */
  function expect(schema: z.ZodType): void {
    if (schema === expected) return
    expected = schema
    api.registerTool(answerTool(schema))
    if (onlyOurTools) session.setActiveToolsByName([...ours, ANSWER])
  }

  async function send<T extends z.ZodType>({ instructions, prompt, schema, maxTurns, writeBy, unread, signal }: PiRequest<T>): Promise<AgentResponse<z.infer<T>>> {
    expect(schema)
    run = {
      ...idle(),
      instructions: `${instructions}\n\nGive every reply, the last thing you do, by calling ${ANSWER}. What you write outside it is not shown.`,
      maxTurns,
      writing: writingRule({ writeBy, unread }),
    }
    const started = performance.now()
    const cost = () => ({ tokens: run.tokens, turns: run.turn, tools: run.tools, ms: performance.now() - started })
    const fail = (message: string) => {
      const { tokens, turns, tools, ms } = cost()
      return new AgentError(message, tokens, turns, tools, ms)
    }
    if (signal?.aborted) throw fail(STOPPED)
    const stop = () => void session.abort()
    signal?.addEventListener('abort', stop, { once: true })

    try {
      for (let asks = 0, text = prompt; ; asks++, text = ASK_AGAIN) {
        // A message that starts with a slash is not yet taken as a command of an extension.
        await session.prompt(text, { expandPromptTemplates: false }).catch((error: unknown) => {
          throw fail(clean(error instanceof Error ? error.message : String(error)).slice(0, MAX_REASON))
        })
        if (signal?.aborted) throw fail(STOPPED)
        if (run.answer !== undefined) return { data: run.answer as z.infer<T>, ...cost() }
        if (run.turn >= maxTurns) throw fail(`The model gave no answer in its ${maxTurns} turns`)

        const last = session.messages.findLast((message) => message.role === 'assistant')
        if (last?.stopReason === 'error') throw fail(clean(last.errorMessage ?? 'The model failed').slice(0, MAX_REASON))
        if (asks >= MAX_ASKS) throw fail('The model gave no answer in the form asked for')
      }
    } finally {
      signal?.removeEventListener('abort', stop)
    }
  }

  /** Runs code of an extension for the person, and says what it throws. */
  async function guarded(event: string, name: string, code: () => unknown): Promise<void> {
    try {
      await code()
    } catch (error) {
      session.extensionRunner.emitError({ extensionPath: `${event}:${name}`, event, error: error instanceof Error ? error.message : String(error) })
    }
  }

  return {
    get model() {
      return model
    },
    problems,
    send,
    context: () => {
      if (closed) return { used: 0, window }
      const usage = session.getContextUsage()
      // Just summarized, Pi does not know the size until the model answers again.
      const estimated = session.messages.reduce((total, message) => total + estimateTokens(message), 0)
      return { used: usage?.tokens ?? estimated, window: usage?.contextWindow ?? window }
    },
    async compact(focus) {
      try {
        const { usage } = await session.compact(focus)
        return usage ? toTokens(usage) : NO_TOKENS
      } catch (error) {
        const { message } = error as Error
        if (/nothing to compact|too small|already compacted/i.test(message)) return undefined
        throw new XsidianError(`Cannot summarize: ${clean(message)}`)
      }
    },
    use,
    commands: () => session.extensionRunner.getRegisteredCommands().map(({ invocationName: name, description }) => ({ name, ...(description ? { description } : {}) })),
    async runCommand(name, args) {
      const runner = session.extensionRunner
      const command = runner.getCommand(name)
      if (!command) throw new XsidianError(`No extension has the command /${visible(name)}`)
      await guarded('command', name, () => command.handler(args, runner.createCommandContext()))
    },
    shortcuts: () => {
      const runner = session.extensionRunner
      return [...runner.getShortcuts(getKeybindings().getResolvedBindings())].map(([key, { description, handler }]) => ({
        key,
        ...(description ? { description } : {}),
        run: () => guarded('shortcut', key, () => handler(runner.createContext())),
      }))
    },
    async offered() {
      // Bedrock is registered again here, for its credentials: it is not one of an extension.
      const added = new Set(modelRuntime.getRegisteredProviderIds().filter((id) => id !== BEDROCK))
      const available = await modelRuntime.getAvailable()
      return available
        .filter(({ provider }) => added.has(provider))
        .map(({ provider, id, name, contextWindow, maxTokens }) => ({ id: `${provider}/${id}`, name, contextWindow, maxTokens }))
    },
    close,
  }
}
