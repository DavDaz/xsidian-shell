// What a reviewer that runs things is given: a copy of the project, and a project and a shell rooted in it.
import type { AgentRunner } from '../core/agent-runner.ts'
import type { ProbeCopy } from '../core/phases/verify.ts'
import type { Project, Shell } from '../core/project.ts'
import { GitProject } from './git-project.ts'
import { createScratch } from './scratch.ts'
import { createShell, type Approve } from './shell.ts'

export interface ProbeOptions {
  /** The commit the change is compared with, when it is not the current one. */
  from?: string
  /** What the project leaves out. */
  loadExclusions: (root: string) => Promise<readonly string[]>
  /** The question about a delicate command, for commands run in this folder. */
  approve: (root: string) => Approve
  onBlocked?: (command: string, reason: string) => void
  /** A command of the program, not of the reviewer: a test it proposed. */
  onRun?: (command: string) => void
  /** The reviewer, working on the copy. */
  runner: (project: Project, shell: Shell) => AgentRunner
}

export async function openProbe(root: string, { from, loadExclusions, approve, onBlocked, onRun, runner }: ProbeOptions): Promise<ProbeCopy> {
  const scratch = await createScratch(root, { from })
  try {
    // The exclusions are those of the real project.
    const project = await GitProject.open(scratch.work, () => loadExclusions(root))
    const shell = createShell(project.root, approve(project.root), {
      env: scratch.env,
      forbidden: root,
      stopLeftovers: true,
      ownTemporaries: true,
      onBlocked,
      onRun,
    })
    const { folder, work, baseline, read, close } = scratch
    const run = async (command: string) => {
      const result = await shell.run(command, { remember: command })
      return result.approved ? result.exitCode : undefined
    }
    return { folder, work, baseline, read, run, close, runner: runner(project, shell) }
  } catch (error) {
    await scratch.close()
    throw error
  }
}
