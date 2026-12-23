// The project operations as Strands tools.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Access } from '../../core/agent-runner.ts'
import type { Project } from '../../core/project.ts'

const CUT = '\n(cut: there is more)'
const SPENT = 'Nothing left to read: report now.'

// Every result is sent again on each later turn, so what an agent reads is bounded.
const MAX_LINES = 400
const MAX_RESULT = 20_000
const MAX_READ = 80_000
/** Less room than this would only give fragments. */
const MIN_READ = 1_000

/** The first whole lines that fit. A single line longer than the room is cut. */
function fit(lines: string[], room: number): { text: string; count: number } {
  let length = -1
  let count = 0
  while (count < lines.length && length + lines[count]!.length + 1 <= room) length += lines[count++]!.length + 1

  if (count === 0 && lines.length > 0) return { text: lines[0]!.slice(0, room), count: 1 }
  return { text: lines.slice(0, count).join('\n'), count }
}

export function createTools(access: Access, project: Project, budget = MAX_READ): InvokableTool<never, string>[] {
  if (access === 'none') return []

  let left = budget

  /** Takes from the agent's allowance what `lines` use, and says how many went in. */
  function take(lines: string[]): { text: string; count: number } {
    const taken = fit(lines, Math.min(MAX_RESULT, left))
    left -= taken.text.length
    return taken
  }

  function list(lines: string[], empty: string, truncated: boolean): string {
    if (left < MIN_READ) return SPENT
    const { text, count } = take(lines)
    return (text || empty) + (truncated || count < lines.length ? CUT : '')
  }

  const listFiles = tool({
    name: 'list_files',
    description: 'Lists the files of the project, or of one directory.',
    inputSchema: z.object({ directory: z.string().optional().describe('Path from the project root') }),
    callback: async ({ directory }) => {
      const { files, truncated } = await project.list()
      const prefix = directory?.replace(/^\.?\/|\/+$/g, '')
      const found = prefix && prefix !== '.' ? files.filter((file) => file.startsWith(`${prefix}/`)) : files
      return list(found, 'No files', truncated)
    },
  })

  const searchCode = tool({
    name: 'search_code',
    description: 'Searches a literal text, not a pattern, in the project files.',
    inputSchema: z.object({ text: z.string() }),
    callback: async ({ text }) => {
      const { matches, truncated } = await project.search(text)
      const lines = matches.map((match) => `${match.path}:${match.line}: ${match.text}`)
      return list(lines, 'No matches', truncated)
    },
  })

  const readFile = tool({
    name: 'read_file',
    description: `Reads one file of the project, ${MAX_LINES} lines at a time.`,
    inputSchema: z.object({
      path: z.string().describe('Path from the project root'),
      from: z.number().int().positive().optional().describe('First line to read, 1 by default'),
    }),
    callback: async ({ path, from = 1 }) => {
      if (left < MIN_READ) return SPENT
      const { text, truncated } = await project.read(path)
      const lines = text.split('\n')
      const rest = lines.slice(from - 1, from - 1 + MAX_LINES)
      const taken = take(rest)

      const next = from + taken.count
      if (next <= lines.length) return `${taken.text}\n(cut: read again with from: ${next})`
      return taken.text + (truncated ? CUT : '')
    },
  })

  return [listFiles, searchCode, readFile] as InvokableTool<never, string>[]
}
