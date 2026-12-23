import type { Project } from '../src/core/project.ts'

/** An in-memory project: core logic needs no disk or Git. */
export function fakeProject(files: string[] = ['src/a.ts']): Project {
  return {
    root: '/repo',
    list: async () => ({ files, total: files.length, hidden: 0, excluded: 0, truncated: false }),
    search: async () => ({ matches: [], truncated: false }),
    read: async (path) => ({ path, text: '', truncated: false }),
    exists: async (path) => files.includes(path),
  }
}
