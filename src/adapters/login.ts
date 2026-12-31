// /login and /logout, on the screen and on the command line: what can be logged in to, the key it takes, and which
// credential is used.
import type { AwsLogin } from './aws-login.ts'
import { resolveModel, type Config, type ModelFlags } from './config.ts'
import { KEY_TEXT, removeKey, saveKey } from './credentials.ts'
import type { Provider, ProviderLogin } from './extensions.ts'
import type { KeyCheck } from './models.ts'
import { clean } from './report.ts'
import type { ModelOptions } from './strands/agent.ts'
import type { Front } from './terminal.ts'

/** Listed also without its package, as who looks for it here has to learn what it needs. */
const CLAUDE = { id: 'claude', name: 'Anthropic (Claude Code)', package: 'xsidian-claude-bridge' }

const NO_AWS_CLI = `The AWS CLI was not found, and it is what signs in with the browser. Install it, version 2.32 or later, and write /login again:
https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html
Or choose the API key, which needs nothing installed.`

const WHERE = 'Keys are made in the Amazon Bedrock console, under API keys. A short-term key expires: after that, log in again.'

const ENV_KEY = 'AWS_BEARER_TOKEN_BEDROCK of the environment'

/** What Bedrock is called with, and why that one. The key itself is no part of it. */
export function credentialInUse({ login, profile }: ModelFlags, { aws }: Config, env: NodeJS.ProcessEnv = process.env): string {
  const environment = env.AWS_BEARER_TOKEN_BEDROCK !== undefined
  if (login && !profile) {
    const over = [...(aws.profile ? [`the profile ${clean(aws.profile)} of the configuration`] : []), ...(environment ? [ENV_KEY] : [])]
    return `the Amazon Bedrock API key saved with /login on ${login.saved}${over.length > 0 ? `, which wins over ${over.join(' and ')}` : ''}`
  }
  const left = login ? ' (--profile leaves out the key saved with /login)' : ''
  if (environment) return `${ENV_KEY}, which the AWS SDK takes before a profile${left}`
  if (profile) return `the AWS profile ${clean(profile)}, from --profile${login ? ', which wins over the key saved with /login' : ''}`
  if (aws.profile) return `the AWS profile ${clean(aws.profile)} of the configuration`
  return 'your AWS credentials (environment, profile or role)'
}

/** A key as it is pasted: alone, or as the line of a shell that sets it. */
export function tidyKey(typed: string): string {
  const value = typed.trim().replace(/^(export\s+)?AWS_BEARER_TOKEN_BEDROCK\s*=\s*/, '')
  return value.replace(/^(["'])(.*)\1$/, '$2').trim()
}

export interface LoginDependencies {
  home: string
  /** Changed by what is done, so every agent made from then on follows it. */
  flags: ModelFlags
  config: Config
  /** The day, as year-month-day. */
  today: string
  env?: NodeJS.ProcessEnv
  /** Asks AWS about a key, spending no tokens. */
  check(options: ModelOptions & { apiKey: string }): Promise<KeyCheck>
  /** Whether the model can be used, or what is missing. It spends no tokens either. */
  ready(options: ModelOptions): Promise<string>
  aws: AwsLogin
  /** Those of the installed packages, whose models may have a login of their own. Without it, none was loaded. */
  packages?: Pick<Provider, 'id' | 'login'>[]
  /** The packages that did not load, each with its reason. */
  problems?: string[]
}

type Asked = Pick<Front, 'print' | 'prompts'>

const STATUS_MS = 15_000
/** Before the name of a provider, which may be called as one of ours. */
const PACKAGE = 'package/'

async function statusOf(login: ProviderLogin): Promise<{ loggedIn: boolean; said: string }> {
  let timer: Timer | undefined
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('it took too long to answer')), STATUS_MS)))
  try {
    const { loggedIn, detail } = await Promise.race([login.status(), late])
    const more = clean(String(detail ?? ''))
    return { loggedIn: loggedIn === true, said: `${loggedIn === true ? 'logged in' : 'not logged in'}${more ? `, ${more}` : ''}.` }
  } catch (error) {
    return { loggedIn: false, said: `its state could not be read: ${clean(error instanceof Error ? error.message : String(error))}` }
  } finally {
    clearTimeout(timer)
  }
}

