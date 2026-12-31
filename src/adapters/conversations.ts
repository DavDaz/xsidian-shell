// The only module that reads or writes the saved conversations of the screen: a file each, in a folder for each project,
// outside every project. It knows nothing of what a body holds.
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, open as openFile, readdir, rename, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'
import { withoutKeyShapes } from './bedrock-auth.ts'
import { privateFolder } from './credentials.ts'
import { DATA_FOLDER } from './task-store.ts'

/** The folder of them all, in that of xsidian-shell. The agent of the screen is kept out of it. */
export const CONVERSATIONS = 'conversations'

const KEPT_DAYS = 30
const KEPT = 20
/** How old a temporary file has to be to be what a killed save left, and not what another program is writing. */
const LEFT_MS = 60_000

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const ID = new RegExp(`^${UUID}$`)
const FILE = new RegExp(`^(${UUID})\\.json$`)
const LEFT = new RegExp(`^save-${UUID}\\.tmp$`)
const PROJECT = /^[0-9a-f]{32}$/

const projectName = (root: string) => createHash('sha256').update(root).digest('hex').slice(0, 32)

export interface SavedConversation {
  id: string
  title: string
  savedAt: string
}

/** Says of a text of a body, by the names that lead to it, that it is written as it is. */
export type Verbatim = (path: string[]) => boolean

/** A copy of plain data without what has the shape of a key, in any text of it, names of fields included. */
function withoutKeys<V>(value: V, verbatim: Verbatim): V {
  const taken = (one: unknown, path: string[]): unknown => {
    if (typeof one === 'string') return verbatim(path) ? one : withoutKeyShapes(one)
    if (Array.isArray(one)) return one.map((held, at) => taken(held, [...path, String(at)]))
    if (one === null || typeof one !== 'object') return one
    return Object.fromEntries(Object.entries(one).map(([name, held]) => [withoutKeyShapes(name), taken(held, [...path, name])]))
  }
  return taken(JSON.parse(JSON.stringify(value)), []) as V
}

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return undefined
  throw new XsidianError(`Cannot read the saved conversations: ${error.message}`)
}

