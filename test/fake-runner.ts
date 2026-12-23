import type { AgentRequest, AgentRunner } from '../src/core/agent-runner.ts'
import type { z } from 'zod'

export const FAKE_TOKENS = { input: 10, output: 5, total: 15, cached: 4 }

/** A fake model: records each request and answers with `reply`, validated like the real one. */
export function fakeRunner(reply: unknown) {
  const requests: AgentRequest<z.ZodType>[] = []
  const runner: AgentRunner = {
    async run(request) {
      requests.push(request)
      return { data: request.schema.parse(reply) as never, tokens: FAKE_TOKENS }
    },
  }
  return { runner, requests }
}
