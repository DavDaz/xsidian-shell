import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createScratch } from '../src/adapters/scratch.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'

const commit = (root: string, message = 'c') => {
  git(root, 'add', '--all')
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', message)
}

const read = (folder: string, path: string) => readFileSync(join(folder, path), 'utf8')

/** A repository with one commit, then changed: a file modified, one added, one deleted. */
function changed() {
  const root = tempRepo({ 'a.txt': 'old\n', 'gone.txt': 'x\n', '.gitignore': 'node_modules\nignored.txt\n.env\n' })
  commit(root)
  write(root, 'a.txt', 'new\n')
  write(root, 'src/added.txt', 'added\n')
  rmSync(join(root, 'gone.txt'))
  write(root, 'ignored.txt', 'i\n')
  write(root, '.xsidian-shell/tasks/1/findings.json', '{}')
  return root
}

test('work holds the change and baseline the commit before it', async () => {
  const root = changed()

  const scratch = await createScratch(root)

  expect([read(scratch.work, 'a.txt'), read(scratch.work, 'src/added.txt')]).toEqual(['new\n', 'added\n'])
  expect(read(scratch.baseline, 'a.txt')).toBe('old\n')
  expect(existsSync(join(scratch.work, 'gone.txt'))).toBe(false)
  expect(existsSync(join(scratch.baseline, 'gone.txt'))).toBe(true)
  expect(existsSync(join(scratch.baseline, 'src/added.txt'))).toBe(false)
  expect([existsSync(join(scratch.work, 'ignored.txt')), existsSync(join(scratch.work, '.xsidian-shell'))]).toEqual([false, false])
  await scratch.close()
})

test('the copy has no remote and writing in it leaves the project alone', async () => {
  const root = changed()

  const scratch = await createScratch(root)
  write(scratch.work, 'a.txt', 'probe\n')

  expect(execFileSync('git', ['remote'], { cwd: scratch.work, encoding: 'utf8' })).toBe('')
  expect(read(root, 'a.txt')).toBe('new\n')
  await scratch.close()
})

test('closing removes the copy, and twice is no error', async () => {
  const scratch = await createScratch(changed())
  const folder = scratch.folder

  await scratch.close()
  await scratch.close()

  expect(existsSync(folder)).toBe(false)
})

test('files that may hold secrets are in neither copy, tracked or not', async () => {
  const root = tempRepo({ 'a.txt': 'a\n', 'config/server.pem': 'KEY\n' })
  commit(root)
  write(root, '.env', 'TOKEN=1\n')
  write(root, 'new.key', 'KEY\n')

  const scratch = await createScratch(root)

  for (const folder of [scratch.work, scratch.baseline]) {
    for (const path of ['config/server.pem', '.env', 'new.key']) expect(existsSync(join(folder, path))).toBe(false)
    // Nor do they look like files the change deleted.
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' })).toBe('')
  }
  await scratch.close()
})

test('baseline can be an earlier commit, and work keeps what was committed since', async () => {
  const root = tempRepo({ 'a.txt': '1\n' })
  commit(root, 'one')
  const from = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  write(root, 'a.txt', '2\n')
  commit(root, 'two')

  const scratch = await createScratch(root, { from })

  expect([read(scratch.baseline, 'a.txt'), read(scratch.work, 'a.txt')]).toEqual(['1\n', '2\n'])
  await scratch.close()
})

test('a repository without commits gives an empty baseline', async () => {
  const root = tempRepo({})
  write(root, 'a.txt', 'a\n')

  const scratch = await createScratch(root)

  expect(read(scratch.work, 'a.txt')).toBe('a\n')
  expect(existsSync(join(scratch.baseline, 'a.txt'))).toBe(false)
  await scratch.close()
})

test('installed dependencies are linked, not copied, and a package of the project points into the copy', async () => {
  const root = tempRepo({
    '.gitignore': 'node_modules\n',
    'api/index.js': 'x\n',
    'packages/shared/index.js': 'shared\n',
  })
  commit(root)
  write(root, 'api/node_modules/lib/index.js', 'lib\n')
  write(root, 'node_modules/.bin/tool', '#!/bin/sh\n')
  write(root, 'node_modules/@org/.keep', '')
  symlinkSync('../../packages/shared', join(root, 'node_modules/@org/shared'))

  const scratch = await createScratch(root)

  for (const folder of [scratch.work, scratch.baseline]) {
    expect(lstatSync(join(folder, 'api/node_modules')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(folder, 'api/node_modules/lib')).isSymbolicLink()).toBe(true)
    expect(read(folder, 'api/node_modules/lib/index.js')).toBe('lib\n')
    expect(read(folder, 'node_modules/.bin/tool')).toBe('#!/bin/sh\n')
    expect(realpathSync(join(folder, 'node_modules/@org/shared'))).toBe(join(folder, 'packages/shared'))
  }
  await scratch.close()
  expect(read(root, 'api/node_modules/lib/index.js')).toBe('lib\n')
})

test('a file of the copy is read, and nothing outside it or secret', async () => {
  const outside = tempDirectory()
  write(outside, 'x.txt', 'out')
  const scratch = await createScratch(changed())
  write(scratch.work, 'probe.test.js', 'test\n')
  write(scratch.work, '.env', 'S=1\n')
  symlinkSync(join(outside, 'x.txt'), join(scratch.work, 'link'))

  expect(await scratch.read('probe.test.js')).toBe('test\n')
  for (const path of ['missing', '../baseline/a.txt', '.env', 'link', 'src']) expect(await scratch.read(path)).toBeUndefined()
  await scratch.close()
})

test('commands get a clean environment with its home and temporary folder inside the copy', async () => {
  process.env.XSIDIAN_SHELL_SECRET = 'leak'
  const scratch = await createScratch(changed())

  expect(scratch.env.XSIDIAN_SHELL_SECRET).toBeUndefined()
  expect(scratch.env.HOME).toStartWith(scratch.folder)
  expect(scratch.env.TMPDIR).toStartWith(scratch.folder)
  expect(scratch.env.PATH).toBe(process.env.PATH)
  delete process.env.XSIDIAN_SHELL_SECRET
  await scratch.close()
})

test.each([
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
] as const)('%s removes the copy, though nothing runs in it', async (signal, code) => {
  const root = tempRepo({ 'a.ts': 'a\n' })
  const folder = tempDirectory()
  write(
    folder,
    'program.ts',
    `import { createScratch } from ${JSON.stringify(resolve(import.meta.dirname, '../src/adapters/scratch.ts'))}
console.log((await createScratch(${JSON.stringify(root)})).work)
setInterval(() => {}, 1000)
`,
  )
  const child = Bun.spawn([process.execPath, join(folder, 'program.ts')], { stdout: 'pipe', timeout: 20_000 })
  const { value } = await child.stdout.getReader().read()
  const work = new TextDecoder().decode(value).trim()
  expect(existsSync(work)).toBe(true)

  child.kill(signal)

  expect(await child.exited).toBe(code)
  expect(existsSync(work)).toBe(false)
})
