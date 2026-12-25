import { expect, test } from 'bun:test'
import { baseline, runChecks } from '../src/core/phases/checks.ts'
import type { CommandResult, Shell } from '../src/core/project.ts'

function shell(results: Record<string, number>) {
  const commands: string[] = []
  const run: Shell = {
    run: async (command): Promise<CommandResult> => {
      commands.push(command)
      return results[command] === undefined ? { approved: false } : { approved: true, exitCode: results[command], output: `out of ${command}` }
    },
  }
  return { run, commands }
}

test('before a change every command runs, whatever fails', async () => {
  const { run, commands } = shell({ a: 1, b: 0 })

  const checks = await baseline(run, ['a', 'b', 'c'])

  expect(commands).toEqual(['a', 'b', 'c'])
  expect(checks).toEqual([
    { command: 'a', status: 'failed', output: 'out of a' },
    { command: 'b', status: 'passed' },
    { command: 'c', status: 'declined' },
  ])
})

test('after it, a failure that was there goes on and a new one ends the round', async () => {
  const { run, commands } = shell({ old: 1, new: 1, last: 0 })

  const checks = await runChecks(run, ['old', 'new', 'last'], new Set(['old']))

  expect(commands).toEqual(['old', 'new'])
  expect(checks).toEqual([
    { command: 'old', status: 'failed', output: 'out of old', before: true },
    { command: 'new', status: 'failed', output: 'out of new' },
  ])
})

test('each check can be remembered by its own text', async () => {
  const remembered: (string | undefined)[] = []
  const run: Shell = { run: async (_, options) => (remembered.push(options?.remember), { approved: false }) }

  await baseline(run, ['a'])
  await runChecks(run, ['b'])

  expect(remembered).toEqual(['a', 'b'])
})

test('a command that is not found or cannot be run did not start', async () => {
  const { run } = shell({ missing: 127, locked: 126, wrong: 1 })

  const checks = await baseline(run, ['missing', 'locked', 'wrong'])

  expect(checks.map((check) => check.status === 'failed' && Boolean(check.unstartable))).toEqual([true, true, false])
})
