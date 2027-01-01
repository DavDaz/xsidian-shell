// The only module that downloads packages. It keeps them in the home of the person: only the documents of their
// skills, unless the person accepts the code one declares in `xsidian.extensions`. No installation script is ever run.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'
import { isSensitive } from './git-project.ts'
import { visible } from './report.ts'
import { parseSkill, type Skill } from './skills.ts'
import { DATA_FOLDER, folder } from './task-store.ts'

const REGISTRY = 'https://registry.npmjs.org/'
const TIMEOUT_MS = 60_000
const MAX_DOWNLOAD = 30 * 1024 * 1024
const MAX_UNPACKED = 100 * 1024 * 1024
/** Of all the documents of one package. */
const MAX_KEPT = 20 * 1024 * 1024
/** What xsidian-shell writes in each package folder, and what says it installed it. */
const INDEX = 'xsidian-shell.json'
const DOCUMENT = /\.(md|txt|json|ya?ml)$/i
/** At the top of a package, what would tell the installation of its dependencies what to do. */
const INSTALL_SETTINGS = /^(\.env(\..*)?|\.npmrc|bunfig\.toml|bun\.lockb?|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/i
const INSTALL_TIMEOUT_MS = 10 * 60_000
/** What a package can bring besides skills. */
const UNUSED = ['extensions', 'prompts', 'themes'] as const
const NAME = String.raw`(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*`
const SOURCE = new RegExp(`^npm:(${NAME})(?:@([a-z0-9][a-z0-9._+-]*))?$`, 'i')
const REMOVED = new RegExp(`^(?:npm:)?(${NAME})(?:@[a-z0-9][a-z0-9._+-]*)?$`, 'i')

export type Fetch = (url: string, init?: { signal?: AbortSignal; redirect?: 'error' }) => Promise<Response>

export interface Installation {
  name: string
  version: string
  /** The names of its skills. */
  skills: string[]
  /** What else it brings, which xsidian-shell does not use. */
  unused: string[]
  /** Files of the skills that are not documents, so they were not saved. */
  unsaved: number
  /** Files where a skill was expected that do not say what they are for. */
  unread: string[]
  /** Its code was accepted and saved. */
  extensions?: true
}

/** What it takes to keep the code of a package. */
export interface Code {
  /** Asked before any of it is saved. */
  accept(found: { name: string; version: string }): Promise<boolean>
  /** Installs what it needs, in its folder. */
  dependencies(folder: string): Promise<void>
}

export interface InstalledPackage {
  name: string
  version: string
  skills: Skill[]
  /** The entry files of its code, by path from its folder. */
  extensions?: string[]
  /** The tag of npm it is updated from. Undefined when it stays as it is: see `followed`. */
  follows?: string
}

/** A package npm has something newer of. */
export interface NewVersion {
  name: string
  from: string
  to: string
}

/** What updating a package came to. `fixed`: it follows nothing in npm. */
export type Update =
  | { name: string; status: 'updated'; from: string; installed: Installation }
  | { name: string; status: 'current'; version: string }
  | { name: string; status: 'fixed' }
  | { name: string; status: 'failed'; problem: string }

export const packagesFolder = (home: string = homedir()) => join(home, DATA_FOLDER, 'packages')

const Release = z.object({ name: z.string(), version: z.string(), dist: z.object({ tarball: z.string(), integrity: z.string() }) })
/** The `package.json` of a folder. */
const Authored = z.object({ name: z.string().regex(new RegExp(`^${NAME}$`)), version: z.string().min(1) })
const Index = z.object({
  name: z.string(),
  version: z.string(),
  skills: z.array(z.string()),
  // A folder installed before 2026-12-29 has `true` here, for code of Pi: it is never run.
  extensions: z.array(z.string()).optional().catch(undefined),
  // Not there before 2027-01-01.
  follows: z.string().optional().catch(undefined),
})

async function download(fetch: Fetch, url: string, what: string, signal = AbortSignal.timeout(TIMEOUT_MS)): Promise<Uint8Array> {
  try {
    const response = await fetch(url, { signal, redirect: 'error' })
    if (!response.ok) {
      if (response.status === 404) throw new XsidianError(`npm has no ${what}`)
      throw new XsidianError(`npm answered ${response.status} for ${what}`)
    }

    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > MAX_DOWNLOAD) throw new XsidianError(`${what} is too large to install`)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } catch (error) {
    if (error instanceof XsidianError) throw error
    throw new XsidianError(`Cannot download ${what}: ${(error as Error).message}`)
  }
}

