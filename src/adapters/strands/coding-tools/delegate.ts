// `delegate`: the agent of the screen gives work to fresh agents and waits for their reports, as in Gentle Shell. The
// rules are in core/phases/delegate.ts: this gives it the agents, and hands over what it answers.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import type { Actions, AgentRunner } from '../../../core/agent-runner.ts'
import { delegate, type Delegates } from '../../../core/phases/delegate.ts'
import type { Project, Shell, Workspace } from '../../../core/project.ts'
import { Delegation } from '../../../core/schemas.ts'
import { stoppableShell } from '../../../core/stoppable.ts'
import { cleanLines } from '../../report.ts'
import type { Skill } from '../../skills.ts'
import type { Writer } from '../tools.ts'
import { MAX_BYTES, MAX_LINES, truncateHead, truncateLine } from './truncate.ts'

/** What makes the delegates of the screen, besides what its tools already have. */
export interface Delegating {
  /** What an explorer reads. */
  project: Project
  /** A fresh agent on the model of that phase, shown as one. */
  agent(phase: 'explore' | 'work', writer?: Writer, skills?: Skill[]): AgentRunner
  /** As configured for the message in course. */
  settings(): Pick<Delegates, 'limits' | 'format'>
  spent: Delegates['spent']
}

interface Own {
  workspace: Workspace
  shell: Shell
  skills: Skill[]
}

const DESCRIPTION = [
  'Delegate to other agents and wait for their reports. Each one starts fresh and does not see this conversation, so write each task to stand alone: what to find or do, where to look, what is already known and what to report back.',
  'explorer: reads the project and reports, changing nothing. Up to 3 in one call run at the same time.',
  'Use it when understanding something takes more than about 3 lookups or reading a lot that you are not going to edit, or when there are several separate areas, then one for each. Not for files you are going to edit or have already read.',
  'worker: makes one change and runs commands, as you do, and goes alone in its call.',
  'Use it only for a piece of work that is understood, independent and big (several files or some 100 lines), or when this conversation is already long. Make a small change yourself, as another agent has to read everything again.',
  'Never delegate to get round a refusal or a blocked command.',
].join(' ')

/** One section within its share of what a tool hands over. */
function bounded(section: string, shares: number): string {
  const maxBytes = Math.floor(MAX_BYTES / shares)
  const cut = truncateHead(section, { maxBytes, maxLines: Math.floor(MAX_LINES / shares) })
  if (!cut.truncatedBy) return section
  // A report in one line too long has no whole line to keep besides its title.
  const kept = cut.outputLines > 1 ? cut.content : truncateLine(section, Math.floor(maxBytes / 4)).text
  return `${kept}\n[Cut at the limit of what a tool hands over.]`
}

export function createDelegateTool(delegating: Delegating, { workspace, shell, skills }: Own, actions: Actions): InvokableTool<never, string> {
  return tool({
    name: 'delegate',
    description: DESCRIPTION,
    inputSchema: Delegation,
    callback: async ({ tasks }, context) => {
      const signal = context?.cancelSignal
      const { project, agent, settings, spent } = delegating
      const delegates: Delegates = {
        ...settings(),
        project,
        workspace,
        spent,
        explorer: () => agent('explore'),
        worker: (own, stop) => agent('work', { workspace, shell: stop ? stoppableShell(shell, stop) : shell, actions: own }, skills),
      }
      const { sections, failed } = await delegate(delegates, tasks, actions, signal)
      const text = sections.map((section) => bounded(cleanLines(section), sections.length)).join('\n\n')
      if (failed) throw new Error(text)
      return text
    },
  }) as InvokableTool<never, string>
}
