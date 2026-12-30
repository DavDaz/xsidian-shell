// `delegate`: the agent of the screen gives work to fresh agents, and waits for their reports or leaves its explorers
// in the background, as in Gentle Shell. The rules are in core/phases/delegate.ts: this gives it the agents, and hands
// over what it answers.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import type { Actions, AgentRunner } from '../../../core/agent-runner.ts'
import { MAX_BACKGROUND, type Background } from '../../../core/background.ts'
import { delegate, delegateApart, type Delegates } from '../../../core/phases/delegate.ts'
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
  /**
   * A fresh agent on the model of that phase, shown as one. `stop`: given for one of the background, which is shown
   * apart from the message and stopped with it.
   */
  agent(phase: 'explore' | 'work', writer?: Writer, skills?: Skill[], stop?: () => void): AgentRunner
  /** Where the explorers left working are kept. It lasts longer than the conversation. */
  background: Background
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
  'Delegate to other agents. Each one starts fresh and does not see this conversation, so write each task to stand alone: what to find or do, where to look, what is already known and what to report back.',
  'explorer: reads the project and reports, changing nothing. Up to 3 in one call run at the same time.',
  'Use it when understanding something takes more than about 3 lookups or reading a lot that you are not going to edit, or when there are several separate areas, then one for each. Not for files you are going to edit or have already read.',
  'worker: makes one change and runs commands, as you do, and goes alone in its call.',
  'Use it only for a piece of work that is understood, independent and big (several files or some 100 lines), or when this conversation is already long. Make a small change yourself, as another agent has to read everything again.',
  'Without background you wait for the reports, which is the default.',
  `background: true starts explorers, at most ${MAX_BACKGROUND} at work at once, and answers at once: each report arrives by itself later, in a message of its own or with the next one of the person.`,
  'Use it only when there is something useful to do or tell meanwhile; otherwise wait for them. Such a report may be old when it arrives: read again the files that changed since.',
  'Never delegate to get round a refusal or a blocked command.',
].join(' ')

const started = (numbers: number[], labels: string[]) =>
  [
    `Started in the background: ${numbers.map((id, index) => `#${id} ${labels[index]}`).join(', ')}.`,
    'Each report reaches you by itself, once, when that explorer ends. Do not wait for them or ask for them again. Go on with something useful, or end your message now if there is nothing else to do.',
  ].join('\n')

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
    callback: async ({ tasks, background: apart }, context) => {
      const signal = context?.cancelSignal
      const { project, agent, settings, spent, background } = delegating
      const delegates: Delegates = {
        ...settings(),
        project,
        workspace,
        spent,
        explorer: (stop) => agent('explore', undefined, undefined, stop),
        worker: (own, stop) => agent('work', { workspace, shell: stop ? stoppableShell(shell, stop) : shell, actions: own }, skills),
      }
      if (apart) {
        // Each its share of what a tool hands over, as several may arrive together.
        const numbers = await delegateApart(delegates, tasks, background, (section) => bounded(cleanLines(section), MAX_BACKGROUND))
        return started(numbers, tasks.map((task) => cleanLines(task.label).replace(/\s+/g, ' ')))
      }
      const { sections, failed } = await delegate(delegates, tasks, actions, signal)
      const text = sections.map((section) => bounded(cleanLines(section), sections.length)).join('\n\n')
      if (failed) throw new Error(text)
      return text
    },
  }) as InvokableTool<never, string>
}
