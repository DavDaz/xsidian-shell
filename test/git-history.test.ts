import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, rmSync } from 'node:fs'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'

const show = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

function repo(files: Record<string, string> = { 'a.ts': 'a\n' }): string {
  const root = tempRepo(files)
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  return root
}

function hook(root: string, path: string): void {
  write(root, path, '#!/bin/sh\ntouch HOOK-RAN\n')
  chmodSync(`${root}/${path}`, 0o755)
}

test('knows the branch and whether it is the default one', async () => {
  const root = repo()
  const history = new GitHistory(root)

  expect(await history.branch()).toBe('main')
  expect(await history.isDefault('main')).toBe(true)
  expect(await history.isDefault('feat/x')).toBe(false)
  git(root, 'switch', '--quiet', '--detach')
  expect(await history.branch()).toBeUndefined()
})

test('the default branch of the remote wins over the usual names', async () => {
  const root = repo()
  git(root, 'update-ref', 'refs/remotes/origin/develop', 'HEAD')
  git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop')

  const history = new GitHistory(root)

  expect(await history.isDefault('develop')).toBe(true)
  expect(await history.isDefault('main')).toBe(false)
})

test('starts a branch, also in a repository without commits', async () => {
  const root = tempDirectory()
  git(root, 'init')
  const history = new GitHistory(root)

  await history.startBranch('feat/x')

  expect(await history.branch()).toBe('feat/x')
})

test('says whether a branch exists', async () => {
  const history = new GitHistory(repo())

  expect([await history.hasBranch('main'), await history.hasBranch('feat/x')]).toEqual([true, false])
})

test('commits only the given files, with new and deleted ones, under literal names', async () => {
  const root = repo({ 'a.ts': 'a\n', 'gone.ts': 'g\n', '.gitignore': '.xsidian-shell/\n' })
  write(root, '[id].ts', 'new\n')
  write(root, 'a.ts', 'changed\n')
  write(root, 'other.ts', 'not mine\n')
  write(root, '.xsidian-shell/tasks/1/findings.json', '{}')
  rmSync(`${root}/gone.ts`)

  await new GitHistory(root).commit(['[id].ts', 'gone.ts', 'never-existed.ts'], 'feat: x', 'Task: T1 of odd/tasks/x.md')

  expect(show(root, 'show', '--name-status', '--format=%B', 'HEAD')).toBe(
    'feat: x\n\nTask: T1 of odd/tasks/x.md\n\n\nA\t[id].ts\nD\tgone.ts',
  )
  expect(show(root, 'status', '--porcelain')).toContain('other.ts')
})

test('does not commit a file that may hold secrets', async () => {
  const root = repo()
  write(root, '.env', 'KEY=1\n')
  write(root, 'a.ts', 'b\n')

  await expect(new GitHistory(root).commit(['a.ts', '.env'], 'feat: x', '')).rejects.toThrow('.env')
  expect(show(root, 'log', '--format=%s')).toBe('init')
  expect(show(root, 'diff', '--cached', '--name-only')).toBe('')
})

test('branches and commits run no hook of the project, and it says which ones it skipped', async () => {
  const root = repo()
  const names = ['pre-commit', 'commit-msg', 'post-commit', 'post-checkout', 'post-index-change']
  for (const name of names) hook(root, `.husky/${name}`)
  git(root, 'config', 'core.hooksPath', '.husky')
  write(root, 'a.ts', 'b\n')
  const history = new GitHistory(root)

  await history.startBranch('feat/x')
  await history.commit(['a.ts'], 'feat: x', '')

  expect(await Bun.file(`${root}/HOOK-RAN`).exists()).toBe(false)
  expect(await history.skippedHooks()).toEqual(['pre-commit', 'commit-msg', 'post-commit'])
})

test('a repository without hooks skips none', async () => {
  expect(await new GitHistory(repo()).skippedHooks()).toEqual([])
})

test('says when a commit cannot be made', async () => {
  const root = repo()
  expect(await new GitHistory(root).blocker()).toBeUndefined()

  git(root, 'config', 'user.name', '')
  expect(await new GitHistory(root).blocker()).toContain('user.name')
})

test('tells whether a file is as in the last commit', async () => {
  const root = repo()
  const history = new GitHistory(root)
  write(root, 'new.md', 'n\n')

  expect([await history.isCommitted('a.ts'), await history.isCommitted('new.md')]).toEqual([true, false])
  write(root, 'a.ts', 'b\n')
  expect(await history.isCommitted('a.ts')).toBe(false)
})

