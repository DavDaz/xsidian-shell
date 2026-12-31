import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'
import { JUDGE_PHASES, REVIEW_PHASES } from '../core/schemas.ts'
import type { SavedKey } from './credentials.ts'

export const CONFIG_FILE = 'xsidian-shell.config.json'
/** Its name before the project was renamed. */
export const OLD_CONFIG_FILE = 'xsidian.config.json'
export const DEFAULT_MODEL = 'global.amazon.ergo-1.0'

const text = z.string().min(1)
// Optional, so that what a project names can be told from what it leaves to the person.
const model = text.optional()
const turns = (fallback: number) => z.number().int().positive().default(fallback)

/** Under this a conversation would be summarized all the time. */
export const CompactAt = z.number().int().min(20_000)

/** The steps that have a model of their own. */
export const PHASES = ['triage', 'explore', 'plan', 'work', 'verify', 'chat', ...REVIEW_PHASES, ...JUDGE_PHASES] as const
export type Phase = (typeof PHASES)[number]

/** How much a model is asked to think. */
export const EFFORTS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

/** What a profile says of one agent. */
export interface Row {
  model?: string
  effort?: Effort
}

export type Profile = Partial<Record<Phase, Row>>

const FOLLOWS: Partial<Record<Phase, Phase>> = {
  ...Object.fromEntries(REVIEW_PHASES.map((phase) => [phase, 'verify'])),
  'judge-a': 'verify',
  'judge-b': 'verify',
  'judge-fix': 'work',
}

/** Whom an agent that says nothing takes it from, if from any. */
export const followed = (phase: Phase): Phase | undefined => FOLLOWS[phase]

/** What a profile says for an agent. */
function rowOf(rows: Profile | undefined, phase: Phase): Row | undefined {
  const own = rows?.[phase]
  const other = followed(phase)
  return other && !own?.model && !own?.effort ? rows?.[other] : own
}

/** A row with only an effort leaves the model to the followed one. */
function modelIn(rows: Profile | undefined, phase: Phase): string | undefined {
  const other = followed(phase)
  return rows?.[phase]?.model ?? (other && rows?.[other]?.model)
}

export const sameRows = (a: Profile, b: Profile) => PHASES.every((phase) => a[phase]?.model === b[phase]?.model && a[phase]?.effort === b[phase]?.effort)

export interface NamedProfile {
  name: string
  rows: Profile
}

// Strict objects: a typo or a pasted credential is reported instead of ignored.
const Config = z.strictObject({
  aws: z.strictObject({ region: text.optional(), profile: text.optional() }).prefault({}),
  models: z.strictObject(Object.fromEntries(PHASES.map((phase) => [phase, model])) as Record<Phase, typeof model>).prefault({}),
  verify: z.array(text).default([]),
  /** Run on the changed files before the checks. */
  format: text.optional(),
  // Folders of coding tools: not part of the application, and they may hold private notes.
  exclude: z.array(text).default(['.agents', '.claude', '.engram', '.codegraph']),
  /** A smaller window than the models have, in tokens. */
  contextWindow: z.number().int().positive().optional(),
  /** The tokens at which the conversation of the screen is summarized, when it is before the end of the window. */
  compactAt: CompactAt.optional(),
  limits: z
    .strictObject({
      triageTurns: turns(4),
      exploreTurns: turns(15),
      planTurns: turns(8),
      workTurns: turns(40),
      verifyTurns: turns(12),
      probeTurns: turns(20),
      /** For each message of the screen. */
      chatTurns: turns(100),
    })
    .prefault({}),
})

export type Config = z.infer<typeof Config>

/** What applies where no file says otherwise. */
export const defaultConfig = (): Config => Config.parse({})

export interface LoadedConfig {
  config: Config
  /** Undefined when the project has no config file and defaults apply. */
  path: string | undefined
}

/** A file with the old name would be left out in silence, and with it the checks and what is not read. */
async function noConfig(root: string): Promise<LoadedConfig> {
  const old = join(root, OLD_CONFIG_FILE)
  if (await Bun.file(old).exists()) throw new XsidianError(`${old} is no longer read: rename it to ${CONFIG_FILE}`)
  return { config: defaultConfig(), path: undefined }
}

