import { lstat, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { XsidianError } from '../core/errors.ts'

/** The only folder xsidian-shell writes in. */
export const DATA_FOLDER = '.xsidian-shell'

/** Creates the folder, or accepts it only when it is a real one and not a link. */
export async function folder(path: string): Promise<string> {
  await mkdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw new XsidianError(`Cannot create ${path}: ${error.message}`)
  })
  if (!(await lstat(path)).isDirectory()) throw new XsidianError(`${path} is not a folder, nothing was written`)
  return path
}

/** A task id is its start time. A number is added if that folder is taken. */
async function newTaskFolder(tasks: string, now: Date): Promise<string> {
  const id = now.toISOString().replace(/[-:Z]/g, '').replace(/[T.]/g, '-')

  for (let attempt = 1; ; attempt++) {
    const path = join(tasks, attempt === 1 ? id : `${id}-${attempt}`)
    try {
      await mkdir(path)
      return path
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException
      if (code !== 'EEXIST') throw new XsidianError(`Cannot create ${path}: ${message}`)
    }
  }
}

export async function saveFindings(root: string, findings: unknown, now = new Date()): Promise<string> {
  const tasks = await folder(join(await folder(join(root, DATA_FOLDER)), 'tasks'))
  const path = join(await newTaskFolder(tasks, now), 'findings.json')
  await writeFile(path, `${JSON.stringify(findings, null, 2)}\n`, { flag: 'wx' })
  return path
}
