// The agent of a step on Pi, for when its model is one that an extension adds. A session of its own for each run, as a
// fresh agent on Strands, with the same tools and limits, and only the extension that gives the model.
import type { Actions, AgentRunner, ToolCall } from '../../core/agent-runner.ts'
import { XsidianError } from '../../core/errors.ts'
import type { Project } from '../../core/project.ts'
import { visible } from '../report.ts'
import { withSkills, type Skill } from '../skills.ts'
import type { ModelOptions } from '../strands/agent.ts'
import { createTools, type Writer } from '../strands/tools.ts'
import type { Front } from '../terminal.ts'
import { notLoaded, openPiSession, UnknownModel, type PiSession, type PiSessionOptions } from './session.ts'

export interface PiRunnerOptions extends ModelOptions {
  project: Project
  /** Where the person keeps what is theirs. */
  home: string
  /** Every installed extension: the one that gives the model is found among them. */
  extensions: string[]
  writer?: Writer
  ui: Front
  onToolCall?: (call: ToolCall) => void
  /** Guides an agent with access may read. */
  skills?: Skill[]
}

/** Which extension gave a provider, once found. */
const givers = new Map<string, string>()

/** A session with the one extension that gives the model: they are tried one by one. */
async function openWithModel(options: Omit<PiSessionOptions, 'extensions'>, extensions: string[]): Promise<PiSession> {
  const provider = options.model.split('/')[0]!
  const known = givers.get(provider)
  const problems: string[] = []
  for (const extension of known && extensions.includes(known) ? [known] : extensions) {
    try {
      const session = await openPiSession({ ...options, extensions: [extension] })
      givers.set(provider, extension)
      return session
    } catch (error) {
      if (!(error instanceof UnknownModel)) throw error
      problems.push(...error.problems)
    }
  }
  throw new XsidianError(`No installed package gives the model ${visible(options.model)}${notLoaded(problems)}`)
}

/** Fails when no installed package gives the model. */
export async function findPiModel(options: ModelOptions & { root: string; home: string; extensions: string[]; ui: Front }): Promise<void> {
  const { extensions, ...rest } = options
  await (await openWithModel({ ...rest, tools: [] }, extensions)).close()
}

export function createPiRunner(options: PiRunnerOptions): AgentRunner {
  const { project, extensions, writer, skills = [] } = options
  return {
    run: async (request) => {
      const access = request.access ?? 'none'
      const actions: Actions = { edits: 0, commands: [] }
      const tools = createTools(access, project, request.readBudget, writer, request.given, actions, skills)
      const session = await openWithModel({ ...options, root: project.root, tools, onlyOurTools: true }, extensions)
      try {
        const instructions = access === 'none' ? request.instructions : withSkills(request.instructions, skills)
        const response = await session.send({ ...request, instructions })
        return access === 'write' ? { ...response, ...actions } : response
      } finally {
        await session.close()
      }
    },
  }
}
