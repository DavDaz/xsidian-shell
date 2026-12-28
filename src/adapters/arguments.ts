export type Command =
  | { name: 'screen' }
  | { name: 'doctor' }
  | { name: 'resume'; feature?: string }
  | { name: 'request'; request: string }
  | { name: 'add'; source: string }
  | { name: 'packages' }
  | { name: 'remove'; source: string }
  | { name: 'unknown'; input: string }

/**
 * A request is a single quoted argument with more than one word, so that a mistyped
 * command or a forgotten quote does not reach the model.
 */
export function parseCommand(positionals: string[]): Command {
  const [first, ...rest] = positionals
  if (first === undefined) return { name: 'screen' }
  if (first === 'resume' && rest.length <= 1) return { name: 'resume', ...(rest[0] ? { feature: rest[0] } : {}) }

  if ((first === 'add' || first === 'remove') && rest.length === 1) return { name: first, source: rest[0]! }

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
  | { name: 'doctor' }
  | { name: 'new' }
  | { name: 'commit' }
  | { name: 'compact'; focus?: string }
  | { name: 'model'; query?: string }
  | { name: 'resume'; feature?: string }
  | { name: 'request'; request: string }
  /** A command that an extension adds. */
  | { name: 'extension'; command: string; args: string }
  /** A command there is not. */
  | { name: 'unknown'; input: string }
  /** One word, which may be a command written without its slash. */
  | { name: 'short'; input: string }

/** The commands of the screen, without their slash. */
export const SCREEN_COMMANDS = ['help', 'exit', 'doctor', 'new', 'commit', 'compact', 'model', 'resume'] as const

/** A slash and letters alone. A path, such as /api/users, is part of a request. */
const SLASH_COMMAND = /^\/[a-z]*(?=\s|$)/i

/** `extensionCommands`: the names of the commands that extensions add, which ours win over. */
export function parseInput(message: string, extensionCommands: string[] = []): Input {
  const text = message.trim()
  if (!text) return { name: 'empty' }

  // Their names may hold digits, dashes and colons, so they are looked up as they are.
  const word = text.split(/\s/, 1)[0]!
  const added = word.slice(1)
  if (word.startsWith('/') && extensionCommands.includes(added) && !(SCREEN_COMMANDS as readonly string[]).includes(added.toLowerCase())) {
    return { name: 'extension', command: added, args: text.slice(word.length).trim() }
  }

  const command = SLASH_COMMAND.exec(text)?.[0]
  if (command === undefined) return /\s/.test(text) ? { name: 'request', request: text } : { name: 'short', input: text }

  const name = command.slice(1).toLowerCase()
  const rest = text.slice(command.length).split(/\s+/).filter(Boolean)
  if (name === 'resume' && rest.length <= 1) return { name, ...(rest[0] ? { feature: rest[0] } : {}) }
  if (name === 'compact') return { name, ...(rest.length > 0 ? { focus: text.slice(command.length).trim() } : {}) }
  if (name === 'model') return { name, ...(rest.length > 0 ? { query: text.slice(command.length).trim() } : {}) }
  if (rest.length === 0 && (name === 'help' || name === 'exit' || name === 'doctor' || name === 'new' || name === 'commit')) return { name }
  return { name: 'unknown', input: text }
}
