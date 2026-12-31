// Which commands run without asking, which ask and which never run, after gentle-shell's guards.
// It reads the command as text: it is not a sandbox, and a script or a variable gets past it.
import { homedir } from 'node:os'
import { isSensitive } from './git-project.ts'
import { findsClosed, namesKey, namesSaved, resolvePath, takesClosed, type Place } from './key-reach.ts'

export interface CommandVerdict {
  action: 'run' | 'ask' | 'block'
  reason?: string
}

const RANK = { run: 0, ask: 1, block: 2 } as const
const RUN: CommandVerdict = { action: 'run' }
const ask = (reason: string): CommandVerdict => ({ action: 'ask', reason })
const block = (reason: string): CommandVerdict => ({ action: 'block', reason })

/** The strictest of them. */
const strictest = (verdicts: CommandVerdict[]) => verdicts.reduce((worst, one) => (RANK[one.action] > RANK[worst.action] ? one : worst), RUN)

interface Segment {
  words: string[]
  /** Where `>` and `<` point. */
  redirects: string[]
  heredoc?: string
  /** The segment whose output it reads. */
  piped?: Segment
  /** A folder that holds the saved key or conversations, when what it lists includes them. */
  found?: string
}

/** The index of the `)` that closes the one opened just before `from`. */
function closing(text: string, from: number): number {
  let depth = 1
  for (let index = from; index < text.length; index++) {
    const char = text[index]!
    if (char === '\\') index++
    else if (char === "'" || char === '"') {
      const end = text.indexOf(char, index + 1)
      index = end < 0 ? text.length : end
    } else if (char === '(') depth++
    else if (char === ')' && --depth === 0) return index
  }
  return text.length
}

