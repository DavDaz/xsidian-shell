import { describe, expect, test } from 'bun:test'
import { rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { GitProject, isSensitive } from '../src/adapters/git-project.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'

const SECRET = 'TOKEN_VALUE'

describe('sensitive files', () => {
  test.each([
    '.env',
    '.env.local',
    'api/.env',
    'prod.env',
    '.envs/prod',
    '.env/local',
    'certs/server.pem',
    'server.key',
    'id_rsa',
    'home/.ssh/config',
    '.aws/config',
    '.npmrc',
    'credentials',
    'config/secrets.yml',
    'service-account-prod.json',
    'PROD.ENV',
  ])('%s is sensitive', (path) => expect(isSensitive(path)).toBe(true))

  test.each(['src/env.ts', 'src/environment.ts', 'src/credentials.ts', 'docs/secrets.md', 'src/keys.ts'])(
    '%s is not sensitive',
    (path) => expect(isSensitive(path)).toBe(false),
  )

  test('are withheld from list, search and read even when tracked', async () => {
    const root = tempRepo({ '.env': SECRET, 'certs/a.pem': SECRET, 'app.ts': 'const app = 1\n' })
    const project = await GitProject.open(root)

    expect(await project.list()).toEqual({ files: ['app.ts'], total: 1, hidden: 2, excluded: 0, truncated: false })
    expect((await project.search(SECRET)).matches).toEqual([])
    expect(project.read('.env')).rejects.toThrow('not available')
    expect(project.read('certs/a.pem')).rejects.toThrow('not available')
  })
})

describe('paths', () => {
  test('rejects traversal and absolute paths outside the project', async () => {
    const outside = tempDirectory()
    write(outside, 'secret.txt', SECRET)
    const project = await GitProject.open(tempRepo({ 'a.ts': 'a' }))

    expect(project.read('../secret.txt')).rejects.toThrow('outside the project')
    expect(project.read(join(outside, 'secret.txt'))).rejects.toThrow('outside the project')
  })

  test('accepts relative and absolute paths inside the project', async () => {
    const root = tempRepo({ 'src/a.ts': 'content' })
    const project = await GitProject.open(root)

    expect((await project.read('./src/a.ts')).text).toBe('content')
    expect((await project.read(join(root, 'src/a.ts'))).path).toBe('src/a.ts')
  })

  test('hides symlinks that lead outside, to secrets, into .git or to ignored files', async () => {
    const outside = tempDirectory()
    write(outside, 'secret.txt', SECRET)
    const root = tempRepo({ '.env': SECRET, '.gitignore': 'ignored.txt\n' })
    write(root, 'ignored.txt', SECRET)
    symlinkSync(join(outside, 'secret.txt'), join(root, 'outside-link'))
    symlinkSync('.env', join(root, 'env-link'))
    symlinkSync('.git/config', join(root, 'git-link'))
    symlinkSync('ignored.txt', join(root, 'ignored-link'))
    const project = await GitProject.open(root)

    expect((await project.list()).files).toEqual(['.gitignore'])
    expect((await project.search(SECRET)).matches).toEqual([])
    expect((await project.search('repositoryformatversion')).matches).toEqual([])
    for (const link of ['outside-link', 'env-link', 'git-link', 'ignored-link']) {
      expect(project.read(link)).rejects.toThrow('not available')
    }
  })

  test('hides tracked files whose directory became a link to the outside', async () => {
    const outside = tempDirectory()
    write(outside, 'a.ts', SECRET)
    const root = tempRepo({ 'dir/a.ts': 'inside' })
    rmSync(join(root, 'dir'), { recursive: true })
    symlinkSync(outside, join(root, 'dir'))
    const project = await GitProject.open(root)

    expect((await project.search(SECRET)).matches).toEqual([])
    expect(project.read('dir/a.ts')).rejects.toThrow('not available')
  })

  test('follows a symlink to a visible project file', async () => {
    const root = tempRepo({ 'a.ts': 'content' })
    symlinkSync('a.ts', join(root, 'b.ts'))

    expect((await (await GitProject.open(root)).read('b.ts')).text).toBe('content')
  })
})

describe('list, search and read', () => {
  test('include untracked files and leave out ignored and deleted ones', async () => {
    const root = tempRepo({ '.gitignore': 'dist/\n', 'gone.ts': 'x' })
    write(root, 'new.ts', 'x')
    write(root, 'dist/out.js', 'x')
    rmSync(join(root, 'gone.ts'))

    const { files, hidden } = await (await GitProject.open(root)).list()

    expect(files.sort()).toEqual(['.gitignore', 'new.ts'])
    expect(hidden).toBe(0)
  })

  test('handle names with accents, spaces and colons', async () => {
    const name = 'naïve café page:1.ts'
    const project = await GitProject.open(tempRepo({ [name]: 'first\nneedle: here\n' }))

    expect((await project.list()).files).toEqual([name])
    expect((await project.search('needle')).matches).toEqual([{ path: name, line: 2, text: 'needle: here' }])
    expect((await project.read(name)).path).toBe(name)
  })

  test('search treats the text literally and returns nothing without matches', async () => {
    const project = await GitProject.open(tempRepo({ 'a.ts': '-e a.b\naxb\n' }))

    expect((await project.search('a.b')).matches).toHaveLength(1)
    expect((await project.search('-e')).matches).toHaveLength(1)
    expect((await project.search('missing')).matches).toEqual([])
    expect(project.search('')).rejects.toThrow('empty')
  })

  test('ignore color settings of the repository', async () => {
    const root = tempRepo({ 'a.ts': 'needle\n' })
    git(root, 'config', 'color.grep', 'always')

    expect((await (await GitProject.open(root)).search('needle')).matches).toHaveLength(1)
  })

  test('cut large results and say so', async () => {
    const project = await GitProject.open(tempRepo({ 'big.txt': 'needle\n'.repeat(150_000) }))

    const content = await project.read('big.txt')
    const found = await project.search('needle')

    expect([content.text.length, content.truncated]).toEqual([1_000_000, true])
    expect([found.matches.length, found.truncated]).toEqual([200, true])
  })

  test('refuse binary files', async () => {
    const root = tempRepo()
    write(root, 'image.bin', new Uint8Array([1, 0, 2]))

    expect((await GitProject.open(root)).read('image.bin')).rejects.toThrow('Binary file')
  })
})

describe('opening', () => {
  test('uses the repository root from a subdirectory', async () => {
    const root = tempRepo({ 'src/a.ts': 'a' })

    expect((await GitProject.open(join(root, 'src'))).root).toBe(root)
  })

  test('fails outside a repository', () => {
    expect(GitProject.open(tempDirectory())).rejects.toThrow('not inside a Git repository')
  })
})

describe('excluded paths', () => {
  const files = { '.agents/a.md': 'needle', 'web/.agents/b.md': 'needle', 'docs/old/c.md': 'needle', 'app.ts': 'needle' }

  test('are left out of list, search and read', async () => {
    const root = tempRepo(files)
    symlinkSync('.agents/a.md', join(root, 'link.md'))
    const project = await GitProject.open(root, async () => ['.agents', 'docs/old/'])

    expect(await project.list()).toMatchObject({ files: ['app.ts'], total: 1, hidden: 0, excluded: 4 })
    expect((await project.search('needle')).matches.map((match) => match.path)).toEqual(['app.ts'])
    for (const path of ['.agents/a.md', 'web/.agents/b.md', 'docs/old/c.md', 'link.md']) {
      expect(project.read(path)).rejects.toThrow('not available')
    }
  })

  test('match whole names only', async () => {
    const project = await GitProject.open(tempRepo({ 'a.agents/x': 'x', 'src/docs/old/y': 'y' }), async () => [
      '.agents',
      'docs/old',
    ])

    expect((await project.list()).total).toBe(2)
  })
})

describe('project questions', () => {
  test('exists is true only for visible files', async () => {
    const project = await GitProject.open(tempRepo({ 'src/a.ts': 'a', '.env': 'x' }))

    expect(await Promise.all(['src/a.ts', './src/a.ts', '.env', 'ghost.ts', '../a.ts'].map((path) => project.exists(path)))).toEqual(
      [true, true, false, false, false],
    )
  })

  test('its own folder is never part of the project', async () => {
    const root = tempRepo({ 'a.ts': 'needle' })
    write(root, '.xsidian-shell/tasks/1/findings.json', 'needle')
    const project = await GitProject.open(root)

    expect((await project.list()).files).toEqual(['a.ts'])
    expect((await project.search('needle')).matches.map((match) => match.path)).toEqual(['a.ts'])
    expect(project.read('.xsidian-shell/tasks/1/findings.json')).rejects.toThrow('not available')
  })
})

describe('search within one path', () => {
  const files = { 'a/[id].ts': 'needle\n', 'a/i.ts': 'needle\n', 'b.ts': 'x\nneedle\n', '.env': 'needle\n' }
  const paths = async (path: string) => (await (await GitProject.open(tempRepo(files))).search('needle', path)).matches

  test('gives only the lines of that file, its name taken literally', async () => {
    expect(await paths('b.ts')).toEqual([{ path: 'b.ts', line: 2, text: 'needle' }])
    expect((await paths('a/[id].ts')).map((match) => match.path)).toEqual(['a/[id].ts'])
  })

  test('takes a folder, and the root as everything', async () => {
    expect((await paths('a/')).map((match) => match.path).sort()).toEqual(['a/[id].ts', 'a/i.ts'])
    expect(await paths('.')).toHaveLength(3)
  })

  test('opens nothing that is hidden or outside', async () => {
    expect(await paths('.env')).toEqual([])
    expect(paths('../other')).rejects.toThrow('outside')
  })
})
