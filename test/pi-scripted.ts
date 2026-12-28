// A model of Pi for the tests: an extension registers it, as any provider is registered, and it says what a script
// answers.
import { join } from 'node:path'
import { z } from 'zod'
import { tempDirectory, write } from './temp-repo.ts'

export const SCRIPTED = `
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'

const free = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
let calls = 0

export default function (pi) {
  pi.registerProvider('scripted', {
    baseUrl: 'http://localhost',
    apiKey: 'none',
    api: 'scripted',
    models: ['model', 'other'].map((id) => ({ id, name: id, reasoning: false, input: ['text'], cost: free, contextWindow: 100000, maxTokens: 4000 })),
    streamSimple: (model, context) => {
      const stream = createAssistantMessageEventStream()
      const reply = globalThis.xsidianScript({ ...context, modelUsed: model.id })
      const tools = (reply.calls ?? []).map(({ name, input }) => ({ type: 'toolCall', id: 'call-' + ++calls, name, arguments: input }))
      const message = {
        role: 'assistant',
        content: [...(reply.text ? [{ type: 'text', text: reply.text }] : []), ...tools],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 100, output: 10, cacheRead: 20, cacheWrite: 5, totalTokens: 135, cost: { ...free, total: 0 } },
        stopReason: reply.error ? 'error' : tools.length > 0 ? 'toolUse' : 'stop',
        errorMessage: reply.error,
        timestamp: Date.now(),
      }
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: message })
        stream.push(reply.error ? { type: 'error', reason: 'error', error: message } : { type: 'done', reason: message.stopReason, message })
        stream.end()
      })
      return stream
    },
  })
}
`

export interface Reply {
  calls?: { name: string; input: object }[]
  text?: string
  error?: string
}

/** What the model was sent on each of its turns, as text. */
export let sent: string[] = []

export function script(next: (turn: number) => Reply): void {
  sent = []
  ;(globalThis as { xsidianScript?: (context: unknown) => Reply }).xsidianScript = (context) => {
    sent.push(JSON.stringify(context))
    return next(sent.length)
  }
}

export const schema = z.object({ done: z.boolean() })
export const answer = { name: 'xsidian_answer', input: { done: true } }

/** Says these, one a turn, and then answers. */
export const replying = (...replies: Reply[]) => script((turn) => replies[turn - 1] ?? { calls: [answer] })

/** An extension, written to a folder of its own. */
export function extension(source: string, name = 'index.ts'): string {
  const folder = tempDirectory()
  write(folder, name, source)
  return join(folder, name)
}