/** The commands of a line, and the texts of the ones it substitutes. */
function parse(command: string): { segments: Segment[]; nested: string[] } {
  const segments: Segment[] = []
  const nested: string[] = []
  const heredocs: { segment: Segment; end: string }[] = []
  let segment: Segment = { words: [], redirects: [] }
  let word = ''
  let started = false
  let target: 'word' | 'redirect' | 'here' = 'word'

  const flush = () => {
    if (started) {
      if (target === 'redirect') segment.redirects.push(word)
      else if (target === 'here') segment.heredoc = word
      else segment.words.push(word)
      target = 'word'
    }
    word = ''
    started = false
  }
  const end = (pipe = false) => {
    flush()
    target = 'word'
    if (segment.words.length === 0 && segment.redirects.length === 0) return
    segments.push(segment)
    segment = { words: [], redirects: [], ...(pipe ? { piped: segment } : {}) }
  }

  /** Reads `$(...)` or `` `...` `` at `index`, and gives where it ends. */
  const substitution = (index: number): number | undefined => {
    const start = command[index] === '`' ? index + 1 : command.startsWith('$(', index) ? index + 2 : undefined
    if (start === undefined) return undefined
    let stop = command[index] === '`' ? command.indexOf('`', start) : closing(command, start)
    if (stop < 0) stop = command.length
    nested.push(command.slice(start, stop))
    word += '$()'
    started = true
    return stop
  }

  for (let index = 0; index < command.length; index++) {
    const char = command[index]!
    const substituted = substitution(index)

    if (substituted !== undefined) index = substituted
    else if (char === '\\') {
      if (command[index + 1] !== '\n') {
        word += command[index + 1] ?? ''
        started = true
      }
      index++
    } else if (char === "'") {
      const stop = command.indexOf("'", index + 1)
      word += command.slice(index + 1, stop < 0 ? command.length : stop)
      started = true
      index = stop < 0 ? command.length : stop
    } else if (char === '"') {
      started = true
      for (index++; index < command.length && command[index] !== '"'; index++) {
        const inside = substitution(index)
        if (inside !== undefined) index = inside
        else if (command[index] === '\\' && '"\\$`'.includes(command[index + 1] ?? ' ')) word += command[++index]
        else word += command[index]
      }
    } else if (char === '#' && !started) {
      const stop = command.indexOf('\n', index)
      index = (stop < 0 ? command.length : stop) - 1
    } else if (command.startsWith('<<<', index)) {
      flush()
      target = 'here'
      index += 2
    } else if (command.startsWith('<<', index)) {
      flush()
      const marker = /^<<-?[ \t]*(['"]?)([\w.-]+)\1/.exec(command.slice(index))
      if (marker) heredocs.push({ segment, end: marker[2]! })
      index += marker ? marker[0].length - 1 : 1
    } else if (char === '>' || char === '<' || (char === '&' && command[index + 1] === '>')) {
      // `2>` names a stream, not a word.
      if (/^\d+$/.test(word)) {
        word = ''
        started = false
      }
      flush()
      target = 'redirect'
      while ('>&|'.includes(command[index + 1] ?? ' ')) index++
    } else if (char === '\n') {
      end()
      // The bodies of the heredocs of the line that just ended are data.
      for (const { segment: owner, end: marker } of heredocs.splice(0)) {
        const body: string[] = []
        while (index < command.length) {
          const stop = command.indexOf('\n', index + 1)
          const line = command.slice(index + 1, stop < 0 ? command.length : stop)
          index = stop < 0 ? command.length : stop
          if (line.trim() === marker) break
          body.push(line)
        }
        owner.heredoc = body.join('\n')
      }
    } else if (';&|()'.includes(char)) {
      const pipe = char === '|' && command[index + 1] !== '|'
      if (command[index + 1] === char && (char === '|' || char === '&')) index++
      end(pipe)
    } else if (/\s/.test(char)) flush()
    else {
      word += char
      started = true
    }
  }
  end()

  return { segments, nested }
}

const base = (word: string) => word.slice(word.lastIndexOf('/') + 1)

const RESERVED = new Set(['then', 'else', 'elif', 'do', '{', '}', '!', 'if', 'while', 'until'])
/** Commands that run another, with the options of theirs that take a value. */
const WRAPPERS: Record<string, string[]> = {
  env: ['-u', '--unset', '-C', '--chdir'],
  sudo: ['-u', '-g', '-h', '-p', '-C', '-D', '--user', '--group', '--host', '--prompt', '--chdir'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
  xargs: ['-n', '-I', '-P', '--max-args', '--replace', '--max-procs'],
  nice: ['-n'],
  command: [],
  exec: [],
  nohup: [],
  time: [],
}

/** The words from the command that runs, past reserved words, assignments and wrappers. */
function head(words: string[]): string[] {
  let index = 0
  while (index < words.length) {
    const word = words[index]!
    if (RESERVED.has(word) || /^[A-Za-z_]\w*=/.test(word)) {
      index++
      continue
    }
    const name = base(word)
    const valued = WRAPPERS[name]
    if (!valued) break
    index++
    while (words[index]?.startsWith('-')) {
      const flag = words[index++]!
      if (flag === '--') break
      if (valued.includes(flag)) index++
    }
    if (name === 'timeout') index++
  }
  return words.slice(index)
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash'])
const SQL_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3'])
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
/** The root, the home folder and what is in it, the current folder and the one above. */
const WIDE_TARGET = /^(\/\*?|\.{1,2}\/?|(~|\$HOME|\$\{HOME\})(\/.*)?)$/

function sqlDestroys(sql: string): boolean {
  // Comments, strings and quoted names cannot start a statement or hold its WHERE.
  const code = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'[^']*'|"[^"]*"/g, ' x ')
  return code.split(';').some((statement) => {
    if (/^\s*(DROP\s+(TABLE|DATABASE|SCHEMA|INDEX|VIEW)\b|TRUNCATE\s+\S)/i.test(statement)) return true
    return /^\s*DELETE\s+FROM\s+\S/i.test(statement) && (!/\bWHERE\b/i.test(statement) || /\bWHERE\s+(1\s*=\s*1|TRUE)\s*$/i.test(statement.trim()))
  })
}

const GIT_READS = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file', 'blame', 'describe', 'grep', 'shortlog',
  'for-each-ref', 'name-rev', 'merge-base', 'check-ignore', 'check-attr', 'version', 'help', 'count-objects', 'var',
])
const GIT_WRITES = new Set([
  'add', 'commit', 'push', 'pull', 'reset', 'checkout', 'switch', 'restore', 'rebase', 'merge', 'clean', 'rm', 'mv', 'cherry-pick', 'revert',
  'apply', 'am', 'update-ref', 'update-index', 'symbolic-ref', 'gc', 'prune', 'repack', 'filter-branch', 'init', 'clone',
])
const GIT_BLOCKED = 'a Git command that changes the repository: only xsidian-shell commits and branches'

/** `git branch` and `git tag`: they list, unless told otherwise or given a name. */
function lists(args: string[], writing: RegExp, listing: RegExp): boolean {
  if (args.some((arg) => writing.test(arg))) return false
  return args.some((arg) => listing.test(arg)) || args.every((arg) => arg.startsWith('-'))
}

function git(args: string[]): CommandVerdict {
  let index = 0
  let configured = false
  while (args[index]?.startsWith('-')) {
    const flag = args[index++]!
    // A setting can name a program for Git to run.
    if (flag === '-c' || flag.startsWith('--config-env') || flag.startsWith('--exec-path=')) configured = true
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(flag)) index++
  }
  const action = args[index]
  const rest = args.slice(index + 1)

  const reads = (() => {
    if (action === undefined || GIT_READS.has(action)) return true
    if (GIT_WRITES.has(action)) return false
    if (action === 'branch') {
      return lists(rest, /^(-[a-zA-Z]*[dDmMcCfu]|--(delete|move|copy|force|set-upstream|unset-upstream|edit-description))/, /^(-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at|--show-current)/)
    }
    if (action === 'tag') return lists(rest, /^(-[a-zA-Z]*[dasfmu]|--(delete|annotate|sign|force|message))/, /^(-l|-n|--list|--contains|--no-contains|--merged|--no-merged|--points-at)/)
    if (action === 'stash') return rest[0] === 'list' || rest[0] === 'show'
    if (action === 'worktree') return rest[0] === 'list'
    if (action === 'remote') return rest.length === 0 || ['-v', '--verbose', 'show', 'get-url'].includes(rest[0]!)
    if (action === 'reflog') return rest[0] !== 'expire' && rest[0] !== 'delete'
    return undefined
  })()

  if (reads === false) return block(GIT_BLOCKED)
  if (reads === undefined) return ask('a Git command that may change something')
  return configured ? ask('a Git setting given on the command line') : RUN
}

