import { afterEach, expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createJobs, type Jobs } from '../src/adapters/jobs.ts'
import { createShell, type Approval } from '../src/adapters/shell.ts'
import { createBashTool } from '../src/adapters/strands/coding-tools/bash.ts'
import type { Actions } from '../src/core/agent-runner.ts'
import { tempDirectory } from './temp-repo.ts'

let opened: Jobs[] = []
afterEach(async () => {
  for (const jobs of opened.splice(0)) await jobs.close()
})

function open(answer: Approval = 'once') {
  const root = tempDirectory()
  const actions: Actions = { edits: 0, commands: [] }
  const shell = createShell(root, async () => answer)
  const jobs = createJobs(shell)
  opened.push(jobs)
  const tool = createBashTool(shell, actions, jobs)
  const bash = async (input: object, cancelSignal?: AbortSignal) =>
    (await tool.invoke(input as never, cancelSignal ? ({ cancelSignal } as never) : undefined)) as string
  return { root, actions, bash }
}

const failure = (run: Promise<string>) => run.then(() => '', (error: Error) => error.message)
const savedIn = (text: string) => /Full output: ([^\]]+)\]/.exec(text)![1]!

test('gives what a command prints, errors included, and notes it', async () => {
  const { bash, actions } = open()

  expect(await bash({ command: 'echo out; echo err >&2' })).toBe('out\nerr\n')
  expect(await bash({ command: 'true' })).toBe('(no output)')
  expect(actions.commands).toEqual([
    { command: 'echo out; echo err >&2', exitCode: 0, edits: 0 },
    { command: 'true', exitCode: 0, edits: 0 },
  ])
})

test('runs with bash, in the project', async () => {
  const { bash, root } = open()

  expect(await bash({ command: '[[ -n $BASH_VERSION ]] && pwd' })).toBe(`${root}\n`)
})

test('a command that fails is an error of the tool, with what it printed', async () => {
  const { bash, actions } = open()

  expect(await failure(bash({ command: 'echo boom; exit 3' }))).toBe('boom\n\n\nCommand exited with code 3')
  expect(actions.commands[0]).toMatchObject({ exitCode: 3 })
})

test('keeps the end of a long output and saves all of it where only the person can read it', async () => {
  const { bash } = open()

  const result = await bash({ command: 'seq 3000' })

  expect(result).toContain('\n3000\n\n[Showing lines 1001-3000 of 3000. Full output: ')
  expect(result.startsWith('1001\n')).toBe(true)
  const file = savedIn(result)
  expect(readFileSync(file, 'utf8')).toBe(Array.from({ length: 3000 }, (_, index) => `${index + 1}\n`).join(''))
  expect(statSync(file).mode & 0o777).toBe(0o600)
})

test('cuts by size, also in one very long line', async () => {
  const { bash } = open()

  const many = await bash({ command: `for i in $(seq 200); do printf '%01000d\\n' $i; done` })
  const one = await bash({ command: `head -c 300000 /dev/zero | tr '\\0' x` })

  expect(many).toContain('of 200 (50.0KB limit). Full output: ')
  expect(one).toContain('[Showing last 50.0KB of line 1 (line is 293.0KB). Full output: ')
  expect(readFileSync(savedIn(one), 'utf8')).toHaveLength(300_000)
})

test('stops a command that takes longer than it was given', async () => {
  const { bash, root } = open()

  expect(await failure(bash({ command: '(sleep 1; touch late) & echo started; sleep 5', timeout: 0.2 }))).toBe(
    'started\n\n\nCommand timed out after 0.2 seconds',
  )
  await Bun.sleep(1100)
  expect(existsSync(join(root, 'late'))).toBe(false)
})

test('stops a command when the message is cancelled, and does not start one after', async () => {
  const { bash, root } = open()
  const cancel = new AbortController()
  setTimeout(() => cancel.abort(), 200)

  expect(await failure(bash({ command: 'echo started; sleep 5' }, cancel.signal))).toBe('started\n\n\nCommand aborted')
  expect(await failure(bash({ command: 'touch after' }, cancel.signal))).toBe('Command aborted')
  expect(existsSync(join(root, 'after'))).toBe(false)
})

test('does not wait for what a command leaves running', async () => {
  const { bash } = open()
  const started = performance.now()

  expect(await bash({ command: 'sleep 3 & echo done' })).toBe('done\n')
  expect(performance.now() - started).toBeLessThan(2000)
})

test('says why a command did not run', async () => {
  const blocked = open()
  const refused = open('no')

  expect(await failure(blocked.bash({ command: 'git push' }))).toContain('Blocked, so it did not run')
  expect(await failure(refused.bash({ command: 'rm -r src' }))).toBe('The person refused to run it. Do not ask for it again.')
  expect([...blocked.actions.commands, ...refused.actions.commands]).toEqual([])
})
