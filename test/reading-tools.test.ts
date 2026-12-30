import { describe, expect, test } from 'bun:test'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createOpenFiles } from '../src/adapters/open-files.ts'
import { createReadingTools } from '../src/adapters/strands/coding-tools/reading.ts'
import { tempDirectory, tempRepo, write } from './temp-repo.ts'

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n')

function open(exclude: string[] = ['private']) {
  const root = tempRepo({
    '.gitignore': 'dist/\n.env\n',
    'src/a.ts': 'const needle = 1\nconst other = 2\n',
    'src/deep/b.ts': 'export const Needle = 3\n',
    'docs/c.md': 'no match here\n',
    'private/d.ts': 'needle in an excluded file\n',
  })
  write(root, 'dist/out.js', 'built needle\n')
  write(root, '.env', 'TOKEN=needle\n')
  write(root, 'new.ts', 'untracked needle\n')
  write(root, '.xsidian-shell/tasks/1/findings.json', 'needle')
  symlinkSync(join(root, '.env'), join(root, 'src/link.txt'))

  const outside = tempDirectory()
  write(outside, 'notes.txt', 'outside needle\n')
  write(outside, 'auth.json', 'needle')
  write(outside, '.ssh/config', 'needle')
  write(outside, 'node_modules/x/index.js', 'needle')

  const tools = createReadingTools(createOpenFiles(root, async () => exclude))
  const call = async (name: string, input: object) =>
    (await tools.find((tool) => tool.name === name)!.invoke(input as never)) as string
  return { root, outside, call }
}

describe('read', () => {
  test('gives any file, ignored or outside the project', async () => {
    const { outside, call } = open()

    expect(await call('read', { path: 'src/a.ts' })).toBe('const needle = 1\nconst other = 2\n')
    expect(await call('read', { path: 'dist/out.js' })).toBe('built needle\n')
    expect(await call('read', { path: join(outside, 'notes.txt') })).toBe('outside needle\n')
  })

  test('says how to go on when the file is long', async () => {
    const { root, call } = open()
    write(root, 'long.txt', numbered(3000))

    expect(await call('read', { path: 'long.txt' })).toEndWith('line 2000\n\n[Showing lines 1-2000 of 3000. Use offset=2001 to continue.]')
    expect(await call('read', { path: 'long.txt', offset: 10, limit: 2 })).toBe(
      'line 10\nline 11\n\n[2989 more lines in file. Use offset=12 to continue.]',
    )
    await expect(call('read', { path: 'long.txt', offset: 4000 })).rejects.toThrow('Offset 4000 is beyond end of file (3000 lines total)')
  })

  test('cuts at the size limit, and names a command for a line that does not fit', async () => {
    const { root, call } = open()
    write(root, 'wide.txt', `${'x'.repeat(30_000)}\n${'y'.repeat(30_000)}`)
    write(root, 'one.txt', 'z'.repeat(60_000))

    expect(await call('read', { path: 'wide.txt' })).toEndWith('[Showing lines 1-1 of 2 (50.0KB limit). Use offset=2 to continue.]')
    expect(await call('read', { path: 'one.txt' })).toBe('[Line 1 is 58.6KB, exceeds 50.0KB limit. Use bash: sed -n \'1p\' one.txt | head -c 51200]')
  })

  test.each(['.env', 'src/link.txt', 'private/d.ts', '.xsidian-shell/tasks/1/findings.json'])('refuses %s', async (path) => {
    const { call } = open()

    await expect(call('read', { path })).rejects.toThrow('Cannot read')
  })

  test('refuses secrets outside the project, whether or not they exist', async () => {
    const { outside, call } = open()

    for (const path of ['auth.json', '.ssh/config', '.aws/credentials', 'id_rsa']) {
      await expect(call('read', { path: join(outside, path) })).rejects.toThrow('may hold secrets')
    }
    await expect(call('read', { path: '/proc/self/environ' })).rejects.toThrow('may hold secrets')
  })

  test('says what it cannot read', async () => {
    const { root, call } = open()
    write(root, 'a.bin', new Uint8Array([97, 0, 98]))

    await expect(call('read', { path: 'a.bin' })).rejects.toThrow('Binary file')
    await expect(call('read', { path: 'src' })).rejects.toThrow('it is a folder')
    await expect(call('read', { path: 'missing.ts' })).rejects.toThrow('Path not found: missing.ts')
    await expect(call('read', { path: '/dev/null' })).rejects.toThrow('it is not a file')
  })
})

describe('ls', () => {
  test('shows everything on disk, folders marked, without what is excluded', async () => {
    const { call } = open()

    expect(await call('ls', {})).toBe(['.env', '.git/', '.gitignore', '.xsidian-shell/', 'dist/', 'docs/', 'new.ts', 'src/'].join('\n'))
    expect(await call('ls', { path: 'dist' })).toBe('out.js')
  })

  test('says when there are more entries', async () => {
    const { call } = open()

    expect(await call('ls', { path: 'src', limit: 1 })).toBe('a.ts\n\n[1 entries limit reached. Use limit=2 for more]')
  })

  test('refuses a folder of secrets, a file and a missing path', async () => {
    const { outside, call } = open()

    await expect(call('ls', { path: join(outside, '.ssh') })).rejects.toThrow('may hold secrets')
    await expect(call('ls', { path: 'private' })).rejects.toThrow('excluded')
    await expect(call('ls', { path: 'new.ts' })).rejects.toThrow('Not a directory')
    await expect(call('ls', { path: 'nowhere' })).rejects.toThrow('Path not found')
  })
})

