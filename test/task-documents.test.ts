import { expect, test } from 'bun:test'
import { linkSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { TaskDocuments } from '../src/adapters/task-documents.ts'
import { tempDirectory, write } from './temp-repo.ts'

test('creates, lists, reads and replaces documents under odd/tasks', async () => {
  const root = tempDirectory()
  const documents = new TaskDocuments(root)
  expect(await documents.list()).toEqual([])
  expect(await documents.exists('b')).toBe(false)

  await documents.write('b', 'one\n')
  await documents.write('a', 'two\n')
  await documents.write('b', 'three\n')
  write(root, 'odd/tasks/notes.txt', 'x')
  mkdirSync(`${root}/odd/tasks/folder.md`)

  expect(await documents.list()).toEqual(['a', 'b'])
  expect(await documents.read('b')).toBe('three\n')
  expect(documents.path('b')).toBe('odd/tasks/b.md')
  expect([await documents.exists('a'), await documents.exists('folder')]).toEqual([true, true])
})

test.each(['../x', 'a/b', '', '.hidden'])('refuses the name %p', async (name) => {
  const documents = new TaskDocuments(tempDirectory())

  await expect(documents.write(name, 'x')).rejects.toThrow('name')
  await expect(documents.read(name)).rejects.toThrow('name')
})

test.each([
  ['symbolic link', symlinkSync],
  ['hard link', linkSync],
])('does not follow a %s in place of a document', async (_, link) => {
  const root = tempDirectory()
  write(root, 'secret', 'keep\n')
  mkdirSync(`${root}/odd/tasks`, { recursive: true })
  link(`${root}/secret`, `${root}/odd/tasks/a.md`)
  const documents = new TaskDocuments(root)

  await expect(documents.write('a', 'x')).rejects.toThrow('link')
  await expect(documents.read('a')).rejects.toThrow('link')
  expect(readFileSync(`${root}/secret`, 'utf8')).toBe('keep\n')
})

test('does not write through a linked folder', async () => {
  const root = tempDirectory()
  const outside = tempDirectory()
  mkdirSync(`${root}/odd`)
  symlinkSync(outside, `${root}/odd/tasks`)

  await expect(new TaskDocuments(root).write('a', 'x')).rejects.toThrow('not a folder')
})
