import { execFile } from 'node:child_process'
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { XsidianError } from '../core/errors.ts'
import type { FileContent, FileListing, Project, SearchResult } from '../core/project.ts'
import { DATA_FOLDER } from './task-store.ts'

const run = promisify(execFile)

const MAX_FILES = 2000
const MAX_MATCHES = 200
const MAX_MATCH_LENGTH = 500
/** What is read of one file. The tools hand it over some lines at a time. */
const MAX_FILE_BYTES = 1_000_000
const MAX_GIT_OUTPUT = 64 * 1024 * 1024

/** Files that may hold secrets. Applies to list, search and read, even when tracked by Git. */
const SENSITIVE = [
  /(^|\/)\.env/,
  /\.env$/,
  /(^|\/)\.(ssh|aws|gnupg)\//,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/,
  /(^|\/)\.(npmrc|netrc|pypirc|git-credentials|htpasswd)$/,
  /(^|\/)(credentials|secrets)(\.(json|ya?ml|toml|ini|txt))?$/,
  /(^|\/)service[-_]?account[^/]*\.json$/,
]

export function isSensitive(path: string): boolean {
  const lower = path.toLowerCase()
  return SENSITIVE.some((pattern) => pattern.test(lower))
}

type Inspection = { status: 'visible'; realPath: string } | { status: 'hidden' | 'excluded' | 'missing' }

/** Loads the excluded paths of a repository. It runs on each operation, so a broken config fails closed. */
type LoadExclusions = (root: string) => Promise<readonly string[]>

/** An entry with a slash is a path from the root; a bare name matches at any depth. */
export function isExcluded(path: string, entries: readonly string[]): boolean {
  return entries.some((entry) => {
    const name = entry.replace(/\/+$/, '')
    return name.includes('/') ? `${path}/`.startsWith(`${name}/`) : `/${path}/`.includes(`/${name}/`)
  })
}

export class GitProject implements Project {
  private constructor(
    readonly root: string,
    private readonly loadExclusions: LoadExclusions,
  ) {}

  static async open(directory: string, loadExclusions: LoadExclusions = async () => []): Promise<GitProject> {
    try {
      const { stdout } = await run('git', ['rev-parse', '--show-toplevel'], { cwd: directory })
      return new GitProject(await realpath(stdout.replace(/\n$/, '')), loadExclusions)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new XsidianError('Git is not installed')
      throw new XsidianError(`${directory} is not inside a Git repository`)
    }
  }

  async list(): Promise<FileListing> {
    const { visible, hidden, excluded } = await this.scan()
    return {
      files: visible.slice(0, MAX_FILES),
      total: visible.length,
      hidden,
      excluded,
      truncated: visible.length > MAX_FILES,
    }
  }

  async search(text: string, path?: string): Promise<SearchResult> {
    if (!text) throw new XsidianError('The search text is empty')
    const within = path === undefined ? '' : this.nameOf(path)
    if (isOutside(within)) throw new XsidianError(`Path is outside the project: ${path}`)

    const { visible } = await this.scan()
    const allowed = new Set(visible)
    const output = await this.git(
      [
        '--literal-pathspecs',
        'grep',
        ...['-z', '-n', '-I', '-F', '--untracked', '--no-color', '--no-column', '--no-recurse-submodules'],
        ...['-e', text],
        ...(within ? ['--', within] : []),
      ],
      { noMatchExitCode: 1 },
    )

    const matches: SearchResult['matches'] = []
    let truncated = false

    // Each record is `path NUL line NUL content LF`.
    for (const [, path = '', line, content = ''] of output.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)) {
      if (!allowed.has(path)) continue
      if (matches.length === MAX_MATCHES) {
        truncated = true
        break
      }
      truncated ||= content.length > MAX_MATCH_LENGTH
      matches.push({ path, line: Number(line), text: content.slice(0, MAX_MATCH_LENGTH) })
    }

