import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defaultConfig, resolveModel, type Config, type ModelFlags } from '../src/adapters/config.ts'
import { loadKey } from '../src/adapters/credentials.ts'
import type { ProviderLogin } from '../src/adapters/extensions.ts'
import { credentialInUse, login, logout, tidyKey } from '../src/adapters/login.ts'
import type { KeyCheck } from '../src/adapters/models.ts'
import type { Front } from '../src/adapters/terminal.ts'
import { tempDirectory } from './temp-repo.ts'

const KEY = 'made-up-key-0123456789'
const CANCEL = Symbol('cancel')

test.each([
  [`  ${KEY}\n\n`, KEY],
  [`AWS_BEARER_TOKEN_BEDROCK=${KEY}`, KEY],
  [`export AWS_BEARER_TOKEN_BEDROCK=${KEY}`, KEY],
  [`export AWS_BEARER_TOKEN_BEDROCK="${KEY}" `, KEY],
  [`AWS_BEARER_TOKEN_BEDROCK='${KEY}'`, KEY],
  // Padding of base64 is part of a key.
  ['bWFkZS11cA==', 'bWFkZS11cA=='],
])('%p gives the key', (pasted, key) => {
  expect(tidyKey(pasted)).toBe(key)
})

interface Answers {
  select?: string | symbol
  password?: string | symbol
  confirm?: boolean | symbol
}

function front(answers: Answers) {
  const printed: string[] = []
  const asked: { kind: string; message: string; options?: unknown; initialValue?: unknown }[] = []
  const ask = (kind: keyof Answers) => async (question: { message: string; options?: unknown; initialValue?: unknown }) => {
    asked.push({ kind, ...question })
    return answers[kind]
  }
  const prompts = {
    select: ask('select'),
    password: ask('password'),
    confirm: ask('confirm'),
    isCancel: (value: unknown) => value === CANCEL,
  } as unknown as Front['prompts']
  return { front: { print: (text: string) => void printed.push(text), prompts }, asked, said: () => printed.join('\n') }
}

function dependencies(result: KeyCheck = { kind: 'accepted' }, flags: ModelFlags = {}, config = defaultConfig()) {
  const checked: object[] = []
  const home = tempDirectory()
  return {
    home,
    flags,
    config,
    env: {},
    today: '2026-12-30',
    checked,
    check: async (options: object) => {
      checked.push(options)
      return result
    },
  }
}

test('/login lists what can be logged in to with its state, and what is used now', async () => {
  const { front: screen, asked, said } = front({ select: CANCEL })

  expect(await login(undefined, screen, dependencies())).toBe(false)

  expect(said()).toContain('In use: your AWS credentials (environment, profile or role)')
  expect(asked).toHaveLength(1)
  expect(asked[0]?.options).toEqual([{ value: 'bedrock', label: 'Amazon Bedrock (API key)', hint: 'not saved' }])
  expect(said()).toContain('Nothing was saved.')
})

test('an accepted key is tidied, checked in the region in use, saved and used from then on', async () => {
  const { front: screen, said } = front({ select: 'bedrock', password: ` export AWS_BEARER_TOKEN_BEDROCK=${KEY}\n` })
  const deps = dependencies({ kind: 'accepted' }, { region: 'eu-west-1' })

  expect(await login(undefined, screen, deps)).toBe(true)

  expect(deps.checked).toEqual([expect.objectContaining({ apiKey: KEY, region: 'eu-west-1' })])
  expect(await loadKey(deps.home)).toEqual({ key: KEY, saved: '2026-12-30' })
  expect(resolveModel(deps.config, deps.flags, 'work').apiKey).toBe(KEY)
  expect(said()).toContain('Amazon Bedrock accepted the key')
  expect(said()).toContain('In use: the Amazon Bedrock API key saved with /login on 2026-12-30')
  expect(said()).not.toContain(KEY)
})

test('/login bedrock asks for the key at once, saying where keys are made', async () => {
  const { front: screen, asked, said } = front({ password: CANCEL })
  const deps = dependencies()

  expect(await login('bedrock', screen, deps)).toBe(false)

  expect(asked.map((one) => one.kind)).toEqual(['password'])
  expect(said()).toContain('Amazon Bedrock console, under API keys')
  expect(said()).toContain('short-term key expires')
  expect(said()).toContain('Nothing was saved.')
  expect(deps.checked).toEqual([])
  expect(existsSync(join(deps.home, '.xsidian-shell'))).toBe(false)
})