/** The login of a package is its own: what it says is shown, and nothing is asked for nor saved. */
async function packageLogin(id: string, login: ProviderLogin, { print, prompts }: Asked): Promise<void> {
  for (;;) {
    const { loggedIn, said } = await statusOf(login)
    print(`\n${login.name}: ${said}\n${loggedIn ? `Its models are in /model ${id}.` : login.how}`)
    if (loggedIn) return
    const again = await prompts.confirm({ message: 'Done? Look again?' })
    if (prompts.isCancel(again) || again !== true) return
  }
}

/** What Claude needs, when its package gives no login. */
function claudeHelp({ packages, problems = [] }: LoginDependencies): string {
  const add = `xsidian-shell add npm:${CLAUDE.package}`
  const steps = `Run this outside the screen, accept its code, and open the screen again:\n${add}`
  if (!packages) return `Claude is used through the package ${CLAUDE.package}, which only the screen loads. Install it, then write /login on the screen:\n${add}`
  const failed = problems.find((one) => one.startsWith(`${CLAUDE.package}: `))
  if (failed) return `The package ${CLAUDE.package} did not load: ${failed.slice(CLAUDE.package.length + 2)}\nTo install it again: ${steps}`
  if (packages.some(({ id }) => id === CLAUDE.id)) {
    return `The installed ${CLAUDE.package} is an older version, which cannot say whether you are logged in. Its models are in /model ${CLAUDE.id}.\nTo update it: ${steps}`
  }
  return `The package ${CLAUDE.package} is not installed, or its code was not accepted. ${steps}`
}

/** What of the environment the SDK takes before the session of `aws login`. */
function beforeSession(profile: string | undefined, env: NodeJS.ProcessEnv): string[] {
  return [
    ...(env.AWS_BEARER_TOKEN_BEDROCK !== undefined ? ['AWS_BEARER_TOKEN_BEDROCK'] : []),
    ...(env.AWS_ACCESS_KEY_ID && !profile && !env.AWS_PROFILE ? ['AWS_ACCESS_KEY_ID'] : []),
  ]
}

/** Signs in with `aws login`, which keeps the session. Whether it did. */
async function awsLogin({ print, prompts }: Asked, { home, flags, config, env = process.env, aws, ready }: LoginDependencies): Promise<boolean> {
  if (!aws.installed()) {
    print(`\n${NO_AWS_CLI}`)
    return false
  }
  const where = await prompts.select<string>({
    message: 'Where is your browser?',
    options: [
      { value: 'here', label: 'On this computer' },
      { value: 'remote', label: 'On another one', hint: 'as over SSH: you open a link there, and paste here the code it gives' },
    ],
    initialValue: env.SSH_CONNECTION || env.SSH_TTY ? 'remote' : 'here',
  })
  if (prompts.isCancel(where)) {
    print('\nNothing was changed.')
    return false
  }

  const profile = flags.profile ?? config.aws.profile
  const { done, said } = await aws.login([...(where === 'remote' ? ['--remote'] : []), ...(profile ? ['--profile', profile] : [])])
  if (!done) {
    print(`\n\`aws login\` did not finish, so nothing changed${said ? `: ${said}` : '.'}\nIf yours does not know \`login\`, update the AWS CLI to 2.32 or later.`)
    return false
  }
  print('\nSigned in to AWS.')

  if (flags.login && !flags.profile) {
    const remove = await prompts.confirm({ message: 'The saved API key is used before your AWS account. Remove it?', initialValue: false })
    if (remove === true) {
      await removeKey(home)
      flags.login = undefined
    }
  }
  if (!flags.login || flags.profile) {
    for (const name of beforeSession(profile, env)) print(`\n${name} of the environment is used before your AWS account: unset it and open xsidian-shell again to use the account.`)
  }
  print(`\nIn use: ${credentialInUse(flags, config, env)}.\n${await ready(resolveModel(config, flags, 'chat'))}`)
  return true
}

