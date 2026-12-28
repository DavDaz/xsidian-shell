// `read`, `ls`, `find` and `grep`, with the names, parameters, limits and notices of the tools of gentle-shell
// (pi-coding-agent, MIT, Copyright (c) 2025 Mario Zechner).
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import { globMatcher, type OpenFiles } from '../../open-files.ts'
import { formatSize, MAX_BYTES, MAX_LINES, MAX_MATCH_LENGTH, truncateHead, truncateLine } from './truncate.ts'

const READ_LIMIT = `${MAX_BYTES / 1024}KB`
const LS_LIMIT = 500
const FIND_LIMIT = 1000
const GREP_LIMIT = 100

/** What follows a result that was cut. */
const noted = (text: string, notices: string[]) => (notices.length > 0 ? `${text}\n\n[${notices.join('. ')}]` : text)

const atLeastOne = (limit: number | undefined, otherwise: number) => Math.max(1, Math.floor(limit ?? otherwise))

/** Entries already counted, cut by size. */
function listed(lines: string[], notices: string[]): string {
  const cut = truncateHead(lines.join('\n'), { maxLines: Infinity })
  return noted(cut.content, cut.truncatedBy ? [...notices, `${READ_LIMIT} limit reached`] : notices)
}

/**
 * The lines of a text from `offset`, as many as `limit` and the limits allow, saying how to go on. `tooLong` answers for
 * a first line that does not fit on its own.
 */
export function paged(text: string, offset: number | undefined, limit: number | undefined, tooLong: (line: number, size: string) => string): string {
  const lines = text.split('\n')
  const start = offset ? Math.max(0, Math.floor(offset) - 1) : 0
  if (start >= lines.length) throw new Error(`Offset ${offset} is beyond end of file (${lines.length} lines total)`)

  const end = limit === undefined ? lines.length : Math.min(start + atLeastOne(limit, 1), lines.length)
  const cut = truncateHead(lines.slice(start, end).join('\n'))
  const first = start + 1
  if (cut.truncatedBy && cut.outputLines === 0) return tooLong(first, formatSize(Buffer.byteLength(lines[start]!, 'utf8')))
  if (cut.truncatedBy) {
    const last = start + cut.outputLines
    const why = cut.truncatedBy === 'bytes' ? ` (${formatSize(MAX_BYTES)} limit)` : ''
    return noted(cut.content, [`Showing lines ${first}-${last} of ${lines.length}${why}. Use offset=${last + 1} to continue.`])
  }
  if (end < lines.length) return noted(cut.content, [`${lines.length - end} more lines in file. Use offset=${end + 1} to continue.`])
  return cut.content
}

function readTool(files: OpenFiles) {
  return tool({
    name: 'read',
    description: `Read the contents of a file. Output is truncated to ${MAX_LINES} lines or ${READ_LIMIT} (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete. Use read to examine files instead of cat or sed.`,
    inputSchema: z.object({
      path: z.string().describe('Path to the file to read (relative or absolute)'),
      offset: z.number().optional().describe('Line number to start reading from (1-indexed)'),
      limit: z.number().optional().describe('Maximum number of lines to read'),
    }),
    callback: async ({ path, offset, limit }) =>
      paged(await files.text(path), offset, limit, (line, size) => {
        return `[Line ${line} is ${size}, exceeds ${formatSize(MAX_BYTES)} limit. Use bash: sed -n '${line}p' ${path} | head -c ${MAX_BYTES}]`
      }),
  })
}

function lsTool(files: OpenFiles) {
  return tool({
    name: 'ls',
    description: `List directory contents. Returns entries sorted alphabetically, with '/' suffix for directories. Includes dotfiles. Output is truncated to ${LS_LIMIT} entries or ${READ_LIMIT} (whichever is hit first).`,
    inputSchema: z.object({
      path: z.string().optional().describe('Directory to list (default: current directory)'),
      limit: z.number().optional().describe(`Maximum number of entries to return (default: ${LS_LIMIT})`),
    }),
    callback: async ({ path, limit }) => {
      const max = atLeastOne(limit, LS_LIMIT)
      const all = (await files.entries(path || '.')).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      if (all.length === 0) return '(empty directory)'

      const shown = all.slice(0, max).map(({ name, folder }) => (folder ? `${name}/` : name))
      return listed(shown, all.length > max ? [`${max} entries limit reached. Use limit=${max * 2} for more`] : [])
    },
  })
}

