import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { installDependencies, installPackage, listPackages, newerVersions, removePackage, updatePackages, type Code, type Fetch, type Update } from '../src/adapters/packages.ts'
import { XsidianError } from '../src/core/errors.ts'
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

test.each(['git:github.com/me/demo', 'demo', 'npm:../demo', 'npm:demo@../x', 'npm:@me/../x'])(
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

/** Says yes or no to the code of a package, and stands for the installation of its dependencies. */
function codeAnswer(yes: boolean, dependencies: Code['dependencies'] = async (folder) => write(folder, 'node_modules/dep/index.js', '')) {
  const asked: string[] = []
  const code: Code = {
    accept: async ({ name, version }) => (asked.push(`${name} ${version}`), yes),
    dependencies,
  }
  return { code, asked }
}

const manifest = (fields: object) => JSON.stringify({ name: 'demo', ...fields, dependencies: { dep: '1.0.0' } })

/** A package that is only code. */
const withCode = {
  'package.json': manifest({ xsidian: { extensions: ['./src/index.ts'] } }),
  'src/index.ts': 'export default () => {}',
  'README.md': '# demo',
}

/** One with skills and code. */
const both = { ...demo, 'package.json': manifest({ xsidian: { extensions: ['./index.js'], skills: ['./skills'] } }) }

test('keeps the whole package, its dependencies and its entries when its code is accepted', async () => {
  const home = tempDirectory()
  const { code, asked } = codeAnswer(true)

  const result = await installPackage(home, 'npm:demo', (await fakeRegistry(withCode)).fetch, code)

  expect(asked).toEqual(['demo 1.0.0'])
  expect(result).toEqual({ name: 'demo', version: '1.0.0', skills: [], unused: [], unsaved: 0, unread: [], extensions: true })
  expect(filesIn(installed(home, 'demo'))).toEqual(['README.md', 'node_modules/dep/index.js', 'package.json', 'src/index.ts', 'xsidian-shell.json'])
  expect((await listPackages(home)).packages).toEqual([{ name: 'demo', version: '1.0.0', skills: [], extensions: ['src/index.ts'], follows: 'latest' }])
  expect(JSON.parse(readFileSync(installed(home, 'demo', 'xsidian-shell.json'), 'utf8')).extensions).toEqual(['src/index.ts'])
})

test('reads the xsidian field instead of the pi one', async () => {
  const files = { ...layout, 'index.js': '', 'package.json': manifest({ pi: { skills: ['more'], extensions: ['./other.js'], prompts: ['p'] }, xsidian: { extensions: ['index.js'], skills: ['./skills/group'] } }) }

  const result = await installPackage(tempDirectory(), 'npm:demo', (await fakeRegistry(files)).fetch, codeAnswer(true).code)

  expect(result).toMatchObject({ skills: ['three'], unused: ['pi.extensions'], extensions: true })
})

test('says the prompts and themes the xsidian field declares are not used', async () => {
  const files = { ...withCode, 'package.json': manifest({ xsidian: { extensions: ['src/index.ts'], prompts: ['p'], themes: ['t'] } }) }

  const result = await installPackage(tempDirectory(), 'npm:demo', (await fakeRegistry(files)).fetch, codeAnswer(true).code)

  expect(result.unused).toEqual(['prompts', 'themes'])
})

test('does not ask about the extensions of Pi, which are not run', async () => {
  const home = tempDirectory()
  const { code, asked } = codeAnswer(true)

  const result = await installPackage(home, 'npm:demo', (await fakeRegistry(demo)).fetch, code)

  expect(asked).toEqual([])
  expect(result).toEqual({ name: 'demo', version: '1.0.0', skills: ['tidy'], unused: ['extensions', 'prompts'], unsaved: 4, unread: [] })
  expect(existsSync(installed(home, 'demo', 'index.js'))).toBe(false)
  expect((await listPackages(home)).packages[0]!.extensions).toBeUndefined()
})

test.each([
  ['a file it does not have', ['./missing.ts']],
  ['a glob', ['./src/*.ts']],
  ['a folder', ['./src']],
  ['a path that leads out', ['../x.ts']],
  ['one that is never saved', ['./.env']],
  ['something that is not a list of paths', './src/index.ts'],
])('installs nothing of a package whose entry is %s', async (_, extensions) => {
  const home = tempDirectory()
  const { code, asked } = codeAnswer(true)
  const files = { ...both, 'src/index.ts': '', '.env': 'A=1', 'package.json': manifest({ xsidian: { extensions, skills: ['skills'] } }) }

  await expect(installPackage(home, 'npm:demo', (await fakeRegistry(files)).fetch, code)).rejects.toThrow('xsidian.extensions')
  expect(asked).toEqual([])
  untouched(home)
})

test.each([
  ['it is refused', codeAnswer(false).code],
  ['nobody can be asked about it', undefined],
])('leaves nothing of a package that is only code when %s', async (_, code) => {
  const home = tempDirectory()

  await expect(installPackage(home, 'npm:demo', (await fakeRegistry(withCode)).fetch, code)).rejects.toThrow('its code was not accepted: nothing was installed')
  untouched(home)
})

test('keeps only the skills when the code is not accepted', async () => {
  const home = tempDirectory()
  const { code, asked } = codeAnswer(false)

  const result = await installPackage(home, 'npm:demo', (await fakeRegistry(both)).fetch, code)

  expect(asked).toEqual(['demo 1.0.0'])
  expect(result).toMatchObject({ skills: ['tidy'], unused: ['extensions'] })
  expect(result.extensions).toBeUndefined()
  expect(filesIn(installed(home, 'demo'))).toEqual(['package.json', 'skills/tidy/SKILL.md', 'skills/tidy/data.json', 'skills/tidy/references/rules.md', 'xsidian-shell.json'])
  expect((await listPackages(home)).packages[0]!.extensions).toBeUndefined()
})

test('asks again each time a package is installed', async () => {
  const home = tempDirectory()
  const yes = codeAnswer(true)
  const no = codeAnswer(false)
  const registry = await fakeRegistry(both)

  await installPackage(home, 'npm:demo', registry.fetch, yes.code)
  await installPackage(home, 'npm:demo', registry.fetch, no.code)

  expect([yes.asked, no.asked]).toEqual([['demo 1.0.0'], ['demo 1.0.0']])
  expect(existsSync(installed(home, 'demo', 'index.js'))).toBe(false)
  expect((await listPackages(home)).packages[0]!.extensions).toBeUndefined()
})

test('does not ask about a tarball that is not the one announced', async () => {
  const { code, asked } = codeAnswer(true)
  const registry = await fakeRegistry(withCode, { integrity: `sha512-${'A'.repeat(86)}==` })

  await expect(installPackage(tempDirectory(), 'npm:demo', registry.fetch, code)).rejects.toThrow('integrity')
  expect(asked).toEqual([])
})

test('keeps no file that would tell the installation what to do, nor an index of its own', async () => {
  const home = tempDirectory()
  const files = { ...withCode, '.npmrc': 'registry=x', 'bunfig.toml': '', '.env': 'A=1', '.env.local': 'B=1', 'bun.lock': '{}', 'bun.lockb': '', 'package-lock.json': '{}', 'yarn.lock': '', 'pnpm-lock.yaml': '', 'npm-shrinkwrap.json': '{}', 'xsidian-shell.json': '{"skills":["../../x"]}' }

  await installPackage(home, 'npm:demo', (await fakeRegistry(files)).fetch, codeAnswer(true).code)

  expect(filesIn(installed(home, 'demo'))).toEqual(['README.md', 'node_modules/dep/index.js', 'package.json', 'src/index.ts', 'xsidian-shell.json'])
  expect((await listPackages(home)).packages[0]).toMatchObject({ skills: [], extensions: ['src/index.ts'] })
})

test('dependencies that cannot be installed leave what was there', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await fakeRegistry({ 'skills/old/SKILL.md': skill('old') })).fetch)
  const { code } = codeAnswer(true, async () => {
    throw new XsidianError('Cannot install its dependencies')
  })

  await expect(installPackage(home, 'npm:demo', (await fakeRegistry(withCode, { version: '2.0.0' })).fetch, code)).rejects.toThrow('dependencies')
  expect(filesIn(installed(home, 'demo'))).toEqual(['skills/old/SKILL.md', 'xsidian-shell.json'])
  expect(readdirSync(installed(home))).toEqual(['demo'])
})

