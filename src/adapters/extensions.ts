// The only module that runs the code of packages. A package declares it in `xsidian.extensions`, the person accepts it
// in `add`, and it runs with all their permissions. What it can add is in `Api`.
import { join } from 'node:path'
import { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import { XsidianError } from '../core/errors.ts'
import { catalogModel, type ModelEntry } from './catalog.ts'
import { EFFORTS, namesProvider, type Effort } from './config.ts'
import { packagesFolder, resolveWithin, type InstalledPackage } from './packages.ts'
import { clean, visible } from './report.ts'
import type { ModelOptions } from './strands/agent.ts'

export interface ProviderModel {
  /** Without spaces. */
  id: string
  name: string
  contextWindow: number
  /** The longest answer it gives. */
  maxTokens: number
  /** Optional. The levels of effort it takes. */
  efforts?: Effort[]
}

/** How the person logs in to what the models of a package use. The host only shows it: it takes and keeps no secret. */
export interface ProviderLogin {
  /** As it is listed in /login, such as `Anthropic (Claude Code)`. */
  name: string
  /** What to do to log in, in a sentence. */
  how: string
  /** `detail`: with what, such as the kind of account, in a few words. It may be empty. */
  status(): Promise<{ loggedIn: boolean; detail: string }>
}

export interface Provider {
  /** Lowercase letters, digits and dashes. Its models are named `<id>/<model id>`. */
  id: string
  models: ProviderModel[]
  /**
   * A new model for one run of a step. If it has a `close()`, sync or async, it is called when it is done with.
   * `options` are given only when there is an effort, one of those of the model.
   */
  create(modelId: string, options?: { effort: Effort }): Model
  /** Optional. With it, /login lists it. */
  login?: ProviderLogin
}

export interface Api {
  /** The class of Strands of the host, which the models of a package extend. */
  Model: typeof Model
  provider(provider: Provider): void
}

/** What an entry of a package exports by default. */
export type Extension = (xsidian: Api) => void | Promise<void>

export interface Loaded {
  providers: Provider[]
  /** The packages whose code is running. */
  names: string[]
  /** Those that did not load, each with its reason. */
  problems: string[]
}

/** For all the entries of one package. */
const TIMEOUT_MS = 10_000
const MAX_REASON = 300

const size = z.number().int().positive()

const line = z.string().transform(clean).pipe(z.string().min(1))

const Registration = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, 'only lowercase letters, digits and dashes'),
  models: z
    .array(
      z.object({
        id: z.string().regex(/^[^\s\p{C}]+$/u, 'empty, or with spaces or hidden characters'),
        name: line,
        contextWindow: size,
        maxTokens: size,
        efforts: z.array(z.enum(EFFORTS)).optional(),
      }),
    )
    .min(1)
    .refine((models) => new Set(models.map((model) => model.id)).size === models.length, 'a model is there twice'),
  create: z.custom<Provider['create']>((value) => typeof value === 'function', 'not a function'),
  login: z.object({ name: line, how: line, status: z.custom<ProviderLogin['status']>((value) => typeof value === 'function', 'not a function') }).optional(),
})

function checked(given: Provider, registered: Set<string>): Provider {
  const result = Registration.safeParse(given)
  if (!result.success) throw new XsidianError(`Invalid provider: ${z.prettifyError(result.error)}`)
  const { id, models, login } = result.data
  if (registered.has(id)) throw new XsidianError(`the provider ${id} is already registered`)
  // Called on what was given, which may be an object that needs `this`.
  return {
    id,
    models,
    create: (modelId, options) => (options ? given.create(modelId, options) : given.create(modelId)),
    ...(login ? { login: { name: login.name, how: login.how, status: () => given.login!.status() } } : {}),
  }
}

async function limited<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: Timer | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new XsidianError(`took more than ${ms / 1000} s to load`)), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Runs the entries of one package. What it registers counts only if all of it works. */
async function loadPackage(folder: string, entries: string[], taken: Provider[], timeout: number): Promise<Provider[]> {
  const registered: Provider[] = []
  let failure: unknown
  let open = true
  const api: Api = {
    Model,
    provider: (given) => {
      // Too late to count, and an error thrown from a callback would end the program.
      if (!open) return
      try {
        registered.push(checked(given, new Set([...taken, ...registered].map((one) => one.id))))
      } catch (error) {
        // The package may catch it, and it still has registered something that is not valid.
        failure ??= error
        throw error
      }
    },
  }

  const run = async () => {
    for (const entry of entries) {
      const module = await import(await resolveWithin(folder, entry))
      if (!open) return
      if (typeof module.default !== 'function') throw new XsidianError(`${entry} does not export a function as its default`)
      await module.default(api)
    }
  }

  try {
    await limited(run(), timeout)
  } finally {
    open = false
  }
  if (failure) throw failure
  return registered
}

/** Loads the code of the packages that have some. One that fails adds nothing, and the rest go on. */
export async function loadExtensions(home: string, packages: InstalledPackage[], timeout = TIMEOUT_MS): Promise<Loaded> {
  const loaded: Loaded = { providers: [], names: [], problems: [] }

  for (const { name, extensions } of packages) {
    if (!extensions) continue
    try {
      loaded.providers.push(...(await loadPackage(join(packagesFolder(home), name), extensions, loaded.providers, timeout)))
      loaded.names.push(name)
    } catch (error) {
      const message = (error as { message?: unknown } | null | undefined)?.message
      loaded.problems.push(`${name}: ${clean(typeof message === 'string' ? message : String(error)).slice(0, MAX_REASON)}`)
    }
  }

  return loaded
}

export const modelsOf = ({ providers }: Loaded): ModelEntry[] =>
  providers.flatMap((provider) => provider.models.map((model) => ({ ...model, id: `${provider.id}/${model.id}` })))

/** The effort of `options` when its model takes it, which is when it is sent. */
export function sentEffort(loaded: Loaded, { model, effort }: Pick<ModelOptions, 'model' | 'effort'>): Effort | undefined {
  const known = namesProvider(model) ? modelsOf(loaded).find((one) => one.id === model) : catalogModel(model)
  return effort && known?.efforts?.includes(effort) ? effort : undefined
}

/**
 * `options` with the effort only if their model takes it. For a model of a package, also with what opens it and its
 * window.
 */
export function modelOptions(loaded: Loaded, { effort: asked, ...options }: ModelOptions): ModelOptions {
  const effort = sentEffort(loaded, { model: options.model, effort: asked })
  const sent = effort ? { ...options, effort } : options
  if (!namesProvider(options.model)) return sent

  const slash = options.model.indexOf('/')
  const provider = loaded.providers.find((one) => one.id === options.model.slice(0, slash))
  const model = provider?.models.find((one) => one.id === options.model.slice(slash + 1))
  if (!provider || !model) {
    throw new XsidianError(`No installed package gives the model ${visible(options.model)}: choose another in --model or the configuration`)
  }
  return {
    ...sent,
    create: () => (effort ? provider.create(model.id, { effort }) : provider.create(model.id)),
    contextWindow: Math.min(options.contextWindow ?? model.contextWindow, model.contextWindow),
  }
}