function findTool(files: OpenFiles) {
  return tool({
    name: 'find',
    description: `Search for files by glob pattern. Returns matching file paths relative to the search directory. Respects .gitignore. Output is truncated to ${FIND_LIMIT} results or ${READ_LIMIT} (whichever is hit first).`,
    inputSchema: z.object({
      pattern: z
        .string()
        .describe("Glob pattern relative to the search directory, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth"),
      path: z.string().optional().describe('Directory to search in (default: current directory)'),
      limit: z.number().optional().describe(`Maximum number of results (default: ${FIND_LIMIT})`),
    }),
    callback: async ({ pattern, path, limit }, context) => {
      const max = atLeastOne(limit, FIND_LIMIT)
      const matches = globMatcher(pattern, { smartCase: true })
      const all = (await files.paths(path || '.', context?.cancelSignal)).filter((found) => matches(found.replace(/\/$/, ''))).sort()
      if (all.length === 0) return 'No files found matching pattern'

      return listed(all.slice(0, max), all.length > max ? [`${max} results limit reached. Use limit=${max * 2} for more, or refine pattern`] : [])
    },
  })
}

function grepTool(files: OpenFiles) {
  return tool({
    name: 'grep',
    description: `Search file contents for a pattern. Returns matching lines with file paths and line numbers. Respects .gitignore. Output is truncated to ${GREP_LIMIT} matches or ${READ_LIMIT} (whichever is hit first). Long lines are truncated to ${MAX_MATCH_LENGTH} chars.`,
    inputSchema: z.object({
      pattern: z.string().describe('Search pattern (regex or literal string)'),
      path: z.string().optional().describe('Directory or file to search (default: current directory)'),
      glob: z
        .string()
        .optional()
        .describe("Filter files by glob pattern relative to path, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth"),
      ignoreCase: z.boolean().optional().describe('Case-insensitive search (default: false)'),
      literal: z.boolean().optional().describe('Treat pattern as literal string instead of regex (default: false)'),
      context: z.number().optional().describe('Number of lines to show before and after each match (default: 0)'),
      limit: z.number().optional().describe(`Maximum number of matches to return (default: ${GREP_LIMIT})`),
    }),
    callback: async ({ pattern, path, glob, ignoreCase, literal, context: around, limit }, context) => {
      const max = atLeastOne(limit, GREP_LIMIT)
      const found = await files.grep(
        { path: path || '.', pattern, literal, ignoreCase, ...(glob ? { wants: globMatcher(glob) } : {}) },
        context?.cancelSignal,
      )
      if (found.length === 0) return 'No matches found'

      const beside = Math.max(0, Math.floor(around ?? 0))
      const output: string[] = []
      let left = max
      let cutLines = false
      for (const { shown, full, lines } of found) {
        if (left === 0) break
        const matched = new Map(lines.slice(0, left))
        left -= matched.size

        let text = matched
        if (beside > 0) {
          const all = (await files.text(full)).split('\n')
          if (all.at(-1) === '') all.pop()
          text = new Map()
          for (const number of matched.keys()) {
            for (let at = Math.max(1, number - beside); at <= Math.min(all.length, number + beside); at++) {
              text.set(at, all[at - 1]!.replace(/\r$/, ''))
            }
          }
        }

        for (const [number, line] of [...text].sort(([a], [b]) => a - b)) {
          const short = truncateLine(line)
          cutLines ||= short.wasTruncated
          output.push(matched.has(number) ? `${shown}:${number}: ${short.text}` : `${shown}-${number}- ${short.text}`)
        }
      }

      const total = found.reduce((sum, { lines }) => sum + lines.length, 0)
      const cut = truncateHead(output.join('\n'), { maxLines: Infinity })
      return noted(cut.content, [
        ...(total > max ? [`${max} matches limit reached. Use limit=${max * 2} for more, or refine pattern`] : []),
        ...(cut.truncatedBy ? [`${READ_LIMIT} limit reached`] : []),
        ...(cutLines ? [`Some lines truncated to ${MAX_MATCH_LENGTH} chars. Use read tool to see full lines`] : []),
      ])
    },
  })
}

export function createReadingTools(files: OpenFiles): InvokableTool<never, string>[] {
  return [readTool(files), grepTool(files), findTool(files), lsTool(files)] as InvokableTool<never, string>[]
}
