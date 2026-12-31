// What the agent of the screen reads: any file or folder, ignored or outside the project, but none that may hold
// secrets and none that `exclude` names. It never writes. The other agents read through `GitProject` instead.
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { XsidianError } from '../core/errors.ts'
import { CONVERSATIONS } from './conversations.ts'
import { isExcluded, isOutside, isSensitive, runGit } from './git-project.ts'
import { DATA_FOLDER } from './task-store.ts'

const MAX_FILE_BYTES = 10_000_000
const MAX_WALKED = 200_000
const NEVER_WALKED = new Set(['.git', 'node_modules'])

/** The conversations saved by the screen, and nothing else of that folder. */
const SAVED = new RegExp(`(^|/)\\${DATA_FOLDER}/${CONVERSATIONS}(/|$)`)

/** What `isSensitive` does not name and gentle-shell also denies, and the environment of a process. */
const MORE_SECRETS = [
  /(^|\/)\.ssh(\/|$)/,
  /(^|\/)\.credentials(\/|$)/,
  /(^|\/)library\/keychains(\/|$)/,
  /(^|\/)\.config\/gh\/hosts\.ya?ml$/,
  /(^|\/)secrets(\/|$)/,
  /(^|\/)\.env($|[./_-])/,
  /(^|\/)\.envrc(\/|$)/,
  /(^|\/)auth\.json$/,
  /^\/proc\/.*\/environ$/,
  SAVED,
]

export function isSecret(path: string, folder: boolean): boolean {
  const shown = folder ? `${path}/` : path
  return isSensitive(shown) || MORE_SECRETS.some((pattern) => pattern.test(shown.toLowerCase()))
}

export interface Located {
  /** The path without links. */
  full: string
  folder: boolean
  /** Whether it is a regular file: a device or a pipe is not read. */
  file: boolean
}

export interface Entry {
  name: string
  folder: boolean
}

export interface Matches {
  /** As shown: from the folder searched, or the name of the file searched. */
  shown: string
  full: string
  /** Line number and text of each. */
  lines: [number, string][]
}

export interface Search {
  path: string
  pattern: string
  literal?: boolean
  ignoreCase?: boolean
  /** Which files, by their path from the folder searched. */
  wants?: (path: string) => boolean
}

/** A path as a model writes it: with `~`, or with the `@` of a mentioned file. */
export const expandPath = (path: string) => path.replace(/^@/, '').replace(/^~(?=$|\/)/, homedir())

/** A glob as fd and ripgrep read it: without `/` it matches names at any depth, and `!` negates. */
export function globMatcher(pattern: string, { smartCase = false } = {}): (path: string) => boolean {
  const negated = pattern.startsWith('!')
  const body = (negated ? pattern.slice(1) : pattern).replace(/^(\.\/)+/, '')
  const fold = smartCase && body === body.toLowerCase() ? (text: string) => text.toLowerCase() : (text: string) => text
  const glob = new Bun.Glob(body)

  return (path) => glob.match(fold(body.includes('/') ? path : basename(path))) !== negated
}