test('a skill of a package with code still reads only documents', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await fakeRegistry(both)).fetch, codeAnswer(true).code)

  const [tidy] = (await listPackages(home)).packages[0]!.skills

  expect(tidy!.documents).toEqual(['data.json', 'references/rules.md'])
})

test('installs dependencies without running any script of the package or of them', async () => {
  const folder = tempDirectory()
  const scripts = (name: string) => ({ preinstall: `touch ${name}-pre`, postinstall: `touch ${name}-post`, prepare: `touch ${name}-prepare` })
  write(folder, 'package.json', JSON.stringify({ name: 'demo', scripts: scripts('own'), dependencies: { dep: 'file:./vendor/dep' }, peerDependencies: { peer: 'file:./vendor/peer' }, trustedDependencies: ['dep'] }))
  write(folder, 'vendor/dep/package.json', JSON.stringify({ name: 'dep', version: '1.0.0', scripts: scripts('dep') }))
  write(folder, 'vendor/peer/package.json', JSON.stringify({ name: 'peer', version: '1.0.0' }))

  await installDependencies(folder)

  expect(existsSync(join(folder, 'node_modules', 'dep', 'package.json'))).toBe(true)
  expect(existsSync(join(folder, 'node_modules', 'peer'))).toBe(false)
  expect(filesIn(folder).filter((file) => /-(pre|post|prepare)$/.test(file))).toEqual([])
})