test.each([
  ['nothing', '   ', 'No key was given.'],
  ['a text with spaces', 'two words', 'That is not an API key'],
])('%s is not checked nor saved', async (_, typed, told) => {
  const { front: screen, said } = front({ password: typed })
  const deps = dependencies()

  expect(await login('bedrock', screen, deps)).toBe(false)

  expect(said()).toContain(told)
  expect(deps.checked).toEqual([])
  expect(await loadKey(deps.home)).toBeUndefined()
})

test('a refused key is not saved, and the reason of AWS is said', async () => {
  const { front: screen, asked, said } = front({ password: KEY })
  const deps = dependencies({ kind: 'refused', reason: 'AccessDeniedException: Authentication failed' })

  expect(await login('bedrock', screen, deps)).toBe(false)

  expect(said()).toContain('Amazon Bedrock refused the key: AccessDeniedException: Authentication failed\nNothing was saved.')
  expect(asked.map((one) => one.kind)).toEqual(['password'])
  expect(await loadKey(deps.home)).toBeUndefined()
  expect(deps.flags.login).toBeUndefined()
})

test.each([
  ['no', false, false],
  ['cancel', CANCEL, false],
  ['yes', true, true],
])('a key that could not be checked is saved only on yes: %s', async (_, confirm, saved) => {
  const { front: screen, asked, said } = front({ password: KEY, confirm })
  const deps = dependencies({ kind: 'unchecked', reason: 'Error: connect ECONNREFUSED' })

  expect(await login('bedrock', screen, deps)).toBe(saved)

  // It may take a while.
  expect(said()).toContain('Checking it with Amazon Bedrock…')
  expect(said()).toContain('The key could not be checked: Error: connect ECONNREFUSED')
  expect(asked[1]).toMatchObject({ kind: 'confirm', message: 'Save it anyway?', initialValue: false })
  expect((await loadKey(deps.home)) !== undefined).toBe(saved)
  expect(said()).not.toContain('accepted the key')
})

test('logging in changes nothing in the environment', async () => {
  const { front: screen } = front({ password: KEY })
  const before = JSON.stringify(process.env)

  await login('bedrock', screen, dependencies())

  expect(JSON.stringify(process.env)).toBe(before)
})

test('/logout removes the key, and says what is used and what is not touched', async () => {
  const { front: screen, said } = front({ password: KEY })
  const deps = dependencies({ kind: 'accepted' }, {}, { ...defaultConfig(), aws: { profile: 'dev' } })
  await login('bedrock', screen, deps)

  expect(await logout(screen, deps)).toBe(true)

  expect(await loadKey(deps.home)).toBeUndefined()
  expect(resolveModel(deps.config, deps.flags).apiKey).toBeUndefined()
  expect(said()).toContain('Removed the saved Amazon Bedrock API key.')
  expect(said()).toContain('In use: the AWS profile dev of the configuration')
  expect(said()).toContain('Environment variables and AWS profiles were not touched.')
})

test('/logout with nothing saved says so', async () => {
  const { front: screen, said } = front({})

  expect(await logout(screen, dependencies())).toBe(false)

  expect(said()).toContain('There is no saved key, so nothing was removed.')
})

const SAVED = { key: KEY, saved: '2026-12-30' }
const withProfile: Config = { ...defaultConfig(), aws: { profile: 'dev' } }
const ENV = { AWS_BEARER_TOKEN_BEDROCK: 'made-up-of-the-environment' }

