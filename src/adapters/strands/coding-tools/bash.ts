// `bash`, with the name, parameters and notices of the tool of gentle-shell (pi-coding-agent, MIT, Copyright (c) 2025
// Mario Zechner). Which commands run, ask or are blocked stays with the shell.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Actions } from '../../../core/agent-runner.ts'
import type { Shell } from '../../../core/project.ts'
import { collectOutput } from './output.ts'
import { MAX_BYTES, MAX_LINES } from './truncate.ts'

/** The longest a timer takes. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

const after = (text: string, status: string) => (text ? `${text}\n\n${status}` : status)

export function createBashTool(shell: Shell, actions: Actions): InvokableTool<never, string> {
  return tool({
    name: 'bash',
    description: `Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last ${MAX_LINES} lines or ${MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds. A delicate command waits for the person, and a destructive one is blocked.`,
    inputSchema: z.object({
      command: z.string().min(1).describe('Shell command to execute'),
      timeout: z.number().positive().optional().describe('Timeout in seconds (optional, no default timeout)'),
    }),
    callback: async ({ command, timeout }, context) => {
      const output = collectOutput()
      const result = await shell.run(command, {
        live: {
          onOutput: output.add,
          ...(timeout ? { timeoutMs: Math.min(timeout * 1000, MAX_TIMEOUT_MS) } : {}),
          ...(context?.cancelSignal ? { signal: context.cancelSignal } : {}),
        },
      })
      if (!result.approved) {
        if (result.blocked) throw new Error(`Blocked, so it did not run: ${result.blocked}. Do not try it another way.`)
        throw new Error('The person refused to run it. Do not ask for it again.')
      }
      actions.commands.push({ command, exitCode: result.exitCode, edits: actions.edits })

      const text = output.text()
      if (result.stopped === 'cancelled') throw new Error(after(text, 'Command aborted'))
      if (result.stopped === 'timeout') throw new Error(after(text, `Command timed out after ${timeout} seconds`))
      if (result.exitCode !== 0) throw new Error(after(text || '(no output)', `Command exited with code ${result.exitCode}`))
      return text || '(no output)'
    },
  }) as InvokableTool<never, string>
}
