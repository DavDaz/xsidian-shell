// The only module that creates branches and commits. It never pushes, deletes or rewrites, and runs no hook.
import { access, constants, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { XsidianError } from '../core/errors.ts'
import type { History } from '../core/project.ts'
import { isSensitive, runGit } from './git-project.ts'

/** The hooks a normal commit would run. */
const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']

export class GitHistory implements History {
  constructor(private readonly root: string) {}

  async branch(): Promise<string | undefined> {
    return (await this.ask(['symbolic-ref', '--quiet', '--short', 'HEAD'])) || undefined
  }

  async isDefault(branch: string): Promise<boolean> {
    const remote = await this.ask(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    return remote ? remote === `origin/${branch}` : branch === 'main' || branch === 'master'
  }

  async hasBranch(name: string): Promise<boolean> {
    return (await this.ask(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])) !== ''
  }

  async startBranch(name: string): Promise<void> {
    await runGit(this.root, ['switch', '--quiet', '--create', name])
  }

  async blocker(): Promise<string | undefined> {
    try {
      await runGit(this.root, ['var', 'GIT_AUTHOR_IDENT'])
      await runGit(this.root, ['var', 'GIT_COMMITTER_IDENT'])
    } catch {
      return 'Git does not know who you are. Set user.name and user.email and run xsidian-shell again.'
    }
  }

  async isCommitted(path: string): Promise<boolean> {
    const status = await runGit(this.root, ['--literal-pathspecs', 'status', '--porcelain', '--ignored', '--', path])
    return status === '' && (await this.isTracked(path))
  }

  async startOf(path: string): Promise<string | undefined> {
    const log = ['--literal-pathspecs', 'log', '--diff-filter=A', '--no-renames', '--format=%H', '-1', '--', path]
    const added = (await runGit(this.root, log)).trim()
    if (!added) return undefined
    // The first commit of a repository has none before it.
    return (await this.ask(['rev-parse', '--verify', '--quiet', `${added}^`])) || added
  }

  async forkOf(ref?: string): Promise<string | undefined> {
    for (const name of ref === undefined ? ['refs/remotes/origin/HEAD', 'refs/heads/main', 'refs/heads/master'] : [ref]) {
      // It would be read as an option.
      if (name.startsWith('-')) continue
      const commit = await this.ask(['rev-parse', '--verify', '--quiet', `${name}^{commit}`])
      if (commit) return (await this.ask(['merge-base', commit, 'HEAD'])) || undefined
    }
  }

  async commit(paths: string[], message: string, body: string): Promise<void> {
    const secret = paths.filter(isSensitive)
    if (secret.length > 0) throw new XsidianError(`Not committed, as these files may hold secrets: ${secret.join(', ')}`)

    // Git refuses to add a path it finds neither on disk nor in the index.
    const present = await Promise.all(
      paths.map(async (path) => Boolean(await lstat(join(this.root, path)).catch(() => undefined)) || (await this.isTracked(path))),
    )
    const added = paths.filter((_, index) => present[index])
    if (added.length > 0) await runGit(this.root, ['--literal-pathspecs', 'add', '--all', '--force', '--', ...added])

    // A deletion staged before is in neither, but still has to be committed.
    const staged = await Promise.all(paths.map((path) => this.isStaged(path)))
    const known = paths.filter((_, index) => present[index] || staged[index])
    // Without paths, Git would commit the whole index.
    if (known.length === 0) throw new XsidianError(`Not committed, as there is nothing in: ${paths.join(', ')}`)

    const texts = ['-m', message, ...(body ? ['-m', body] : [])]
    await runGit(this.root, ['--literal-pathspecs', 'commit', '--quiet', ...texts, '--only', '--', ...known])
  }

  async skippedHooks(): Promise<string[]> {
    const folder = resolve(this.root, (await runGit(this.root, ['rev-parse', '--git-path', 'hooks'], { keepHooksPath: true })).trim())
    const runs = await Promise.all(
      COMMIT_HOOKS.map((name) =>
        access(join(folder, name), constants.X_OK).then(
          () => true,
          () => false,
        ),
      ),
    )
    return COMMIT_HOOKS.filter((_, index) => runs[index])
  }

  private async isTracked(path: string): Promise<boolean> {
    return (await runGit(this.root, ['--literal-pathspecs', 'ls-files', '-z', '--', path])) !== ''
  }

  private async isStaged(path: string): Promise<boolean> {
    return (await runGit(this.root, ['--literal-pathspecs', 'diff', '--cached', '--name-only', '--no-renames', '-z', '--', path])) !== ''
  }

  /** The answer of a command that exits with 1 when there is none. */
  private async ask(args: string[]): Promise<string> {
    return (await runGit(this.root, args, { noMatchExitCode: 1 })).trim()
  }
}
