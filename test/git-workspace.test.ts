import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { linkSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'

function commit(root: string): void {
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init')
}

const head = (root: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
const status = (root: string) => execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
const content = (root: string, path: string) => readFileSync(join(root, path), 'utf8')

async function open(files: Record<string, string>, exclude: string[] = []) {
  const root = tempRepo(files)
  commit(root)
  const load = async () => exclude
  const project = await GitProject.open(root, load)
  return { root, workspace: new GitWorkspace(project.root, load) }
}

describe('writing', () => {
  test('creates a file in new folders and edits a unique text', async () => {
    const { root, workspace } = await open({ 'a.ts': 'const a = 1\n' })

    await workspace.create('src/new/b.ts', 'export {}\n')
    await workspace.edit('a.ts', 'a = 1', 'a = $& 2')

    expect(content(root, 'src/new/b.ts')).toBe('export {}\n')
    expect(content(root, 'a.ts')).toBe('const a = $& 2\n')
  })

  test('does not overwrite with create', async () => {
    const { root, workspace } = await open({ 'a.ts': 'a' })

    expect(workspace.create('a.ts', 'b')).rejects.toThrow('already exists')
    expect(content(root, 'a.ts')).toBe('a')
  })

  test.each([
    ['missing', 'not found'],
    ['x', 'more than once'],
    ['', 'empty'],
  ])('edit refuses the text %p', async (from, message) => {
    const { workspace } = await open({ 'a.ts': 'x x' })

    expect(workspace.edit('a.ts', from, 'y')).rejects.toThrow(message)
  })

  test('edits a file with CRLF line ends', async () => {
    const { root, workspace } = await open({ 'a.txt': 'one\r\ntwo\r\n' })

    await workspace.edit('a.txt', 'one\ntwo', 'one\nthree')

    expect(content(root, 'a.txt')).toBe('one\r\nthree\r\n')
  })

  test('refuses to edit binary files and files that are not UTF-8', async () => {
    const { root, workspace } = await open({ 'keep.ts': 'k' })
    write(root, 'a.bin', new Uint8Array([97, 0, 98]))
    write(root, 'b.txt', new Uint8Array([97, 0xff]))

    expect(workspace.edit('a.bin', 'a', 'z')).rejects.toThrow('Binary')
    expect(workspace.edit('b.txt', 'a', 'z')).rejects.toThrow('UTF-8')
  })

  test.each([
    '../out.txt',
    '.git/hooks/pre-commit',
    'sub/.GIT/config',
    '.env',
    'certs/a.pem',
    '.claude/settings.json',
    '.Claude/settings.json',
    '.xsidian-shell/x.json',
    'xsidian-shell.config.json',
    'XSIDIAN-SHELL.config.json',
    'xsidian.config.json',
    'ignored/a.ts',
  ])('refuses %s', async (path) => {
    const { workspace } = await open({ '.gitignore': 'ignored/\n' }, ['.claude'])

    expect(workspace.create(path, 'x')).rejects.toThrow('Cannot write')
  })

  test('refuses links, in the file or in a folder of the path', async () => {
    const outside = tempDirectory()
    write(outside, 'o.txt', 'o')
    const { root, workspace } = await open({ 'a.ts': 'a' })
    symlinkSync(outside, join(root, 'folder'))
    symlinkSync(join(root, 'a.ts'), join(root, 'alias.ts'))
    linkSync(join(outside, 'o.txt'), join(root, 'hard.txt'))

    expect(workspace.create('folder/new.txt', 'x')).rejects.toThrow('link')
    expect(workspace.edit('alias.ts', 'a', 'b')).rejects.toThrow('link')
    expect(workspace.edit('hard.txt', 'o', 'b')).rejects.toThrow('link')
    expect(content(outside, 'o.txt')).toBe('o')
  })

  test('refuses a nested repository, whose changes the diff would miss', async () => {
    const { root, workspace } = await open({ 'keep.ts': 'k' })
    write(root, 'inner/x', 'x')
    git(join(root, 'inner'), 'init')

    expect(workspace.create('inner/a.ts', 'a')).rejects.toThrow('Cannot write')
  })
})

describe('changes and diff', () => {
  test('is clean after a commit, ignoring what xsidian-shell saved', async () => {
    const { root, workspace } = await open({ 'a.ts': 'a\n' })
    write(root, '.xsidian-shell/tasks/1/findings.json', '{}')

    expect(await workspace.changes()).toEqual([])
    expect(await workspace.diff()).toBe('')
  })

  test('includes edited and new files, without touching the index or HEAD', async () => {
    const { root, workspace } = await open({ 'a.ts': 'one\n' })
    const before = head(root)

    await workspace.changes()
    await workspace.edit('a.ts', 'one', 'two')
    await workspace.create('b.ts', 'fresh\n')

    expect(await workspace.changes()).toEqual(['a.ts', 'b.ts'])
    const diff = await workspace.diff()
    expect(diff).toContain('+two')
    expect(diff).toContain('+fresh')
    expect(head(root)).toBe(before)
    expect(status(root)).toBe(' M a.ts\n?? b.ts\n')
  })

  test('still shows changes that a command committed', async () => {
    const { root, workspace } = await open({ 'a.ts': 'one\n' })

    await workspace.changes()
    await workspace.edit('a.ts', 'one', 'two')
    git(root, 'add', '--all')
    commit(root)

    expect(await workspace.changes()).toEqual(['a.ts'])
    expect(await workspace.diff()).toContain('+two')
  })

  test('takes brackets in a file name literally', async () => {
    const { workspace } = await open({ 'app/[id]/a.ts': 'one\n', 'app/i/a.ts': 'i\n' })
    await workspace.changes()
    await workspace.edit('app/[id]/a.ts', 'one', 'two')
    await workspace.edit('app/i/a.ts', 'i', 'j')

    expect((await workspace.diff()).match(/^\+j$/gm)).toHaveLength(1)
  })

  test.each(['diff.noprefix', 'diff.mnemonicPrefix'])('names the files the same way when the person sets %s', async (setting) => {
    const { root, workspace } = await open({ 'a.ts': 'one\n' })
    git(root, 'config', setting, 'true')
    await workspace.changes()
    await workspace.edit('a.ts', 'one', 'two')
    await workspace.create('b.ts', 'fresh\n')

    const diff = await workspace.diff()

    expect(diff).toContain('--- a/a.ts\n+++ b/a.ts\n')
    expect(diff).toContain('--- /dev/null\n+++ b/b.ts\n')
  })

  test('works in a repository without commits', async () => {
    const root = tempRepo()
    const workspace = new GitWorkspace(root, async () => [])

    expect(await workspace.changes()).toEqual([])
    await workspace.create('a.ts', 'first\n')

    expect(await workspace.diff()).toContain('+first')
  })

  test('names a changed secret file without showing its content', async () => {
    const { root, workspace } = await open({ '.env': 'OLD\n' })
    await workspace.changes()
    write(root, '.env', 'TOKEN_VALUE\n')

    const diff = await workspace.diff()

    expect(diff).toContain('.env')
    expect(diff).not.toContain('TOKEN_VALUE')
  })
})

describe('the changes of a whole feature', () => {
  async function committed() {
    const { root, workspace } = await open({ 'a.ts': 'one\n', 'odd/tasks/x.md': 'plan\n' })
    const start = head(root).trim()
    write(root, 'a.ts', 'two\n')
    write(root, 'b.ts', 'new\n')
    write(root, 'odd/tasks/x.md', 'plan, done\n')
    git(root, 'add', '--all')
    commit(root)
    return { root, workspace, start }
  }

  test('a checkpoint at an older commit shows what changed since', async () => {
    const { workspace, start } = await committed()

    await workspace.checkpoint(start)

    expect(await workspace.changes()).toEqual(['a.ts', 'b.ts', 'odd/tasks/x.md'])
    const diff = await workspace.diff()
    expect(diff).toContain('+two')
    expect(diff).toContain('+new')
  })

  test('the diff can leave a file out', async () => {
    const { workspace, start } = await committed()
    await workspace.checkpoint(start)

    const diff = await workspace.diff(['odd/tasks/x.md'])

    expect(diff).toContain('+two')
    expect(diff).not.toContain('plan, done')
  })

  test('the next checkpoint starts at the current commit again', async () => {
    const { workspace, start } = await committed()
    await workspace.checkpoint(start)

    await workspace.checkpoint()

    expect(await workspace.changes()).toEqual([])
  })
})

test('looking back keeps what was written, even if it is ignored afterwards', async () => {
  const { root, workspace } = await open({ 'a.ts': 'one\n', '.gitignore': '' })
  const start = head(root).trim()
  await workspace.create('hidden.ts', 'secret door\n')
  write(root, '.gitignore', 'hidden.ts\n')

  await workspace.checkpoint(start)

  expect(await workspace.changes()).toContain('hidden.ts')
  expect(await workspace.diff()).toContain('+secret door')
})
