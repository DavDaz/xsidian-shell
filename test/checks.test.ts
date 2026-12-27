import { expect, test } from 'bun:test'
import { baseline, runChecks, settle } from '../src/core/phases/checks.ts'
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

const failing = { command: 'a', status: 'failed' as const, output: 'BOOM' }
const answers = (...replies: (string | undefined)[]) => {
  const asked: string[] = []
  return { asked, another: async ({ command }: { command: string }) => (asked.push(command), replies[asked.length - 1]) }
}

test('asks for another command while the one given fails, and an empty answer keeps the last', async () => {
  const { asked, another } = answers(' b ', '  ')
  const shell = { run: async () => ({ approved: true as const, exitCode: 1, output: 'BOOM' }) }

  expect(await settle(shell, failing, another)).toEqual({ command: 'b', status: 'failed', output: 'BOOM' })
  expect(asked).toEqual(['a', 'b'])
})

test('asks nothing about a check that passed', async () => {
  const { asked, another } = answers('b')
  const shell = { run: async () => ({ approved: true as const, exitCode: 0, output: '' }) }

  await settle(shell, { command: 'a', status: 'passed' }, another)

  expect(asked).toEqual([])
})

test('a replacement that is not approved leaves the check as it was', async () => {
  const { another } = answers('b')

  expect(await settle({ run: async () => ({ approved: false }) }, failing, another)).toEqual(failing)
})

test('a blocked check is declined, with the reason', async () => {
  const run: Shell = { run: async () => ({ approved: false, blocked: 'why' }) }

  expect(await baseline(run, ['a'])).toEqual([{ command: 'a', status: 'declined', reason: 'why' }])
})

test('a new command that is blocked is told, and another is asked for', async () => {
  const run: Shell = {
    run: async (command) => (command === 'b' ? { approved: false, blocked: 'why' } : { approved: true, exitCode: 0, output: '' }),
  }
  const shown: string[] = []
  const answers = ['b', 'c']

  const check = await settle(run, { command: 'a', status: 'failed', output: 'BOOM' }, async ({ output }) => (shown.push(output), answers.shift()))

  expect(shown).toEqual(['BOOM', '`b` was blocked: why'])
  expect(check).toEqual({ command: 'c', status: 'passed' })
})