test('after a checkpoint, changes and diff start at the new commit', async () => {
  const root = repo()
  const workspace = new GitWorkspace(root, async () => [])
  await workspace.create('one.ts', '1\n')
  expect(await workspace.changes()).toEqual(['one.ts'])

  await new GitHistory(root).commit(['one.ts'], 'feat: one', '')
  await workspace.checkpoint()
  await workspace.create('two.ts', '2\n')

  expect(await workspace.changes()).toEqual(['two.ts'])
  expect(await workspace.diff()).not.toContain('one.ts')
})

test('what was already staged stays out of a commit of other files', async () => {
  const root = repo()
  write(root, 'staged.ts', 's\n')
  git(root, 'add', 'staged.ts')
  write(root, 'a.ts', 'b\n')

  await new GitHistory(root).commit(['a.ts'], 'feat: x', '')

  expect(show(root, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.ts')
  expect(show(root, 'diff', '--cached', '--name-only')).toBe('staged.ts')
})

test('commits a deletion that was already staged', async () => {
  const root = repo()
  git(root, 'rm', '--quiet', 'a.ts')

  await new GitHistory(root).commit(['a.ts'], 'feat: x', '')

  expect(show(root, 'show', '--name-status', '--format=', 'HEAD')).toBe('D\ta.ts')
})

test('never commits the whole index when no given file is known', async () => {
  const root = repo()
  write(root, 'staged.ts', 's\n')
  git(root, 'add', 'staged.ts')

  await expect(new GitHistory(root).commit(['never.ts'], 'feat: x', '')).rejects.toThrow('nothing')
  expect(show(root, 'log', '--format=%s')).toBe('init')
})

const commitAll = (root: string, message: string) => {
  git(root, 'add', '--all')
  git(root, 'commit', '--quiet', '-m', message)
}

test('a feature starts at the commit before the one that added its document', async () => {
  const root = repo()
  const start = show(root, 'rev-parse', 'HEAD')
  write(root, 'odd/tasks/x.md', 'plan\n')
  commitAll(root, 'plan')
  write(root, 'odd/tasks/x.md', 'plan, done\n')
  write(root, 'a.ts', 'b\n')
  commitAll(root, 'task')

  expect(await new GitHistory(root).startOf('odd/tasks/x.md')).toBe(start)
})

test('a document added again starts at its last addition', async () => {
  const root = repo()
  write(root, 'odd/tasks/x.md', 'old\n')
  commitAll(root, 'old plan')
  rmSync(`${root}/odd/tasks/x.md`)
  commitAll(root, 'remove')
  const start = show(root, 'rev-parse', 'HEAD')
  write(root, 'odd/tasks/x.md', 'new\n')
  commitAll(root, 'new plan')

  expect(await new GitHistory(root).startOf('odd/tasks/x.md')).toBe(start)
})

test('a document added by the first commit starts there, and one never committed nowhere', async () => {
  const root = repo({ 'odd/tasks/x.md': 'plan\n' })
  const history = new GitHistory(root)

  expect(await history.startOf('odd/tasks/x.md')).toBe(show(root, 'rev-parse', 'HEAD'))
  expect(await history.startOf('odd/tasks/y.md')).toBeUndefined()
})

test('forkOf gives the commit a branch left the default one at, or the one it shares with what is named', async () => {
  const root = tempRepo({ 'a.ts': '1\n' })
  const commit = (message: string) => git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', message)
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  commit('init')
  const start = show(root, 'rev-parse', 'HEAD')
  git(root, 'switch', '--quiet', '--create', 'feat/x')
  commit('one')
  const one = show(root, 'rev-parse', 'HEAD')
  commit('two')
  // The default branch goes on: what it got is not part of the change.
  git(root, 'switch', '--quiet', 'main')
  commit('other')
  git(root, 'switch', '--quiet', 'feat/x')
  const history = new GitHistory(root)

  expect(await history.forkOf()).toBe(start)
  expect(await history.forkOf('main')).toBe(start)
  expect(await history.forkOf('HEAD~1')).toBe(one)
  expect(await history.forkOf('nothing')).toBeUndefined()
  expect(await history.forkOf('--all')).toBeUndefined()
})
