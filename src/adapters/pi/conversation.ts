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
  let forgotten = false
  let closing = Promise.resolve()
  const forget = () => {
    if (forgotten) return
    forgotten = true
    const old = current
    closing = closing.then(() => old.close()).catch(() => {})
  }
  /** The session in use: a new one once the conversation was forgotten. */
  async function session(): Promise<PiSession> {
    await closing
    if (forgotten) {
      current = await open()
      forgotten = false
    }
    return current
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
    reset: forget,
    async close() {
      forget()
      await closing
    },
  }
}
