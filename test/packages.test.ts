import { expect, test } from 'bun:test'
import { existsSync, readdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { installPackage, listPackages, removePackage, type Fetch } from '../src/adapters/packages.ts'
import { fakeRegistry, skill } from './fake-registry.ts'
import { tempDirectory, write } from './temp-repo.ts'

const installed = (home: string, ...path: string[]) => join(home, '.xsidian-shell', 'packages', ...path)

/** Every file under a folder, by path from it. */
const filesIn = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort()

const demo = {
  'package.json': JSON.stringify({ name: 'demo', pi: { skills: ['./skills'], extensions: ['./index.js'], prompts: ['./prompts'] } }),
  'index.js': 'export default () => {}',
  'README.md': '# demo',
  'prompts/review.md': 'Review it.',
  'skills/tidy/SKILL.md': skill('tidy'),
  'skills/tidy/references/rules.md': 'Rule one.',
  'skills/tidy/data.json': '{}',
  'skills/tidy/scripts/run.sh': 'echo hi',
  'skills/tidy/tool.mjs': 'export {}',
  'skills/tidy/.env': 'TOKEN=1',
  'skills/tidy/secrets.json': '{}',
}

test('installs the documents of the skills and nothing that runs', async () => {
  const home = tempDirectory()
  const registry = await fakeRegistry(demo)

  const result = await installPackage(home, 'npm:demo', registry.fetch)

  expect(result).toEqual({ name: 'demo', version: '1.0.0', skills: ['tidy'], unused: ['extensions', 'prompts'], unsaved: 4, unread: [] })
  expect(filesIn(installed(home, 'demo'))).toEqual(['package.json', 'skills/tidy/SKILL.md', 'skills/tidy/data.json', 'skills/tidy/references/rules.md', 'xsidian-shell.json'])
  expect(registry.asked[0]).toBe('https://registry.npmjs.org/demo/latest')
})

test('takes a version and a scoped name', async () => {
  const home = tempDirectory()
  const registry = await fakeRegistry({ 'skills/a/SKILL.md': skill('a') }, { name: '@me/demo', version: '2.1.0' })

  await installPackage(home, 'npm:@me/demo@2.1.0', registry.fetch)

  expect(registry.asked[0]).toBe('https://registry.npmjs.org/@me/demo/2.1.0')
  expect(existsSync(installed(home, '@me', 'demo', 'skills', 'a', 'SKILL.md'))).toBe(true)
})

const layout = {
  'skills/one/SKILL.md': skill('one'),
  'skills/two/SKILL.md': skill('two'),
  'skills/two/examples/SKILL.md': skill('example'),
  'skills/group/three/SKILL.md': skill('three'),
  'skills/loose.md': skill('loose'),
  'skills/README.md': 'Not a skill.',
  'more/four/SKILL.md': skill('four'),
  'node_modules/x/skills/five/SKILL.md': skill('five'),
}

const skillsOf = async (manifest: object | undefined, files: Record<string, string> = layout) => {
  const registry = await fakeRegistry({ ...files, 'package.json': JSON.stringify({ name: 'demo', ...(manifest ? { pi: manifest } : {}) }) })
  return (await installPackage(tempDirectory(), 'npm:demo', registry.fetch)).skills
}

test.each([
  ['no manifest: the skills folder', undefined, ['loose', 'one', 'three', 'two']],
  ['the folders it declares', { skills: ['./skills/group', 'more'] }, ['four', 'three']],
  ['a glob', { skills: ['./skills/t*'] }, ['two']],
  ['exclusions by folder name', { skills: ['skills', '!two', '!loose.md'] }, ['one', 'three']],
  ['one file', { skills: ['skills/one/SKILL.md'] }, ['one']],
])('finds skills with %s', async (_, manifest, skills) => {
  expect(await skillsOf(manifest)).toEqual(skills)
})

test('says which files of the skills folders are not skills it can read', async () => {
  const registry = await fakeRegistry({ 'skills/a/SKILL.md': skill('a'), 'skills/b/SKILL.md': '# no header' })

  const result = await installPackage(tempDirectory(), 'npm:demo', registry.fetch)

  expect(result).toMatchObject({ skills: ['a'], unread: ['skills/b/SKILL.md'] })
})

test.each(['git:github.com/me/demo', './demo', 'demo', 'npm:../demo', 'npm:demo@../x', 'npm:@me/../x'])(
  'takes only npm packages, so %p is refused without asking anyone',
  async (source) => {
    const registry = await fakeRegistry({ 'skills/a/SKILL.md': skill('a') })

    await expect(installPackage(tempDirectory(), source, registry.fetch)).rejects.toThrow('npm:')
    expect(registry.asked).toEqual([])
  },
)

/** Nothing installed, and no folder left half made. */
function untouched(home: string) {
  const folder = installed(home)
  expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([])
}

test.each([
  ['a tarball that is not the one announced', { integrity: `sha512-${'A'.repeat(86)}==` }, { 'skills/a/SKILL.md': skill('a') }, 'integrity'],
  ['a tarball somewhere else', { tarball: 'https://example.com/demo.tgz' }, { 'skills/a/SKILL.md': skill('a') }, 'registry.npmjs.org'],
  ['a path that leads out', {}, { 'skills/a/SKILL.md': skill('a'), 'skills/../../../evil.md': 'x' }, 'outside'],
  ['no skills', {}, { 'index.js': '', 'package.json': '{"pi":{"extensions":["./index.js"]}}' }, 'has no skills'],
])('refuses %s', async (_, published, files, message) => {
  const home = tempDirectory()
  const registry = await fakeRegistry(files as Record<string, string>, published)

  await expect(installPackage(home, 'npm:demo', registry.fetch)).rejects.toThrow(message)
  untouched(home)
})

test('a package with no skills says what it ships instead', async () => {
  const registry = await fakeRegistry({ 'extensions/a.ts': '' })

  await expect(installPackage(tempDirectory(), 'npm:demo', registry.fetch)).rejects.toThrow('it ships extensions, which xsidian-shell does not run')
})

test('says when npm does not have it, or cannot be reached', async () => {
  const missing: Fetch = async () => new Response('', { status: 404 })
  const offline: Fetch = async () => {
    throw new Error('getaddrinfo ENOTFOUND')
  }

  await expect(installPackage(tempDirectory(), 'npm:nothing', missing)).rejects.toThrow('npm has no nothing@latest')
  await expect(installPackage(tempDirectory(), 'npm:nothing', offline)).rejects.toThrow('ENOTFOUND')
})

test('stops a download that is too large', async () => {
  const registry = await fakeRegistry({ 'skills/a/SKILL.md': skill('a') })
  const endless: Fetch = async (url, init) =>
    url.endsWith('.tgz') ? new Response(new Uint8Array(31 * 1024 * 1024)) : registry.fetch(url, init)
  const home = tempDirectory()

  await expect(installPackage(home, 'npm:demo', endless)).rejects.toThrow('too large')
  untouched(home)
})

test('installing again replaces what was there', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await fakeRegistry({ 'skills/old/SKILL.md': skill('old') })).fetch)

  await installPackage(home, 'npm:demo', (await fakeRegistry({ 'skills/new/SKILL.md': skill('new') }, { version: '2.0.0' })).fetch)

  expect(filesIn(installed(home, 'demo'))).toEqual(['skills/new/SKILL.md', 'xsidian-shell.json'])
  expect(readdirSync(installed(home))).toEqual(['demo'])
})

