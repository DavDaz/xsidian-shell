import type { AgentRequest, AgentRunner } from '../src/core/agent-runner.ts'
import type { z } from 'zod'

export const FAKE_TOKENS = { input: 10, output: 5, total: 15, cached: 4, cacheWrite: 0 }

/** A fake model: records each request and answers with the replies in turn, the last one again after that. Validated like the real one. */
export function fakeRunner(...replies: unknown[]) {
  const requests: AgentRequest<z.ZodType>[] = []
  const runner: AgentRunner = {
    async run(request) {
      requests.push(request)
      const reply = replies[Math.min(requests.length, replies.length) - 1]
      return { data: request.schema.parse(reply) as never, tokens: FAKE_TOKENS, turns: 3 }
    },
  }
  return { runner, requests }
}
