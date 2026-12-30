// What is known of a Bedrock model without asking, of the models that can use tools. `bedrock-models.json` is a copy of
// the list of pi-ai 1.12.0 (MIT, Copyright (c) 2025 Mario Zechner), with only what is read here. How to update it is in
// PLAN.md, "One engine".
import models from './bedrock-models.json'
import type { Effort } from './config.ts'

export interface ModelEntry {
  /** What `--model` and the configuration take. */
  id: string
  name: string
  contextWindow: number
  /** The longest answer it gives. */
  maxTokens: number
  /** USD per million tokens. */
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /** The levels of effort it takes. Without them, it takes none. */
  efforts?: Effort[]
  /** Only in a list asked to the account: false when it has not enabled it. */
  enabled?: boolean
}

const CATALOG = models as Record<string, Omit<ModelEntry, 'id' | 'enabled'>>

export function catalogModel(id: string): ModelEntry | undefined {
  if (!Object.hasOwn(CATALOG, id)) return undefined
  return { id, ...CATALOG[id]! }
}
