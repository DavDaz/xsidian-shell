// Which commands would take what is closed in the folder of xsidian-shell, the key saved with /login and the saved
// conversations, without naming it: by a pattern, or by reading or copying a folder that holds it. As the rest of the
// policy it reads text, and is not a sandbox.
import { homedir } from 'node:os'
import { posix } from 'node:path'
import { CONVERSATIONS } from './conversations.ts'
import { KEY_FILE } from './credentials.ts'
import { DATA_FOLDER } from './task-store.ts'

export interface Place {
  /** The folder the command is in, as `cd` leaves it. */
  folder: string
  /** What `~` stands for there. */
  home: string
}

/** The file, and what a save that was killed may leave of it. */
const KEY_NAMES = [KEY_FILE, 'credentials-00000000-0000-0000-0000-000000000000.key']
/** The folder of a project and the conversations in it as they are named, to try a pattern on: one may start with any digit. */
const SAVED_PROJECT = '0'.repeat(32)
const SAVED_NAMES = [...'0123456789abcdef'].map((digit) => `${'00000000-0000-0000-0000-000000000000'.replaceAll('0', digit)}.json`)

/** A path as the command means it. */
export function resolvePath(path: string, { folder, home }: Place): string {
  // `~name` is the home of that user, and the user of this one is named as its folder is.
  const user = `~${posix.basename(home)}`
  const written = path === user || path.startsWith(`${user}/`) ? `~${path.slice(user.length)}` : path
  const expanded = written.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home).replace(/^(\$PWD|\$\{PWD\})(?=\/|$)/, () => folder)
  return posix.resolve(folder, expanded)
}

const glob = (pattern: string, name: string) => pattern === name || (!pattern.startsWith('!') && new Bun.Glob(pattern).match(name))