test.each<[string, ModelFlags, Config, Record<string, string>, string]>([
  ['nothing said', {}, defaultConfig(), {}, 'your AWS credentials (environment, profile or role)'],
  ['a profile of the configuration', {}, withProfile, {}, 'the AWS profile dev of the configuration'],
  ['--profile', { profile: 'ci' }, withProfile, {}, 'the AWS profile ci, from --profile'],
  ['a key in the environment', {}, withProfile, ENV, 'AWS_BEARER_TOKEN_BEDROCK of the environment, which the AWS SDK takes before a profile'],
  ['a saved key', { login: SAVED }, defaultConfig(), {}, 'the Amazon Bedrock API key saved with /login on 2026-12-30'],
  [
    'a saved key, a profile of the configuration and a key in the environment',
    { login: SAVED },
    withProfile,
    ENV,
    'the Amazon Bedrock API key saved with /login on 2026-12-30, which wins over the profile dev of the configuration and AWS_BEARER_TOKEN_BEDROCK of the environment',
  ],
  ['--profile over a saved key', { login: SAVED, profile: 'ci' }, withProfile, {}, 'the AWS profile ci, from --profile, which wins over the key saved with /login'],
  [
    '--profile with a key in the environment',
    { login: SAVED, profile: 'ci' },
    withProfile,
    ENV,
    'AWS_BEARER_TOKEN_BEDROCK of the environment, which the AWS SDK takes before a profile (--profile leaves out the key saved with /login)',
  ],
])('says which credential is used with %s', (_, flags, config, env, said) => {
  expect(credentialInUse(flags, config, env)).toBe(said)
  expect(credentialInUse(flags, config, env)).not.toContain(KEY)
})

test.each<[string, ModelFlags, Config, string | undefined, string | undefined]>([
  ['a saved key', { login: SAVED }, defaultConfig(), KEY, undefined],
  ['a saved key over the profile of the configuration', { login: SAVED }, withProfile, KEY, 'dev'],
  ['--profile over a saved key', { login: SAVED, profile: 'ci' }, withProfile, undefined, 'ci'],
  ['no saved key', {}, withProfile, undefined, 'dev'],
])('every phase follows %s', (_, flags, config, apiKey, profile) => {
  for (const phase of ['triage', 'explore', 'plan', 'work', 'verify', 'chat'] as const) {
    const resolved = resolveModel(config, flags, phase)
    expect([resolved.apiKey, resolved.profile]).toEqual([apiKey, profile])
  }
})

/** A package whose login answers each time with the next of `answers`. */
const packaged = (...answers: (Awaited<ReturnType<ProviderLogin['status']>> | Error)[]) => ({
  id: 'claude',
  login: {
    name: 'Anthropic (Claude Code)',
    how: 'Run `claude auth login` in another terminal.',
    status: async () => {
      const next = answers.length > 1 ? answers.shift()! : answers[0]!
      if (next instanceof Error) throw next
      return next
    },
  },
})

test('/login lists the login of an installed package, by its name', async () => {
  const { front: screen, asked } = front({ select: CANCEL })

  await login(undefined, screen, { ...dependencies(), packages: [packaged({ loggedIn: true, detail: '' })] })

  expect(asked[0]?.options).toContainEqual({ value: 'package/claude', label: 'Anthropic (Claude Code)', hint: 'from a package' })
})

test('one that is logged in says so and where its models are, and asks for no key', async () => {
  const { front: screen, asked, said } = front({ select: 'package/claude' })

  expect(await login(undefined, screen, { ...dependencies(), packages: [packaged({ loggedIn: true, detail: 'a Max subscription\u001b[2J' })] })).toBe(false)

  expect(said()).toContain('Anthropic (Claude Code): logged in, a Max subscription[2J.\nIts models are in /model claude.')
  expect(asked.map((one) => one.kind)).toEqual(['select'])
})

test('one that is not says how, and is looked at again when the person asks', async () => {
  const { front: screen, asked, said } = front({ select: 'package/claude', confirm: true })

  await login(undefined, screen, { ...dependencies(), packages: [packaged({ loggedIn: false, detail: '' }, { loggedIn: true, detail: '' })] })

  expect(said()).toContain('Anthropic (Claude Code): not logged in.\nRun `claude auth login` in another terminal.')
  expect(asked.at(-1)).toMatchObject({ kind: 'confirm', message: 'Done? Look again?' })
  expect(said()).toContain('Anthropic (Claude Code): logged in.')
})

test('a package that cannot say it is told with its reason, and ends there', async () => {
  const { front: screen, asked, said } = front({ select: 'package/claude', confirm: false })

  await login(undefined, screen, { ...dependencies(), packages: [packaged(new Error('Claude Code was not found'))] })

  expect(said()).toContain('Anthropic (Claude Code): its state could not be read: Claude Code was not found')
  expect(asked.at(-1)?.kind).toBe('confirm')
})
