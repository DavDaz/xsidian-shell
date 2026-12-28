// The project operations as Strands tools.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Access, Actions } from '../../core/agent-runner.ts'
import { outline } from '../../core/context.ts'
import type { Project, Shell, Workspace } from '../../core/project.ts'
import type { Skill } from '../skills.ts'

const CUT = '\n(cut: there is more)'
const SPENT = 'Nothing left to read: report now.'
const UNREADABLE = '\n(cut: the rest of this file is too large to read, search_code can still find lines in it)'

// Every result is sent again on each later turn, so what an agent reads is bounded.
const MAX_LINES = 400
const MAX_RESULT = 20_000
const MAX_READ = 80_000
/** Less room than this would only give fragments. */
const MIN_READ = 1_000
/** The names of the documents of a skill, as many characters as an explorer gets of file names. */
const MAX_NAMES = 10_000

/** The first whole lines that fit. A single line longer than the room is cut. */
function fit(lines: string[], room: number): { text: string; count: number } {
  let length = -1
  let count = 0
  while (count < lines.length && length + lines[count]!.length + 1 <= room) length += lines[count++]!.length + 1

  if (count === 0 && lines.length > 0) return { text: lines[0]!.slice(0, room), count: 1 }
  return { text: lines.slice(0, count).join('\n'), count }
}

/** What only an agent that acts is given. Without a workspace it cannot edit. */
export interface Writer {
  shell: Shell
  workspace?: Workspace
}

const RUN = 'Runs a shell command in the project root, without input.'
const RUN_IN_COPY = 'Runs a shell command at the root of a temporary copy of the project, without input. The copy has none of your credentials.'

/** `ran` hears of each command that ran. */
function commandTool(shell: Shell, description: string, edited: () => void, ran: (command: string, exitCode: number) => void) {
  return tool({
    name: 'run_command',
    description: `${description} A delicate one waits for the person, and a destructive one is blocked.`,
    inputSchema: z.object({ command: z.string().min(1) }),
    callback: async ({ command }) => {
      const result = await shell.run(command)
      if (!result.approved) {
        if (result.blocked) return `Blocked, so it did not run: ${result.blocked}. Do not try it another way.`
        return 'The person refused to run it. Do not ask for it again.'
      }
      edited()
      ran(command, result.exitCode)
      return `Exit code ${result.exitCode}\n${result.output}`
    },
  })
}

/** `edited` hears of each file written, and of commands, which may write any. */
function editingTools(workspace: Workspace, edited: (path?: string) => void) {
  const path = z.string().describe('Path from the project root')

  const createFile = tool({
    name: 'create_file',
    description: 'Creates a new file with this content. It fails if the file exists.',
    inputSchema: z.object({ path, content: z.string() }),
    callback: async ({ path, content }) => {
      await workspace.create(path, content)
      edited(path)
      return `Created ${path}`
    },
  })

  // One call for many edits: asked for one at a time, each cost a turn in real runs.
  const editFiles = tool({
    name: 'edit_files',
    description:
      'Makes several edits, in one file or many, in order. Each replaces a text that appears exactly once; copy it as it is, without line numbers. Put every edit you know of in one call.',
    inputSchema: z.object({ edits: z.array(z.object({ path, old_text: z.string(), new_text: z.string() })).min(1) }),
    callback: async ({ edits }) => {
      const results: string[] = []
      let made = 0
      for (const [index, { path, old_text, new_text }] of edits.entries()) {
        try {
          await workspace.edit(path, old_text, new_text)
          edited(path)
          made++
          results.push(`Edited ${path}`)
        } catch (error) {
          results.push(`Not edited, edit ${index + 1}: ${(error as Error).message}`)
        }
      }
      if (made === 0) throw new Error(results.join('\n'))
      return results.join('\n')
    },
  })

  return [createFile, editFiles]
}