/** Whether what is used changed. `to`: what to log in to, when it was said. */
export async function login(to: string | undefined, { print, prompts }: Asked, deps: LoginDependencies): Promise<boolean> {
  const { home, flags, config, today } = deps
  const packages = (deps.packages ?? []).filter(({ login }) => login)
  const inUse = () => `In use: ${credentialInUse(flags, config, deps.env)}.`
  const nothing = (why = '') => {
    print(`\n${why}Nothing was saved.`)
    return false
  }

  print(`\n${inUse()}`)
  if (to === undefined) {
    const picked = await prompts.select<string>({
      message: 'Log in to what?',
      options: [
        { value: 'aws', label: 'Amazon Bedrock with your AWS account', hint: 'recommended: opens the browser, with no key to copy' },
        { value: 'bedrock', label: 'Amazon Bedrock (API key)', hint: flags.login ? `saved on ${flags.login.saved}` : 'not saved' },
        ...packages.map(({ id, login }) => ({ value: `${PACKAGE}${id}`, label: login!.name, hint: 'from a package' })),
        ...(packages.some(({ id }) => id === CLAUDE.id) ? [] : [{ value: `${PACKAGE}${CLAUDE.id}`, label: CLAUDE.name, hint: 'from a package' }]),
      ],
    })
    if (prompts.isCancel(picked)) return nothing()
    if (picked === 'aws') return awsLogin({ print, prompts }, deps)
    const own = packages.find(({ id }) => picked === `${PACKAGE}${id}`)
    if (own) {
      await packageLogin(own.id, own.login!, { print, prompts })
      return false
    }
    if (picked === `${PACKAGE}${CLAUDE.id}`) {
      print(`\n${claudeHelp(deps)}`)
      return false
    }
  }

  print(`\n${WHERE}`)
  const typed = await prompts.password({ message: 'Amazon Bedrock API key (not shown)', mask: '•' })
  if (prompts.isCancel(typed)) return nothing()
  const key = tidyKey(String(typed ?? ''))
  if (!key) return nothing('No key was given. ')
  if (!KEY_TEXT.test(key)) return nothing('That is not an API key: it has spaces or characters a key cannot have. ')

  print('\nChecking it with Amazon Bedrock…')
  const result = await deps.check({ ...resolveModel(config, flags, 'chat'), apiKey: key })
  if (result.kind === 'refused') return nothing(`Amazon Bedrock refused the key: ${result.reason}\n`)
  if (result.kind === 'unchecked') {
    print(`\nThe key could not be checked: ${result.reason}`)
    const anyway = await prompts.confirm({ message: 'Save it anyway?', initialValue: false })
    if (prompts.isCancel(anyway) || anyway !== true) return nothing()
  }

  await saveKey(home, key, today)
  flags.login = { key, saved: today }
  const accepted = result.kind === 'accepted' ? 'Amazon Bedrock accepted the key. ' : ''
  print(`\n${accepted}Saved in ~/.xsidian-shell, in a file only your user can read.\n${inUse()}`)
  print(`\n${result.kind === 'accepted' ? await deps.ready(resolveModel(config, flags, 'chat')) : 'Whether the model can be used was not checked either.'}`)
  return true
}

/** Whether what is used changed. */
export async function logout({ print }: Pick<Front, 'print'>, { home, flags, config, env }: LoginDependencies): Promise<boolean> {
  const removed = await removeKey(home)
  const used = flags.login !== undefined
  flags.login = undefined
  const inUse = `In use: ${credentialInUse(flags, config, env)}.`
  if (!removed) print(`\nThere is no saved key, so nothing was removed.\n${inUse}`)
  else {
    print(`\nRemoved the saved Amazon Bedrock API key. It is not revoked: that is done in the Amazon Bedrock console.\n${inUse}\nEnvironment variables and AWS profiles were not touched.`)
  }
  return removed || used
}