test('does not replace a folder it did not install', async () => {
  const home = tempDirectory()
  write(home, '.xsidian-shell/packages/demo/mine.md', 'mine')
  const registry = await fakeRegistry({ 'skills/a/SKILL.md': skill('a') })

  await expect(installPackage(home, 'npm:demo', registry.fetch)).rejects.toThrow('not installed by xsidian-shell')
  expect(filesIn(installed(home, 'demo'))).toEqual(['mine.md'])
})

test('lists what is installed, with the documents of each skill', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await fakeRegistry(demo)).fetch)
  const scoped = await fakeRegistry({ 'skills/b/SKILL.md': '---\ndescription: B.\ndisable-model-invocation: true\n---\nBody' }, { name: '@me/b' })
  await installPackage(home, 'npm:@me/b', scoped.fetch)

  const { packages, broken } = await listPackages(home)

  expect(broken).toEqual([])
  expect(packages.map(({ name, version }) => [name, version])).toEqual([['@me/b', '1.0.0'], ['demo', '1.0.0']])
  expect(packages[0]!.skills).toMatchObject([{ name: 'b', description: 'B.', hidden: true, package: '@me/b', documents: [] }])
  const [tidy] = packages[1]!.skills
  expect(tidy).toMatchObject({ name: 'tidy', hidden: false, documents: ['data.json', 'references/rules.md'] })
  expect(await tidy!.read()).toBe(skill('tidy'))
  expect(await tidy!.read('references/rules.md')).toBe('Rule one.')
})

