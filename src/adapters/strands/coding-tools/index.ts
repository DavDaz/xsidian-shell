// The tools of the agent of the screen, with those of gentle-shell as the model: it reads any file but secrets, writes
// inside the project and runs commands under the same policy as the rest of xsidian-shell.
import type { InvokableTool } from '@strands-agents/sdk'
import type { Actions } from '../../../core/agent-runner.ts'
import type { Shell, Workspace } from '../../../core/project.ts'
import type { Jobs } from '../../jobs.ts'
import type { OpenFiles } from '../../open-files.ts'
import type { Skill } from '../../skills.ts'
import { createAskTool, type Ask } from './ask.ts'
import { createBashTool } from './bash.ts'
import { createDelegateTool, type Delegating } from './delegate.ts'
import { createEditingTools } from './editing.ts'
import { createJobsTool } from './jobs.ts'
import { createReadingTools } from './reading.ts'
import { createSkillTool } from './skill.ts'
import type { TodoList } from './todo.ts'

export interface CodingDependencies {
  files: OpenFiles
  workspace: Workspace
  shell: Shell
  /** The commands left running. They last longer than the conversation. */
  jobs: Jobs
  ask: Ask
  /** Outside, so the screen can show it and send what is open with each message. */
  todo: TodoList
  /** What makes the agents it may delegate to. */
  delegates: Delegating
  /** Guides it may read, from the packages of the person. */
  skills?: Skill[]
}

/** The writing tools, `bash` and a delegated worker say in `actions` what they did. */
export function createCodingTools({ files, workspace, shell, jobs, ask, todo, delegates, skills = [] }: CodingDependencies, actions: Actions): InvokableTool<never, unknown>[] {
  const [read, grep, find, ls] = createReadingTools(files)
  return [
    read!,
    createBashTool(shell, actions, jobs),
    createJobsTool(jobs),
    ...createEditingTools(workspace, actions),
    grep!,
    find!,
    ls!,
    todo.tool as InvokableTool<never, string>,
    createAskTool(ask),
    createDelegateTool(delegates, { workspace, shell, skills }, actions),
    ...(skills.length > 0 ? [createSkillTool(skills)] : []),
  ]
}