/** The guide of a skill with the names of its documents, one of them, or the names in one of its folders. */
async function skillText(skill: Skill, path = ''): Promise<string> {
  const name = path.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  if (!name || name === 'SKILL.md') {
    const guide = await skill.read()
    if (skill.documents.length === 0) return guide
    return `${guide}\n\nDocuments of this skill, read one with path:\n${outline(skill.documents, MAX_NAMES)}`
  }

  const inside = skill.documents.filter((document) => document.startsWith(`${name}/`))
  return inside.length > 0 ? outline(inside, MAX_NAMES) : skill.read(name)
}

export function createTools(
  access: Access,
  project: Project,
  budget = MAX_READ,
  writer?: Writer,
  given: string[] = [],
  /** Filled with what the writing tools do. */
  actions: Actions = { edits: 0, commands: [] },
  skills: Skill[] = [],
): InvokableTool<never, string>[] {
  if (access === 'none') return []

  let left = budget

  const unchanged = new Set(given)
  const plain = (path: string) => path.replace(/^(\.\/)+/, '')
  // A command may write any file, but it is not counted as an edit.
  const edited = (path?: string) => {
    if (path === undefined) return unchanged.clear()
    unchanged.delete(plain(path))
    actions.edits++
  }
  const ran = (command: string, exitCode: number) => void actions.commands.push({ command, exitCode, edits: actions.edits })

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

  /** Some lines of a text, out of the allowance. `end` follows the last of them. */
  function page(text: string, from: number, end = ''): string {
    const lines = text.split('\n')
    const taken = take(lines.slice(from - 1, from - 1 + MAX_LINES))

    const next = from + taken.count
    if (next <= lines.length) return `${taken.text}\n(cut: read again with from: ${next})`
    return taken.text + end
  }

  const from = z.number().int().positive().optional().describe('First line to read, 1 by default')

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
    description:
      'Searches a literal text, not a pattern, in the project files. To find a part of a large file, search in it and read from the line found.',
    inputSchema: z.object({ text: z.string(), path: z.string().optional().describe('File or folder to search in') }),
    callback: async ({ text, path }) => {
      const { matches, truncated } = await project.search(text, path)
      const lines = matches.map((match) => `${match.path}:${match.line}: ${match.text}`)
      return list(lines, 'No matches', truncated)
    },
  })

  const readFile = tool({
    name: 'read_file',
    description: `Reads one file of the project, ${MAX_LINES} lines at a time.`,
    inputSchema: z.object({ path: z.string().describe('Path from the project root'), from }),
    callback: async ({ path, from = 1 }) => {
      if (unchanged.has(plain(path))) return 'You were given this file above.'
      if (left < MIN_READ) return SPENT
      const { text, truncated } = await project.read(path)
      return page(text, from, truncated ? UNREADABLE : '')
    },
  })

  const readSkill = tool({
    name: 'read_skill',
    description:
      'Reads a skill: without path, its guide and the names of its documents. With path, one of those documents, or the names in one of its folders.',
    inputSchema: z.object({ skill: z.string(), path: z.string().optional().describe('Path from the folder of the skill'), from }),
    callback: async ({ skill, path, from = 1 }) => {
      const found = skills.find((one) => one.name === skill)
      if (!found) throw new Error(`There is no skill ${skill}. There are: ${skills.map((one) => one.name).join(', ')}`)
      if (left < MIN_READ) return SPENT
      return page(await skillText(found, path), from)
    },
  })

  const acting = []
  if (access === 'write' && writer?.workspace) {
    acting.push(...editingTools(writer.workspace, edited), commandTool(writer.shell, RUN, edited, ran))
  }
  if (access === 'probe' && writer) acting.push(commandTool(writer.shell, RUN_IN_COPY, edited, ran))
  const guides = skills.length > 0 ? [readSkill] : []
  return [listFiles, searchCode, readFile, ...guides, ...acting] as InvokableTool<never, string>[]
}
