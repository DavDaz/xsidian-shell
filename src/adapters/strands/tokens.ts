import type { Tokens } from '../../core/agent-runner.ts'

/** Input is derived from the total, because some models report cached tokens outside inputTokens. */
export function countTokens(
  usage: { outputTokens: number; totalTokens: number; cacheReadInputTokens?: number; cacheWriteInputTokens?: number } | undefined,
): Tokens {
  const output = usage?.outputTokens ?? 0
  const total = usage?.totalTokens ?? 0

  return {
    input: total - output,
    output,
    total,
    cached: usage?.cacheReadInputTokens ?? 0,
    cacheWrite: usage?.cacheWriteInputTokens ?? 0,
  }
}
