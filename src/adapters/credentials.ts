// The only module that reads or writes the keys saved with /login. They are the person's, for every project, and apart
// from settings.json, which /model rewrites whole.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'
import { DATA_FOLDER, folder } from './task-store.ts'

export const KEY_FILE = 'credentials.json'

/** Visible ASCII: anything else cannot go in a header, and the error of trying would write the whole key. */
export const KEY_TEXT = /^[\x21-\x7e]+$/

const Credentials = z.strictObject({
  bedrock: z.strictObject({ key: z.string().regex(KEY_TEXT), saved: z.iso.date() }).optional(),
})

/** `saved`: the day it was saved, as year-month-day. */
export interface SavedKey {
  key: string
  saved: string
}

const AGAIN = '/login (xsidian-shell login outside the screen) saves a new one, and /logout removes the file'

/** The folder is not followed when it is a link, though one with no key in it is as good as none. Gives whether it is there. */
async function there(home: string): Promise<boolean> {
  const path = join(home, DATA_FOLDER)
  const found = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw new XsidianError(`Cannot read ${path}: ${error.message}`)
  })
  if (found?.isSymbolicLink() && !(await lstat(join(path, KEY_FILE)).catch(() => undefined))) return false
  if (found && !found.isDirectory()) throw new XsidianError(`${path} is not a folder, so no key is read or written there`)
  return found !== undefined
}

/** How old one has to be to be what a save that was killed left, and not what another program is writing. */
const LEFT_MS = 60_000

/** What a save that was killed left holds a key too. Gives how many there were. */
async function removeLeft(data: string, age = 0): Promise<number> {
  const old = async (name: string) => {
    if (age === 0) return true
    const found = await lstat(join(data, name)).catch(() => undefined)
    return found !== undefined && Date.now() - found.mtimeMs >= age
  }
  const named = (await readdir(data)).filter((name) => /^credentials-.*\.key$/.test(name))
  const olds = await Promise.all(named.map(old))
  const left = named.filter((_, index) => olds[index])
  await Promise.all(left.map((name) => rm(join(data, name), { force: true })))
  return left.length
}

export async function loadKey(home: string): Promise<SavedKey | undefined> {
  if (!(await there(home))) return undefined
  const path = join(home, DATA_FOLDER, KEY_FILE)

  let source: string
  try {
    // Without waiting, so a pipe left there cannot hold the program.
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const found = await handle.stat()
      if (!found.isFile()) throw new XsidianError(`${path} is not a file: ${AGAIN}`)
      if (found.mode & 0o077) throw new XsidianError(`Others can read ${path}: run chmod 600 on it, or else ${AGAIN}`)
      source = await handle.readFile('utf8')
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof XsidianError) throw error
    const { code, message } = error as NodeJS.ErrnoException
    if (code === 'ENOENT') return undefined
    throw new XsidianError(code === 'ELOOP' ? `${path} is a link, so it is not read: ${AGAIN}` : `Cannot read ${path}: ${message}`)
  }

  let json: unknown
  try {
    json = JSON.parse(source)
  } catch {
    json = undefined
  }
  // Nothing of what it holds is said: any part of it may be a key.
  const result = Credentials.safeParse(json)
  if (!result.success) throw new XsidianError(`${path} is not as xsidian-shell writes it: ${AGAIN}`)
  return result.data.bedrock
}

/** A folder of the person's: made for them alone, never a link, and one others can write to loses that permission. */
export async function privateFolder(path: string, then: string): Promise<void> {
  const made = await mkdir(path, { mode: 0o700 }).then(
    () => true,
    () => false,
  )
  // A strict umask may have taken from the owner too.
  if (made) await chmod(path, 0o700)
  await folder(path)
  // Who may write in the folder may swap the file. Taken away rather than refused, as a umask of 002 makes such folders.
  const { mode } = await lstat(path)
  if (mode & 0o022) {
    await chmod(path, mode & 0o7755).catch(() => {
      throw new XsidianError(`Others can write to ${path}: run chmod go-w on it, then ${then}`)
    })
  }
}

/** Never with a wider mode than it ends with, and never through what is at the path: it is written apart and renamed. */
export async function saveKey(home: string, key: string, saved: string): Promise<void> {
  const data = join(home, DATA_FOLDER)
  await privateFolder(data, 'log in again')
  await removeLeft(data, LEFT_MS)

  // Named so that the agent reads it no more than the file, should the program end before it is renamed.
  const temporary = join(data, `credentials-${randomUUID()}.key`)
  try {
    await writeFile(temporary, `${JSON.stringify(Credentials.parse({ bedrock: { key, saved } }), null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    await chmod(temporary, 0o600)
    await rename(temporary, join(data, KEY_FILE))
  } finally {
    await rm(temporary, { force: true })
  }
}

/** Whether there was one to remove. */
export async function removeKey(home: string): Promise<boolean> {
  if (!(await there(home))) return false
  const left = await removeLeft(join(home, DATA_FOLDER))
  const path = join(home, DATA_FOLDER, KEY_FILE)
  if (!(await lstat(path).catch(() => undefined))) return left > 0
  await rm(path).catch((error: Error) => {
    throw new XsidianError(`Cannot remove ${path}: ${error.message}`)
  })
  return true
}
