// `edit` and `write`, with the names, parameters and descriptions of the tools of gentle-shell (pi-coding-agent, MIT,
// Copyright (c) 2025 Mario Zechner). Both write through the workspace, which checks every path.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Actions } from '../../../core/agent-runner.ts'
import type { Workspace } from '../../../core/project.ts'
import { expandPath } from '../../open-files.ts'

const Edit = z.object({
  oldText: z
    .string()
    .describe('Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.'),
  newText: z.string().describe('Replacement text for this targeted edit.'),
})

/** Some models send the edits as a JSON text, and others one edit without a list. */
function asList(value: unknown): unknown {
  let edits = value
  if (typeof edits === 'string') {
    try {
      edits = JSON.parse(edits)
    } catch {
      return value
    }
  }
  return Edit.safeParse(edits).success ? [edits] : edits
}

export function createEditingTools(workspace: Workspace, actions: Actions): InvokableTool<never, string>[] {
  const edit = tool({
    name: 'edit',
    description:
      'Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes. Use edit for targeted changes, and batch the changes to one file in a single call.',
    inputSchema: z.object({
      path: z.string().describe('Path to the file to edit (relative or absolute)'),
      edits: z.preprocess(
        asList,
        z
          .array(Edit)
          .min(1)
          .describe(
            'One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.',
          ),
      ),
    }),
    callback: async ({ path, edits }) => {
      await workspace.replace(expandPath(path), edits)
      actions.edits++
      return `Successfully replaced ${edits.length} block(s) in ${path}.`
    },
  })

  const write = tool({
    name: 'write',
    description:
      "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories. Use write only for new files or complete rewrites.",
    inputSchema: z.object({
      path: z.string().describe('Path to the file to write (relative or absolute)'),
      content: z.string().describe('Content to write to the file'),
    }),
    callback: async ({ path, content }) => {
      await workspace.write(expandPath(path), content)
      actions.edits++
      return `Successfully wrote to ${path}`
    },
  })

  return [edit, write] as InvokableTool<never, string>[]
}
