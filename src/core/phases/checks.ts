// The commands that show a change works. They run before it too, so an old failure is not taken for its own.
import type { Shell } from '../project.ts'

export type Check = { command: string } & (
  | { status: 'passed' | 'declined'; output?: undefined; before?: undefined }
  /** `before`: it already failed before the change. */
  | { status: 'failed'; output: string; before?: boolean }
)

async function run(shell: Shell, command: string): Promise<Check> {
  const result = await shell.run(command, { remember: command })
  if (!result.approved) return { command, status: 'declined' }
  if (result.exitCode === 0) return { command, status: 'passed' }
  return { command, status: 'failed', output: result.output }
}

/** Every command, before anything is changed. */
export async function baseline(shell: Shell, commands: string[]): Promise<Check[]> {
  const checks: Check[] = []
  for (const command of commands) checks.push(await run(shell, command))
  return checks
}

/** One command at a time, after a change. A new failure ends the round; a refusal or an old failure does not. */
export async function runChecks(shell: Shell, commands: string[], failing: ReadonlySet<string> = new Set()): Promise<Check[]> {
  const checks: Check[] = []
  for (const command of commands) {
    const check = await run(shell, command)
    if (check.status !== 'failed') checks.push(check)
    else if (failing.has(command)) checks.push({ ...check, before: true })
    else {
      checks.push(check)
      break
    }
  }
  return checks
}
