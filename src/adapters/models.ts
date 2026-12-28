// The models there are to choose from on the screen, and the choosing.
import { BedrockClient, GetFoundationModelAvailabilityCommand, ListFoundationModelsCommand, paginateListInferenceProfiles } from '@aws-sdk/client-bedrock'
import { XsidianError } from '../core/errors.ts'
import { catalogModel, type ModelEntry } from './catalog.ts'
import { clean } from './report.ts'
import { bedrockRegion, type ModelOptions } from './strands/agent.ts'

/** A model that can be called from where `options` point, and whether the account has it enabled. */
export interface Offer {
  id: string
  enabled: boolean
}

export type Offered = (options: ModelOptions) => Promise<Offer[]>

/** How many models are asked about at once. */
const AT_ONCE = 10

/** The inference profiles of the region, and the models that are called without one. */
export const offeredByAws: Offered = async (options) => {
  const client = new BedrockClient({ region: await bedrockRegion(options), ...(options.profile ? { profile: options.profile } : {}) })
  /** The id to call, and the model behind it: several profiles share one. */
  const found: { id: string; model: string }[] = []
  for await (const page of paginateListInferenceProfiles({ client }, {})) {
    for (const { inferenceProfileId: id, models } of page.inferenceProfileSummaries ?? []) {
      found.push({ id: id!, model: models?.[0]?.modelArn?.split('/').at(-1) ?? id! })
    }
  }
  const { modelSummaries = [] } = await client.send(new ListFoundationModelsCommand({ byOutputModality: 'TEXT' }))
  for (const { modelId, inferenceTypesSupported } of modelSummaries) {
    if (inferenceTypesSupported?.includes('ON_DEMAND')) found.push({ id: modelId!, model: modelId! })
  }

  // Only of those that can be chosen. What cannot be asked about is not taken as refused.
  const models = [...new Set(found.filter(({ id }) => catalogModel(id)).map(({ model }) => model))]
  const refused = new Set<string>()
  for (let from = 0; from < models.length; from += AT_ONCE) {
    await Promise.all(
      models.slice(from, from + AT_ONCE).map(async (modelId) => {
        const answer = await client.send(new GetFoundationModelAvailabilityCommand({ modelId })).catch(() => undefined)
        if (answer?.agreementAvailability?.status === 'NOT_AVAILABLE') refused.add(modelId)
      }),
    )
  }
  return found.map(({ id, model }) => ({ id, enabled: !refused.has(model) }))
}

/** What the account offers and the catalog knows, which is what can use tools. Those it has enabled come first. */
export async function listBedrockModels(options: ModelOptions, offered: Offered = offeredByAws): Promise<ModelEntry[]> {
  const offers = await offered(options).catch((error: Error) => {
    throw new XsidianError(`AWS did not list the models: ${clean(`${error.name}: ${error.message}`)}`)
  })
  const enabled = new Map(offers.map((offer) => [offer.id, offer.enabled]))
  return [...enabled]
    .flatMap(([id, on]) => {
      const known = catalogModel(id)
      return known ? [{ ...known, enabled: on }] : []
    })
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name))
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

/**
 * What `/model` comes to: the model to use from now on, `default` to go back to the usual one, or undefined when
 * nothing changes. `query` is what was written after it: an exact name, or what to search for.
 */
export async function chooseModel(query: string | undefined, current: string, { list, pick, isCancel, print }: Chooser): Promise<string | undefined> {
  if (query === 'default') return query
  let models: ModelEntry[]
  try {
    models = await list()
  } catch (error) {
    print(`\n${(error as Error).message}`)
    // A name can still be given, without a list to check it against. `provider/id` is of an extension, not of Bedrock.
    if (query && !/\s/.test(query) && (query.startsWith('arn:') || !query.includes('/'))) return query
    print('Write the id of the one you want: /model <id>')
    return undefined
  }
  if (query && models.some((one) => one.id === query)) return query

  const picked = await pick({
    message: 'Which model? Type to search',
    options: models.map((one) => ({ value: one.id, label: one.name, hint: describe(one) })),
    initialValue: current,
    ...(query ? { query } : {}),
  })
  return isCancel(picked) ? undefined : picked
}
