import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'

export const CONFIG_FILE = 'xsidian-shell.config.json'
/** Its name before the project was renamed. */
export const OLD_CONFIG_FILE = 'xsidian.config.json'
export const DEFAULT_MODEL = 'global.amazon.ergo-1.0'

const text = z.string().min(1)
const model = text.default(DEFAULT_MODEL)
const turns = (fallback: number) => z.number().int().positive().default(fallback)

// Strict objects: a typo or a pasted credential is reported instead of ignored.
const Config = z.strictObject({
  aws: z.strictObject({ region: text.optional(), profile: text.optional() }).prefault({}),
  models: z.strictObject({ triage: model, explore: model, plan: model, work: model, verify: model, chat: model }).prefault({}),
  verify: z.array(text).default([]),
  /** Run on the changed files before the checks. */
  format: text.optional(),
  // Folders of coding tools: not part of the application, and they may hold private notes.
  exclude: z.array(text).default(['.agents', '.claude', '.engram', '.codegraph']),
  /** A smaller window than the models have, in tokens. */
  contextWindow: z.number().int().positive().optional(),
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

export interface LoadedConfig {
  config: Config
  /** Undefined when the project has no config file and defaults apply. */
  path: string | undefined
}

/** A file with the old name would be left out in silence, and with it the checks and what is not read. */
async function noConfig(root: string): Promise<LoadedConfig> {
  const old = join(root, OLD_CONFIG_FILE)
  if (await Bun.file(old).exists()) throw new XsidianError(`${old} is no longer read: rename it to ${CONFIG_FILE}`)
  return { config: Config.parse({}), path: undefined }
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
}

/** A terminal flag wins over the config file, which wins over the default. */
export function resolveModel(config: Config, flags: ModelFlags, phase: keyof Config['models'] = 'triage') {
  return {
    model: flags.model ?? config.models[phase],
    region: flags.region ?? config.aws.region,
    profile: flags.profile ?? config.aws.profile,
    ...(config.contextWindow ? { contextWindow: config.contextWindow } : {}),
  }
}