test('says why dependencies cannot be installed', async () => {
  const folder = tempDirectory()
  write(folder, 'package.json', JSON.stringify({ name: 'demo', dependencies: { dep: 'file:./nowhere' } }))

  await expect(installDependencies(folder)).rejects.toThrow('Cannot install its dependencies')
})

test('the code for Pi is said as unused when the code for xsidian-shell is accepted', async () => {
  const manifest = JSON.stringify({ name: 'demo', xsidian: { extensions: ['i.js'] }, pi: { extensions: ['p.js'] } })
  const registry = await fakeRegistry({ 'package.json': manifest, 'i.js': '', 'p.js': '' })

  const result = await installPackage(tempDirectory(), 'npm:demo', registry.fetch, { accept: async () => true, dependencies: async () => {} })

  expect(result).toMatchObject({ unused: ['pi.extensions'], extensions: true })
})

/** A package being written, which npm does not have. */
function authored(files: Record<string, string> = {}) {
  const folder = tempDirectory()
  const all = { 'package.json': JSON.stringify({ name: 'mine', version: '0.1.0', xsidian: { extensions: ['index.ts'], skills: ['skills'] } }), 'index.ts': 'one', 'skills/a/SKILL.md': skill('a'), ...files }
  for (const [path, content] of Object.entries(all)) write(folder, path, content)
  return folder
}

const nobody: Fetch = async (url) => {
  throw new Error(`asked ${url}`)
}

test('installs a package from a folder, asking for its code, and again when it changes', async () => {
  const home = tempDirectory()
  const folder = authored({ 'node_modules/big/index.js': '', '.git/config': '', 'src/id_rsa': 'private', '.env': 'TOKEN=1' })
  symlinkSync(join(folder, 'src/id_rsa'), join(folder, 'link.txt'))
  const { code, asked } = codeAnswer(true, async () => {})

  const result = await installPackage(home, folder, nobody, code)

  expect(result).toMatchObject({ name: 'mine', version: '0.1.0', skills: ['a'], extensions: true })
  expect(filesIn(installed(home, 'mine'))).toEqual(['index.ts', 'package.json', 'skills/a/SKILL.md', 'xsidian-shell.json'])

  write(folder, 'index.ts', 'two')
  await installPackage(home, folder, nobody, code)

  expect(readFileSync(installed(home, 'mine', 'index.ts'), 'utf8')).toBe('two')
  expect(asked).toEqual(['mine 0.1.0', 'mine 0.1.0'])
})

test('the code of a folder that is not accepted is not saved', async () => {
  const home = tempDirectory()

  await installPackage(home, authored(), nobody, codeAnswer(false).code)

  expect(filesIn(installed(home, 'mine'))).toEqual(['package.json', 'skills/a/SKILL.md', 'xsidian-shell.json'])
})

