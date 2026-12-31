// The models there are to choose from on the screen, and the choosing.
import { BedrockClient, GetFoundationModelAvailabilityCommand, ListFoundationModelsCommand, paginateListInferenceProfiles } from '@aws-sdk/client-bedrock'
import { XsidianError } from '../core/errors.ts'
import { bedrockError, keyAuth, refusesKey, withoutKey } from './bedrock-auth.ts'
import { namesProvider } from './config.ts'
import { catalogModel, type ModelEntry } from './catalog.ts'
import { clean } from './report.ts'
import { bedrockRegion, type ModelOptions } from './strands/agent.ts'

/** A model that can be called from where `options` point, and whether the account has it enabled. */
export interface Offer {
  id: string
  enabled: boolean
}

export type Offered = (options: ModelOptions, signal?: AbortSignal) => Promise<Offer[]>

/** How many models are asked about at once. */
const AT_ONCE = 10

async function controlPlane(options: ModelOptions): Promise<BedrockClient> {
  return new BedrockClient({ region: await bedrockRegion(options), ...(options.profile ? { profile: options.profile } : {}), ...keyAuth(options.apiKey) })
}

/** What AWS said of a key: refused, or nothing that tells whether it is good. */
export type KeyCheck = { kind: 'accepted' } | { kind: 'refused' | 'unchecked'; reason: string }

const CHECK_MS = 15_000

/** By listing the models, which spends no tokens. */
export async function checkKey(options: ModelOptions & { apiKey: string }): Promise<KeyCheck> {
  const client = await controlPlane(options)
  try {
    await client.send(new ListFoundationModelsCommand({}), { abortSignal: AbortSignal.timeout(CHECK_MS) })
    return { kind: 'accepted' }
  } catch (thrown) {
    const error = thrown as Error
    const reason = clean(withoutKey(`${error.name}: ${error.message}`, options.apiKey))
    return { kind: refusesKey(error, options.apiKey) ? 'refused' : 'unchecked', reason }
  } finally {
    client.destroy()
  }
}

/** The inference profiles of the region, and the models that are called without one. */
export const offeredByAws: Offered = async (options, abortSignal) => {
  const client = await controlPlane(options)
  /** The id to call, and the model behind it: several profiles share one. */
  const found: { id: string; model: string }[] = []
  for await (const page of paginateListInferenceProfiles({ client }, {}, { abortSignal })) {
    for (const { inferenceProfileId: id, models } of page.inferenceProfileSummaries ?? []) {
      found.push({ id: id!, model: models?.[0]?.modelArn?.split('/').at(-1) ?? id! })
    }
  }
  const { modelSummaries = [] } = await client.send(new ListFoundationModelsCommand({ byOutputModality: 'TEXT' }), { abortSignal })
  for (const { modelId, inferenceTypesSupported } of modelSummaries) {
    if (inferenceTypesSupported?.includes('ON_DEMAND')) found.push({ id: modelId!, model: modelId! })
  }

  // Only of those that can be chosen. What cannot be asked about is not taken as refused.
  const models = [...new Set(found.filter(({ id }) => catalogModel(id)).map(({ model }) => model))]
  const refused = new Set<string>()
  for (let from = 0; from < models.length; from += AT_ONCE) {
    await Promise.all(
      models.slice(from, from + AT_ONCE).map(async (modelId) => {
        const answer = await client.send(new GetFoundationModelAvailabilityCommand({ modelId }), { abortSignal }).catch(() => undefined)
        if (answer?.agreementAvailability?.status === 'NOT_AVAILABLE') refused.add(modelId)
      }),
    )
  }
  return found.map(({ id, model }) => ({ id, enabled: !refused.has(model) }))
}

/** Whether the model of `options` can be used from where they point, or what is missing. Spends no tokens. */
export async function readiness(options: ModelOptions, offered: Offered = offeredByAws, ms = CHECK_MS): Promise<string> {
  const model = clean(options.model)
  if (namesProvider(options.model)) return `The conversation uses ${model}, of a package: /model on the screen chooses one of Amazon Bedrock.`
  const region = await bedrockRegion(options)
  // What is asked is stopped too: left open, it would keep the program from ending.
  const asking = new AbortController()
  let timer: Timer | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('AWS took too long to answer.'))
      asking.abort()
    }, ms)
  })
  try {
    // Not by the catalog, as one it does not know can be used too.
    const found = (await Promise.race([offersFrom(options, offered, asking.signal), late])).find(({ id }) => id === options.model)
    const name = catalogModel(options.model)?.name ?? model
    if (found?.enabled) return `Ready: ${name} can be used in ${region}.`
    const missing = found
      ? `${name} is not enabled in your account, in ${region}. AWS enables some at their first use; if it is refused, /model on the screen lists those that are enabled.`
      : `${model} is not among the models of ${region}. Choose another with /model on the screen, or another region with --region or aws.region in the configuration.`
    return `One thing is missing: ${missing}`
  } catch (error) {
    return `It could not be seen whether ${model} can be used in ${region}. ${(error as Error).message}`
  } finally {
    clearTimeout(timer)
  }
}

