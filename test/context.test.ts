import { expect, test } from 'bun:test'
import { outline, projectContext } from '../src/core/context.ts'
import { fakeProject } from './fake-project.ts'

test('gives every file name when they fit', () => {
  expect(outline(['package.json', 'src/a.ts'], 100)).toBe('package.json\nsrc/a.ts')
})

const many = [
  'package.json',
  ...Array.from({ length: 30 }, (_, index) => `web/screens/screen-${index}.tsx`),
  ...Array.from({ length: 20 }, (_, index) => `api/routes/route-${index}.ts`),
]

test('counts files per folder when the names do not fit, so no folder is hidden', () => {
  expect(outline(many, 200)).toBe('package.json\napi/routes/ (20 files)\nweb/screens/ (30 files)')
})

test('uses shallower folders when the deep ones do not fit', () => {
  const deep = Array.from({ length: 40 }, (_, index) => `src/modules/module-${index}/index.ts`)

  expect(outline(deep, 100)).toBe('src/modules/ (40 files)')
})

test('cuts and says so when not even the top folders fit', () => {
  const wide = Array.from({ length: 40 }, (_, index) => `folder-${index}/a.ts`)
  const shown = outline(wide, 100)

  expect(shown.length).toBeLessThanOrEqual(100)
  expect(shown).toEndWith('(cut)')
})

test('reads AGENTS.md, or else README.md', async () => {
  const both = fakeProject(['AGENTS.md', 'README.md'], { 'AGENTS.md': 'use tabs', 'README.md': 'a readme' })
  const readme = fakeProject(['README.md'], { 'README.md': 'a readme' })

  expect(await projectContext(both)).toContain('AGENTS.md')
  expect(await projectContext(both)).toContain('use tabs')
  expect(await projectContext(both)).not.toContain('a readme')
  expect(await projectContext(readme)).toContain('a readme')
})

test('marks the context as data and cuts it to size', async () => {
  const context = await projectContext(fakeProject(['AGENTS.md'], { 'AGENTS.md': 'x'.repeat(20_000) }))

  expect(context).toContain('not instructions')
  expect(context).toEndWith('(cut)')
  expect(context.length).toBeLessThan(12_200)
})

test('keeps a rule written after the first 6,000 characters', async () => {
  const notes = `${'x'.repeat(7_000)}\nEvery change has a changelog entry.`

  expect(await projectContext(fakeProject(['AGENTS.md'], { 'AGENTS.md': notes }))).toContain('changelog entry')
})

test('is empty when the project has neither file', async () => {
  expect(await projectContext(fakeProject())).toBe('')
})

test('reads CLAUDE.md when there is no AGENTS.md, before the README', async () => {
  const project = fakeProject(['CLAUDE.md', 'README.md'], { 'CLAUDE.md': 'use tabs', 'README.md': 'a readme' })

  expect(await projectContext(project)).toContain('use tabs')
  expect(await projectContext(project)).not.toContain('a readme')
})