/** What a whole line names, to tell whether it shows a file that may hold secrets. */
interface Seen {
  names: Set<string>
  /** With the folder each one was written in. */
  words: [string, Place][]
  /** A folder with the saved key or conversations that a `find` of the line lists. */
  found?: string
  /** Whether the project has a program. Set when downloading one has to be asked about. */
  installed?: Installed
  /** The variables that hold a temporary folder the line makes. Set when removing one is not asked about. */
  temporary?: Set<string>
}

type Installed = (program: string) => boolean

/** `name=$(mktemp -d)`, and nothing more in it or after it. Lower case: the environment holds none of these. */
const MADE_TEMPORARY = /(?:^|[;\n]|&&)[ \t]*([a-z_][a-z0-9_]*)=("?)\$\(mktemp -d(?:[ \t]+[\w./-]+)*\)\2(?=[ \t]*(?:$|[;&|\n]))/g

/** The variables that only ever hold a new temporary folder: the line names each once without `$`, to set it. An option such as `-d` is not the name. */
function temporaryFolders(command: string): Set<string> {
  const made = [...command.matchAll(MADE_TEMPORARY)].map((match) => match[1]!)
  const once = (name: string) =>
    [...command.matchAll(new RegExp(`(?<!\\$\\{|[-$])\\b${name}\\b`, 'g'))].length === 1 &&
    // `${name:=x}` sets it too.
    !new RegExp(`\\$\\{${name}(?!\\})`).test(command)
  return new Set(made.filter(once))
}

/** Whether all a delete names is folders of those, each whole: with a part after it, an empty one would be `/`. */
function onlyTemporary(args: string[], temporary: Set<string>): boolean {
  const end = args.indexOf('--')
  const options = end < 0 ? args : args.slice(0, end)
  const targets = [...options.filter((arg) => !arg.startsWith('-')), ...(end < 0 ? [] : args.slice(end + 1))]
  return targets.every((arg) => temporary.has(/^\$(?:\{(\w+)\}|(\w+))$/.exec(arg)?.slice(1).find(Boolean) ?? ''))
}

const DOWNLOADERS = new Set(['curl', 'wget'])
const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl'])

/** A shell or an interpreter that takes its program from what a download sends it. */
function runsDownloaded(name: string, args: string[], segment: Segment): boolean {
  let from = segment.piped
  while (from && !DOWNLOADERS.has(base(head(from.words)[0] ?? ''))) from = from.piped
  if (!from) return false

  const operands = args.filter((arg) => !arg.startsWith('-'))
  if (SHELLS.has(name)) return args.includes('-s') || operands.length === 0
  return INTERPRETERS.has(name) && operands.length === 0 && !args.some((arg) => /^-[cem]/.test(arg))
}

/** Whether `npx`, `bunx` or `npm exec` with these arguments have to download what they run. */
function fetches(args: string[], installed: Installed): boolean {
  const packages: string[] = []
  let index = 0
  for (; args[index]?.startsWith('-'); index++) {
    const flag = args[index]!
    if (flag === '--') {
      index++
      break
    }
    if (flag === '--no' || flag === '--no-install') return false
    if (flag === '-y' || flag === '--yes') return true
    if (flag === '-p' || flag === '--package') packages.push(args[++index] ?? '')
    else if (flag.startsWith('--package=')) packages.push(flag.slice('--package='.length))
  }
  const named = packages.length > 0 ? packages : args.slice(index, index + 1)
  // A version asks for that one, whatever the project has.
  return named.some((program) => program.lastIndexOf('@') > 0 || !installed(program))
}

/** Whether a command downloads a program and runs it. */
function downloads(name: string, args: string[], installed: Installed): boolean {
  if (name === 'npx' || name === 'bunx') return fetches(args, installed)
  if (name === 'pnpx' || name === 'uvx') return args.length > 0
  if (name === 'pipx') return args[0] === 'run'
  if (!PACKAGE_MANAGERS.has(name)) return false

  const at = args.findIndex((arg) => !arg.startsWith('-'))
  const action = args[at]
  const rest = args.slice(at + 1)
  if (action === 'dlx' || action === 'create') return true
  if (name === 'npm' && action === 'init') return rest.some((arg) => !arg.startsWith('-'))
  const executes = (name === 'npm' && (action === 'exec' || action === 'x')) || (name === 'bun' && action === 'x')
  return executes && fetches(rest, installed)
}

const DOWNLOAD = 'it downloads a program and runs it'

const reaches = (folder: string) => {
  const shown = folder === homedir() || folder.startsWith(`${homedir()}/`) ? `~${folder.slice(homedir().length)}` : folder
  return block(
    `${shown} holds what is closed in ~/.xsidian-shell, the key saved with /login and the saved conversations, and this would read or copy it: name other folders instead`,
  )
}

/** What `xargs` or `parallel` runs on what a `find` before it lists. */
function fedClosed(name: string, segment: Segment): string | undefined {
  if (!READERS.has(name) || !segment.words.some((word) => ['xargs', 'parallel'].includes(base(word)))) return undefined
  let from = segment.piped
  while (from && !from.found) from = from.piped
  return from?.found
}

/** One command of the line. */
function judgeWords(words: string[], segment: Segment, depth: number, seen: Seen, place: Place): CommandVerdict {
  const [command, ...args] = head(words)
  if (command === undefined) return RUN
  const name = base(command)

  if (SHELLS.has(name)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg))
    const script = flag >= 0 ? args[flag + 1] : segment.heredoc
    if (script) return walk(script, depth + 1, seen, place)
  }
  if (name === 'eval') return walk(args.join(' '), depth + 1, seen, place)
  const taken = takesClosed(name, args, place, segment.piped !== undefined) ?? fedClosed(name, segment)
  if (taken) return reaches(taken)
  if (seen.installed && (runsDownloaded(name, args, segment) || downloads(name, args, seen.installed))) return ask(DOWNLOAD)
  if (SHELLS.has(name)) return RUN

  if (name === 'rm' && args.some((arg) => /^-[^-]*[rR]/.test(arg) || arg === '--recursive')) {
    if (args.some((arg) => WIDE_TARGET.test(arg))) return block('a recursive delete of the root, the home folder or the current folder')
    return seen.temporary && onlyTemporary(args, seen.temporary) ? RUN : ask('recursive delete')
  }

  const recursive = args.some((arg) => /^-[^-]*R/.test(arg) || arg === '--recursive')
  if (name === 'chmod' && recursive && args.some((arg) => /^(0?777|a\+rwx)$/.test(arg))) return block('it opens a whole tree to everyone')
  if (name === 'chown' && recursive) return block('it changes the owner of a whole tree')

  if (name === 'find') {
    const verdicts = [args.includes('-delete') ? ask('it deletes the files it finds') : RUN]
    for (const [index, arg] of args.entries()) {
      if (arg !== '-exec' && arg !== '-execdir') continue
      const rest = args.slice(index + 1)
      const stop = rest.findIndex((word) => word === ';' || word === '+')
      const run = stop < 0 ? rest : rest.slice(0, stop)
      verdicts.push(judgeWords(run, segment, depth, seen, place))
    }
    const found = findsClosed(args, place)
    if (found) {
      seen.found = segment.found = found
      const reads = args.some((arg, index) => (arg === '-exec' || arg === '-execdir') && READERS.has(base(head(args.slice(index + 1))[0] ?? '')))
      if (reads) verdicts.push(reaches(found))
    }
    return strictest(verdicts)
  }

  if (name === 'git') return git(args)
  if (PACKAGE_MANAGERS.has(name) && args.includes('publish')) return ask('it publishes a package')

  if (SQL_CLIENTS.has(name)) {
    const given = [...args.map((arg) => arg.replace(/^(--command=|--execute=|-c|-e)/, '')), segment.heredoc ?? '']
    const [from, ...printed] = segment.piped ? head(segment.piped.words) : []
    if (from === 'echo' || from === 'printf') given.push(printed.join(' '))
    if (given.some(sqlDestroys)) return ask('it deletes data in a database')
  }

  return RUN
}