/** The files of a tarball, by path from the folder that holds everything. */
async function unpack(bytes: Uint8Array, what: string): Promise<Map<string, Blob>> {
  let entries: Map<string, Blob>
  try {
    entries = await new Bun.Archive(gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED })).files()
  } catch (error) {
    throw new XsidianError(`Cannot unpack ${what}: ${(error as Error).message}`)
  }

  const files = new Map<string, Blob>()
  for (const [path, file] of entries) {
    const parts = path.split('/').filter((part) => part !== '.' && part !== '')
    if (path.startsWith('/') || path.includes('\\') || parts.includes('..')) {
      throw new XsidianError(`${what} holds the path ${visible(path)}, which leads outside it: nothing was installed`)
    }
    if (parts.length > 1) files.set(parts.slice(1).join('/'), file)
  }
  return files
}

type Manifest = Partial<Record<'skills' | (typeof UNUSED)[number], string[]>>

interface Declared {
  manifest?: Manifest
  /** `xsidian.extensions` as written: the only code xsidian-shell runs. */
  code?: unknown
  /** Extensions of Pi beside an `xsidian` field, which are not used either. */
  ofPi?: boolean
}

/** The fields of a manifest that are lists, or undefined when none is. */
function listsOf(manifest: unknown): Manifest | undefined {
  if (typeof manifest !== 'object' || manifest === null) return undefined

  const fields = (['skills', ...UNUSED] as const).flatMap((field) => {
    const value = (manifest as Record<string, unknown>)[field]
    return Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? [[field, value as string[]] as const] : []
  })
  return fields.length > 0 ? Object.fromEntries(fields) : undefined
}

/** What a package declares, in its `xsidian` field or else in the `pi` one. */
async function declared(files: Map<string, Blob>): Promise<Declared> {
  let xsidian: unknown
  let pi: unknown
  try {
    ;({ xsidian, pi } = JSON.parse((await files.get('package.json')?.text()) ?? '{}'))
  } catch {
    return {}
  }
  if (typeof xsidian !== 'object' || xsidian === null) return { manifest: listsOf(pi) }

  const { extensions } = xsidian as { extensions?: unknown }
  return { manifest: listsOf(xsidian), code: extensions, ofPi: (listsOf(pi)?.extensions?.length ?? 0) > 0 }
}

const plain = (entry: string) => entry.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
const isOverride = (entry: string) => /^[!+-]/.test(entry)
const isHidden = (path: string) => path.split('/').some((part) => part.startsWith('.') || part === 'node_modules')
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const isSkillFile = (path: string) => path === 'SKILL.md' || path.endsWith('/SKILL.md')

/** The files of `xsidian.extensions`. One that is not a file of what is saved installs nothing. */
function entryFiles(code: unknown, saved: Map<string, Blob>, what: string): string[] {
  if (code === undefined) return []
  if (!Array.isArray(code) || !code.every((entry) => typeof entry === 'string')) {
    throw new XsidianError(`xsidian.extensions of ${what} is not a list of paths: nothing was installed`)
  }
  return [...new Set(code.map((entry: string) => {
    const path = plain(entry)
    if (!saved.has(path)) throw new XsidianError(`xsidian.extensions of ${what} names ${visible(entry)}, which is not a file of it: nothing was installed`)
    return path
  }))]
}

/** The skill files in a folder, or the file itself, as Pi looks for them. */
function collect(paths: string[], target: string): string[] {
  if (paths.includes(target)) return [target]

  const prefix = target === '' || target === '.' ? '' : `${target}/`
  const inside = paths.filter((path) => path.startsWith(prefix) && !isHidden(path.slice(prefix.length)))
  const folders = new Set(inside.filter(isSkillFile).map(folderOf))
  const base = prefix.slice(0, -1)
  if (folders.has(base)) return [`${prefix}SKILL.md`]

  return inside.filter((path) => {
    const rest = path.slice(prefix.length)
    // A single file is a skill only at the top of the folder.
    if (!rest.includes('/')) return path.endsWith('.md')
    if (!isSkillFile(path)) return false
    // A skill holds no other skill.
    for (let above = folderOf(folderOf(path)); above.length > base.length; above = folderOf(above)) {
      if (folders.has(above)) return false
    }
    return true
  })
}