const offersFrom = (options: ModelOptions, offered: Offered, signal?: AbortSignal): Promise<Offer[]> =>
  offered(options, signal).catch((thrown: unknown) => {
    const error = bedrockError(thrown, options.apiKey) as Error
    throw new XsidianError(`AWS did not list the models: ${clean(`${error.name}: ${error.message}`)}`)
  })

/** What the account offers and the catalog knows, which is what can use tools, by name. */
export async function listBedrockModels(options: ModelOptions, offered: Offered = offeredByAws): Promise<ModelEntry[]> {
  const offers = await offersFrom(options, offered)
  const enabled = new Map(offers.map((offer) => [offer.id, offer.enabled]))
  return [...enabled]
    .flatMap(([id, on]) => {
      const known = catalogModel(id)
      return known ? [{ ...known, enabled: on }] : []
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The models of Bedrock and those of the packages, by name. Without the first list, the second still serves. */
export async function listModels(options: ModelOptions, added: ModelEntry[], print: (text: string) => void, offered?: Offered): Promise<ModelEntry[]> {
  const bedrock = await listBedrockModels(options, offered).catch((error: Error) => {
    if (added.length === 0) throw error
    print(`\n${error.message}`)
    return []
  })
  return [...bedrock, ...added].sort((a, b) => a.name.localeCompare(b.name))
}

export interface Chooser {
  list(): Promise<ModelEntry[]>
  pick(question: {
    message: string
    options: { value: string; label: string; hint?: string }[]
    initialValue?: string
    query?: string
  }): Promise<string | symbol>
  isCancel(value: unknown): value is symbol
  print(text: string): void
}

const size = (tokens: number) => (tokens >= 1_000_000 ? `${Math.round(tokens / 1_000_000)}M` : `${Math.round(tokens / 1_000)}k`)

const describe = ({ id, cost, contextWindow, enabled }: ModelEntry) =>
  [...(enabled === false ? ['not enabled in your account'] : []), id, ...(cost ? [`$${cost.input}/$${cost.output} per M`] : []), size(contextWindow)].join(' · ')

/** The options of a list of models: those the account has not enabled are left out, except the one in use. */
export function listedModels(models: ModelEntry[], current: string | undefined) {
  const listed = models.filter((one) => one.enabled !== false || one.id === current)
  return { options: listed.map((one) => ({ value: one.id, label: one.name, hint: describe(one) })), left: models.length - listed.length }
}

/** `how`: how one of those is taken anyway. */
export const leftOut = (left: number, how: string) => `${left} more ${left === 1 ? 'is' : 'are'} not enabled in your account and left out: ${how}`

/**
 * What `/model` comes to: the model to use from now on, `default` to go back to the usual one, or undefined when
 * nothing changes. `query` is what was written after it: an exact name, or what to search for. The list leaves out
 * the models the account has not enabled, except the one in use.
 */
export async function chooseModel(query: string | undefined, current: string, { list, pick, isCancel, print }: Chooser): Promise<string | undefined> {
  if (query === 'default') return query
  let models: ModelEntry[]
  try {
    models = await list()
  } catch (error) {
    print(`\n${(error as Error).message}`)
    // A name can still be given, without a list to check it against. That of a package needs its list.
    if (query && !/\s/.test(query) && !namesProvider(query)) return query
    print('Write the id of the one you want: /model <id>')
    return undefined
  }
  // AWS enables some at their first use, so one left out is still taken by its name.
  if (query && models.some((one) => one.id === query)) return query

  const { options, left } = listedModels(models, current)
  if (left > 0) print(`\n${leftOut(left, '/model <id> takes one by name.')}`)

  const picked = await pick({
    message: 'Which model? Type to search',
    options,
    initialValue: current,
    ...(query ? { query } : {}),
  })
  return isCancel(picked) ? undefined : picked
}