/** Commands that show, copy, send, open or delete what a file holds. */
const EXPOSING = new Set(
  [
    'cat tac nl head tail less more bat strings xxd hexdump od base64 grep egrep fgrep rg ag sed awk cut sort uniq paste column diff cmp',
    'jq yq wc sha256sum shasum sha1sum md5sum md5 zcat zless openssl find fd xargs parallel gpg sops age ansible-vault printenv env',
    'cp mv ln dd tee tar zip unzip gzip bzip2 xz zstd 7z rsync pbcopy xclip wl-copy',
    'scp sftp curl wget http xh nc ncat socat ftp rclone aws gsutil gh git kubectl',
    'vi vim nvim view vimdiff nano emacs code open xdg-open rm shred truncate unlink',
  ].flatMap((line) => line.split(' ')),
)

/** Those that show, copy or send what the files they are given hold, and the shells, which may. */
const READERS = new Set([...EXPOSING].filter((name) => !'rm shred truncate unlink find xargs parallel printenv env'.split(' ').includes(name)).concat([...SHELLS]))

const SEARCHES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag'])
/** Options of a search that take a value, which is not the text searched. */
const SEARCH_VALUES = new Set(['-m', '-A', '-B', '-C', '-d', '-g', '-t'])

/** The words of a command that may name a file: the text a search looks for does not. */
function operands(words: string[]): string[] {
  const [command, ...args] = head(words)
  if (command === undefined) return words
  const search = SEARCHES.has(base(command)) ? args : base(command) === 'git' && args[0] === 'grep' ? args.slice(1) : undefined
  if (!search || search.some((arg) => arg === '-e' || arg === '-f')) return words

  const pattern = search.findIndex((arg, index) => !arg.startsWith('-') && !SEARCH_VALUES.has(search[index - 1] ?? ''))
  return pattern < 0 ? words : words.filter((_, index) => index !== words.length - search.length + pattern)
}