describe('find', () => {
  test('gives the files Git does not ignore, by name or by path', async () => {
    const { call } = open()

    expect(await call('find', { pattern: '*.ts' })).toBe('new.ts\nsrc/a.ts\nsrc/deep/b.ts')
    expect(await call('find', { pattern: 'src/*.ts' })).toBe('src/a.ts')
    expect(await call('find', { pattern: '*.ts', path: 'src' })).toBe('a.ts\ndeep/b.ts')
    expect(await call('find', { pattern: 'deep' })).toBe('src/deep/')
    expect(await call('find', { pattern: '*.rs' })).toBe('No files found matching pattern')
  })

  test('looks on disk in an ignored folder and outside the project', async () => {
    const { outside, call } = open()

    expect(await call('find', { pattern: '*.js', path: 'dist' })).toBe('out.js')
    expect(await call('find', { pattern: '*', path: outside })).toBe('auth.json\nnotes.txt')
  })

  test('says when there are more results', async () => {
    const { call } = open()

    expect(await call('find', { pattern: '*.ts', limit: 1 })).toBe('new.ts\n\n[1 results limit reached. Use limit=2 for more, or refine pattern]')
  })
})

describe('grep', () => {
  test('searches the files Git does not ignore, without secrets or what is excluded', async () => {
    const { call } = open()

    expect(await call('grep', { pattern: 'needle' })).toBe('new.ts:1: untracked needle\nsrc/a.ts:1: const needle = 1')
  })

  test('takes a pattern, a literal text, any case, a glob and a folder', async () => {
    const { call } = open()

    expect(await call('grep', { pattern: 'n(?=eedle = )' })).toBe('src/a.ts:1: const needle = 1')
    expect(await call('grep', { pattern: 'needle = 1', literal: true })).toBe('src/a.ts:1: const needle = 1')
    expect(await call('grep', { pattern: 'needle', ignoreCase: true, glob: 'src/**/*.ts' })).toBe(
      'src/a.ts:1: const needle = 1\nsrc/deep/b.ts:1: export const Needle = 3',
    )
    expect(await call('grep', { pattern: 'needle', glob: '!new.ts' })).toBe('src/a.ts:1: const needle = 1')
    expect(await call('grep', { pattern: 'needle', path: 'src' })).toBe('a.ts:1: const needle = 1')
    expect(await call('grep', { pattern: 'absent' })).toBe('No matches found')
  })

  test('searches an ignored folder, one file, and outside the project', async () => {
    const { outside, call } = open()

    expect(await call('grep', { pattern: 'needle', path: 'dist' })).toBe('out.js:1: built needle')
    expect(await call('grep', { pattern: 'needle', path: 'dist/out.js' })).toBe('out.js:1: built needle')
    expect(await call('grep', { pattern: 'needle', path: outside })).toBe('notes.txt:1: outside needle')
    await expect(call('grep', { pattern: 'needle', path: '.env' })).rejects.toThrow('may hold secrets')
  })

  test('shows the lines around a match', async () => {
    const { call } = open()

    expect(await call('grep', { pattern: 'other', path: 'src/a.ts', context: 1 })).toBe('a.ts-1- const needle = 1\na.ts:2: const other = 2')
  })

  test('says when there are more matches or a line was cut', async () => {
    const { root, call } = open()
    write(root, 'many.txt', `hit ${'x'.repeat(600)}\nhit\nhit`)

    const found = await call('grep', { pattern: 'hit', path: 'many.txt', limit: 2 })

    expect(found).toContain('... [truncated]')
    expect(found).toEndWith('[2 matches limit reached. Use limit=4 for more, or refine pattern. Some lines truncated to 500 chars. Use read tool to see full lines]')
  })

  test('says why a pattern is wrong', async () => {
    const { call } = open()

    await expect(call('grep', { pattern: '(' })).rejects.toThrow('git grep failed')
  })
})

// The key saved with /login, in a home of the test.
test('the saved key is read by none of the tools, by any path', async () => {
  const { root, outside, call } = open()
  const secret = 'made-up-key-0123456789'
  write(outside, '.xsidian-shell/credentials.json', JSON.stringify({ bedrock: { key: secret, saved: '2026-12-30' } }))
  write(outside, '.xsidian-shell/settings.json', '{}')
  const file = join(outside, '.xsidian-shell/credentials.json')
  symlinkSync(file, join(root, 'src/key-link.txt'))

  for (const path of [file, 'src/key-link.txt', '~/.xsidian-shell/credentials.json']) {
    await expect(call('read', { path })).rejects.toThrow('may hold secrets')
    await expect(call('grep', { pattern: 'made', path })).rejects.toThrow('may hold secrets')
  }
  expect(await call('grep', { pattern: 'made', path: join(outside, '.xsidian-shell') })).toBe('No matches found')
  expect(await call('grep', { pattern: 'made', path: outside, context: 2 })).not.toContain(secret)
  expect(await call('find', { pattern: '*.json', path: join(outside, '.xsidian-shell') })).not.toContain(secret)
})
