import { XsidianError } from './errors.ts'
import type { Project } from './project.ts'

export interface Check {
  name: string
  ok: boolean
  detail: string
}

export interface DoctorDependencies {
  openProject(): Promise<Project>
  /** Returns the path of the config file, or undefined when defaults apply. */
  findConfig(root: string): Promise<string | undefined>
  /** Says which credential would be used, never what it is. */
  findCredential(root: string): Promise<string>
}

export async function runDoctor({ openProject, findConfig, findCredential }: DoctorDependencies): Promise<Check[]> {
  let project: Project
  try {
    project = await openProject()
  } catch (error) {
    return [failure('Git', error)]
  }

  return [
    { name: 'Git', ok: true, detail: `repository at ${project.root}` },
    await check('Config', async () => (await findConfig(project.root)) ?? 'no xsidian-shell.config.json, using defaults'),
    await check('Files', async () => {
      const { total, hidden, excluded } = await project.list()
      return `${total} visible, ${hidden} hidden for safety, ${excluded} excluded`
    }),
    await check('AWS', () => findCredential(project.root)),
  ]
}

async function check(name: string, run: () => Promise<string>): Promise<Check> {
  try {
    return { name, ok: true, detail: await run() }
  } catch (error) {
    return failure(name, error)
  }
}

/** Expected problems become a failed check; anything else is a bug and propagates. */
function failure(name: string, error: unknown): Check {
  if (!(error instanceof XsidianError)) throw error
  return { name, ok: false, detail: error.message }
}
