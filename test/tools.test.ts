import { expect, test } from 'bun:test'
import { fakeProject } from './fake-project.ts'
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

async function reading(content: Record<string, string>) {
  const tools = createTools('read', await GitProject.open(tempRepo(content)))
  return (input: object) => tools.find((tool) => tool.name === 'read_file')!.invoke(input as never)
}

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n')

test('read_file gives 400 lines and says where to go on', async () => {
  const read = await reading({ 'long.ts': numbered(1000) })

  const first = await read({ path: 'long.ts' })
  expect(first).toContain('line 400\n(cut: read again with from: 401)')
  expect(first).not.toContain('line 401\n')
  expect(await read({ path: 'long.ts', from: 801 })).toStartWith('line 801\n')
  expect(await read({ path: 'long.ts', from: 801 })).not.toContain('cut')
})

test('one result has at most 20,000 characters, and one reviewer 80,000 in all', async () => {
  const read = await reading({ 'wide.ts': Array(100).fill('x'.repeat(999)).join('\n'), 'small.ts': 'small' })

  const results = []
  for (let index = 0; index < 4; index++) results.push(await read({ path: 'wide.ts' }))

  expect(Math.max(...results.map((result) => result.length))).toBeLessThan(20_100)
  expect(results[0]).toContain('read again with from: 21')
  expect(await read({ path: 'small.ts' })).toContain('report now')
})

test('the caller can give a smaller reading budget', async () => {
  const project = await GitProject.open(tempRepo({ 'wide.ts': Array(10).fill('x'.repeat(999)).join('\n') }))
  const read = (budget: number) => createTools('read', project, budget).find((tool) => tool.name === 'read_file')!
  const tool = read(2_000)

  expect(await tool.invoke({ path: 'wide.ts' } as never)).toContain('read again with from: 3')
  expect(await tool.invoke({ path: 'wide.ts' } as never)).toContain('report now')
  expect(await read(0).invoke({ path: 'wide.ts' } as never)).toContain('report now')
})

function writer() {
  const calls: string[] = []
  return {
    calls,
    workspace: {
      changes: async () => [],
      create: async (path: string, content: string) => void calls.push(`create ${path} ${content}`),
      edit: async (path: string, from: string, to: string) => void calls.push(`edit ${path} ${from}>${to}`),
      replace: async () => {},
      write: async () => {},
      diff: async () => '',
      checkpoint: async () => {},
    },
    shell: {
      run: async (command: string) =>
        command === 'no'
          ? ({ approved: false } as const)
          : command === 'never'
            ? ({ approved: false, blocked: 'why' } as const)
            : ({ approved: true, exitCode: 2, output: 'out' } as const),
    },
  }
}

test('write access adds the writing tools, only when a writer is given', async () => {
  const project = await GitProject.open(tempRepo(files))
  const names = (tools: { name: string }[]) => tools.map((tool) => tool.name)
  const read = ['list_files', 'search_code', 'read_file']

  expect(names(createTools('write', project))).toEqual(read)
  expect(names(createTools('read', project, 100, writer()))).toEqual(read)
  expect(names(createTools('write', project, 100, writer()))).toEqual([...read, 'create_file', 'edit_files', 'run_command'])
})

test('the writing tools call the workspace and the shell', async () => {
  const to = writer()
  const tools = createTools('write', await GitProject.open(tempRepo(files)), 100, to)
  const use = (name: string, input: object) => tools.find((tool) => tool.name === name)!.invoke(input as never)

  await use('create_file', { path: 'a', content: 'b' })
  await use('edit_files', { edits: [{ path: 'a', old_text: 'b', new_text: 'c' }] })

  expect(to.calls).toEqual(['create a b', 'edit a b>c'])
  expect(await use('run_command', { command: 'ls' })).toBe('Exit code 2\nout')
  expect(await use('run_command', { command: 'no' })).toContain('refused')
  expect(await use('run_command', { command: 'never' })).toContain('Blocked, so it did not run: why')
})

test('search_code can look in one file', async () => {
  expect(await call('search_code', { text: 'b', path: 'web/b.ts' })).toBe('web/b.ts:1: b')
  expect(await call('search_code', { text: 'needle', path: 'web/b.ts' })).toBe('No matches')
})