test('a skill reads only its own documents, also when one became a link', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await fakeRegistry(demo)).fetch)
  write(home, 'private.md', 'private')
  symlinkSync(join(home, 'private.md'), installed(home, 'demo', 'skills', 'tidy', 'link.md'))
  const [tidy] = (await listPackages(home)).packages[0]!.skills

  expect(tidy!.documents).not.toContain('link.md')
  await expect(tidy!.read('link.md')).rejects.toThrow('no document')
  await expect(tidy!.read('../../xsidian-shell.json')).rejects.toThrow('no document')
})

test('an index that points outside its package reads nothing there', async () => {
  const home = tempDirectory()
  write(home, 'private.md', skill('private'))
  write(home, '.xsidian-shell/packages/demo/xsidian-shell.json', JSON.stringify({ name: 'demo', version: '1.0.0', skills: ['../../../private.md'] }))

  expect((await listPackages(home)).packages[0]!.skills).toEqual([])
})

test('a folder that cannot be read is named, and the rest are listed', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await fakeRegistry(demo)).fetch)
  write(home, '.xsidian-shell/packages/odd/xsidian-shell.json', 'not json')

  const { packages, broken } = await listPackages(home)

  expect([packages.map((one) => one.name), broken]).toEqual([['demo'], ['odd']])
})

test('a package installed before with its code is read for its skills only', async () => {
  const home = tempDirectory()
  const index = { name: 'demo', version: '1.0.0', skills: ['skills/tidy/SKILL.md'], extensions: true }
  write(home, '.xsidian-shell/packages/demo/xsidian-shell.json', JSON.stringify(index))
  write(home, '.xsidian-shell/packages/demo/skills/tidy/SKILL.md', skill('tidy'))
  write(home, '.xsidian-shell/packages/demo/index.js', 'export default () => {}')

  const { packages, broken } = await listPackages(home)

  expect(broken).toEqual([])
  expect(packages).toEqual([{ name: 'demo', version: '1.0.0', skills: [expect.objectContaining({ name: 'tidy' })] }])
})

test('nothing is installed at first', async () => {
  expect(await listPackages(tempDirectory())).toEqual({ packages: [], broken: [] })
})

test('removes a package, and the folder of its scope when it is left empty', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:@me/b', (await fakeRegistry({ 'skills/b/SKILL.md': skill('b') }, { name: '@me/b' })).fetch)

  expect(await removePackage(home, 'npm:@me/b')).toBe('@me/b')
  expect(readdirSync(installed(home))).toEqual([])
})

test.each(['demo', '../..', '.', '@me', '/etc'])('refuses to remove %p, which is not installed', async (name) => {
  const home = tempDirectory()
  write(home, '.xsidian-shell/packages/demo/mine.md', 'mine')

  await expect(removePackage(home, name)).rejects.toThrow()
  expect(existsSync(installed(home, 'demo', 'mine.md'))).toBe(true)
})