    return { matches, truncated }
  }

  async exists(path: string): Promise<boolean> {
    const name = this.nameOf(path)
    return !isOutside(name) && (await this.lookup(name)).status === 'visible'
  }

  async read(path: string): Promise<FileContent> {
    const name = this.nameOf(path)
    if (isOutside(name)) throw new XsidianError(`Path is outside the project: ${path}`)

    const inspection = await this.lookup(name)
    if (inspection.status !== 'visible') throw new XsidianError(`File is not available: ${path}`)

    const handle = await open(inspection.realPath, 'r')
    try {
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
      let length = 0
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
        if (bytesRead === 0) break
        length += bytesRead
      }

      const bytes = buffer.subarray(0, Math.min(length, MAX_FILE_BYTES))
      if (bytes.includes(0)) throw new XsidianError(`Binary file: ${path}`)

      return { path: name, text: bytes.toString('utf8'), truncated: length > MAX_FILE_BYTES }
    } finally {
      await handle.close()
    }
  }

  private nameOf(path: string): string {
    return relative(this.root, resolve(this.root, path))
  }

  private async lookup(name: string): Promise<Inspection> {
    const files = await this.gitFiles()
    return files.has(name) ? this.inspect(name, files, await this.loadExclusions(this.root)) : { status: 'missing' }
  }

  private async scan() {
    const files = await this.gitFiles()
    const exclusions = await this.loadExclusions(this.root)
    const inspections = await Promise.all(
      [...files].map(async (name) => ({ name, status: (await this.inspect(name, files, exclusions)).status })),
    )

    return {
      visible: inspections.filter((file) => file.status === 'visible').map((file) => file.name),
      hidden: inspections.filter((file) => file.status === 'hidden').length,
      excluded: inspections.filter((file) => file.status === 'excluded').length,
    }
  }

  /**
   * A file is visible when neither its name nor its symlink target is sensitive, and the
   * target is itself a project file. That keeps links away from `.git/` and ignored files.
   */
  private async inspect(name: string, files: Set<string>, exclusions: readonly string[]): Promise<Inspection> {
    let realPath: string
    try {
      realPath = await realpath(resolve(this.root, name))
      if (!(await stat(realPath)).isFile()) return { status: 'missing' }
    } catch {
      return { status: 'missing' }
    }

    const target = relative(this.root, realPath)
    const safe = !isSensitive(name) && !isSensitive(target) && files.has(target)
    if (!safe) return { status: 'hidden' }

    const excluded = isExcluded(name, exclusions) || isExcluded(target, exclusions)
    return excluded ? { status: 'excluded' } : { status: 'visible', realPath }
  }

  /** Tracked and untracked files that Git does not ignore. */
  private async gitFiles(): Promise<Set<string>> {
    const output = await this.git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    // xsidian-shell never reads back what it wrote, even if Git does not ignore it.
    return new Set(output.split('\0').filter((path) => path && !path.startsWith(`${DATA_FOLDER}/`)))
  }

  private git(args: string[], options?: { noMatchExitCode?: number }): Promise<string> {
    return runGit(this.root, args, options)
  }
}

/** Runs Git without a shell. `noMatchExitCode` is an exit code that is an answer, not a failure. */
export async function runGit(
  root: string,
  args: string[],
  { noMatchExitCode, keepHooksPath, signal }: { noMatchExitCode?: number; keepHooksPath?: boolean; signal?: AbortSignal } = {},
): Promise<string> {
  try {
    // fsmonitor and hooks are repository settings that can run an arbitrary command.
    // `keepHooksPath` is only for asking where the hooks are, never for a command that runs them.
    const safe = ['-c', 'core.fsmonitor=false', ...(keepHooksPath ? [] : ['-c', 'core.hooksPath=/dev/null'])]
    const { stdout } = await run('git', [...safe, ...args], { cwd: root, maxBuffer: MAX_GIT_OUTPUT, signal })
    return stdout
  } catch (error) {
    const { code, stderr, stdout } = error as { code?: number | string; stderr?: string; stdout?: string }
    if (noMatchExitCode !== undefined && code === noMatchExitCode) return stdout ?? ''
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new XsidianError('Too many results, narrow the search')
    throw new XsidianError(`git ${args[0]} failed: ${stderr?.trim() || (error as Error).message}`)
  }
}

export function isOutside(path: string): boolean {
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)
}
