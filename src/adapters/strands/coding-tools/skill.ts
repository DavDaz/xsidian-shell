// `read_skill` for the agent of the screen: a skill is read with the limits and the notices of `read`.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import { findSkill, skillText, type Skill } from '../../skills.ts'
import { paged } from './reading.ts'
import { formatSize, MAX_BYTES, MAX_LINES } from './truncate.ts'

export function createSkillTool(skills: Skill[]): InvokableTool<never, string> {
  return tool({
    name: 'read_skill',
    description: `Reads a skill: without path, its guide and the names of its documents. With path, one of those documents, or the names in one of its folders. Output is truncated to ${MAX_LINES} lines or ${MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit to go on.`,
    inputSchema: z.object({
      skill: z.string(),
      path: z.string().optional().describe('Path from the folder of the skill'),
      offset: z.number().optional().describe('Line number to start reading from (1-indexed)'),
      limit: z.number().optional().describe('Maximum number of lines to read'),
    }),
    callback: async ({ skill, path, offset, limit }) =>
      paged(await skillText(findSkill(skills, skill), path), offset, limit, (line, size) => {
        return `[Line ${line} is ${size}, exceeds ${formatSize(MAX_BYTES)} limit, and cannot be read]`
      }),
  }) as InvokableTool<never, string>
}
