// What is known of a Bedrock model without asking: the list that Pi ships, of the models that can use tools.
import { AMAZON_BEDROCK_MODELS } from '@earendil-works/pi-ai/providers/amazon-bedrock.models'

export interface ModelEntry {
  /** What `--model` and the configuration take. */
  id: string
  name: string
  contextWindow: number
  /** The longest answer it gives. */
  maxTokens: number
  /** USD per million tokens. */
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /** Only in a list asked to the account: false when it has not enabled it. */
  enabled?: boolean
}

const CATALOG = AMAZON_BEDROCK_MODELS as unknown as Record<string, ModelEntry>

export function catalogModel(id: string): ModelEntry | undefined {
  if (!Object.hasOwn(CATALOG, id)) return undefined
  const { name, contextWindow, maxTokens, cost } = CATALOG[id]!
  return { id, name, contextWindow, maxTokens, ...(cost ? { cost } : {}) }
}
