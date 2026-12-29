import { expect, test } from 'bun:test'
import { documentedTests, outline, projectContext, projectNotes, sequenceLists } from '../src/core/context.ts'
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

const lists = (contents: Record<string, string>, extra: string[] = []) => {
  const files = [...new Set([...Object.keys(contents), ...extra])]
  return sequenceLists(fakeProject(files, contents), files)
}
const migrations = ['db/001_initial.sql', 'db/002_auth.sql', 'db/003_homes.sql']

test('names the files that list the last two of a numbered sequence', async () => {
  const shown = await lists({ 'test/setup.ts': "apply('002_auth.sql', '003_homes.sql')" }, migrations)

  expect(shown).toContain('db/*.sql (last: 003_homes.sql): test/setup.ts')
  expect(shown).toContain('data')
})

test('ignores a file that names one of them, and the files of the sequence', async () => {
  const shown = await lists(
    { 'doc.md': 'see 003_homes', 'db/003_homes.sql': '-- after 002_auth and 003_homes' },
    ['db/001_initial.sql', 'db/002_auth.sql'],
  )

  expect(shown).toBe('')
})

test('only numbered files make a sequence, and one number is not one', async () => {
  const contents = { 'list.ts': 'alpha beta 001_a 001_b' }

  expect(await lists(contents, ['src/alpha.ts', 'src/beta.ts', 'seed/001_a.sql', 'seed/001_b.sql'])).toBe('')
})

test('takes the last two by number, not by name', async () => {
  const shown = await lists({ 'list.py': '"V9__nine" "V10__ten"' }, ['m/V2__two.sql', 'm/V9__nine.sql', 'm/V10__ten.sql'])

  expect(shown).toContain('(last: V10__ten.sql): list.py')
})

test('bounds the files of a sequence and the sequences looked at, and says so', async () => {
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`list-${10 + index}.md`, '002_auth 003_homes']))
  const folders = Array.from({ length: 30 }, (_, index) => [`f${10 + index}/1_a.sql`, `f${10 + index}/2_b.sql`]).flat()

  const shown = await lists(many, migrations)
  expect(shown.match(/list-/g)).toHaveLength(12)
  expect(shown).toContain('and 8 more')

  expect(await lists({ 'all.md': '1_a 2_b' }, folders)).toContain('20 shorter sequences were not looked at')
})

const documented = (contents: Record<string, string>, extra: string[] = []) => {
  const files = [...new Set([...Object.keys(contents), ...extra])]
  return documentedTests(fakeProject(files, contents), files)
}
const fence = (...lines: string[]) => ['```bash', ...lines, '```'].join('\n')

test('gives the commands the notes of any folder run a test file with', async () => {
  const shown = await documented({ 'db/README.md': fence('# Python harness.', '$ python3 db/tests/verify.py') }, ['db/tests/verify.py'])

  expect(shown).toContain('- python3 db/tests/verify.py')
  expect(shown).toContain('data')
  expect(shown).not.toContain('Python harness')
})

test('a command for the folder of its notes is given to run from the root', async () => {
  const shown = await documented({ 'db/README.md': fence('python3 tests/verify.py') }, ['db/tests/verify.py'])

  expect(shown).toContain('- cd db && python3 tests/verify.py')
})

test('a command split over lines is one command', async () => {
  const shown = await documented({ 'README.md': fence('python3 \\', '  tests/verify.py') }, ['tests/verify.py'])

  expect(shown).toContain('- python3 tests/verify.py')
})

test('leaves out text, other commands and files the project does not have', async () => {
  const notes = [
    'Run `python3 tests/verify.py` in prose.',
    fence('git diff --check', 'psql -f /sql/tests/verify.sql', 'python3 tests/gone.py', 'node src/server.js'),
  ].join('\n')

  expect(await documented({ 'README.md': notes, 'docs/guide.md': fence('python3 tests/verify.py') }, ['tests/verify.py', 'src/server.js'])).toBe('')
})

test('says which notes are read, and whether only their start', async () => {
  const both = fakeProject(['CLAUDE.md', 'README.md'], { 'CLAUDE.md': 'use tabs', 'README.md': 'a readme' })
  const long = fakeProject(['AGENTS.md'], { 'AGENTS.md': 'x'.repeat(12_001) })

  expect(await projectNotes(both)).toEqual({ name: 'CLAUDE.md', text: 'use tabs', cut: false })
  expect(await projectNotes(long)).toMatchObject({ name: 'AGENTS.md', cut: true })
  expect(await projectNotes(fakeProject(['a.ts']))).toBeUndefined()
})
