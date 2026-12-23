export type Command =
  | { name: 'help' }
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
  if (first === undefined) return { name: 'help' }
  if (first === 'resume' && rest.length <= 1) return { name: 'resume', ...(rest[0] ? { feature: rest[0] } : {}) }

  if (rest.length === 0) {
    if (first === 'doctor') return { name: first }
    const request = first.trim()
    if (/\s/.test(request)) return { name: 'request', request }
  }

  return { name: 'unknown', input: positionals.join(' ') }
}
