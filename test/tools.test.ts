import { expect, test } from 'bun:test'
import { GitProject } from '../src/adapters/git-project.ts'
import { createTools } from '../src/adapters/strands/tools.ts'
import { tempRepo } from './temp-repo.ts'

const files = { 'src/a.ts': 'const needle = 1\n', 'web/b.ts': 'b\n', '.env': 'needle' }

async function call(name: string, input: object): Promise<string> {
  const tools = createTools('read', await GitProject.open(tempRepo(files)))
  const found = tools.find((tool) => tool.name === name)
  if (!found) throw new Error(`No tool ${name}`)
  return found.invoke(input as never)
}

test('access none gives no tools and read gives only reading ones', async () => {
  const project = await GitProject.open(tempRepo(files))

  expect(createTools('none', project)).toEqual([])
  expect(createTools('read', project).map((tool) => tool.name)).toEqual(['list_files', 'search_code', 'read_file'])
})

test('list_files lists all or one directory', async () => {
  expect(await call('list_files', {})).toBe('src/a.ts\nweb/b.ts')
  expect(await call('list_files', { directory: 'web/' })).toBe('web/b.ts')
  expect(await call('list_files', { directory: 'none' })).toBe('No files')
})

test('search_code gives path, line and text', async () => {
  expect(await call('search_code', { text: 'needle' })).toBe('src/a.ts:1: const needle = 1')
  expect(await call('search_code', { text: 'absent' })).toBe('No matches')
})

test('read_file returns the content and keeps secrets closed', async () => {
  expect(await call('read_file', { path: 'src/a.ts' })).toBe('const needle = 1\n')
  expect(call('read_file', { path: '.env' })).rejects.toThrow('not available')
})
