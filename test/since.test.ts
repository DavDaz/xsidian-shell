import { expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { snapshot } from '../src/core/phases/verify.ts'
import { since } from '../src/core/since.ts'
import { git, tempRepo, write } from './temp-repo.ts'

test('sees only what differs from the tree it was given, a file changed back included', async () => {
  const root = tempRepo({ 'kept.ts': 'one\n', 'again.ts': 'one\n', 'back.ts': 'one\n', 'clean.ts': 'one\n' })
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init')
  for (const file of ['kept.ts', 'again.ts', 'back.ts']) write(root, file, 'before\n')
  write(root, 'old-new.ts', 'before\n')
  const workspace = new GitWorkspace(root, async () => [])
  const only = since(workspace, await snapshot(workspace))

  expect(await only.changes()).toEqual([])
  expect(await only.diff()).toBe('')

  write(root, 'again.ts', 'after\n')
  write(root, 'back.ts', 'one\n')
  write(root, 'clean.ts', 'after\n')
  write(root, 'new.ts', 'after\n')

  expect(await only.changes()).toEqual(['again.ts', 'back.ts', 'clean.ts', 'new.ts'])
  const diff = await only.diff()
  for (const part of ['again.ts', 'clean.ts', 'new.ts', '+after']) expect(diff).toContain(part)
  for (const part of ['kept.ts', 'old-new.ts']) expect(diff).not.toContain(part)
  expect(await only.diff(['new.ts'])).not.toContain('new.ts')

  rmSync(join(root, 'old-new.ts'))
  expect(await only.changes()).toContain('old-new.ts')
})