test('a file the worker was given is not read again until it edits it', async () => {
  const project = await GitProject.open(tempRepo(files))
  const tools = createTools('write', project, 10_000, writer(), ['src/a.ts'])
  const use = (name: string, input: object) => tools.find((tool) => tool.name === name)!.invoke(input as never)

  expect(await use('read_file', { path: './src/a.ts', from: 1 })).toContain('given this file above')
  expect(await use('read_file', { path: 'web/b.ts' })).toBe('b\n')

  await use('edit_files', { edits: [{ path: 'src/a.ts', old_text: '1', new_text: '2' }] })

  expect(await use('read_file', { path: 'src/a.ts' })).toBe('const needle = 1\n')
})

test('after a command, the given files may have changed, so they can be read', async () => {
  const project = await GitProject.open(tempRepo(files))
  const tools = createTools('write', project, 10_000, writer(), ['src/a.ts'])
  const use = (name: string, input: object) => tools.find((tool) => tool.name === name)!.invoke(input as never)

  await use('run_command', { command: 'no' })
  expect(await use('read_file', { path: 'src/a.ts' })).toContain('given this file above')
  await use('run_command', { command: 'format' })
  expect(await use('read_file', { path: 'src/a.ts' })).toBe('const needle = 1\n')
})

/** A writer whose edit of a text called `missing` fails, as the workspace does. */
function failingWriter() {
  const to = writer()
  const edit = to.workspace.edit
  to.workspace.edit = async (path: string, from: string, next: string) => {
    if (from === 'missing') throw new Error(`Text not found in ${path}`)
    await edit(path, from, next)
  }
  return to
}

async function editing(to = failingWriter(), given: string[] = []) {
  const tools = createTools('write', await GitProject.open(tempRepo(files)), 10_000, to, given)
  return (name: string, input: object) => tools.find((tool) => tool.name === name)!.invoke(input as never)
}

const change = (path: string, old_text: string) => ({ path, old_text, new_text: 'n' })

test('one call makes several edits, in one file or more, in order', async () => {
  const to = failingWriter()
  const use = await editing(to)

  const result = await use('edit_files', { edits: [change('a', '1'), change('a', '2'), change('b', '3')] })

  expect(to.calls).toEqual(['edit a 1>n', 'edit a 2>n', 'edit b 3>n'])
  expect(result).toBe('Edited a\nEdited a\nEdited b')
})

test('a failed edit keeps the others and says which one failed', async () => {
  const to = failingWriter()
  const use = await editing(to)

  const result = await use('edit_files', { edits: [change('a', '1'), change('b', 'missing'), change('c', '3')] })

  expect(to.calls).toEqual(['edit a 1>n', 'edit c 3>n'])
  expect(result).toBe('Edited a\nNot edited, edit 2: Text not found in b\nEdited c')
})

test('when every edit fails, the call fails', async () => {
  const use = await editing()

  expect(use('edit_files', { edits: [change('a', 'missing')] })).rejects.toThrow('Not edited, edit 1: Text not found in a')
})

test('a given file whose edit failed is still not read again', async () => {
  const use = await editing(failingWriter(), ['src/a.ts', 'web/b.ts'])

  await use('edit_files', { edits: [change('src/a.ts', '1'), change('web/b.ts', 'missing')] })

  expect(await use('read_file', { path: 'src/a.ts' })).toBe('const needle = 1\n')
  expect(await use('read_file', { path: 'web/b.ts' })).toContain('given this file above')
})

test('read_file says when the rest of a file cannot be read', async () => {
  const project = { ...fakeProject(['big.ts']), read: async () => ({ path: 'big.ts', text: 'a\nb', truncated: true }) }
  const read = createTools('read', project).find((tool) => tool.name === 'read_file')!

  expect(await read.invoke({ path: 'big.ts' } as never)).toContain('too large to read')
  expect(await read.invoke({ path: 'big.ts', from: 50 } as never)).toContain('search_code')
})

test('probe access reads and runs commands, and cannot edit', async () => {
  const project = await GitProject.open(tempRepo(files))
  const names = (tools: { name: string }[]) => tools.map((tool) => tool.name)
  const read = ['list_files', 'search_code', 'read_file']
  const { shell, workspace } = writer()

  expect(names(createTools('probe', project))).toEqual(read)
  expect(names(createTools('probe', project, 100, { shell }))).toEqual([...read, 'run_command'])
  expect(names(createTools('probe', project, 100, { shell, workspace }))).toEqual([...read, 'run_command'])
  expect(names(createTools('write', project, 100, { shell }))).toEqual(read)

  const tool = createTools('probe', project, 100, { shell }).find((one) => one.name === 'run_command')!
  expect(tool.description).toContain('copy')
})