export async function loadConfig(root: string): Promise<LoadedConfig> {
  const path = join(root, CONFIG_FILE)

  let source: string
  try {
    source = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return noConfig(root)
    throw new XsidianError(`Cannot read ${path}: ${(error as Error).message}`)
  }

  let json: unknown
  try {
    json = JSON.parse(source)
  } catch {
    throw new XsidianError(`${path} is not valid JSON`)
  }

  const result = Config.safeParse(json)
  if (!result.success) throw new XsidianError(`Invalid ${path}:\n${z.prettifyError(result.error)}`)

  return { config: result.data, path }
}

export interface ModelFlags {
  model?: string
  region?: string
  profile?: string
  /** Chosen with /model in this run of the screen, for the conversation. */
  picked?: string
  /** The profile used in this run of the screen, which replaces the default one. */
  used?: NamedProfile
  /** The default profile. */
  defaults?: NamedProfile
  /** Chosen with /autocompact in this run of the screen. */
  pickedCompactAt?: number | 'off'
  /** Chosen with /autocompact before, and saved. */
  savedCompactAt?: number
  /** The key of Bedrock saved with /login, and when. */
  login?: SavedKey
}

/** `provider/id`: a model of a package. A Bedrock id has no slash, unless it is an ARN. */
export const namesProvider = (model: string) => model.includes('/') && !model.startsWith('arn:')

/** What was written after `/autocompact`: a size such as 150k, or `off`. */
export function readCompactAt(text: string): number | 'off' {
  if (text.toLowerCase() === 'off') return 'off'
  const [, digits, unit = ''] = /^(\d+)([km]?)$/i.exec(text) ?? []
  const size = CompactAt.safeParse(Number(digits) * { '': 1, k: 1_000, m: 1_000_000 }[unit.toLowerCase() as '' | 'k' | 'm'])
  if (!size.success) throw new XsidianError('Nothing was changed. Write a number of tokens from 20k, such as /autocompact 150k, or /autocompact off.')
  return size.data
}

/** Where the conversation is summarized. Without `at`, near the end of the window. */
export interface CompactChoice {
  at?: number
  from: 'chosen' | 'project' | 'default'
}

/** In the same order as the model. */
export function compactAtOf(config: Config, { pickedCompactAt: picked, savedCompactAt: saved }: ModelFlags): CompactChoice {
  if (picked === 'off') return { from: 'default' }
  if (picked) return { at: picked, from: 'chosen' }
  if (config.compactAt) return { at: config.compactAt, from: 'project' }
  return saved ? { at: saved, from: 'chosen' } : { from: 'default' }
}

/**
 * What was just chosen wins over a terminal flag, which wins over the config file, then the default profile, then the
 * default. A profile used in the session takes the place of the default one, above the flag. The effort of a row counts
 * for the model it names, or for whichever is used when it names none.
 * At each of those an agent that says nothing takes what the one it follows has.
 * A saved key is used over the profile of the configuration, as it was given later and on purpose, and not over --profile.
 */
export function resolveModel(config: Config, flags: ModelFlags, phase: Phase = 'triage') {
  const compactAt = phase === 'chat' ? compactAtOf(config, flags).at : undefined
  const row = rowOf((flags.used ?? flags.defaults)?.rows, phase)
  const picked = phase === 'chat' ? flags.picked : undefined
  const other = followed(phase)
  const project = config.models[phase] ?? (other && config.models[other])
  const model = picked ?? modelIn(flags.used?.rows, phase) ?? flags.model ?? project ?? (flags.used ? undefined : modelIn(flags.defaults?.rows, phase)) ?? DEFAULT_MODEL
  const effort = row && (!row.model || row.model === model) ? row.effort : undefined
  return {
    model,
    ...(effort ? { effort } : {}),
    region: flags.region ?? config.aws.region,
    profile: flags.profile ?? config.aws.profile,
    ...(flags.login && !flags.profile ? { apiKey: flags.login.key } : {}),
    ...(config.contextWindow ? { contextWindow: config.contextWindow } : {}),
    ...(compactAt ? { compactAt } : {}),
  }
}
