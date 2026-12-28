import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createOpenFiles } from '../src/adapters/open-files.ts'
import { formatCall } from '../src/adapters/report.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsConversation } from '../src/adapters/strands/agent.ts'
import { createCodingTools } from '../src/adapters/strands/coding-tools/index.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'
import { tempRepo } from './temp-repo.ts'

const report: Call = { name: 'strands_structured_output', input: { done: true } }

function converse(calls: Call[]) {
  const root = tempRepo({ 'a.ts': 'const a = 1\n' })
  const exclude = async () => []
  const files = createOpenFiles(root, exclude)
  const workspace = new GitWorkspace(root, exclude)
  const shell = createShell(root, async () => 'once')
  const model = new ScriptedModel(() => calls.shift() ?? report)
  const shown: string[] = []
  const conversation = createStrandsConversation(
    { model: 'unused' },
    (actions) => createCodingTools({ files, workspace, shell, ask: async () => undefined }, actions),
    model,
    (call) => shown.push(formatCall(call)),
  )
  const say = () => conversation.run({ instructions: 'You converse.', prompt: 'go', schema: z.object({ done: z.boolean() }), maxTurns: 10 })
  return { root, model, conversation, say, shown }
}

test('reads, edits and runs in the real loop, and says what it did', async () => {
  const { root, say, model, shown } = converse([
    { name: 'read', input: { path: 'a.ts' } },
    { name: 'edit', input: { path: 'a.ts', edits: [{ oldText: 'a = 1', newText: 'a = 2' }] } },
    { name: 'bash', input: { command: 'cat a.ts' } },
  ])

  const response = await say()

  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('const a = 2\n')
  expect(model.results.slice(0, 3)).toEqual(['const a = 1\n', 'Successfully replaced 1 block(s) in a.ts.', 'const a = 2\n'])
  expect(response).toMatchObject({ edits: 1, commands: [{ command: 'cat a.ts', exitCode: 0, edits: 1 }] })
  expect(shown).toEqual(['  · read a.ts', '  · edit a.ts', '  · bash cat a.ts'])
})

test('a tool that fails tells the model why', async () => {
  const { say, model } = converse([{ name: 'read', input: { path: '.env' } }])

  await say()

  expect(model.results[0]).toContain('may hold secrets')
})

test('has the tools of gentle-shell, and forgets its list when it starts again', async () => {
  const list: Call = { name: 'todo', input: { action: 'list' } }
  const { say, model, conversation } = converse([{ name: 'todo', input: { action: 'add', title: 'one' } }, report, list])

  await say()
  conversation.reset()
  await say()

  expect(model.results).toContain('No tasks.')
  const names = createCodingTools({} as never, { edits: 0, commands: [] }).map((tool) => tool.name)
  expect(names).toEqual(['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls', 'todo', 'ask_user_question'])
})