test.each([
  ['no package.json', 'not json'],
  ['a name that leads out', JSON.stringify({ name: '../x', version: '1.0.0' })],
  ['no version', JSON.stringify({ name: 'mine' })],
])('refuses a folder with %s', async (_, content) => {
  const home = tempDirectory()

  await expect(installPackage(home, authored({ 'package.json': content }), nobody)).rejects.toThrow('package.json')
  untouched(home)
})

test('says when the folder is not there', async () => {
  await expect(installPackage(tempDirectory(), './not-here', nobody)).rejects.toThrow('not-here')
})

/** The registry once `version` of demo is out. */
const release = (version: string, files: Record<string, string> = { 'skills/a/SKILL.md': skill('a') }, name = 'demo') => fakeRegistry(files, { name, version })

const newer = async (home: string, fetch: Fetch) => newerVersions((await listPackages(home)).packages, fetch, AbortSignal.timeout(1_000))

const update = async (home: string, source: string | undefined, fetch: Fetch, code = codeAnswer(true, async () => {}).code) => {
  const said: Update[] = []
  await updatePackages(home, source, code, (one) => said.push(one), fetch)
  return said
}

const versionOf = async (home: string) => (await listPackages(home)).packages.map((one) => `${one.name} ${one.version}`)

test.each([
  ['1.0.1', [{ name: 'demo', from: '1.0.0', to: '1.0.1' }]],
  ['1.10.0', [{ name: 'demo', from: '1.0.0', to: '1.10.0' }]],
  ['1.0.0', []],
  ['0.9.0', []],
  ['not a version', []],
])('with %s in npm, says what is newer than 1.0.0', async (version, found) => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await release('1.0.0')).fetch)
  const registry = await release(version)

  expect(await newer(home, registry.fetch)).toEqual(found)
  expect(registry.asked).toEqual(['https://registry.npmjs.org/demo/latest'])
  expect(await versionOf(home)).toEqual(['demo 1.0.0'])
})

test('follows the tag a package was installed with', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo@beta', (await release('2.0.0-beta.1')).fetch)
  const registry = await release('2.0.0-beta.2')

  expect(await newer(home, registry.fetch)).toEqual([{ name: 'demo', from: '2.0.0-beta.1', to: '2.0.0-beta.2' }])
  await update(home, 'demo', registry.fetch)

  expect(registry.asked.filter((url) => !url.endsWith('.tgz'))).toEqual(Array(3).fill('https://registry.npmjs.org/demo/beta'))
  expect(await versionOf(home)).toEqual(['demo 2.0.0-beta.2'])
})

test.each([
  ['v4-lts', 'v4-lts'],
  ['4-lts', '4-lts'],
  ['next', 'next'],
  ['1', undefined],
  ['1.x', undefined],
  ['v1.0.0', undefined],
  ['1.0.0-beta.1', undefined],
  ['1.0.0+build', undefined],
])('added as demo@%s, follows %p', async (wanted, follows) => {
  const home = tempDirectory()
  await installPackage(home, `npm:demo@${wanted}`, (await release('1.0.0')).fetch)

  expect((await listPackages(home)).packages[0]!.follows).toBe(follows)
})

test('asks npm nothing about a fixed version, a folder or a package from before it was kept', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo@1.0.0', (await release('1.0.0')).fetch)
  await installPackage(home, authored(), nobody)
  write(home, '.xsidian-shell/packages/old/xsidian-shell.json', JSON.stringify({ name: 'old', version: '1.0.0', skills: [] }))
  const registry = await release('2.0.0')

  expect(await newer(home, registry.fetch)).toEqual([])
  expect(await update(home, undefined, registry.fetch)).toEqual(['demo', 'mine', 'old'].map((name) => ({ name, status: 'fixed' })) as Update[])
  expect(registry.asked).toEqual([])
})

test('looking for new versions says nothing of npm failing, nor waits past its signal', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await release('1.0.0')).fetch)
  const hangs: Fetch = (_, init) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('stopped'))))

  expect(await newer(home, nobody)).toEqual([])
  expect(await newer(home, async () => new Response('', { status: 500 }))).toEqual([])
  expect(await newerVersions((await listPackages(home)).packages, hangs, AbortSignal.timeout(20))).toEqual([])
})

