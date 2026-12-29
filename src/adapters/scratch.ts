// The temporary copy of a project where a reviewer may run commands: `work` holds the change and `baseline`
// what was there before it. After gentle-shell's verifier. It is not a sandbox.
import { existsSync, rmSync } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink } from 'node:fs/promises'
import { constants, homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isOutside, isSensitive, runGit } from './git-project.ts'
import { DATA_FOLDER } from './task-store.ts'

/** Installed packages: linked into the copies, never copied. */
const DEPENDENCY_FOLDERS = new Set(['node_modules', '.venv', 'venv', 'vendor'])
const MAX_READ = 100_000

/** Toolchains and package caches found under the home by default: with `HOME` in the copy they would be lost. */
const TOOLCHAINS: Record<string, string> = {
  RUSTUP_HOME: '.rustup',
  CARGO_HOME: '.cargo',
  GOPATH: 'go',
  GOMODCACHE: '',
  GOROOT: '',
  JAVA_HOME: '',
  GRADLE_USER_HOME: '.gradle',
  DENO_DIR: '',
  PUB_CACHE: '.pub-cache',
  GEM_HOME: '',
  GEM_PATH: '',
  RBENV_ROOT: '.rbenv',
  PYENV_ROOT: '.pyenv',
  VOLTA_HOME: '.volta',
  ASDF_DATA_DIR: '.asdf',
  MISE_DATA_DIR: '.local/share/mise',
}

export interface Scratch {
  /** The temporary folder that holds everything. */
  folder: string
  work: string
  baseline: string
  /** For commands in the copy: nothing of the environment of xsidian-shell, such as credentials. */
  env: NodeJS.ProcessEnv
  /** A text file of `work`. Undefined when it is missing, outside it or may hold secrets. */
  read(path: string): Promise<string | undefined>
  /** Removes it all. */
  close(): Promise<void>
}

/** `from`: the commit `baseline` is at. The current one by default. */
export async function createScratch(root: string, { from }: { from?: string } = {}): Promise<Scratch> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'xsidian-shell-probe-')))
  const remove = () => rmSync(folder, { recursive: true, force: true })
  // A signal ends the program without closing. With a command running, its shell ends it, after killing the command.
  const interrupted = (signal: NodeJS.Signals) => {
    if (process.listenerCount(signal) === 0) process.exit(128 + constants.signals[signal])
  }
  process.once('exit', remove).once('SIGINT', interrupted).once('SIGTERM', interrupted).once('SIGHUP', interrupted)
  const close = async () => {
    process.off('exit', remove).off('SIGINT', interrupted).off('SIGTERM', interrupted).off('SIGHUP', interrupted)
    await rm(folder, { recursive: true, force: true })
  }

  try {
    const work = join(folder, 'work')
    const baseline = join(folder, 'baseline')
    const head = (await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { noMatchExitCode: 1 })).trim()

    for (const [copy, commit] of [
      [work, head],
      [baseline, from ?? head],
    ] as const) {
      await runGit(root, ['clone', '--quiet', '--shared', '--no-checkout', '--template=', '--', root, copy])
      await runGit(copy, ['remote', 'remove', 'origin'])
      if (commit) await runGit(copy, ['checkout', '--quiet', '--detach', commit])
    }
    await applyChanges(root, work, head)
    for (const copy of [work, baseline]) await removeSecrets(copy)
    await linkDependencies(root, [work, baseline])

    const env = await cleanEnvironment(folder)
    return { folder, work, baseline, env, read: (path) => readCopy(work, path), close }
  } catch (error) {
    await close()
    throw error
  }
}

const list = async (root: string, args: string[]) => (await runGit(root, args)).split('\0').filter(Boolean)

