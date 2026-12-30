import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createEditingTools } from '../src/adapters/strands/coding-tools/editing.ts'
import type { Actions } from '../src/core/agent-runner.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'

function open(files: Record<string, string> = {}) {
  const root = tempRepo({ '.gitignore': 'dist/\n', ...files })
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init')
  const workspace = new GitWorkspace(root, async () => ['private'])
  const actions: Actions = { edits: 0, commands: [] }
  const tools = createEditingTools(workspace, actions)
  const call = async (name: string, input: object) =>
    (await tools.find((tool) => tool.name === name)!.invoke(input as never)) as string
  const content = (path: string) => readFileSync(join(root, path), 'utf8')
  return { root, workspace, actions, tools, call, content }
}

const change = (oldText: string, newText: string) => ({ oldText, newText })

describe('edit', () => {
  test('makes every change against the file as it was', async () => {
    const { call, content, actions } = open({ 'a.ts': 'one\ntwo\nthree\n' })

    expect(await call('edit', { path: 'a.ts', edits: [change('one', 'two'), change('two', '2')] })).toBe(
      'Successfully replaced 2 block(s) in a.ts.',
    )
    expect(content('a.ts')).toBe('two\n2\nthree\n')
    expect(actions.edits).toBe(1)
  })

  test.each([
    ['a text that is not there', [change('one', '1'), change('four', '4')], 'Could not find edits[1] in a.ts'],
    ['a text that appears twice', [change('o', '0')], 'Found 2 occurrences of the text in a.ts'],
    ['texts that overlap', [change('one\ntwo', 'x'), change('two\nthree', 'y')], 'overlap in a.ts'],
    ['an empty text', [change('', 'x')], 'oldText must not be empty'],
    ['no change', [change('one', 'one')], 'No changes made to a.ts'],
    ['no edits', [], 'edits'],
  ])('changes nothing with %s', async (_, edits, message) => {
    const { call, content, actions } = open({ 'a.ts': 'one\ntwo\nthree\n' })

    await expect(call('edit', { path: 'a.ts', edits })).rejects.toThrow(message)
    expect(content('a.ts')).toBe('one\ntwo\nthree\n')
    expect(actions.edits).toBe(0)
  })

  test('tolerates trailing spaces and typographic quotes and dashes, and leaves other lines as they were', async () => {
    const { call, content } = open({ 'a.md': 'kept “as is”   \nsay “hello” – now  \nlast\n' })

    await call('edit', { path: 'a.md', edits: [change('say "hello" - now', 'say "bye"')] })

    expect(content('a.md')).toBe('kept “as is”   \nsay "bye"\nlast\n')
  })

  test('keeps CRLF line ends and the byte order mark', async () => {
    const { call, content } = open({ 'a.txt': '\ufeffone\r\ntwo\r\nthree\n' })

    await call('edit', { path: 'a.txt', edits: [change('one\ntwo', 'uno\ndos')] })

    expect(content('a.txt')).toBe('\ufeffuno\r\ndos\r\nthree\n')
  })

  test('takes the edits as a JSON text or as a single one', async () => {
    const { call, content } = open({ 'a.ts': 'one two' })

    await call('edit', { path: 'a.ts', edits: JSON.stringify([change('one', '1')]) })
    await call('edit', { path: 'a.ts', edits: change('two', '2') })

    expect(content('a.ts')).toBe('1 2')
  })

  test('asks the model for a list of edits', () => {
    const { tools } = open()
    const spec = tools.find((tool) => tool.name === 'edit')!.toolSpec

    expect(spec.inputSchema).toMatchObject({ properties: { edits: { type: 'array', items: { required: ['oldText', 'newText'] } } } })
  })

  test('does not create a file', async () => {
    const { call, root } = open()

    await expect(call('edit', { path: 'new.ts', edits: [change('a', 'b')] })).rejects.toThrow('File does not exist: new.ts')
    expect(existsSync(join(root, 'new.ts'))).toBe(false)
  })
})

describe('write', () => {
  test('creates a file in new folders and writes over one that was not read', async () => {
    const { call, content, actions, workspace } = open({ 'a.ts': 'old' })

    expect(await call('write', { path: 'src/new/b.ts', content: 'export {}\n' })).toBe('Successfully wrote to src/new/b.ts')
    await call('write', { path: 'a.ts', content: 'new' })

    expect(content('src/new/b.ts')).toBe('export {}\n')
    expect(content('a.ts')).toBe('new')
    expect(actions.edits).toBe(2)
    expect(await workspace.changes()).toEqual(['a.ts', 'src/new/b.ts'])
  })

  test('takes a path written with @', async () => {
    const { call, content } = open()

    await call('write', { path: '@a.ts', content: 'a' })

    expect(content('a.ts')).toBe('a')
  })
})

describe('what is not written', () => {
  const refused = [
    ['.env', 'secrets'],
    ['auth.json', 'secrets'],
    ['config/secrets/key.txt', 'secrets'],
    ['.git/config', '.git'],
    ['.xsidian-shell/notes', 'xsidian-shell'],
    ['private/a.ts', 'excluded'],
    ['dist/out.js', 'ignores'],
    ['~/xsidian-shell-test-file', 'outside'],
    ['../escape.ts', 'outside'],
  ]

  test.each(refused)('%s', async (path, why) => {
    const { call, actions } = open()

    await expect(call('write', { path, content: 'x' })).rejects.toThrow(why)
    await expect(call('edit', { path, edits: [change('a', 'b')] })).rejects.toThrow(why)
    expect(actions.edits).toBe(0)
  })

  test('nor through a link', async () => {
    const { call, root } = open()
    const outside = tempDirectory()
    write(outside, 'a.txt', 'kept')
    symlinkSync(join(outside, 'a.txt'), join(root, 'link.txt'))

    await expect(call('write', { path: 'link.txt', content: 'x' })).rejects.toThrow('link')
    expect(readFileSync(join(outside, 'a.txt'), 'utf8')).toBe('kept')
  })
})

test.each(['outside', 'by a link', 'inside, as when the project is the home'])('the saved key is neither edited nor written over: %s', async (where) => {
  const home = tempDirectory()
  write(home, '.xsidian-shell/credentials.json', 'made-up')
  const { root, call } = open({ 'a.ts': 'a\n' })
  if (where === 'by a link') symlinkSync(join(home, '.xsidian-shell/credentials.json'), join(root, 'link.txt'))
  if (where.startsWith('inside')) write(root, '.xsidian-shell/credentials.json', 'made-up')
  const path = where === 'outside' ? join(home, '.xsidian-shell/credentials.json') : where === 'by a link' ? 'link.txt' : '.xsidian-shell/credentials.json'

  await expect(call('edit', { path, edits: [change('made-up', 'other')] })).rejects.toThrow('Cannot write')
  await expect(call('write', { path, content: 'other' })).rejects.toThrow('Cannot write')
  expect(readFileSync(join(home, '.xsidian-shell/credentials.json'), 'utf8')).toBe('made-up')
})
