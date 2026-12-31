// What gives the clients of Bedrock the key saved with /login, what is said of their failures, and what a key looks
// like, so one written where it shows is not taken.

/**
 * The long-term and short-term keys, and a line of a shell that sets one. Long enough after the prefix that ordinary
 * words and placeholders such as `<key>` or `$KEY` are not taken for one.
 */
const KEY_SHAPES = [
  /ABSK[A-Za-z0-9+/]{20,}/,
  /bedrock-api-key-[A-Za-z0-9+/]{20,}/,
  /(?<=AWS_BEARER_TOKEN_BEDROCK\s*=\s*["']?)[A-Za-z0-9+/]{20,}/,
]

export const holdsKey = (text: string) => KEY_SHAPES.some((shape) => shape.test(text))

/** What stands for a key in a text it was taken out of. */
const HIDDEN = '[API key]'

/** The text without what has the shape of a key. */
export const withoutKeyShapes = (text: string) => KEY_SHAPES.reduce((left, shape) => left.replace(new RegExp(shape, 'g'), HIDDEN), text)

export const KEY_NOT_TAKEN =
  'What looks like a key of Amazon Bedrock is in it, so it was not sent, shown or kept. /login (xsidian-shell login outside the screen) takes one in a field that hides it.'

/** With it nothing else is looked for or signed: it goes over a profile and over AWS_BEARER_TOKEN_BEDROCK. */
export const keyAuth = (apiKey: string | undefined) => (apiKey ? { token: { token: apiKey }, authSchemePreference: ['httpBearerAuth'] } : {})

type AwsError = Error & { $metadata?: { httpStatusCode?: number } }

/** AWS refused the key itself, and not what may be done with it. */
export function refusesKey({ name, message, $metadata }: AwsError, apiKey?: string): boolean {
  const status = $metadata?.httpStatusCode
  // A key a server wrote back, or the mark left in its place, says nothing of what is wrong.
  const said = (apiKey ? message.replaceAll(apiKey, '') : message).replaceAll(HIDDEN, '')
  if ((status !== 401 && status !== 403) || /not authorized to perform/i.test(said)) return false
  return status === 401 || /^(UnrecognizedClient|ExpiredToken)Exception$/.test(name) || /api key|bearer token|authentication failed|security token/i.test(said)
}

/** As `aws login` words it once it cannot renew a session. */
const EXPIRED_LOGIN = 'Your session has expired. Please reauthenticate.'

/** The text without the key, wherever AWS, or a proxy on the way, wrote it back. */
export const withoutKey = (text: string, apiKey: string) => text.replaceAll(apiKey, HIDDEN)

/** Takes the key out of an error, and of what caused it. */
function hideKey(error: Error, apiKey: string, seen = new Set<unknown>()): void {
  if (seen.has(error)) return
  seen.add(error)
  // Only what holds it: those of a stop or a timeout cannot be changed.
  for (const part of ['name', 'message', 'stack'] as const) {
    if (error[part]?.includes(apiKey)) error[part] = withoutKey(error[part], apiKey)
  }
  if (error.cause instanceof Error) hideKey(error.cause, apiKey, seen)
}

/** What a failed call to Bedrock is thrown as: the same error, without the key and saying what to do about it. */
export function bedrockError(error: unknown, apiKey?: string): unknown {
  if (!(error instanceof Error)) return error
  if (apiKey) hideKey(error, apiKey)
  if (apiKey && refusesKey(error)) {
    error.message = `Amazon Bedrock refused the saved API key (${error.message}) /login saves a new one (xsidian-shell login outside the screen), and /logout goes back to your AWS credentials.`
  } else if (error.name === 'CredentialsProviderError' && error.message === EXPIRED_LOGIN) {
    error.message = `${error.message} \`aws login\` renews it, and so does /login, which can also take an API key instead.`
  }
  return error
}
