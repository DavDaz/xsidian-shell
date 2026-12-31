// `bash`, with the name, parameters and notices of the tool of gentle-shell (pi-coding-agent, MIT, Copyright (c) 2025
// Mario Zechner). Which commands run, ask or are blocked stays with the shell.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Actions } from '../../../core/agent-runner.ts'
import type { Shell } from '../../../core/project.ts'
import type { Jobs, JobStart } from '../../jobs.ts'
import { NotRun } from '../tools.ts'
import { printed } from './jobs.ts'
import { collectOutput } from './output.ts'
import { MAX_BYTES, MAX_LINES } from './truncate.ts'

/** The longest a timer takes. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

const after = (text: string, status: string) => (text ? `${text}\n\n${status}` : status)

function refused({ blocked }: { blocked?: string }): Error {
  if (blocked) return new NotRun(`Blocked, so it did not run: ${blocked}. Do not try it another way.`)
  return new NotRun('The person refused to run it. Do not ask for it again.')
}

/** What is said of a command started in the background: it may have ended already. */
function started(start: JobStart, command: string, actions: Actions): string {
  if (!start.approved) throw refused(start)
  if (!start.job) throw new Error('Command aborted')

  const { id, end } = start.job
  const text = printed(start.job)
  if (!end) {
    return `Job #${id} runs in the background. What it printed so far:\n\n${text || '(no output)'}\n\nRead what it prints later with jobs (action "output", id ${id}), and stop it with jobs (action "stop", id ${id}).`
  }
  if (end.stopped) throw new Error(after(text, `The person stopped it as it started: job #${id} is not running.`))
  actions.commands.push({ command, exitCode: end.exitCode, edits: actions.edits })
  if (end.exitCode !== 0) throw new Error(after(text || '(no output)', `Command exited with code ${end.exitCode}`))
  return after(text || '(no output)', `Command exited with code 0: job #${id} is not running.`)
}

export function createBashTool(shell: Shell, actions: Actions, jobs: Jobs): InvokableTool<never, string> {
  return tool({
    name: 'bash',
    description: `Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last ${MAX_LINES} lines or ${MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds. A delicate command waits for the person, and a destructive one is blocked. Set background for a server, a watcher or anything else that does not end by itself, instead of \`&\`: it goes on after the call, takes no timeout, keeps only the end of its output and is read and stopped with jobs.`,
    inputSchema: z.object({
      command: z.string().min(1).describe('Shell command to execute'),
      timeout: z.number().positive().optional().describe('Timeout in seconds (optional, no default timeout)'),
      background: z.boolean().optional().describe('Leave it running and go on (optional)'),
    }),
    callback: async ({ command, timeout, background }, context) => {
      if (background) {
        if (timeout !== undefined) {
          throw new Error('A background command has no timeout, so it did not run. Leave timeout out, and stop it with jobs when it is not needed.')
        }
        return started(await jobs.start(command, context?.cancelSignal), command, actions)
      }
      const output = collectOutput()
      const result = await shell.run(command, {
        live: {
          onOutput: output.add,
          ...(timeout ? { timeoutMs: Math.min(timeout * 1000, MAX_TIMEOUT_MS) } : {}),
          ...(context?.cancelSignal ? { signal: context.cancelSignal } : {}),
        },
      })
      if (!result.approved) throw refused(result)
      actions.commands.push({ command, exitCode: result.exitCode, edits: actions.edits })

      const text = output.text()
      if (result.stopped === 'cancelled') throw new Error(after(text, 'Command aborted'))
      if (result.stopped === 'timeout') throw new Error(after(text, `Command timed out after ${timeout} seconds`))
      if (result.exitCode !== 0) throw new Error(after(text || '(no output)', `Command exited with code ${result.exitCode}`))
      return text || '(no output)'
    },
  }) as InvokableTool<never, string>
}
