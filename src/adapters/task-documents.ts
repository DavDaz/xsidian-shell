// Reads and writes the feature documents in odd/tasks/. A link is never followed.
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { XsidianError } from '../core/errors.ts'
import type { Documents } from '../core/project.ts'
import { folder } from './task-store.ts'

const FOLDER = ['odd', 'tasks']

export class TaskDocuments implements Documents {
  constructor(private readonly root: string) {}

  path(feature: string): string {
    return `${FOLDER.join('/')}/${feature}.md`
  }

  async list(): Promise<string[]> {
    const entries = await readdir(join(this.root, ...FOLDER), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw new XsidianError(`Cannot list ${FOLDER.join('/')}: ${error.message}`)
    })
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name.slice(0, -'.md'.length))
      .sort()
  }

  /** Anything with that name counts, so it is never written over. */
  async exists(feature: string): Promise<boolean> {
    return (await lstat(this.full(feature)).catch(() => undefined)) !== undefined
  }

  async read(feature: string): Promise<string> {
    const full = this.full(feature)
    if (!(await this.regular(full))) throw new XsidianError(`There is no ${this.path(feature)}`)
    return readFile(full, 'utf8')
  }

  async write(feature: string, text: string): Promise<void> {
    const full = this.full(feature)
    let parent = this.root
    for (const part of FOLDER) parent = await folder(join(parent, part))
    await this.regular(full)
    await writeFile(full, text)
  }

  private full(feature: string): string {
    if (!feature || feature.startsWith('.') || /[/\\]/.test(feature)) throw new XsidianError(`Not a feature name: ${feature}`)
    return join(this.root, ...FOLDER, `${feature}.md`)
  }

  /** False when there is nothing there. A link or anything that is not a plain file is refused. */
  private async regular(full: string): Promise<boolean> {
    const found = await lstat(full).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw new XsidianError(`Cannot open ${full}: ${error.message}`)
    })
    if (found && (!found.isFile() || found.nlink > 1)) throw new XsidianError(`${full} is a link or not a file`)
    return found !== undefined
  }
}
