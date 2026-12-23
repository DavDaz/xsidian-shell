// The project operations as Strands tools.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Access } from '../../core/agent-runner.ts'
import type { Project } from '../../core/project.ts'

const CUT = '\n(cut: there is more)'

export function createTools(access: Access, project: Project): InvokableTool<never, string>[] {
  if (access === 'none') return []

  const listFiles = tool({
    name: 'list_files',
    description: 'Lists the files of the project, or of one directory.',
    inputSchema: z.object({ directory: z.string().optional().describe('Path from the project root') }),
    callback: async ({ directory }) => {
      const { files, truncated } = await project.list()
      const prefix = directory?.replace(/^\.?\/|\/+$/g, '')
      const found = prefix && prefix !== '.' ? files.filter((file) => file.startsWith(`${prefix}/`)) : files
      return (found.join('\n') || 'No files') + (truncated ? CUT : '')
    },
  })

  const searchCode = tool({
    name: 'search_code',
    description: 'Searches a literal text, not a pattern, in the project files.',
    inputSchema: z.object({ text: z.string() }),
    callback: async ({ text }) => {
      const { matches, truncated } = await project.search(text)
      const lines = matches.map((match) => `${match.path}:${match.line}: ${match.text}`)
      return (lines.join('\n') || 'No matches') + (truncated ? CUT : '')
    },
  })

  const readFile = tool({
    name: 'read_file',
    description: 'Reads one file of the project.',
    inputSchema: z.object({ path: z.string().describe('Path from the project root') }),
    callback: async ({ path }) => {
      const { text, truncated } = await project.read(path)
      return text + (truncated ? CUT : '')
    },
  })

  return [listFiles, searchCode, readFile] as InvokableTool<never, string>[]
}
