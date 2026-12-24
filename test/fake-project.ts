import type { Project } from '../src/core/project.ts'

/** An in-memory project: core logic needs no disk or Git. */
export function fakeProject(files: string[] = ['src/a.ts'], contents: Record<string, string> = {}): Project {
  return {
    root: '/repo',
    list: async () => ({ files, total: files.length, hidden: 0, excluded: 0, truncated: false }),
    search: async (text) => ({
      matches: files.flatMap((path) =>
        (contents[path] ?? '').split('\n').flatMap((line, index) => (line.includes(text) ? [{ path, line: index + 1, text: line }] : [])),
      ),
      truncated: false,
    }),
    read: async (path) => ({ path, text: contents[path] ?? '', truncated: false }),
    exists: async (path) => files.includes(path),
  }
}
