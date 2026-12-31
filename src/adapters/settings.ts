// What the person chose on the screen, for every project. It is theirs: nothing of a project says anything here.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'
import { CompactAt } from './config.ts'
import { DATA_FOLDER, folder } from './task-store.ts'

const Settings = z.strictObject({
  model: z.string().min(1).optional(),
  compactAt: CompactAt.optional(),
  /** Absent means they are saved. */
  saveConversations: z.boolean().optional(),
})

export type Settings = z.infer<typeof Settings>

const file = (home: string) => join(home, DATA_FOLDER, 'settings.json')

export async function loadSettings(home: string): Promise<Settings> {
  const path = file(home)
  let source: string
  try {
    source = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new XsidianError(`Cannot read ${path}: ${(error as Error).message}`)
  }

  let json: unknown
  try {
    json = JSON.parse(source)
  } catch {
    throw new XsidianError(`${path} is not valid JSON`)
  }

  const result = Settings.safeParse(json)
  if (!result.success) throw new XsidianError(`Invalid ${path}:\n${z.prettifyError(result.error)}`)
  return result.data
}

export async function saveSettings(home: string, settings: Settings): Promise<void> {
  await folder(join(home, DATA_FOLDER))
  await writeFile(file(home), `${JSON.stringify(Settings.parse(settings), null, 2)}\n`)
}

/** Changes only what is named: undefined forgets it. */
export async function changeSettings(home: string, changes: { [Key in keyof Settings]: Settings[Key] | undefined }): Promise<void> {
  await saveSettings(home, { ...(await loadSettings(home)), ...changes })
}
