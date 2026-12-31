// What the clients of Bedrock really send, against a server of the test: no real credential and nothing of AWS.
import { afterEach, expect, test } from 'bun:test'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { bedrockError, refusesKey } from '../src/adapters/bedrock-auth.ts'
import { fakeBedrock, REFUSED_KEY, type Answers, type Refusal } from './fake-bedrock.ts'
import { tempDirectory, write } from './temp-repo.ts'

const KEY = 'made-up-key-0123456789'
const PROBE = resolve(import.meta.dirname, 'bedrock-probe.ts')

let servers: Awaited<ReturnType<typeof fakeBedrock>>[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
})

async function probe(options: object, { answers, env = {}, home = tempDirectory() }: { answers?: Answers; env?: Record<string, string>; home?: string } = {}) {
  const server = await fakeBedrock(answers)
  servers.push(server)
  const ran = join(home, 'credential-process-ran')
  // A profile that says when its credentials are asked for.
  if (!existsSync(join(home, 'aws-config'))) write(home, 'aws-config', `[profile dev]\nregion = eu-west-1\ncredential_process = bash -c "touch ${ran}; echo '{\\"Version\\":1,\\"AccessKeyId\\":\\"AKIAMADEUP\\",\\"SecretAccessKey\\":\\"made-up\\"}'"\n`)
  const child = Bun.spawn([process.execPath, PROBE, JSON.stringify({ model: 'global.amazon.ergo-1.0', region: 'us-east-1', ...options })], {
    cwd: home,
    env: {
      PATH: process.env.PATH!,
      HOME: home,
      AWS_CONFIG_FILE: join(home, 'aws-config'),
      AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
      AWS_EC2_METADATA_DISABLED: 'true',
      AWS_MAX_ATTEMPTS: '1',
      ...server.env,
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 20_000,
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`The probe failed: ${err}`)
  const result = JSON.parse(out) as { check?: { kind: string; reason?: string }; list: string; stream: string }
  return { ...result, sent: server.received, askedCredentials: existsSync(ran) }
}

const ANSWERS: Answers = { model: () => ({ name: 'answer', input: {} }) }
const STREAMED = 'modelMessageStartEvent'

test.each([
  ['and no profile', {}],
  ['and a profile', { profile: 'dev' }],
])('a saved key %s is all that the clients send, and nothing is signed', async (_, extra) => {
  const { check, list, stream, sent, askedCredentials } = await probe({ apiKey: KEY, ...extra }, { answers: ANSWERS })

  expect(check).toEqual({ kind: 'accepted' })
  expect(list).toContain('global.amazon.ergo-1.0')
  expect(stream).toContain(STREAMED)
  expect([...new Set(sent.map((request) => request.api))].sort()).toEqual(['control', 'runtime'])
  // The check, the profiles, the models, the availability and the conversation.
  expect(sent.length).toBeGreaterThanOrEqual(5)
  expect(sent.map((request) => [request.authorization, request.signedAt])).toEqual(sent.map(() => [`Bearer ${KEY}`, undefined]))
  expect(askedCredentials).toBe(false)
})

test('a saved key wins over the one of the environment', async () => {
  const { sent } = await probe({ apiKey: KEY }, { answers: ANSWERS, env: { AWS_BEARER_TOKEN_BEDROCK: 'made-up-of-the-environment' } })

  expect(new Set(sent.map((request) => request.authorization))).toEqual(new Set([`Bearer ${KEY}`]))
})

test('without a saved key the requests are signed with the profile, as before', async () => {
  const { sent, askedCredentials } = await probe({ profile: 'dev' }, { answers: ANSWERS })

  expect(askedCredentials).toBe(true)
  expect(sent.every((request) => request.authorization!.startsWith('AWS4-HMAC-SHA256 Credential=AKIAMADEUP/'))).toBe(true)
})

test('without a saved key the key of the environment is used, as before', async () => {
  const { sent } = await probe({ profile: 'dev' }, { answers: ANSWERS, env: { AWS_BEARER_TOKEN_BEDROCK: 'made-up-of-the-environment' } })

  expect(new Set(sent.map((request) => request.authorization))).toEqual(new Set(['Bearer made-up-of-the-environment']))
})

const echoes = (status: number, type: string, message: string): Refusal => ({ status, type, message: (authorization) => `${message} (got ${authorization})` })

test('a refused saved key is said to be, with what to do, and never written back', async () => {
  const refusal = echoes(403, 'AccessDeniedException', 'Authentication failed: Please make sure your API Key is valid.')
  const { check, list, stream } = await probe({ apiKey: KEY }, { answers: { control: () => refusal, model: () => refusal } })

  expect(check).toEqual({ kind: 'refused', reason: 'AccessDeniedException: Authentication failed: Please make sure your API Key is valid. (got Bearer [API key])' })
  for (const said of [list, stream]) {
    expect(said).toContain('Amazon Bedrock refused the saved API key')
    expect(said).toContain('/login')
    expect(said).toContain('/logout')
    expect(said).not.toContain(KEY)
  }
})

test('an error that is not of the key keeps its words, without the key', async () => {
  const refusal = echoes(400, 'ValidationException', 'The model is unknown.')
  const { stream } = await probe({ apiKey: KEY }, { answers: { model: () => refusal } })

  expect(stream).toContain('The model is unknown. (got Bearer [API key])')
  expect(stream).not.toContain('refused the saved')
})

test.each([
  ['may not list models', { status: 403, type: 'AccessDeniedException', message: 'User: arn:aws:iam::123:user/BedrockAPIKey-x is not authorized to perform: bedrock:ListFoundationModels' }],
  ['may not use bearer tokens', { status: 403, type: 'AccessDeniedException', message: 'User: x is not authorized to perform: bedrock:CallWithBearerToken' }],
  ['gets an error of the service', { status: 500, type: 'InternalServerException', message: 'Try later' }],
])('a key that %s could not be checked', async (_, refusal) => {
  const { check } = await probe({ apiKey: KEY }, { answers: { control: () => refusal } })

  expect(check?.kind).toBe('unchecked')
  expect(check?.reason).toContain(refusal.message)
})

test('a key could not be checked without a network', async () => {
  const { check } = await probe({ apiKey: KEY }, { env: { AWS_ENDPOINT_URL_BEDROCK: 'http://127.0.0.1:1' } })

  expect(check?.kind).toBe('unchecked')
  expect(check?.reason).not.toContain(KEY)
})

test('a refused key of the environment is not said to be the saved one', async () => {
  const { stream } = await probe({}, { answers: { model: () => REFUSED_KEY }, env: { AWS_BEARER_TOKEN_BEDROCK: 'made-up' } })

  expect(stream).toContain('Authentication failed')
  expect(stream).not.toContain('saved')
})

const failure = (name: string, message: string) => Object.assign(new Error(message), { name })

test('an expired aws login says how to go on, and only that one', () => {
  const EXPIRED = 'Your session has expired. Please reauthenticate.'
  const said = (error: Error) => (bedrockError(error) as Error).message

  expect(said(failure('CredentialsProviderError', EXPIRED))).toBe(`${EXPIRED} \`aws login\` renews it, and so does /login, which can also take an API key instead.`)
  expect(said(failure('CredentialsProviderError', 'Could not load credentials from any providers'))).toBe('Could not load credentials from any providers')
  expect(said(failure('ExpiredTokenException', EXPIRED))).toBe(EXPIRED)
})

// The real provider of `aws login`, in a home of the test and with a sign-in service of its own.
test('the error of a session of aws login that expired is the one told apart', async () => {
  const signIn = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => Response.json({ error: 'TOKEN_EXPIRED', message: 'made up' }, { status: 403, headers: { 'x-amzn-errortype': 'AccessDeniedException' } }),
  })
  const home = tempDirectory()
  const session = 'arn:aws:sts::123456789012:assumed-role/made-up/session'
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const expired = { accessKeyId: 'AKIAMADEUP', secretAccessKey: 'made-up', sessionToken: 'made-up', accountId: '123456789012', expiresAt: '2020-01-01T00:00:00Z' }
  write(home, 'aws-config', `[profile old]\nregion = us-east-1\nlogin_session = ${session}\n`)
  write(
    home,
    `.aws/login/cache/${createHash('sha256').update(session).digest('hex')}.json`,
    JSON.stringify({ accessToken: expired, clientId: 'made-up', refreshToken: 'made-up', dpopKey: privateKey.export({ type: 'sec1', format: 'pem' }) }),
  )

  const { stream, sent } = await probe({ profile: 'old' }, { home, env: { AWS_ENDPOINT_URL_SIGNIN: `http://127.0.0.1:${signIn.port}` } })
  await signIn.stop(true)

  expect(stream).toBe('CredentialsProviderError: Your session has expired. Please reauthenticate. `aws login` renews it, and so does /login, which can also take an API key instead.')
  expect(sent).toEqual([])
})

