// What the agent of the screen does not read: the saved conversations, in a home of the test.
import { expect, test } from 'bun:test'
import { mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createOpenFiles, isSecret } from '../src/adapters/open-files.ts'
import { createReadingTools } from '../src/adapters/strands/coding-tools/reading.ts'
import { tempDirectory, tempRepo, write } from './temp-repo.ts'

const SAVED = '.xsidian-shell/conversations/0f/0b1c2d3e-0000-4000-8000-000000000000.json'
const WORD = 'made-up-words'

const caller = (root: string) => {
  const tools = createReadingTools(createOpenFiles(root, async () => []))
  return async (name: string, input: object) => (await tools.find((tool) => tool.name === name)!.invoke(input as never)) as string
}

test('the saved conversations are read by none of the tools, by any path', async () => {
  const root = tempRepo({ 'a.ts': 'x\n' })
  const home = tempDirectory()
  write(home, SAVED, `{"said":"${WORD}"}`)
  write(home, '.xsidian-shell/settings.json', '{}')
  write(home, '.xsidian-shell/packages/demo/SKILL.md', `${WORD}\n`)
  const file = join(home, SAVED)
  const folder = join(home, '.xsidian-shell/conversations')
  symlinkSync(file, join(root, 'file-link.txt'))
  symlinkSync(folder, join(root, 'folder-link'))
  const call = caller(root)

  for (const path of [file, `@${file}`, 'file-link.txt', `~/${SAVED}`]) {
    await expect(call('read', { path })).rejects.toThrow('may hold secrets')
    await expect(call('grep', { pattern: 'made', path })).rejects.toThrow('may hold secrets')
  }
  for (const path of [folder, join(folder, '0f'), 'folder-link', '~/.xsidian-shell/conversations']) {
    await expect(call('ls', { path })).rejects.toThrow('may hold secrets')
    await expect(call('find', { pattern: '*', path })).rejects.toThrow('may hold secrets')
    await expect(call('grep', { pattern: 'made', path })).rejects.toThrow('may hold secrets')
  }
  for (const path of [home, join(home, '.xsidian-shell')]) {
    expect(await call('grep', { pattern: 'made', path, context: 2 })).not.toContain('0b1c2d3e')
    expect(await call('find', { pattern: '*.json', path })).not.toContain('0b1c2d3e')
    expect(await call('grep', { pattern: 'made', path })).toContain('SKILL.md')
  }
})

test('nor when the project is one of its folders', async () => {
  const home = tempDirectory()
  const root = join(home, '.xsidian-shell/conversations/0f')
  write(root, 'one.json', WORD)
  mkdirSync(join(root, '.git'))

  await expect(caller(root)('read', { path: 'one.json' })).rejects.toThrow('may hold secrets')
})

test('it is the folder of xsidian-shell that is closed, and no other with that name', () => {
  expect(isSecret('/home/ana/.xsidian-shell/conversations', true)).toBe(true)
  expect(isSecret(`/home/ana/${SAVED}`, false)).toBe(true)
  expect(isSecret('src/conversations/one.json', false)).toBe(false)
  expect(isSecret('.xsidian-shell/conversations.md', false)).toBe(false)
  expect(isSecret('/home/ana/.xsidian-shell/packages/demo/conversations/a.md', false)).toBe(false)
})