/** A word as the file it names: itself, or the value of `--file=`, `name=@` or `-d@`. */
function named(word: string): string[] {
  if (/^--(exclude|include|glob|ignore)/.test(word)) return []
  const value = word.slice(word.indexOf('=') + 1)
  const attached = word.slice(word.indexOf('@') + 1)
  return [word, value, value.replace(/^@/, ''), ...(word.startsWith('-') || word.startsWith('@') ? [attached] : [])]
}

/** An example of an `.env` file, committed to show which names it needs. */
const TEMPLATE = /(^|\/)\.env\.(example|sample|template)$/
const ENV_FILE = /(^|\/)\.env(\.local)?$/

/** `cp` of a template into the `.env` it is an example of. It shows nothing, but can replace real values. */
function copiesTemplate(words: string[]): CommandVerdict | undefined {
  const [command, ...args] = head(words)
  const [from, to, ...more] = args.filter((arg) => !arg.startsWith('-'))
  if (command === undefined || base(command) !== 'cp' || more.length > 0 || !TEMPLATE.test(from ?? '') || !ENV_FILE.test(to ?? '')) return undefined

  const keeps = args.includes('-n') || args.includes('--no-clobber')
  return keeps ? RUN : ask('it can replace an .env file with its template')
}

/** The word, when it names a file that may hold secrets. */
function secret(word: string, place: Place): string | undefined {
  return named(word).find(
    (path) =>
      !/[\s]|:\/\//.test(path) &&
      !/(^|\/)(process|import\.meta)\.env$/.test(path) &&
      !TEMPLATE.test(path) &&
      // A folder of keys is named without its slash.
      (isSensitive(path) || isSensitive(`${path}/`) || namesKey(path, place) || namesSaved(path, place)),
  )
}

