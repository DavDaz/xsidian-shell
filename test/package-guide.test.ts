// The guide for authors is what they copy, so its examples are installed and loaded as they are written.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadExtensions, modelsOf } from '../src/adapters/extensions.ts'
import { installPackage, listPackages } from '../src/adapters/packages.ts'
import { tempDirectory, write } from './temp-repo.ts'

const CREATOR = join(import.meta.dir, '../packages/xsidian-package-creator')
const GUIDE = readFileSync(join(CREATOR, 'skills/create-xsidian-package/references/guide.md'), 'utf8')

/** The files the guide shows, each under a line with its path between backquotes and a colon. */
const examples = [...GUIDE.matchAll(/^`([^`\n]+)`:\n\n(`{3,})\w+\n([\s\S]*?)\n\2$/gm)].map((found) => ({ path: found[1]!, content: found[3]! }))

const folderOf = (name: string) => {
  const folder = tempDirectory()
  for (const { path, content } of examples) if (path.startsWith(`${name}/`)) write(folder, path.slice(name.length + 1), content)
  return folder
}

test('the skill that makes packages installs with its guide', async () => {
  const home = tempDirectory()

  const result = await installPackage(home, CREATOR)

  expect(result).toMatchObject({ skills: ['create-xsidian-package'], unused: [], unsaved: 0, unread: [] })
  const [skill] = (await listPackages(home)).packages[0]!.skills
  expect(skill!.documents).toEqual(['references/guide.md'])
})

test('the skill package of the guide installs', async () => {
  const result = await installPackage(tempDirectory(), folderOf('xsidian-tidy-commits'))

  expect(result).toMatchObject({ name: 'xsidian-tidy-commits', skills: ['tidy-commits'], unused: [], unread: [] })
})

test('the model package of the guide installs, loads and answers', async () => {
  const home = tempDirectory()
  await installPackage(home, folderOf('xsidian-echo'), undefined, { accept: async () => true, dependencies: async () => {} })

  const loaded = await loadExtensions(home, (await listPackages(home)).packages)

  expect(loaded.problems).toEqual([])
  expect(modelsOf(loaded).map((model) => model.id)).toEqual(['echo/one'])
  const said: unknown[] = []
  for await (const event of loaded.providers[0]!.create('one').stream([{ role: 'user', content: [{ type: 'textBlock', text: 'hi' }] }] as never)) said.push(event)
  expect(said).toContainEqual({ type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text: 'You said: hi' } })
})
