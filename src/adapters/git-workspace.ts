// The only module that edits project files. Every path is checked before it is written.
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { XsidianError } from '../core/errors.ts'
import type { Replacement, Workspace } from '../core/project.ts'
import { CONFIG_FILE, OLD_CONFIG_FILE } from './config.ts'
import { replaceAll } from './edit-match.ts'
import { isExcluded, isOutside, isSensitive, runGit } from './git-project.ts'
import { isSecret } from './open-files.ts'
import { DATA_FOLDER } from './task-store.ts'

export class GitWorkspace implements Workspace {
  private start?: Promise<string>
  /** Listed by `changes` even if a later edit of `.gitignore` hides them from Git. */
  private readonly written = new Set<string>()

  constructor(
    private readonly root: string,
    private readonly loadExclusions: (root: string) => Promise<readonly string[]>,
  ) {}

  async create(path: string, content: string): Promise<void> {
    const { name, full, exists } = await this.writable(path)
    if (exists) throw new XsidianError(`File already exists, edit it instead: ${path}`)

    await mkdir(resolve(full, '..'), { recursive: true })
    await writeFile(full, content, { flag: 'wx' })
    this.written.add(name)
  }

  async edit(path: string, from: string, to: string): Promise<void> {
    if (!from) throw new XsidianError('The text to replace is empty')
    const { name, full, exists } = await this.writable(path)
    if (!exists) throw new XsidianError(`File does not exist: ${path}`)

    const text = decode(await readFile(full), path)
    // Models write LF. A file with CRLF line ends keeps them.
    const crlf = !text.includes(from) && text.includes('\r\n')
    const [before, after] = crlf ? [from, to].map((part) => part.replace(/\r?\n/g, '\r\n')) : [from, to]

    const at = text.indexOf(before!)
    if (at === -1) throw new XsidianError(`Text not found in ${path}`)
    if (text.indexOf(before!, at + 1) !== -1) {
      throw new XsidianError(`Text appears more than once in ${path}, include more of its surroundings`)
    }

    await writeFile(full, text.slice(0, at) + after + text.slice(at + before!.length))
    this.written.add(name)
  }

  async replace(path: string, edits: readonly Replacement[]): Promise<void> {
    const { name, full, exists } = await this.writableByTheScreen(path)
    if (!exists) throw new XsidianError(`File does not exist: ${path}`)

    await writeFile(full, replaceAll(decode(await readFile(full), path), edits, path))
    this.written.add(name)
  }

  async write(path: string, content: string): Promise<void> {
    const { name, full } = await this.writableByTheScreen(path)

    await mkdir(resolve(full, '..'), { recursive: true })
    await writeFile(full, content)
    this.written.add(name)
  }

  async checkpoint(from?: string): Promise<void> {
    this.start = from === undefined ? undefined : Promise.resolve(from)
    // Looking further back, what was written still counts.
    if (from === undefined) this.written.clear()
  }

  async changes(): Promise<string[]> {
    const base = await this.base()
    const [tracked, untracked] = await Promise.all([this.names(['diff', '--name-only', '--no-renames', base, '--']), this.untracked()])

    const all = new Set([...tracked, ...untracked, ...this.written])
    return [...all].filter((path) => !path.startsWith(`${DATA_FOLDER}/`)).sort()
  }

  async diff(except: string[] = []): Promise<string> {
    const names = (await this.changes()).filter((name) => !except.includes(name))
    if (names.length === 0) return ''

    const base = await this.base()
    const tracked = new Set(await this.names(['diff', '--name-only', '--no-renames', base, '--']))
    // The prefixes are given because `diff.noprefix` and `diff.mnemonicPrefix` of the person change them.
    const options = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/']

    const parts = await Promise.all(
      names.map(async (name) => {
        if (isSensitive(name)) return `(${name} changed, its content is not shown)\n`
        // Literal: `[id]` in a file name is not a pattern.
        if (tracked.has(name)) return runGit(this.root, ['--literal-pathspecs', 'diff', ...options, base, '--', name])
        // A new file is compared with nothing, so the index is left alone. Git answers 1 when they differ.
        return runGit(this.root, ['diff', ...options, '--no-index', '--', '/dev/null', name], { noMatchExitCode: 1 })
      }),
    )

    return parts.join('')
  }

  /** The commit to compare with. In a repository without commits, the empty tree. */
  private base(): Promise<string> {
    this.start ??= runGit(this.root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
      .catch(() => runGit(this.root, ['hash-object', '-t', 'tree', '/dev/null']))
      .then((hash) => hash.trim())
    return this.start
  }

  private async names(args: string[]): Promise<string[]> {
    const output = await runGit(this.root, [...args.slice(0, -1), '-z', args.at(-1)!])
    return output.split('\0').filter(Boolean)
  }

  private async untracked(): Promise<string[]> {
    const output = await runGit(this.root, ['ls-files', '-z', '--others', '--exclude-standard'])
    return output.split('\0').filter(Boolean)
  }

  /** Its agent is not given a secret to read, so it does not write over one. */
  private async writableByTheScreen(path: string) {
    const checked = await this.writable(path)
    if (isSecret(checked.name, false)) throw new XsidianError(`Cannot write ${path}: it may hold secrets`)
    return checked
  }

  /** The checked path, or an error that says why xsidian-shell will not write it. */
  private async writable(path: string): Promise<{ name: string; full: string; exists: boolean }> {
    const name = relative(this.root, resolve(this.root, path))
    const refuse = (why: string) => new XsidianError(`Cannot write ${path}: ${why}`)
    if (!name || isOutside(name)) throw refuse('it is outside the project')

    // Compared in lower case: some disks do not tell `.Git` from `.git`.
    const lower = name.toLowerCase()
    const parts = lower.split(sep)
    if (parts.includes('.git')) throw refuse('it is inside .git')
    if (parts[0] === DATA_FOLDER) throw refuse(`${DATA_FOLDER} belongs to xsidian-shell`)
    if (lower === CONFIG_FILE || lower === OLD_CONFIG_FILE) throw refuse('it is the configuration of xsidian-shell')
    if (isSensitive(lower)) throw refuse('it may hold secrets')
    const exclusions = await this.loadExclusions(this.root)
    if (isExcluded(lower, exclusions.map((entry) => entry.toLowerCase()))) throw refuse('it is excluded')

    let full = this.root
    let exists = true
    for (const [index, part] of name.split(sep).entries()) {
      full = join(full, part)
      const found = await lstat(full).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined
        throw refuse(error.message)
      })
      if (!found) {
        exists = false
        continue
      }
      if (found.isSymbolicLink() || (found.isFile() && found.nlink > 1)) throw refuse('it goes through a link')

      const last = index === name.split(sep).length - 1
      if (last && !found.isFile()) throw refuse('it is not a file')
      if (!last && (await lstat(join(full, '.git')).catch(() => undefined))) throw refuse('it is in another repository')
    }

    // Exit code 1 means "not ignored". An ignored file would be missing from the diff.
    const ignored = await runGit(this.root, ['check-ignore', '--', name], { noMatchExitCode: 1 })
    if (ignored) throw refuse('Git ignores it')

    return { name, full, exists }
  }
}

function decode(bytes: Uint8Array, path: string): string {
  if (bytes.includes(0)) throw new XsidianError(`Binary file: ${path}`)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new XsidianError(`Not a UTF-8 file: ${path}`)
  }
}
