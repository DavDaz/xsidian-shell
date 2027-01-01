import { holdsKey } from './bedrock-auth.ts'

export type Command =
  | { name: 'screen' }
  | { name: 'doctor' }
  | { name: 'resume'; feature?: string }
  | { name: 'request'; request: string }
  | { name: 'add'; source: string }
  | { name: 'packages' }
  | { name: 'remove'; source: string }
  /** Without `source`, all of them. */
  | { name: 'update'; source?: string }
  | Account
  | { name: 'unknown'; input: string }

/** `extra`: something more was written, which may be a key, so it is not kept to be shown. */
type Account = { name: 'login'; to?: 'bedrock'; extra?: true } | { name: 'logout'; extra?: true }

type AccountName = Account['name']

function account(name: AccountName, rest: string[]): Account {
  if (rest.length === 0) return { name }
  if (rest.length > 1 || rest[0]!.toLowerCase() !== 'bedrock') return { name, extra: true }
  return name === 'login' ? { name, to: 'bedrock' } : { name }
}

/**
 * A request is a single quoted argument with more than one word, so that a mistyped
 * command or a forgotten quote does not reach the model.
 */
export function parseCommand(positionals: string[]): Command {
  const [first, ...rest] = positionals
  if (first === undefined) return { name: 'screen' }
  if (first === 'resume' && rest.length <= 1) return { name: 'resume', ...(rest[0] ? { feature: rest[0] } : {}) }

  // Whatever follows the word, so that no key is written back as part of an unknown command. In quotes and alone, a
  // text that starts with it is a request.
  const word = /^log(in|out)/i.exec(first)?.[0].toLowerCase() as AccountName | undefined
  if (word && !(rest.length === 0 && /\s/.test(first.trim()))) return account(word, first.toLowerCase() === word ? rest : [first])

  if ((first === 'add' || first === 'remove') && rest.length === 1) return { name: first, source: rest[0]! }

  if (first === 'update' && rest.length <= 1) return { name: first, ...(rest[0] ? { source: rest[0] } : {}) }

  if (rest.length === 0) {
    if (first === 'doctor' || first === 'packages') return { name: first }
    const request = first.trim()
    if (/\s/.test(request)) return { name: 'request', request }
  }

  return { name: 'unknown', input: positionals.join(' ') }
}

/** What a message written on the screen asks for. */
export type Input =
  | { name: 'empty' }
  | { name: 'help' }
  | { name: 'exit' }
  | { name: 'jobs' }
  | { name: 'doctor' }
  | { name: 'new' }
  | { name: 'agents' }
  | { name: 'commands' }
  | { name: 'commit' }
  /** `from`: the commit or branch the change is compared with. */
  | { name: 'judge'; from?: string }
  | { name: 'compact'; focus?: string }
  | { name: 'autocompact'; at?: string }
  | { name: 'continue' }
  | { name: 'autosave'; to?: string }
  | { name: 'model'; query?: string }
  | { name: 'resume'; feature?: string }
  | { name: 'request'; request: string }
  | Account
  /** A command there is not. */
  | { name: 'unknown'; input: string }
  /** One word, which may be a command written without its slash. */
  | { name: 'short'; input: string }

/** The commands of the screen, without their slash. */
export const SCREEN_COMMANDS = ['help', 'exit', 'doctor', 'new', 'commit', 'judge', 'compact', 'model', 'login', 'logout', 'agents', 'autocompact', 'jobs', 'resume', 'commands', 'continue', 'autosave'] as const

/** A slash and letters alone. A path, such as /api/users, is part of a request. */
const SLASH_COMMAND = /^\/[a-z]*(?=\s|$)/i

export function parseInput(message: string): Input {
  const text = message.trim()
  if (!text) return { name: 'empty' }

  // Whatever follows, it is that command: what is written against it may be a key, of any shape.
  const own = /^\/log(in|out)/i.exec(text)?.[0]
  if (own) {
    const after = text.slice(own.length)
    const word = own.slice(1).toLowerCase() as AccountName
    return /^\S/.test(after) ? { name: word, extra: true } : account(word, after.split(/\s+/).filter(Boolean))
  }

  const command = SLASH_COMMAND.exec(text)?.[0]
  if (command === undefined) return /\s/.test(text) ? { name: 'request', request: text } : { name: 'short', input: text }

  const name = command.slice(1).toLowerCase()
  const rest = text.slice(command.length).split(/\s+/).filter(Boolean)
  if (name === 'resume' && rest.length <= 1) return { name, ...(rest[0] ? { feature: rest[0] } : {}) }
  if (name === 'judge' && rest.length <= 1) return { name, ...(rest[0] ? { from: rest[0] } : {}) }
  if (name === 'compact') return { name, ...(rest.length > 0 ? { focus: text.slice(command.length).trim() } : {}) }
  if (name === 'autocompact') return { name, ...(rest.length > 0 ? { at: text.slice(command.length).trim() } : {}) }
  if (name === 'autosave') return { name, ...(rest.length > 0 ? { to: text.slice(command.length).trim() } : {}) }
  if (name === 'model') return { name, ...(rest.length > 0 ? { query: text.slice(command.length).trim() } : {}) }
  if (rest.length === 0 && (name === 'help' || name === 'exit' || name === 'doctor' || name === 'new' || name === 'agents' || name === 'jobs' || name === 'commit' || name === 'commands' || name === 'continue')) return { name }
  return { name: 'unknown', input: text }
}

/** Whether a message may hold a key, so it is kept nowhere. */
export function mayHoldKey(message: string): boolean {
  const input = parseInput(message)
  return holdsKey(message) || ((input.name === 'login' || input.name === 'logout') && input.extra === true)
}
