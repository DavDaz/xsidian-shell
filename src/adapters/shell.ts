// The only module that runs commands, and it never does without an approval.
import { spawn } from 'node:child_process'
import type { CommandResult, Shell } from '../core/project.ts'

const TIMEOUT_MS = 5 * 60 * 1000
const MAX_OUTPUT = 10_000
const CUT = '(cut: start not shown)\n'

export type Approve = (command: string) => Promise<boolean>

export function createShell(
  root: string,
  approve: Approve,
  { timeoutMs = TIMEOUT_MS, maxOutput = MAX_OUTPUT } = {},
): Shell {
  return {
    async run(command) {
      if (!(await approve(command))) return { approved: false }
      return { approved: true, ...(await execute(root, command, timeoutMs, maxOutput)) }
    },
  }
}

function execute(
  cwd: string,
  command: string,
  timeoutMs: number,
  maxOutput: number,
): Promise<Omit<Extract<CommandResult, { approved: true }>, 'approved'>> {
  return new Promise((resolve) => {
    // The script sends errors to the same pipe, so both keep their order. Its own group can be killed whole.
    const child = spawn('/bin/sh', ['-c', 'exec 2>&1; eval "$1"', 'sh', command], {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    let output = ''
    let cut = false
    let timedOut = false
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
      if (output.length > maxOutput) {
        output = output.slice(-maxOutput)
        cut = true
      }
    })

    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // The group is already gone.
      }
    }
    // A detached group does not get the Ctrl-C of the terminal, so it is passed on.
    const interrupted = (signal: NodeJS.Signals) => {
      kill()
      process.exit(signal === 'SIGINT' ? 130 : 143)
    }
    process.once('SIGINT', interrupted).once('SIGTERM', interrupted)
    const timer = setTimeout(() => {
      timedOut = true
      kill()
      child.stdout.destroy()
    }, timeoutMs)

    const done = (exitCode: number, note = '') => {
      clearTimeout(timer)
      process.off('SIGINT', interrupted).off('SIGTERM', interrupted)
      resolve({ exitCode, output: `${cut ? CUT : ''}${output}${note}` })
    }

    child.on('error', (error) => done(127, error.message))
    child.on('close', (code) => {
      if (timedOut) done(124, `\n(timed out after ${timeoutMs / 1000}s)`)
      else done(code ?? 1)
    })
  })
}
