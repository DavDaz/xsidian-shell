// What a command took is said only of one that ran, through the real tool and the real loop of the agent.
import type { Component } from '@earendil-works/pi-tui'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { createStrandsConversation } from '../src/adapters/strands/agent.ts'
import { createBashTool } from '../src/adapters/strands/coding-tools/bash.ts'
import { speaking } from '../src/adapters/tui/steps.ts'
import { ScriptedModel } from './scripted-model.ts'

test.each([
  ['the person refused', { approved: false }, false],
  ['the policy blocked', { approved: false, blocked: 'why' }, false],
  ['that ran and failed', { approved: true, exitCode: 1 }, true],
  ['that ran well', { approved: true, exitCode: 0 }, true],
])('a command %s says what it took only if it ran', async (_, answer, timed) => {
  const parts: Component[] = []
  const watch = speaking((part) => parts.push(part), { open: () => false, changed: () => {} })
  const shell = { run: async () => answer } as never
  const model = new ScriptedModel(({ turns }) => (turns === 1 ? { name: 'bash', input: { command: 'x' } } : { name: 'strands_structured_output', input: { done: true } }))
  const conversation = createStrandsConversation({ model: 'unused' }, () => [createBashTool(shell, { edits: 0, commands: [] }, {} as never)], model, () => watch)

  await conversation.run({ instructions: 'i', prompt: 'p', schema: z.object({ done: z.boolean() }), maxTurns: 6 })

  const shown = parts.flatMap((part) => part.render(90)).join('\n')
  expect(shown).toContain('$ x')
  expect(shown.includes('Took')).toBe(timed)
})