/** What is not committed: deletions first, as a file may have become a folder. */
async function applyChanges(root: string, work: string, head: string): Promise<void> {
  const [tracked, untracked] = await Promise.all([
    head ? list(root, ['diff', '--name-only', '--no-renames', '-z', head, '--']) : list(root, ['ls-files', '-z']),
    list(root, ['ls-files', '-z', '--others', '--exclude-standard']),
  ])
  const changed = [...new Set([...tracked, ...untracked])].filter((path) => !path.startsWith(`${DATA_FOLDER}/`) && !isSensitive(path))
  const found = await Promise.all(changed.map(async (path) => ({ path, stat: await lstat(join(root, path)).catch(() => undefined) })))

  for (const { path, stat } of found) {
    if (!stat) await rm(join(work, path), { recursive: true, force: true })
  }
  for (const { path, stat } of found) {
    // A folder here is another repository.
    if (!stat || stat.isDirectory()) continue
    const target = join(work, path)
    await rm(target, { recursive: true, force: true })
    await mkdir(dirname(target), { recursive: true })
    if (stat.isSymbolicLink()) await symlink(inCopy(await readlink(join(root, path)), root, work), target)
    else await copyFile(join(root, path), target)
  }
}

/** A path of the project, as it is in a copy of it. Others stay as they are. */
function inCopy(path: string, root: string, copy: string): string {
  if (!isAbsolute(path)) return path
  const inside = relative(root, path)
  return isOutside(inside) ? path : join(copy, inside)
}

/** Tracked files that may hold secrets are not handed to the reviewer either. */
async function removeSecrets(copy: string): Promise<void> {
  const secrets = (await list(copy, ['ls-files', '-z'])).filter(isSensitive)
  if (secrets.length === 0) return
  // So that Git does not show them as deleted.
  await runGit(copy, ['update-index', '--skip-worktree', '--', ...secrets])
  await Promise.all(secrets.map((path) => rm(join(copy, path), { force: true })))
}

/**
 * Each dependency folder Git ignores becomes a real folder whose entries link to the installed ones. A link to a
 * package of the project itself points into the copy. What a command writes through a link lands in the real one.
 */
async function linkDependencies(root: string, copies: string[]): Promise<void> {
  const ignored = await list(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
  const folders = ignored.filter((path) => path.endsWith('/') && DEPENDENCY_FOLDERS.has(basename(path)))
  for (const folder of folders) {
    for (const copy of copies) await mirror(root, copy, folder.replace(/\/$/, ''))
  }
}

async function mirror(root: string, copy: string, path: string): Promise<void> {
  const target = join(copy, path)
  if (existsSync(target)) return
  await mkdir(target, { recursive: true })

  for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
    const name = join(path, entry.name)
    // A scope holds packages, some of which may be the project's own.
    if (entry.isDirectory() && entry.name.startsWith('@')) {
      await mirror(root, copy, name)
      continue
    }
    let source = join(root, name)
    if (entry.isSymbolicLink()) {
      const real = await realpath(source).catch(() => undefined)
      const inside = real === undefined ? undefined : relative(root, real)
      const own = inside !== undefined && !isOutside(inside) && !inside.split(sep).some((part) => DEPENDENCY_FOLDERS.has(part))
      if (own) source = join(copy, inside!)
    }
    await symlink(source, join(copy, name))
  }
}

async function cleanEnvironment(folder: string): Promise<NodeJS.ProcessEnv> {
  const home = join(folder, 'home')
  const temporary = join(folder, 'tmp')
  await Promise.all([mkdir(home), mkdir(temporary)])

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: temporary,
    NODE_COMPILE_CACHE: join(folder, 'node-compile-cache'),
    NO_UPDATE_NOTIFIER: '1',
  }
  for (const [name, under] of Object.entries(TOOLCHAINS)) {
    const fallback = under && join(homedir(), under)
    if (process.env[name] !== undefined) env[name] = process.env[name]
    else if (fallback && existsSync(fallback)) env[name] = fallback
  }
  return env
}

async function readCopy(work: string, path: string): Promise<string | undefined> {
  const full = resolve(work, path)
  if (isSensitive(relative(work, full))) return undefined
  try {
    // Where it really is, so a link does not lead out.
    const inside = relative(work, await realpath(full))
    if (isOutside(inside) || isSensitive(inside)) return undefined
    const bytes = await readFile(full)
    if (bytes.length > MAX_READ || bytes.includes(0)) return undefined
    return bytes.toString('utf8')
  } catch {
    return undefined
  }
}