export function createOpenFiles(root: string, loadExclusions: (root: string) => Promise<readonly string[]>) {
  /** From the project root, or undefined for a path outside it. */
  const inside = (full: string) => {
    const name = relative(root, full)
    return isOutside(name) ? undefined : name
  }

  /** Why a path is not read. */
  function denial(full: string, folder: boolean, exclusions: readonly string[]): string | undefined {
    const name = inside(full)
    // A project is judged by the names inside it, wherever it is.
    // Those are closed by their full path, as the project may be one of their folders.
    if (isSecret(name ?? full, folder) || SAVED.test(full.toLowerCase())) return 'it may hold secrets'
    if (name === undefined) return undefined
    if (name.toLowerCase().split(sep)[0] === DATA_FOLDER) return `${DATA_FOLDER} belongs to xsidian-shell`
    if (name && isExcluded(name, exclusions)) return 'it is excluded'
    return undefined
  }


  async function locate(path: string): Promise<Located> {
    const given = resolve(root, expandPath(path))
    const exclusions = await loadExclusions(root)
    const check = (full: string, folder: boolean) => {
      const why = denial(full, folder, exclusions)
      if (why) throw new XsidianError(`Cannot read ${path}: ${why}`)
    }

    // Before the disk is asked, so what is not read does not even say whether it is there.
    check(given, false)
    try {
      const full = await realpath(given)
      const found = await stat(full)
      check(given, found.isDirectory())
      check(full, found.isDirectory())
      return { full, folder: found.isDirectory(), file: found.isFile() }
    } catch (error) {
      if (error instanceof XsidianError) throw error
      const { code, message } = error as NodeJS.ErrnoException
      throw new XsidianError(code === 'ENOENT' || code === 'ENOTDIR' ? `Path not found: ${path}` : `Cannot read ${path}: ${message}`)
    }
  }

  /** The names that are not excluded, of the files and folders of a folder. */
  async function entries(path: string): Promise<Entry[]> {
    const { full, folder } = await locate(path)
    if (!folder) throw new XsidianError(`Not a directory: ${path}`)

    const exclusions = await loadExclusions(root)
    const found = await readdir(full, { withFileTypes: true })
    const listed = await Promise.all(
      found.map(async (entry) => {
        const at = join(full, entry.name)
        const name = inside(at)
        if (name && isExcluded(name, exclusions)) return undefined
        const linked = entry.isSymbolicLink() && (await stat(at).catch(() => undefined))?.isDirectory()
        return { name: entry.name, folder: entry.isDirectory() || linked === true }
      }),
    )

    return listed.filter((entry) => entry !== undefined)
  }

  /** Whether Git ignores this folder of the project, or it is inside `.git`. */
  async function hidden(full: string): Promise<boolean> {
    const name = inside(full)
    if (!name) return false
    if (name.split(sep).includes('.git')) return true
    return (await runGit(root, ['check-ignore', '--', name], { noMatchExitCode: 1 })) !== ''
  }

  /** The files on disk under a folder, without going into links, `.git`, dependencies or what is not read. */
  async function walk(top: string, signal?: AbortSignal): Promise<string[]> {
    const exclusions = await loadExclusions(root)
    const paths: string[] = []
    const pending = ['']
    let seen = 0

    while (pending.length > 0 && seen < MAX_WALKED) {
      signal?.throwIfAborted()
      const folder = pending.pop()!
      // A folder the person may not open is skipped, as fd does.
      for (const entry of await readdir(join(top, folder), { withFileTypes: true }).catch(() => [])) {
        seen++
        const path = folder ? `${folder}/${entry.name}` : entry.name
        if (!entry.isDirectory()) paths.push(path)
        else if (!NEVER_WALKED.has(entry.name) && !denial(join(top, path), true, exclusions)) {
          paths.push(`${path}/`)
          pending.push(path)
        }
      }
    }

    return paths
  }

  return {
    locate,
    entries,

    /** The text of a file. */
    async text(path: string): Promise<string> {
      const { full, folder, file } = await locate(path)
      if (folder) throw new XsidianError(`Cannot read ${path}: it is a folder, use ls`)
      if (!file) throw new XsidianError(`Cannot read ${path}: it is not a file`)

      const handle = await open(full, 'r')
      try {
        // A file of /proc says it is empty, so it is read until it ends.
        const chunks: Buffer[] = []
        let length = 0
        for (;;) {
          const chunk = Buffer.alloc(1 << 16)
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, length)
          if (bytesRead === 0) break
          chunks.push(chunk.subarray(0, bytesRead))
          length += bytesRead
          if (length > MAX_FILE_BYTES) throw new XsidianError(`Cannot read ${path}: it is larger than 10MB, read parts of it with bash`)
        }
        const bytes = Buffer.concat(chunks)
        if (bytes.includes(0)) throw new XsidianError(`Binary file: ${path}`)
        return bytes.toString('utf8')
      } finally {
        await handle.close()
      }
    },

    /** The files and folders under a folder, as paths from it. Folders end in `/`. */
    async paths(path: string, signal?: AbortSignal): Promise<string[]> {
      const { full, folder } = await locate(path)
      if (!folder) throw new XsidianError(`Not a directory: ${path}`)
      if (inside(full) === undefined || (await hidden(full))) return walk(full, signal)

      const exclusions = await loadExclusions(root)
      const output = await runGit(full, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { signal })
      const found = new Set<string>()
      for (const file of output.split('\0').filter(Boolean)) {
        const at = join(full, file)
        const name = inside(at)!
        if (name.split(sep)[0] === DATA_FOLDER || isExcluded(name, exclusions)) continue
        // A tracked file may have been deleted.
        if (!(await lstat(at).catch(() => undefined))) continue
        found.add(file)
        // As fd, the folders are results too.
        for (let above = dirname(file); above !== '.'; above = dirname(above)) found.add(`${above}/`)
      }
      return [...found]
    },

    /** The lines that match, by file and in order. */
    async grep({ path, pattern, literal, ignoreCase, wants = () => true }: Search, signal?: AbortSignal): Promise<Matches[]> {
      const { full, folder, file } = await locate(path)
      if (!folder && !file) throw new XsidianError(`Cannot read ${path}: it is not a file`)

      const top = folder ? full : dirname(full)
      const outside = inside(full) === undefined
      // Only the files Git does not ignore, unless what is searched is itself ignored or a single file.
      const where = !folder
        ? ['--no-index', '--no-exclude-standard']
        : outside
          ? ['--no-index', '--exclude-standard']
          : (await hidden(full))
            ? ['--no-index', '--no-exclude-standard']
            : ['--untracked', '--no-recurse-submodules']

      const output = await runGit(
        top,
        [
          'grep',
          ...['-z', '-n', '-I', '--no-color', '--no-column', '--no-full-name'],
          literal ? '-F' : '-P',
          ...(ignoreCase ? ['-i'] : []),
          ...where,
          ...['-e', pattern],
          ...(folder ? [] : ['--', `:(literal)${basename(full)}`]),
        ],
        { noMatchExitCode: 1, signal },
      )

      const byFile = new Map<string, [number, string][]>()
      // Each record is `path NUL line NUL content LF`.
      for (const [, name = '', line, content = ''] of output.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)) {
        // As `find`, a search of a whole folder outside the project leaves dependencies out.
        if (folder && outside && name.split('/').includes('node_modules')) continue
        if (folder && !wants(name)) continue
        const lines = byFile.get(name) ?? byFile.set(name, []).get(name)!
        lines.push([Number(line), content.replace(/\r$/, '')])
      }

      const exclusions = await loadExclusions(root)
      const matches = await Promise.all(
        [...byFile].map(async ([shown, lines]) => {
          const at = join(top, shown)
          const real = await realpath(at).catch(() => undefined)
          if (!real || denial(at, false, exclusions) || denial(real, false, exclusions)) return undefined
          return { shown, full: at, lines }
        }),
      )
      return matches.filter((match) => match !== undefined).sort((a, b) => (a.shown < b.shown ? -1 : 1))
    },
  }
}

export type OpenFiles = ReturnType<typeof createOpenFiles>
