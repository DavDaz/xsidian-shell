export type Command =
  | { name: 'screen' }
  | { name: 'doctor' }
  | { name: 'resume'; feature?: string }
  | { name: 'request'; request: string }
  | { name: 'unknown'; input: string }

/**
 * A request is a single quoted argument with more than one word, so that a mistyped
 * command or a forgotten quote does not reach the model.
 */
export function parseCommand(positionals: string[]): Command {
  const [first, ...rest] = positionals
  if (first === undefined) return { name: 'screen' }
  if (first === 'resume' && rest.length <= 1) return { name: 'resume', ...(rest[0] ? { feature: rest[0] } : {}) }

  if (rest.length === 0) {
    if (first === 'doctor') return { name: first }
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
  | { name: 'resume'; feature?: string }
  | { name: 'request'; request: string }
  /** A command there is not. */
  | { name: 'unknown'; input: string }
  /** One word, which is not sent: as on the command line, it is more likely a mistyped command. */
  | { name: 'short'; input: string }

/** A slash and letters alone. A path, such as /api/users, is part of a request. */
const SLASH_COMMAND = /^\/[a-z]*(?=\s|$)/i

export function parseInput(message: string): Input {
  const text = message.trim()
  if (!text) return { name: 'empty' }

  const command = SLASH_COMMAND.exec(text)?.[0]
  if (command === undefined) return /\s/.test(text) ? { name: 'request', request: text } : { name: 'short', input: text }

  const name = command.slice(1).toLowerCase()
  const rest = text.slice(command.length).split(/\s+/).filter(Boolean)
  if (name === 'resume' && rest.length <= 1) return { name, ...(rest[0] ? { feature: rest[0] } : {}) }
  if (rest.length === 0 && (name === 'help' || name === 'exit' || name === 'doctor')) return { name }
  return { name: 'unknown', input: text }
}