const MAX_DEPTH = 4

/** Where a `cd` leaves what comes after it. */
function moved(words: string[], place: Place): Place {
  const [command, ...args] = head(words)
  if ((command !== 'cd' && command !== 'pushd') || args.includes('-')) return place
  return { ...place, folder: resolvePath(args.find((arg) => !arg.startsWith('-')) ?? '~', place) }
}

/** Where one command runs, which `env -C` changes for it alone. */
function chdir(words: string[], place: Place): Place {
  const before = words.slice(0, words.length - head(words).length)
  const env = before.findIndex((word) => base(word) === 'env')
  if (env < 0) return place
  const options = before.slice(env + 1)
  const to = options.flatMap((word, at) => (word === '-C' || word === '--chdir' ? [options[at + 1] ?? ''] : word.startsWith('--chdir=') ? [word.slice('--chdir='.length)] : []))[0]
  return to === undefined ? place : { ...place, folder: resolvePath(to, place) }
}

function walk(command: string, depth: number, seen: Seen, place: Place): CommandVerdict {
  if (depth > MAX_DEPTH) return ask('it is nested too deeply to read')
  const { segments, nested } = parse(command)
  let here = place

  const verdicts = segments.map((segment) => {
    const at = chdir(segment.words, here)
    here = moved(segment.words, here)
    for (const word of segment.words) seen.names.add(base(word))
    const copy = copiesTemplate(segment.words)
    // Its `.env` is written, not shown, so it does not count as named.
    if (!copy) seen.words.push(...operands(segment.words).map((word): [string, Place] => [word, at]))
    const target = segment.redirects.map((word) => secret(word, at)).find(Boolean)
    if (target) return block(`${target} may hold secrets`)
    return copy ?? judgeWords(segment.words, segment, depth, seen, at)
  })

  const before = seen.found
  seen.found = undefined
  verdicts.push(...nested.map((text) => walk(text, depth + 1, seen, here)))
  // What a `find` in a substitution lists is given to who reads it.
  const given = segments.some((segment) => READERS.has(base(head(segment.words)[0] ?? '')) && segment.words.some((word) => word.includes('$()')))
  if (seen.found && given) verdicts.push(reaches(seen.found))
  seen.found ??= before

  return strictest(verdicts)
}

/**
 * `installed`: given, a program the project does not have is asked about before it is downloaded and run.
 * `ownTemporaries`: removing a folder the same line made with `mktemp -d` is not asked about.
 * `folder` and `home`: where the command runs, to follow the paths it names.
 */
export function judgeCommand(
  command: string,
  installed?: Installed,
  ownTemporaries = false,
  { folder = process.cwd(), home = homedir() }: Partial<Place> = {},
): CommandVerdict {
  const seen: Seen = { names: new Set(), words: [], installed, ...(ownTemporaries ? { temporary: temporaryFolders(command) } : {}) }
  const verdict = walk(command, 0, seen, { folder, home })

  // Loading an `.env` file shows nothing, so `.` and `source` may.
  const sourced = seen.names.has('.') || seen.names.has('source')
  const exposed = [...seen.names].some((name) => EXPOSING.has(name))
  const shown = seen.words
    .map(([word, place]) => secret(word, place))
    .find((path) => path !== undefined && (exposed || (sourced && !/(^|\/)[^/]*\.env(\.[^/]*)?$/.test(path))))

  return shown ? strictest([verdict, block(`${shown} may hold secrets`)]) : verdict
}