/** As a shell takes one part of a path: a pattern finds a name with a dot only when it does not start with a wildcard. */
const matches = (part: string, name: string) => part === name || (/[*?[{]/.test(part) && !(name.startsWith('.') && /^[*?[]/.test(part)) && glob(part, name))

const parts = (path: string) => path.split('/').filter(Boolean)
const dataFolder = () => parts(posix.join(homedir(), DATA_FOLDER))

/** Whether it names the file itself, by a pattern too. */
export function namesKey(path: string, place: Place): boolean {
  const named = parts(resolvePath(path, place))
  const folder = dataFolder()
  return named.length === folder.length + 1 && folder.every((name, at) => matches(named[at]!, name)) && KEY_NAMES.some((name) => matches(named.at(-1)!, name))
}

/** Whether it names the folder of the saved conversations or something in it, by a pattern too. */
export function namesSaved(path: string, place: Place): boolean {
  const named = parts(resolvePath(path, place))
  const folder = [...dataFolder(), CONVERSATIONS]
  if (named.length < folder.length || !folder.every((name, at) => matches(named[at]!, name))) return false
  if (named[folder.length - 1] === CONVERSATIONS) return true

  // A wildcard that may stand for the folder, as in `*/SKILL.md`, counts only with what can be in it.
  const [project, file, ...deeper] = named.slice(folder.length)
  const may = (part: string | undefined, name: RegExp) => part === undefined || /[*?[{]/.test(part) || name.test(part)
  return deeper.length === 0 && may(project, /^[0-9a-f]{32}$/) && may(file, /\.(json|tmp)$/)
}

/** What a command leaves out of what it takes, or alone takes. */
interface Filters {
  /** Patterns of files. */
  excluded?: string[]
  /** Patterns of folders. */
  excludedFolders?: string[]
  /** Patterns of files that leave folders out too. It counts for the conversations: the key is left out by its names. */
  pruned?: string[]
  included?: string[]
}

const covers = (patterns: string[], name: string) => patterns.some((pattern) => glob(pattern, name))

/** Whether the files with these names, in folders with those, are all kept out. */
function filtered(names: string[], folders: string[], { excluded = [], excludedFolders = [], included = [] }: Filters): boolean {
  if (folders.some((folder) => covers(excludedFolders, folder)) || names.every((name) => covers(excluded, name))) return true
  return included.length > 0 && !names.some((name) => covers(included, name))
}

/** The folders, each as its parts, that hold what is closed and not left out. */
function closed(filters: Filters): string[][] {
  const data = dataFolder()
  const saved = { ...filters, excludedFolders: [...(filters.excludedFolders ?? []), ...(filters.pruned ?? [])] }
  return [
    ...(filtered(KEY_NAMES, [DATA_FOLDER], filters) ? [] : [data]),
    ...(filtered(SAVED_NAMES, [DATA_FOLDER, CONVERSATIONS], saved) ? [] : [[...data, CONVERSATIONS, SAVED_PROJECT]]),
  ]
}

/**
 * The first of these paths that is a folder with something closed at most `depth` levels under it, in full. Without
 * `hidden`, only when the hidden folder of xsidian-shell is named, as nothing goes into it otherwise.
 */
function holder(paths: string[], place: Place, { depth = Infinity, hidden = true, ...filters }: Filters & { depth?: number; hidden?: boolean } = {}): string | undefined {
  const folders = closed(filters)
  const least = hidden ? 0 : dataFolder().length
  return paths
    .map((path) => resolvePath(path, place))
    .find((full) => {
      const named = parts(full)
      return (
        named.length >= least &&
        folders.some((folder) => named.length <= folder.length && folder.length - named.length < depth && named.every((part, at) => matches(part, folder[at]!)))
      )
    })
}

/** A single dash followed by one of these letters, alone or with others. */
const short = (args: string[], letters: string) => args.some((arg) => new RegExp(`^-[^-]*[${letters}]`).test(arg))
const long = (args: string[], ...names: string[]) => args.some((arg) => names.includes(arg))

/** The values of an option, written `--name=value`, `--name value` or `-n value`. */
const values = (args: string[], ...names: string[]) =>
  args.flatMap((arg, at) => {
    if (names.includes(arg)) return [args[at + 1] ?? '']
    return names.filter((name) => name.startsWith('--') && arg.startsWith(`${name}=`)).map((name) => arg.slice(name.length + 1))
  })

/** The words that are not options, nor the values of those in `valued`. */
function operands(args: string[], valued: string[] = []): string[] {
  const found: string[] = []
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!
    if (arg === '--') return [...found, ...args.slice(at + 1)]
    if (!arg.startsWith('-') || arg === '-') found.push(arg)
    else if (valued.includes(arg)) at++
  }
  return found
}

const SEARCH_VALUED = ['-e', '-f', '-m', '-A', '-B', '-C', '-d', '-D', '--regexp', '--file']

/** The paths of a search: all its operands, or all but the first, which is what it looks for. */
function searched(args: string[], valued = SEARCH_VALUED): string[] {
  const given = operands(args, valued)
  return args.some((arg) => /^-[^-]*[ef]|^--(regexp|file)\b/.test(arg)) ? given : given.slice(1)
}

function grep(args: string[], place: Place): string | undefined {
  const recurses = short(args, 'rR') || long(args, '--recursive', '--dereference-recursive') || values(args, '-d', '--directories').includes('recurse')
  const left = { excluded: values(args, '--exclude'), excludedFolders: values(args, '--exclude-dir'), included: values(args, '--include') }
  if (!recurses) return undefined

  const paths = searched(args)
  return holder(paths.length > 0 ? paths : ['.'], place, left)
}

/** `rg` and `ag`, which go into folders by themselves, and into hidden ones only when told. */
function fastSearch(name: string, args: string[], place: Place, piped: boolean): string | undefined {
  if (long(args, '--files')) return undefined
  const globs = values(args, '-g', '--glob')
  const excluded = globs.filter((one) => one.startsWith('!')).map((one) => one.slice(1))
  const left = name === 'rg' ? { excluded, pruned: excluded, included: globs.filter((one) => !one.startsWith('!')) } : {}

  const paths = searched(args, [...SEARCH_VALUED, '-g', '-t', '-T', '-M', '--glob', '--type', '--max-depth'])
  // With nothing named, a piped one reads what it is sent.
  if (paths.length === 0 && piped) return undefined
  const unrestricted = args.filter((arg) => /^-[^-]*u/.test(arg)).join('').split('u').length - 1
  const hidden = long(args, '--hidden', '-.') || unrestricted >= (name === 'rg' ? 2 : 1)
  // A hidden folder that is named is searched without being told.
  return holder(paths.length > 0 ? paths : ['.'], place, { ...left, hidden })
}

function gitGrep(args: string[], place: Place): string | undefined {
  const at = args.indexOf('grep')
  if (at < 0 || !args.includes('--no-index')) return undefined
  const there = values(args.slice(0, at), '-C').reduce((from, to) => ({ ...from, folder: resolvePath(to, from) }), place)
  const paths = searched(args.slice(at + 1))
  return holder(paths.length > 0 ? paths : ['.'], there)
}

/** `tar` when it packs, which follows `-C` for what comes after it. */
function tar(args: string[], place: Place): string | undefined {
  const bundle = args[0]?.startsWith('-') === false ? args[0] : undefined
  const packs = /[cru]/.test(bundle ?? '') || short(args, 'cru') || long(args, '--create', '--append', '--update')
  if (!packs) return undefined
  const left = { excluded: values(args, '--exclude'), excludedFolders: values(args, '--exclude') }

  let here = place
  // The name of the archive, which the letters without a dash ask for first.
  let archive = bundle?.includes('f') ? 1 : 0
  for (let at = bundle ? 1 : 0; at < args.length; at++) {
    const arg = args[at]!
    const folder = arg.startsWith('--directory=') ? arg.slice('--directory='.length) : arg === '-C' || arg === '--directory' ? (args[++at] ?? '') : undefined
    if (folder !== undefined) here = { ...here, folder: resolvePath(folder, here) }
    else if (long([arg], '--file', '--exclude', '--exclude-from', '--files-from', '-T', '-X') || /^-[^-]*f$/.test(arg)) at++
    else if (arg.startsWith('-')) continue
    else if (archive > 0) archive--
    else {
      const taken = holder([arg], here, left)
      if (taken) return taken
    }
  }
}

const allButLast = (paths: string[]) => paths.slice(0, -1)

/** A folder that holds something closed, when this command would read or copy it along with what it names. */
export function takesClosed(name: string, args: string[], place: Place, piped: boolean): string | undefined {
  if (name === 'grep' || name === 'egrep' || name === 'fgrep') return grep(args, place)
  if (name === 'rg' || name === 'ag') return fastSearch(name, args, place, piped)
  if (name === 'git') return gitGrep(args, place)
  if (name === 'tar') return tar(args, place)

  if (name === 'cp' && (short(args, 'rRa') || long(args, '--recursive', '--archive'))) {
    // `-t` may close a group and have its folder against it, as in `-rt folder` and `-rtfolder`.
    const apart = args.flatMap((arg) => {
      const [, flags, folder] = /^-([A-Za-su-z]*)t(.*)$/.exec(arg) ?? /^--(t)arget[a-z-]*=(.*)$/.exec(arg) ?? []
      return folder === undefined ? [arg] : [`-${flags || 'r'}`, '-t', ...(folder ? [folder] : [])]
    })
    const given = operands(apart, ['-t', '-S', '--target-directory', '--suffix'])
    return holder(values(apart, '-t', '--target-directory').length > 0 ? given : allButLast(given), place)
  }
  if (name === 'rsync' && (short(args, 'ra') || long(args, '--recursive', '--archive'))) {
    const excluded = values(args, '--exclude')
    return holder(allButLast(operands(args, ['-e', '--rsh', '-f', '--filter', '-B', '-T', '--exclude'])), place, { excluded, pruned: excluded })
  }
  if (name === 'scp' && short(args, 'r')) return holder(allButLast(operands(args, ['-P', '-i', '-o', '-F', '-l', '-S', '-c', '-J'])), place)
  if (name === 'zip' && (short(args, 'r') || long(args, '--recurse-paths'))) return holder(operands(args).slice(1), place)
  if ((name === '7z' || name === '7za') && (args[0] === 'a' || args[0] === 'u')) return holder(operands(args).slice(2), place)
  if (name === 'diff' && (short(args, 'r') || long(args, '--recursive'))) return holder(operands(args), place)
  if (name === 'aws' && args.includes('s3')) {
    const at = args.findIndex((arg) => arg === 'sync' || ((arg === 'cp' || arg === 'mv') && args.includes('--recursive')))
    return at < 0 ? undefined : holder(allButLast(operands(args.slice(at + 1))), place)
  }
}

/** A folder that holds something closed, when what `find` gives includes it. */
export function findsClosed(args: string[], place: Place): string | undefined {
  const rest = args.slice(args.findIndex((arg) => !/^-[HLP]$/.test(arg)))
  const end = rest.findIndex((arg) => /^[-(!]/.test(arg))
  const roots = end < 0 ? rest : rest.slice(0, end)

  // With `!` or `-o` a name that does not match says nothing of what is left out.
  const mixed = long(args, '!', '-not', '-o', '-or')
  const names = values(args, '-name', '-iname')
  if (!mixed && values(args, '-type').includes('d')) return undefined

  const [depth] = values(args, '-maxdepth')
  return holder(roots.length > 0 ? roots : ['.'], place, { depth: depth === undefined ? Infinity : Number(depth), included: mixed ? [] : names })
}