test('updates one package, or all, and leaves what is up to date', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await release('1.0.0')).fetch)
  await installPackage(home, 'npm:@me/other', (await release('1.0.0', undefined, '@me/other')).fetch)
  const [demo, other] = [await release('1.1.0', { 'skills/b/SKILL.md': skill('b') }), await release('1.0.0', undefined, '@me/other')]
  const both: Fetch = (url) => (url.includes('@me/other') ? other : demo).fetch(url)

  expect(await update(home, 'npm:@me/other', both)).toEqual([{ name: '@me/other', status: 'current', version: '1.0.0' }])
  expect(demo.asked).toEqual([])
  expect(await update(home, undefined, both)).toMatchObject([
    { name: '@me/other', status: 'current' },
    { name: 'demo', status: 'updated', from: '1.0.0', installed: { version: '1.1.0', skills: ['b'] } },
  ])
  expect(await versionOf(home)).toEqual(['@me/other 1.0.0', 'demo 1.1.0'])
  // It is followed from then on too.
  expect(await newer(home, (await release('1.2.0')).fetch)).toMatchObject([{ name: 'demo', to: '1.2.0' }])
})

test('a package that cannot be updated stays as it was, and the rest go on', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:a-lost', (await release('1.0.0', undefined, 'a-lost')).fetch)
  await installPackage(home, 'npm:demo', (await release('1.0.0')).fetch)
  const registry = await release('1.1.0')

  const said = await update(home, undefined, async (url) => (url.includes('a-lost') ? new Response('', { status: 404 }) : registry.fetch(url)))

  expect(said).toMatchObject([{ name: 'a-lost', status: 'failed', problem: 'npm has no a-lost@latest' }, { name: 'demo', status: 'updated' }])
  expect(await versionOf(home)).toEqual(['a-lost 1.0.0', 'demo 1.1.0'])
})

test('new code is asked about, and refusing it keeps the version and the code there was', async () => {
  const home = tempDirectory()
  const files = (code: string) => ({ 'package.json': JSON.stringify({ name: 'demo', xsidian: { skills: ['skills'], extensions: ['index.js'] } }), 'index.js': code, 'skills/a/SKILL.md': skill('a') })
  await installPackage(home, 'npm:demo', (await release('1.0.0', files('one'))).fetch, codeAnswer(true, async () => {}).code)
  const registry = await release('1.1.0', files('two'))

  const no = codeAnswer(false)
  expect(await update(home, 'demo', registry.fetch, no.code)).toMatchObject([{ name: 'demo', status: 'failed', problem: expect.stringContaining('not accepted') }])
  expect(no.asked).toEqual(['demo 1.1.0'])
  expect(readFileSync(installed(home, 'demo', 'index.js'), 'utf8')).toBe('one')
  expect(await versionOf(home)).toEqual(['demo 1.0.0'])

  await update(home, 'demo', registry.fetch)
  expect(readFileSync(installed(home, 'demo', 'index.js'), 'utf8')).toBe('two')
})

test('refusing the code a new version brings keeps the skills of a package that had none', async () => {
  const home = tempDirectory()
  await installPackage(home, 'npm:demo', (await release('1.0.0')).fetch)
  const files = { 'package.json': JSON.stringify({ name: 'demo', xsidian: { skills: ['skills'], extensions: ['index.js'] } }), 'index.js': '', 'skills/b/SKILL.md': skill('b') }

  expect(await update(home, 'demo', (await release('1.1.0', files)).fetch, codeAnswer(false).code)).toMatchObject([{ status: 'failed', problem: expect.stringContaining('not accepted') }])
  expect((await listPackages(home)).packages).toMatchObject([{ version: '1.0.0', skills: [{ name: 'a' }] }])
})

test('does not update what is not installed', async () => {
  const home = tempDirectory()
  await expect(update(home, 'demo', nobody)).rejects.toThrow('demo is not installed')
  await expect(update(home, '../x', nobody)).rejects.toThrow('../x is not installed')
  expect(await update(home, undefined, nobody)).toEqual([])
})