/** Where the skills of a package are: what its manifest declares, or else its `skills` folder. */
function skillFiles(paths: string[], manifest: Manifest | undefined): string[] {
  const entries = manifest ? (manifest.skills ?? []) : ['skills']
  const folders = [...new Set(paths.flatMap((path) => path.split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/'))))]

  const targets = entries.filter((entry) => !isOverride(entry)).flatMap((entry) => {
    if (!/[*?]/.test(entry)) return [plain(entry)]
    const glob = new Bun.Glob(plain(entry))
    return folders.filter((path) => !isHidden(path) && glob.match(path))
  })
  const all = [...new Set(targets.flatMap((target) => collect(paths, target)))].sort()

  /** A skill is named by its file or, when it is a folder, by it too. */
  const names = (path: string) => (isSkillFile(path) ? [path, folderOf(path)] : [path])
  const marked = (mark: string) => entries.filter((entry) => entry.startsWith(mark)).map((entry) => plain(entry.slice(1)))
  const excluded = marked('!').map((pattern) => new Bun.Glob(pattern))
  const [added, removed] = [marked('+'), marked('-')]

  return all.filter((path) => {
    if (names(path).some((name) => removed.includes(name))) return false
    if (names(path).some((name) => added.includes(name))) return true
    const candidates = names(path).flatMap((name) => [name, name.slice(name.lastIndexOf('/') + 1)])
    return !excluded.some((glob) => candidates.some((candidate) => glob.match(candidate)))
  })
}

/** Writes the package aside and then moves it into place, so none is left half written. */
async function save(
  home: string,
  name: string,
  files: Map<string, Blob>,
  index: z.infer<typeof Index>,
  prepare?: (folder: string) => Promise<void>,
): Promise<void> {
  const root = await folder(join(await folder(join(home, DATA_FOLDER)), 'packages'))
  const target = join(root, name)
  if (name.includes('/')) await folder(dirname(target))

  const present = await readdir(target).catch(() => undefined)
  if (present && !present.includes(INDEX)) throw new XsidianError(`${target} was not installed by xsidian-shell, so it is left as it is`)

  const temporary = await mkdtemp(join(root, '.new-'))
  try {
    for (const [path, file] of files) {
      await mkdir(dirname(join(temporary, path)), { recursive: true })
      await writeFile(join(temporary, path), await file.bytes(), { flag: 'wx' })
    }
    await prepare?.(temporary)
    await writeFile(join(temporary, INDEX), `${JSON.stringify(index, null, 2)}\n`)

    const old = present ? `${temporary}-old` : undefined
    if (old) await rename(target, old)
    await rename(temporary, target)
    if (old) await rm(old, { recursive: true, force: true })
  } catch (error) {
    await rm(temporary, { recursive: true, force: true })
    throw error
  }
}

/**
 * Installs what the code in `folder` needs, with the Bun this program is made of, so neither Bun nor npm is needed.
 * No script of the package nor of its dependencies runs, and no peer, such as the host itself, is installed.
 */
export async function installDependencies(folder: string): Promise<void> {
  const install = Bun.spawn([process.execPath, 'install', '--production', '--ignore-scripts', '--omit=peer'], {
    cwd: folder,
    env: { ...process.env, BUN_BE_BUN: '1' },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: INSTALL_TIMEOUT_MS,
  })
  const errors = await new Response(install.stderr).text()
  if ((await install.exited) !== 0) {
    throw new XsidianError(`Cannot install its dependencies: ${visible(errors.trim().split('\n').slice(-3).join(' '))}`)
  }
}

/** What is to be installed, wherever it comes from. */
interface Package {
  name: string
  version: string
  /** How to name it to the person. */
  what: string
  files: Map<string, Blob>
  follows?: string
}

/** What npm says of a version or a tag of a package. */
async function releaseOf(name: string, wanted: string, fetch: Fetch, signal?: AbortSignal): Promise<z.infer<typeof Release>> {
  const what = `${name}@${wanted}`
  const answer = await download(fetch, `${REGISTRY}${name}/${wanted}`, what, signal)
  let release: z.infer<typeof Release>
  try {
    release = Release.parse(JSON.parse(Buffer.from(answer).toString()))
  } catch {
    throw new XsidianError(`What npm says of ${what} cannot be read`)
  }
  if (release.name !== name) throw new XsidianError(`npm answered with another package for ${what}`)
  return release
}

/** A version, whole or in part. npm takes none of these as the name of a tag, but it does take `v4-lts`. */
const VERSION = /^v?\d+(\.(\d+|x))*$|^v?\d+\.\d+\.\d+[-+]/i
/** The tag whose new versions a package takes. One asked for by its version stays at it. */
const followed = (wanted: string) => (VERSION.test(wanted) ? undefined : wanted)

async function fromNpm(source: string, fetch: Fetch): Promise<Package> {
  const [, name, wanted = 'latest'] = SOURCE.exec(source) ?? []
  if (!name) throw new XsidianError(`xsidian-shell installs packages from npm, written as npm:name or npm:name@version, or from a folder, as ./name, not ${visible(source)}`)

  const what = `${name}@${wanted}`
  const { version, dist } = await releaseOf(name, wanted, fetch)
  if (!dist.tarball.startsWith(REGISTRY)) throw new XsidianError(`${what} is not stored in registry.npmjs.org, so it is not installed`)

  const tarball = await download(fetch, dist.tarball, what)
  const hashes = dist.integrity.split(/\s+/)
  if (!hashes.includes(`sha512-${createHash('sha512').update(tarball).digest('base64')}`)) {
    throw new XsidianError(`The integrity of ${what} does not match what npm announced: nothing was installed`)
  }
  return { name, version, what, files: await unpack(tarball, what), follows: followed(wanted) }
}

/** A path, and not a name: `demo` alone would be read as one of npm by mistake. */
const isFolder = (source: string) => /^(\/|\.\.?(\/|$))/.test(source)

/** A package its author is writing, copied as npm would publish it: without what is hidden, installed, linked or secret. */
async function fromFolder(source: string): Promise<Package> {
  const root = resolve(source)
  const what = visible(source)
  const files = new Map<string, Blob>()
  let size = 0
  const walk = async (inside: string) => {
    const found = await readdir(join(root, inside), { withFileTypes: true }).catch((error: Error) => {
      throw new XsidianError(`Cannot read ${what}: ${error.message}`)
    })
    for (const entry of found) {
      const path = inside ? `${inside}/${entry.name}` : entry.name
      if (isHidden(entry.name) || isSensitive(path)) continue
      if (entry.isDirectory()) await walk(path)
      if (!entry.isFile()) continue
      const file = Bun.file(join(root, path))
      size += file.size
      if (size > MAX_UNPACKED) throw new XsidianError(`${what} is too large to install`)
      files.set(path, file)
    }
  }
  await walk('')

  try {
    const { name, version } = Authored.parse(JSON.parse((await files.get('package.json')?.text()) ?? ''))
    return { name, version, what, files }
  } catch {
    throw new XsidianError(`${what} needs a package.json with a name npm would take and a version`)
  }
}

/** Installs `npm:name`, `npm:name@version` or a folder. Without `code`, only the documents of its skills are kept. */
export async function installPackage(home: string, source: string, fetch: Fetch = globalThis.fetch, code?: Code): Promise<Installation> {
  const { name: asked, version, what, files, follows } = isFolder(source) ? await fromFolder(source) : await fromNpm(source, fetch)
  const { manifest, code: declaredCode, ofPi } = await declared(files)
  const own = new Map([...files].filter(([path]) => path !== INDEX && !INSTALL_SETTINGS.test(path)))
  const entries = entryFiles(declaredCode, own, what)
  const paths = [...files.keys()]
  const kept = new Map<string, Blob>()
  const skills: string[] = []
  const found: string[] = []
  const unread: string[] = []
  const unsaved = new Set<string>()

  for (const path of skillFiles(paths, manifest)) {
    const header = parseSkill(await files.get(path)!.text(), path)
    if (!header) {
      // A README among single files is expected.
      if (isSkillFile(path)) unread.push(path)
      continue
    }
    skills.push(header.name)
    found.push(path)

    const inside = folderOf(path)
    const own = isSkillFile(path) ? paths.filter((other) => !inside || other.startsWith(`${inside}/`)) : [path]
    for (const file of own) {
      if (file !== INDEX && DOCUMENT.test(file) && !isSensitive(file) && !isHidden(file)) kept.set(file, files.get(file)!)
      else unsaved.add(file)
    }
  }

  const brings = UNUSED.filter((field) => {
    if (!manifest) return paths.some((path) => path.startsWith(`${field}/`))
    return (manifest[field]?.length ?? 0) > 0 || (field === 'extensions' && ofPi)
  })
  const runs = entries.length > 0 && code !== undefined && (await code.accept({ name: asked, version }))
  // Its code for Pi is not run even when it brings some for xsidian-shell.
  const unused = runs ? brings.flatMap((field) => (field !== 'extensions' ? [field] : ofPi ? ['pi.extensions'] : [])) : brings

  if (skills.length === 0 && !runs) {
    if (entries.length > 0) {
      throw new XsidianError(`${what} has no skills, and its code was not accepted: nothing was installed. Run add in a terminal to accept it`)
    }
    const ships = unused.length > 0 ? `: it ships ${unused.join(', ')}, which xsidian-shell does not run or use` : ''
    throw new XsidianError(`${what} has no skills xsidian-shell can use${ships}`)
  }

  const index = { name: asked, version, skills: found, ...(follows ? { follows } : {}) }
  if (runs) await save(home, asked, own, { ...index, extensions: entries }, code.dependencies)
  else {
    if ([...kept.values()].reduce((sum, file) => sum + file.size, 0) > MAX_KEPT) throw new XsidianError(`${what} is too large to install`)
    if (files.has('package.json')) kept.set('package.json', files.get('package.json')!)
    await save(home, asked, kept, index)
  }

  return {
    name: asked,
    version,
    skills: skills.sort(),
    unused,
    unsaved: runs ? 0 : unsaved.size,
    unread,
    ...(runs ? { extensions: true as const } : {}),
  }
}

/** The names of the folders of installed packages, scoped ones as `@scope/name`. */
async function installedNames(root: string): Promise<string[]> {
  const inside = async (path: string) =>
    (await readdir(path, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name)

  const names = await Promise.all(
    (await inside(root)).map(async (name) => (name.startsWith('@') ? (await inside(join(root, name))).map((one) => `${name}/${one}`) : [name])),
  )
  return names.flat().sort()
}

/** Where a file of a package is, and only one of it: not through a link nor a path that leaves it. */
export async function resolveWithin(root: string, path: string): Promise<string> {
  const target = await realpath(join(root, path))
  if (!target.startsWith(`${await realpath(root)}${sep}`)) throw new XsidianError(`${path} is outside its package`)
  return target
}

const readWithin = async (root: string, path: string) => readFile(await resolveWithin(root, path), 'utf8')

async function readSkill(root: string, name: string, path: string): Promise<Skill | undefined> {
  const header = parseSkill(await readWithin(root, path), path)
  if (!header) return undefined

  const inside = folderOf(path)
  const documents = isSkillFile(path)
    ? (await readdir(join(root, inside), { recursive: true, withFileTypes: true }))
        // A link is not a file, so it is not listed.
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(join(root, inside).length + 1))
        .filter((file) => file !== 'SKILL.md' && file !== INDEX && DOCUMENT.test(file) && !isSensitive(file) && !isHidden(file))
        .sort()
    : []

  return {
    ...header,
    package: name,
    documents,
    read: async (document) => {
      if (document === undefined) return readWithin(root, path)
      if (!documents.includes(document)) throw new XsidianError(`${header.name} has no document ${visible(document)}`)
      return readWithin(root, join(inside, document))
    },
  }
}

/** `broken`: package folders that cannot be read. */
export async function listPackages(home: string): Promise<{ packages: InstalledPackage[]; broken: string[] }> {
  const root = packagesFolder(home)
  const packages: InstalledPackage[] = []
  const broken: string[] = []

  for (const name of await installedNames(root)) {
    const own = join(root, name)
    try {
      const index = Index.parse(JSON.parse(await readFile(join(own, INDEX), 'utf8')))
      const skills: Skill[] = []
      for (const path of index.skills) {
        const skill = await readSkill(own, name, path).catch(() => undefined)
        if (skill) skills.push(skill)
      }
      packages.push({
        name,
        version: index.version,
        skills: skills.sort((a, b) => a.name.localeCompare(b.name)),
        ...(index.extensions?.length ? { extensions: index.extensions } : {}),
        ...(index.follows ? { follows: index.follows } : {}),
      })
    } catch {
      broken.push(name)
    }
  }

  return { packages, broken }
}

export async function removePackage(home: string, source: string): Promise<string> {
  const [, name] = REMOVED.exec(source) ?? []
  const root = packagesFolder(home)
  if (!name || !(await installedNames(root)).includes(name)) throw new XsidianError(`${visible(source)} is not installed`)

  const target = join(root, name)
  if (!(await readdir(target)).includes(INDEX)) throw new XsidianError(`${target} was not installed by xsidian-shell, so it is left as it is`)

  await rm(target, { recursive: true, force: true })
  // The folder of a scope, once it is empty.
  if (name.includes('/')) await rmdir(dirname(target)).catch(() => {})
  return name
}

/** What npm has newer than what is installed. A version that cannot be compared is not newer. */
async function newerVersion({ name, version, follows }: InstalledPackage, fetch: Fetch, signal?: AbortSignal): Promise<NewVersion | undefined> {
  if (!follows) return undefined
  const { version: to } = await releaseOf(name, follows, fetch, signal)
  try {
    return Bun.semver.order(to, version) > 0 ? { name, from: version, to } : undefined
  } catch {
    return undefined
  }
}

/** Asks npm for all at once, until `signal`. Nobody asked for it, so what cannot be known is left out and not said. */
export async function newerVersions(packages: InstalledPackage[], fetch: Fetch = globalThis.fetch, signal?: AbortSignal): Promise<NewVersion[]> {
  const found = await Promise.all(packages.map((one) => newerVersion(one, fetch, signal).catch(() => undefined)))
  return found.filter((one) => one !== undefined)
}

async function update(home: string, one: InstalledPackage, code: Code, fetch: Fetch): Promise<Update> {
  const { name, version, follows } = one
  if (!follows) return { name, status: 'fixed' }
  /** Refused, `installPackage` would install the skills alone, in place of the version there is. */
  const accept: Code['accept'] = async (found) => {
    if (!(await code.accept(found))) throw new XsidianError(`the code of ${visible(found.version)} was not accepted, so ${visible(version)} stays. A terminal is needed to accept it`)
    return true
  }

  try {
    if (!(await newerVersion(one, fetch))) return { name, status: 'current', version }
    return { name, status: 'updated', from: version, installed: await installPackage(home, `npm:${name}@${follows}`, fetch, { ...code, accept }) }
  } catch (error) {
    return { name, status: 'failed', problem: error instanceof Error ? error.message : String(error) }
  }
}

/** Updates a package, or all without `source`, one after another as each may ask. `say`: told of each as it ends. */
export async function updatePackages(
  home: string,
  source: string | undefined,
  code: Code,
  say: (update: Update) => void,
  fetch: Fetch = globalThis.fetch,
): Promise<void> {
  const { packages, broken } = await listPackages(home)
  const wanted = source?.replace(/^npm:/i, '')
  const chosen = packages.filter(({ name }) => wanted === undefined || name === wanted)
  const unreadable = broken.filter((name) => wanted === undefined || name === wanted)
  if (source !== undefined && chosen.length + unreadable.length === 0) throw new XsidianError(`${visible(source)} is not installed`)

  for (const one of chosen) say(await update(home, one, code, fetch))
  for (const name of unreadable) say({ name, status: 'failed', problem: 'it cannot be read: add it again or remove it' })
}
