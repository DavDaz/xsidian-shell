import { expect, test } from 'bun:test'
import { readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { saveFindings } from '../src/adapters/task-store.ts'
import { tempDirectory, write } from './temp-repo.ts'

const NOW = new Date('2026-12-23T17:05:09.123Z')

test('writes findings.json in a new task folder each time', async () => {
  const root = tempDirectory()

  const first = await saveFindings(root, { n: 1 }, NOW)
  const second = await saveFindings(root, { n: 2 }, NOW)

  expect(first).toBe(join(root, '.xsidian-shell/tasks/20261223-170509-123/findings.json'))
  expect(second).not.toBe(first)
  expect(JSON.parse(readFileSync(first, 'utf8'))).toEqual({ n: 1 })
})

// The repository is not trusted: a committed link must not move the writes elsewhere.
test.each(['.xsidian-shell', '.xsidian-shell/tasks'])('refuses to write when %s is a link', async (link) => {
  const root = tempDirectory()
  const outside = tempDirectory()
  if (link.includes('/')) write(root, '.xsidian-shell/keep', '')
  symlinkSync(outside, join(root, link))

  expect(saveFindings(root, {}, NOW)).rejects.toThrow('not a folder')
  expect(readdirSync(outside)).toEqual([])
})
