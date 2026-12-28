// The agent of the screen on Pi, for when a package with extensions is installed: the same Conversation as on Strands,
// run by a session of Pi, which is what extensions are written for. The model is given our tools, never those of Pi.
import { basename, join } from 'node:path'
import { bedrockProviderModule } from '@earendil-works/pi-ai/bedrock-provider'
import { setBedrockProviderModule } from '@earendil-works/pi-ai/compat'
import {
  createAgentSession,
  DefaultResourceLoader,
  estimateTokens,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type ExtensionAPI,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import type { InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import { addTokens, toolTurns, type Actions, type AgentRequest, type AgentResponse, type Tokens, type ToolCall } from '../../core/agent-runner.ts'
import { AgentError, XsidianError } from '../../core/errors.ts'
import { clean, visible } from '../report.ts'
import { withSkills, type Skill } from '../skills.ts'
import { bedrockRegion, type ModelOptions, type SwitchableConversation } from '../strands/agent.ts'
import { DATA_FOLDER, folder } from '../task-store.ts'
import type { Front } from '../terminal.ts'
import { toPiTool } from './tools.ts'
import { createUi } from './ui.ts'

// Pi imports Bedrock by a name a compiled program cannot follow, so it is given the module, as the program of Pi does.
setBedrockProviderModule(bedrockProviderModule)

export interface PiOptions extends ModelOptions {
  /** The project. */
  root: string
  /** Where the person keeps what is theirs. */
  home: string
  /** The folders or files of the extensions, the only ones loaded. */
  extensions: string[]
  /** Ours. They say in `actions` what they did. */
  tools(actions: Actions): InvokableTool<never, unknown>[]
  ui: Front
  onToolCall?: (call: ToolCall) => void
  skills?: Skill[]
}

export interface PiConversation extends SwitchableConversation {
  /** The model it runs on, as `provider/id`. */
  readonly model: string
  /** The extensions that did not load, and why. */
  readonly problems: string[]
  /** Tells the extensions that it ends, so what they started is closed. */
  close(): Promise<void>
}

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
  answer?: unknown
  tokens: Tokens
  tools: Record<string, number>
}

const idle = (): Run => ({ instructions: '', turn: 0, maxTurns: 1, tokens: NO_TOKENS, tools: {} })

export async function createPiConversation(options: PiOptions): Promise<PiConversation> {
  const { root, home, extensions, ui, onToolCall, skills = [] } = options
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

  const actions: Actions = { edits: 0, commands: [] }
  let run = idle()
  const reserved = () => run.turn > toolTurns(run.maxTurns)

  interface Open {
    session: AgentSession
    /** Gives the session the answer tool of this schema. */
    expect(schema: z.ZodType): void
  }

  let problems: string[] = []
  let model = ''
  let window = 0
  /** The model to run on, as written: a Bedrock id, or `provider/id`. */
  let wanted = options.model

  /** A name is only read as `provider/id` when there is such a provider: a Bedrock id may hold a slash. */
  function find(name: string) {
    const slash = name.indexOf('/')
    const prefix = name.slice(0, slash)
    const [provider, id] = slash > 0 && modelRuntime.getProvider(prefix) ? [prefix, name.slice(slash + 1)] : [BEDROCK, name]
    const known = modelRuntime.getModel(provider, id)
    if (known) return known
    const why = problems.length > 0 ? `. Not loaded: ${problems.join('; ')}` : ''
    throw new XsidianError(`No extension nor Pi knows the model ${visible(name)}${why}`)
  }

  async function runOn(session: AgentSession, name: string): Promise<void> {
    const known = find(name)
    window = Math.min(options.contextWindow ?? known.contextWindow, known.contextWindow)
    await session.setModel({ ...known, contextWindow: window })
    model = `${known.provider}/${known.id}`
  }

  async function open(): Promise<Open> {
    let api: ExtensionAPI
    let expected: z.ZodType | undefined
    const ours = (pi: ExtensionAPI) => {
      api = pi
      // Loaded after the others, so what they added to the prompt stays.
      pi.on('before_agent_start', (event) => ({ systemPrompt: event.systemPrompt.replace(PLACEHOLDER, () => run.instructions) }))
      pi.on('tool_call', ({ toolName }) =>
        reserved() && toolName !== ANSWER ? { block: true, reason: 'No turns left for tools: report now.' } : undefined,
      )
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
      extensionFactories: [{ name: 'xsidian-shell', factory: ours }],
    })
    await loader.reload()
    problems = loader.getExtensions().errors.map(({ path, error }) => `${visible(path)}: ${clean(error).slice(0, MAX_REASON)}`)

    const { session } = await createAgentSession({
      cwd: root,
      agentDir,
      resourceLoader: loader,
      settingsManager,
      sessionManager: SessionManager.inMemory(root),
      modelRuntime,
      noTools: 'builtin',
      customTools: options.tools(actions).map(toPiTool),
    })
    await session.bindExtensions({
      mode: 'rpc',
      uiContext: createUi(ui),
      onError: ({ extensionPath, error }) => ui.print(`\nExtension ${visible(basename(extensionPath))}: ${clean(error).slice(0, MAX_REASON)}`),
    })

    // The providers of the extensions are known once the session is bound to them.
    await runOn(session, wanted)

    session.subscribe(watch(session))

    return {
      session,
      expect(schema) {
        if (schema === expected) return
        expected = schema
        api.registerTool(answerTool(schema))
      },
    }
  }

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

  const watch = (session: AgentSession) => (event: AgentSessionEvent) => {
    if (event.type === 'turn_start') {
      run.turn++
      // Refusing its tools did not make it answer.
      if (run.turn > run.maxTurns) void session.abort()
    } else if (event.type === 'tool_execution_start' && event.toolName !== ANSWER) {
      run.tools[event.toolName] = (run.tools[event.toolName] ?? 0) + 1
      onToolCall?.({ name: event.toolName, input: event.args, ...(reserved() ? { refused: true } : {}) })
    } else if (event.type === 'message_end' && event.message.role === 'assistant') {
      run.tokens = addTokens(run.tokens, toTokens(event.message.usage))
    } else if (event.type === 'compaction_end' && event.result?.usage) {
      run.tokens = addTokens(run.tokens, toTokens(event.result.usage))
    }
  }

  let opened: Open | undefined = await open()

  async function shut({ session }: Open): Promise<void> {
    const runner = session.extensionRunner
    if (runner.hasHandlers('session_shutdown')) await runner.emit({ type: 'session_shutdown', reason: 'quit' })
    session.dispose()
  }
  let closing = Promise.resolve()
  const forget = () => {
    const old = opened
    opened = undefined
    if (old) closing = closing.then(() => shut(old)).catch(() => {})
  }

  async function send<T extends z.ZodType>({ instructions, prompt, schema, maxTurns, signal }: AgentRequest<T>): Promise<AgentResponse<z.infer<T>>> {
    await closing
    opened ??= await open()
    const { session } = opened
    opened.expect(schema)

    actions.edits = 0
    actions.commands = []
    run = {
      ...idle(),
      instructions: `${withSkills(instructions, skills)}\n\nGive every reply, the last thing you do, by calling ${ANSWER}. What you write outside it is not shown.`,
      maxTurns,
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
        if (run.answer !== undefined) return { data: run.answer as z.infer<T>, ...cost(), ...actions }
        if (run.turn >= maxTurns) throw fail(`The model gave no answer in its ${maxTurns} turns`)

        const last = session.messages.findLast((message) => message.role === 'assistant')
        if (last?.stopReason === 'error') throw fail(clean(last.errorMessage ?? 'The model failed').slice(0, MAX_REASON))
        if (asks >= MAX_ASKS) throw fail('The model gave no answer in the form asked for')
      }
    } finally {
      signal?.removeEventListener('abort', stop)
    }
  }

  return {
    get model() {
      return model
    },
    get problems() {
      return problems
    },
    run: send,
    context: () => {
      const usage = opened?.session.getContextUsage()
      // Just summarized, Pi does not know the size until the model answers again.
      const estimated = opened?.session.messages.reduce((total, message) => total + estimateTokens(message), 0)
      return { used: usage?.tokens ?? estimated ?? 0, window: usage?.contextWindow ?? window }
    },
    async compact(focus) {
      if (!opened) return undefined
      try {
        const { usage } = await opened.session.compact(focus)
        return usage ? toTokens(usage) : NO_TOKENS
      } catch (error) {
        const { message } = error as Error
        if (/nothing to compact|too small|already compacted/i.test(message)) return undefined
        throw new XsidianError(`Cannot summarize: ${clean(message)}`)
      }
    },
    async use({ model: name }) {
      await closing
      if (opened) await runOn(opened.session, name)
      else find(name)
      wanted = name
    },
    reset: forget,
    async close() {
      forget()
      await closing
    },
  }
}
