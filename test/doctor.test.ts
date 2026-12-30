import { expect, test } from 'bun:test'
import { runDoctor } from '../src/core/doctor.ts'
import { XsidianError } from '../src/core/errors.ts'
import type { Project } from '../src/core/project.ts'

// An in-memory project: core logic needs no disk or Git.
const project: Project = {
  root: '/repo',
  list: async () => ({ files: ['a.ts'], total: 1, hidden: 2, excluded: 3, truncated: false }),
  search: async () => ({ matches: [], truncated: false }),
  read: async (path) => ({ path, text: '', truncated: false }),
  exists: async () => true,
}

const findCredential = async () => 'your AWS credentials'

test('reports every check', async () => {
  const checks = await runDoctor({ openProject: async () => project, findConfig: async () => undefined, findCredential })

  expect(checks.map((check) => check.ok)).toEqual([true, true, true, true])
  expect(checks[3]).toEqual({ name: 'AWS', ok: true, detail: 'your AWS credentials' })
  expect(checks[1]?.detail).toContain('using defaults')
  expect(checks[2]?.detail).toBe('1 visible, 2 hidden for safety, 3 excluded')
})

test('keeps checking after an invalid config', async () => {
  const checks = await runDoctor({
    openProject: async () => project,
    findConfig: async () => {
      throw new XsidianError('bad config')
    },
    findCredential,
  })

  expect(checks.map((check) => check.ok)).toEqual([true, false, true, true])
})

test('stops when there is no project', async () => {
  const checks = await runDoctor({
    openProject: async () => {
      throw new XsidianError('not a repository')
    },
    findConfig: async () => undefined,
    findCredential,
  })

  expect(checks).toEqual([{ name: 'Git', ok: false, detail: 'not a repository' }])
})

test('does not swallow unexpected errors', () => {
  const run = runDoctor({
    openProject: async () => {
      throw new TypeError('bug')
    },
    findConfig: async () => undefined,
    findCredential,
  })

  expect(run).rejects.toThrow('bug')
})

test('a credential that cannot be read is a failed check', async () => {
  const checks = await runDoctor({
    openProject: async () => project,
    findConfig: async () => undefined,
    findCredential: async () => {
      throw new XsidianError('the file is broken')
    },
  })

  expect(checks[3]).toEqual({ name: 'AWS', ok: false, detail: 'the file is broken' })
})
