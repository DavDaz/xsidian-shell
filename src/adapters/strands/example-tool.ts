// Used by `xsidian ping` to prove that tool calls work.
import { tool } from '@strands-agents/sdk'
import { z } from 'zod'

export function createAddTool(onUse: () => void) {
  return tool({
    name: 'add',
    description: 'Adds two numbers.',
    inputSchema: z.object({ a: z.number(), b: z.number() }),
    callback: ({ a, b }) => {
      onUse()
      return String(a + b)
    },
  })
}
