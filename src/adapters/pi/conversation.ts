// The agent of the screen on Pi, for when a package with extensions is installed: the same Conversation as on Strands,
// run by a session of Pi, which is what extensions are written for. The model is given our tools, never those of Pi.
import type { InvokableTool } from '@strands-agents/sdk'
import type { Actions } from '../../core/agent-runner.ts'
import type { ModelEntry } from '../catalog.ts'
import { withSkills, type Skill } from '../skills.ts'
import type { ModelOptions, SwitchableConversation } from '../strands/agent.ts'
import { openPiSession, type PiSession, type PiSessionOptions } from './session.ts'

export interface PiOptions extends Omit<PiSessionOptions, 'tools' | 'onlyOurTools'> {
  /** Ours. They say in `actions` what they did. */
  tools(actions: Actions): InvokableTool<never, unknown>[]
  skills?: Skill[]
}

export interface PiConversation extends SwitchableConversation {
  /** The model it runs on, as `provider/id`. */
  readonly model: string
  /** The extensions that did not load, and why. */
  readonly problems: string[]
  /** The models that the extensions add. */
  offered(): Promise<ModelEntry[]>
  /** The commands that the extensions add. */
  commands(): ReturnType<PiSession['commands']>
  /** Runs one of them. */
  runCommand(name: string, args: string): Promise<void>
  /** The keys that the extensions add. */
  shortcuts(): ReturnType<PiSession['shortcuts']>
  /** Tells the extensions that it ends, so what they started is closed. */
  close(): Promise<void>
}

export async function createPiConversation(options: PiOptions): Promise<PiConversation> {
  const { skills = [] } = options
  const actions: Actions = { edits: 0, commands: [] }
  /** What it runs on now. A new session starts on it. */
  let wanted: ModelOptions = options
  // With new tools each time: what they keep, such as the list of tasks, is forgotten with the conversation.
  const open = () => openPiSession({ ...options, ...wanted, tools: options.tools(actions) })

  let current: PiSession = await open()
  /** The session of this conversation, or the one being started. None once it is forgotten, until one is needed. */
  let live: Promise<PiSession> | undefined = Promise.resolve(current)
  /** Whether `current` is one that was forgotten. */
  let forgotten = false
  let closing = Promise.resolve()

  function session(): Promise<PiSession> {
    if (live) return live
    const starting: Promise<PiSession> = closing.then(open).then(
      (next) => {
        if (live === starting) [current, forgotten] = [next, false]
        return next
      },
      (error: unknown) => {
        if (live === starting) live = undefined
        throw error
      },
    )
    live = starting
    return starting
  }
  function forget(): void {
    const old = live
    if (!old) return
    live = undefined
    forgotten = true
    // One forgotten while it starts is closed once it has.
    closing = closing.then(async () => (await old).close()).catch(() => {})
  }

  return {
    get model() {
      return current.model
    },
    get problems() {
      return current.problems
    },
    run: async ({ instructions, prompt, schema, maxTurns, signal }) => {
      const opened = await session()
      actions.edits = 0
      actions.commands = []
      const response = await opened.send({ instructions: withSkills(instructions, skills), prompt, schema, maxTurns, signal })
      return { ...response, ...actions }
    },
    context: () => (forgotten ? { used: 0, window: current.context().window } : current.context()),
    compact: async (focus) => (forgotten ? undefined : current.compact(focus)),
    async use(next) {
      await (await session()).use(next)
      wanted = next
    },
    offered: async () => (await session()).offered(),
    // The same extensions add the same ones, so those of a session forgotten still stand.
    commands: () => current.commands(),
    runCommand: async (name, args) => (await session()).runCommand(name, args),
    // Each runs in the session in use when its key is pressed.
    shortcuts: () =>
      current.shortcuts().map((shortcut) => ({ ...shortcut, run: async () => (await session()).shortcuts().find(({ key }) => key === shortcut.key)?.run() })),
    reset() {
      forget()
      // With a screen to draw on, the extensions start again at once, so what they keep on it comes back.
      if (options.stage) void session().catch(() => {})
    },
    async close() {
      forget()
      await closing
    },
  }
}