const denied = (message: string, name = 'AccessDeniedException') => Object.assign(failure(name, message), { $metadata: { httpStatusCode: 403 } })

// As Amazon Bedrock words them, seen with made-up keys on 2026-12-30.
test.each([
  'Invalid API Key format: Must start with pre-defined prefix',
  'Authentication failed: Please make sure your API Key is valid.',
  'Bearer Token has expired',
])('"%s" is the key being refused', (message) => {
  expect(refusesKey(denied(message), KEY)).toBe(true)
  expect((bedrockError(denied(message), KEY) as Error).message).toContain('refused the saved API key')
})

test('a key written back by a server does not make its error one about the key', () => {
  const error = denied(`You may not do this (got Bearer ${KEY})`)

  expect(refusesKey(error, KEY)).toBe(false)
  const said = bedrockError(error, KEY) as Error
  expect(said.message).toBe('You may not do this (got Bearer [API key])')
  // Nor once it was masked.
  expect(refusesKey(said as never, KEY)).toBe(false)
})

test('the key is taken out of the name of an error too', () => {
  const said = bedrockError(denied('No.', `Echo${KEY}`), KEY) as Error

  expect([said.name, said.stack?.includes(KEY)]).toEqual(['Echo[API key]', false])
})

test('the key is taken from what caused an error too, and a cause that goes round ends', () => {
  const cause = new Error(`fetch ${KEY}`)
  const error = new Error('failed', { cause: new Error('second', { cause }) })
  cause.cause = error

  bedrockError(error, KEY)

  expect(cause.message).toBe('fetch [API key]')
  expect(cause.stack).not.toContain(KEY)
})

test('an error whose texts cannot be changed is given as it is', () => {
  const error = new Error('failed', { cause: new DOMException('timed out', 'TimeoutError') })

  expect(bedrockError(error, KEY)).toBe(error)
  expect(bedrockError(new DOMException('stopped', 'AbortError'), KEY)).toMatchObject({ name: 'AbortError', message: 'stopped' })
})
