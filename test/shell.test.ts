import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createShell } from '../src/adapters/shell.ts'
import { tempDirectory } from './temp-repo.ts'

const yes = async () => true

test('asks with the whole command and runs nothing when refused', async () => {
  const root = tempDirectory()
  const asked: string[] = []
  const shell = createShell(root, async (command) => (asked.push(command), false))

  expect(await shell.run('touch a && touch b')).toEqual({ approved: false })
  expect(asked).toEqual(['touch a && touch b'])
  expect(existsSync(join(root, 'a'))).toBe(false)
})

test('runs an approved command in the project and gives its exit code and output', async () => {
  const root = tempDirectory()

  const result = await createShell(root, yes).run('pwd; echo oops >&2; exit 3')

  expect(result).toEqual({ approved: true, exitCode: 3, output: `${root}\noops\n` })
})

test('asks again for every run', async () => {
  let asked = 0
  const shell = createShell(tempDirectory(), async () => (asked++, true))

  await shell.run('true')
  await shell.run('true')

  expect(asked).toBe(2)
})

test('gives no input, so a command cannot wait for the person', async () => {
  expect(await createShell(tempDirectory(), yes).run('cat')).toEqual({ approved: true, exitCode: 0, output: '' })
})

test('keeps only the end of a long output', async () => {
  const result = await createShell(tempDirectory(), yes, { maxOutput: 20 }).run('seq 1000')

  const all = Array.from({ length: 1000 }, (_, index) => `${index + 1}\n`).join('')
  expect(result.approved && result.output).toBe(`(cut: start not shown)\n${all.slice(-20)}`)
})

test('kills the whole group when the time runs out, and says so', async () => {
  const root = tempDirectory()

  const result = await createShell(root, yes, { timeoutMs: 200 }).run('(sleep 1; touch late) & sleep 5')

  expect(result.approved && result.exitCode).not.toBe(0)
  expect(result.approved && result.output).toContain('timed out')
  await Bun.sleep(1200)
  expect(existsSync(join(root, 'late'))).toBe(false)
})