/** What a file holds, unless there is none, or it is a link, a pipe or anything that cannot be read as a file. */
async function contents(path: string): Promise<string | undefined> {
  try {
    // Without waiting, so a pipe left there cannot hold the program.
    const handle = await openFile(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      return (await handle.stat()).isFile() ? await handle.readFile('utf8') : undefined
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
}

export interface Options<T> {
  home: string
  root: string
  body: z.ZodType<T>
  now?: () => Date
  /** Of the texts of a body. None, unless given. */
  verbatim?: Verbatim
}

export function openConversations<T>({ home, root, body, now = () => new Date(), verbatim = () => false }: Options<T>) {
  const data = join(home, DATA_FOLDER)
  const all = join(data, CONVERSATIONS)
  const mine = join(all, projectName(root))
  const Envelope = z.strictObject({ version: z.literal(1), id: z.string(), root: z.string(), savedAt: z.iso.datetime(), title: z.string(), body })

  /** The file in course, and what this program last wrote or read in it. */
  let current: { id: string; written: string } | undefined
  let queue: Promise<unknown> = Promise.resolve()

  /** One at a time, in the order they were asked for. */
  function inTurn<R>(work: () => Promise<R>): Promise<R> {
    const done = queue.then(work)
    queue = done.catch(() => {})
    return done
  }

  const fileOf = (id: string) => {
    if (!ID.test(id)) throw new XsidianError(`${JSON.stringify(id)} is not the id of a saved conversation`)
    return join(mine, `${id}.json`)
  }

  /** Whether the folder is there, and a real one: nothing is read or removed through a link. */
  async function there(path: string): Promise<boolean> {
    const found = await lstat(path).catch(missing)
    if (found && !found.isDirectory()) throw new XsidianError(`${path} is not a folder, so no conversation is read or written there`)
    return found !== undefined
  }

  async function reachable(): Promise<boolean> {
    // A linked data folder with no conversations in it is as good as none.
    if ((await lstat(data).catch(missing))?.isSymbolicLink() && !(await lstat(all).catch(missing))) return false
    return (await there(data)) && (await there(all))
  }

  /** What a file holds, when it is a conversation of the project of its folder, as this program writes them. */
  function recognised(source: string | undefined, id: string, project: string) {
    let json: unknown
    try {
      json = JSON.parse(source ?? '')
    } catch {
      return undefined
    }
    const result = Envelope.safeParse(json)
    if (!result.success || result.data.id !== id || projectName(result.data.root) !== project) return undefined
    return result.data
  }

  /** The conversations of a folder, newest first, and the files named as one that are not. */
  async function scan(path: string, project: string) {
    const found: SavedConversation[] = []
    const broken: string[] = []
    for (const name of (await readdir(path)).sort()) {
      const id = FILE.exec(name)?.[1]
      if (!id) continue
      const held = recognised(await contents(join(path, name)), id, project)
      if (held) found.push({ id, title: held.title, savedAt: held.savedAt })
      else broken.push(join(path, name))
    }
    return { saved: found.sort((a, b) => b.savedAt.localeCompare(a.savedAt)), broken }
  }

  async function write(title: string, value: unknown): Promise<void> {
    for (const path of [data, all, mine]) await privateFolder(path, 'the conversation can be saved')
    // Ours alone, so whatever others were given is taken back.
    for (const path of [all, mine]) if ((await lstat(path)).mode & 0o077) await chmod(path, 0o700)

    // Another program may have gone on with the file, or removed it.
    const kept = current && (await contents(fileOf(current.id))) === current.written ? current.id : undefined
    const id = kept ?? randomUUID()
    const source = `${JSON.stringify({ version: 1, id, root, savedAt: now().toISOString(), title, body: value })}\n`

    const temporary = join(mine, `save-${randomUUID()}.tmp`)
    try {
      const handle = await openFile(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(source)
        await handle.chmod(0o600)
        // On the disk before it takes the place of the last good one.
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temporary, fileOf(id))
    } finally {
      await rm(temporary, { force: true })
    }
    current = { id, written: source }
  }

  /** Deletes from a folder what is too old or one too many, and what a killed save left. Gives how many conversations. */
  async function tidyFolder(path: string, project: string): Promise<number> {
    const oldest = now().getTime() - KEPT_DAYS * 86_400_000
    const own = path === mine
    const { saved } = await scan(path, project)
    const gone = saved.filter(({ id, savedAt }, at) => !(own && id === current?.id) && (Date.parse(savedAt) < oldest || (own && at >= KEPT)))
    for (const { id } of gone) await rm(join(path, `${id}.json`), { force: true })

    for (const name of (await readdir(path)).filter((one) => LEFT.test(one))) {
      const found = await lstat(join(path, name)).catch(missing)
      // By the clock of the disk, as that is what dated the file.
      if (found && Date.now() - found.mtimeMs >= LEFT_MS) await rm(join(path, name), { force: true })
    }
    return gone.length
  }

  /** The body of one, and what makes it the file in course, for when what it holds could be taken. */
  function read(id: string): Promise<{ body: T; take(): void }> {
    return inTurn(async () => {
      const path = fileOf(id)
      const source = (await reachable()) && (await there(mine)) ? await contents(path) : undefined
      const held = recognised(source, id, projectName(root))
      if (!held) throw new XsidianError(`Cannot open ${path}: it is missing, broken or of another version, and is left as it is`)
      return { body: held.body, take: () => void inTurn(async () => void (current = { id, written: source! })) }
    })
  }

  return {
    read,
    /** The id of the file in course, as of the last thing that was waited for. */
    current: () => current?.id,

    /** Writes the file in course, or a new one. What is given is taken as it is now. */
    async save(title: string, value: T): Promise<void> {
      const taken = { title: withoutKeys(title, () => false), value: withoutKeys(value, verbatim) }
      return inTurn(async () => {
        await write(taken.title, taken.value).catch((error: Error) => {
          if (error instanceof XsidianError) throw error
          throw new XsidianError(`Cannot save the conversation in ${mine}: ${error.message}`)
        })
      })
    },

    /** Those of this project, newest first, and the files that are broken or of another version. */
    list(): Promise<{ saved: SavedConversation[]; broken: string[] }> {
      return inTurn(async () => ((await reachable()) && (await there(mine)) ? scan(mine, projectName(root)) : { saved: [], broken: [] }))
    },

    /** Gives what makes the file in course the one it is now, after writing in another. */
    hold(): () => void {
      const held = current
      return () => void inTurn(async () => void (current = held))
    },

    /** The body of one, which becomes the file in course. */
    async open(id: string): Promise<T> {
      const held = await read(id)
      held.take()
      return held.body
    },

    remove(id: string): Promise<void> {
      return inTurn(async () => {
        const path = fileOf(id)
        if ((await reachable()) && (await there(mine))) {
          await rm(path, { force: true }).catch((error: Error) => {
            throw new XsidianError(`Cannot remove ${path}: ${error.message}`)
          })
        }
        if (current?.id === id) current = undefined
      })
    },

    /** The next save uses another file. */
    startNew(): void {
      void inTurn(async () => void (current = undefined))
    },

    /** Deletes what is no longer kept, of every project for its age. Gives how many conversations. */
    tidy(): Promise<number> {
      return inTurn(async () => {
        if (!(await reachable())) return 0
        let removed = 0
        const failed: string[] = []
        for (const entry of await readdir(all, { withFileTypes: true })) {
          if (!entry.isDirectory() || !PROJECT.test(entry.name)) continue
          const path = join(all, entry.name)
          try {
            removed += await tidyFolder(path, entry.name)
            // Only an empty one goes.
            await rmdir(path).catch(() => {})
          } catch (error) {
            failed.push((error as Error).message)
          }
        }
        // Said once the others are done.
        if (failed.length > 0) throw new XsidianError(failed.join('; '))
        return removed
      })
    },
  }
}

export type Conversations<T> = ReturnType<typeof openConversations<T>>
