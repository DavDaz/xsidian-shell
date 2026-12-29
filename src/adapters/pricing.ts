// What a run costs, estimated from its tokens. Only models with a known price get a figure.
import type { Tokens } from '../core/agent-runner.ts'
import type { Step } from '../core/flow.ts'
import { catalogModel } from './catalog.ts'

/** USD per million tokens, on demand, from the AWS model card. Read on 2026-12-24. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'global.amazon.ergo-1.0': { input: 1, output: 3, cacheRead: 0.03, cacheWrite: 1.25 },
}

export function estimateCost({ input, output, cached, cacheWrite }: Tokens, model: string): number | undefined {
  const price = PRICES[model] ?? catalogModel(model)?.cost
  if (!price) return undefined

  const plain = Math.max(0, input - cached - cacheWrite)
  return (plain * price.input + cached * price.cacheRead + cacheWrite * price.cacheWrite + output * price.output) / 1_000_000
}

/** What was spent. The cost is undefined when a part had no price: a partial sum would read as the whole. */
export interface Spent {
  tokens: number
  cost: number | undefined
}

/** Adds up what the runs of a session spend. */
export function createSpending() {
  let spent: Spent = { tokens: 0, cost: 0 }

  return {
    add(tokens: Tokens, model: string): void {
      const cost = estimateCost(tokens, model)
      spent = { tokens: spent.tokens + tokens.total, cost: cost === undefined || spent.cost === undefined ? undefined : spent.cost + cost }
    },
    total: () => spent,
  }
}

/** Adds up the cost of the steps of a run. Each phase may use its own model. */
export function createMeter(modelOf: (phase: Step['name']) => string) {
  let total: number | undefined = 0

  return {
    add(phase: Step['name'], tokens: Tokens): number | undefined {
      const cost = estimateCost(tokens, modelOf(phase))
      total = cost === undefined || total === undefined ? undefined : total + cost
      return cost
    },
    /** Undefined when a step had no price: a partial sum would read as the whole. */
    total: () => total,
  }
}
