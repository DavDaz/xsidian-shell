// The commands that show a change works. They run before it too, so an old failure is not taken for its own.
import type { Shell } from '../project.ts'

export type Check = { command: string } & (
  /** `reason`: set when the command is blocked, and not refused by the person. */
  | { status: 'passed' | 'declined'; output?: undefined; before?: undefined; unstartable?: undefined; reason?: string }
  /** `before`: it already failed before the change. `unstartable`: it never ran, so it checked nothing. */
  | { status: 'failed'; output: string; before?: boolean; unstartable?: boolean }
)

/** Another command for one that fails before anything is changed. Undefined or empty keeps it. */
export type NewCommand = (check: { command: string; output: string; unstartable?: boolean }) => Promise<string | undefined>

/** How a shell says that a command was not found, or could not be run. */
export const NOT_STARTED = new Set([126, 127])

async function run(shell: Shell, command: string): Promise<Check> {
  const result = await shell.run(command, { remember: command })
  if (!result.approved) return { command, status: 'declined', ...(result.blocked ? { reason: result.blocked } : {}) }
  if (result.exitCode === 0) return { command, status: 'passed' }
  return { command, status: 'failed', output: result.output, ...(NOT_STARTED.has(result.exitCode) ? { unstartable: true } : {}) }
}

/** Every command, before anything is changed. */
export async function baseline(shell: Shell, commands: string[]): Promise<Check[]> {
  const checks: Check[] = []
  for (const command of commands) checks.push(await run(shell, command))
  return checks
}

/**
 * Asks for another command while one fails before anything is changed: what it covers could not be told
 * apart from an old failure. The same command runs again, as what it needs may have been fixed.
 */
export async function settle(shell: Shell, check: Check, another: NewCommand): Promise<Check> {
  let current = check
  while (current.status === 'failed') {
    const command = (await another(current))?.trim()
    if (!command) break
    const next = await run(shell, command)
    if (next.status === 'declined') {
      if (!next.reason) break
      current = { ...current, output: `\`${command}\` was blocked: ${next.reason}` }
      continue
    }
    current = next
  }
  return current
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
