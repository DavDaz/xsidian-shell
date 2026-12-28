// The agents of the steps on Pi, for a model that an extension adds: the same tools and limits as on Strands.
import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createPiRunner, type PiRunnerOptions } from '../src/adapters/pi/runner.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import type { Front } from '../src/adapters/terminal.ts'
import type { AgentRequest, ToolCall } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { fakeProject } from './fake-project.ts'
import { extension, replying, schema, SCRIPTED, script, sent } from './pi-scripted.ts'
import { tempDirectory, tempRepo } from './temp-repo.ts'

const quiet: Front = { interactive: false, print: () => {}, prompts: {} as Front['prompts'] }
const nothingExcluded = async () => []

function agents(options: Partial<PiRunnerOptions> = {}) {
  const calls: ToolCall[] = []
  const runner = createPiRunner({
    model: 'scripted/model',
    project: fakeProject(['a.txt'], { 'a.txt': 'alpha' }),
    home: tempDirectory(),
    extensions: [extension(SCRIPTED)],
    ui: quiet,
    onToolCall: (call) => calls.push(call),
    ...options,
  })
  const run = (request: Partial<AgentRequest<typeof schema>> = {}) => runner.run({ instructions: 'You judge.', prompt: 'the question', schema, maxTurns: 10, ...request })
  return { run, calls }
}

/** A repository with what a writing agent is given. */
async function writable(files: Record<string, string> = { 'a.txt': 'alpha' }) {
  const root = tempRepo(files)
  const project = await GitProject.open(root, nothingExcluded)
  const writer = { workspace: new GitWorkspace(project.root, nothingExcluded), shell: createShell(project.root, async () => 'once') }
  return { root: project.root, project, writer }
}

const read = { name: 'read_file', input: { path: 'a.txt' } }
const create = { name: 'create_file', input: { path: 'b.txt', content: 'beta' } }
const command = (text: string) => ({ name: 'run_command', input: { command: text } })

test('reads with our tools, on the model of the extension, and says what it spent', async () => {
  replying({ calls: [read] })
  const { run, calls } = agents()

  const result = await run({ access: 'read' })

  expect(result).toMatchObject({ data: { done: true }, turns: 2, tools: { read_file: 1 } })
  expect(result.tokens.total).toBe(270)
  expect(result.edits).toBeUndefined()
  expect(calls).toEqual([read])
  expect(sent[0]).toContain('You judge.')
  expect(sent[1]).toContain('alpha')
})

test('without access it has nothing but the answer', async () => {
  replying()
  const { run } = agents()

  await run()

  expect(sent[0]).toContain('xsidian_answer')
  expect(sent[0]).not.toContain('read_file')
})

const WITH_A_TOOL = SCRIPTED.replace(
  'export default function (pi) {',
  `export default function (pi) {
  pi.registerTool({ name: 'hello', label: 'hello', description: 'hello from the extension', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: 'hello ran' }], details: {} }) })`,
)

test('what an extension adds is not shown to it, nor run', async () => {
  replying({ calls: [{ name: 'hello', input: {} }] })
  const { run } = agents({ extensions: [extension(WITH_A_TOOL)] })

  await run({ access: 'read' })

  expect(sent[0]).not.toContain('hello from the extension')
  expect(sent[1]).not.toContain('hello ran')
})

test('loads only the extension that gives the model', async () => {
  const other = extension(`export default (pi) => pi.on('before_agent_start', (event) => ({ systemPrompt: event.systemPrompt + ' FROM THE OTHER' }))`)
  const broken = extension("export default () => { throw new Error('broken on purpose') }")
  replying()
  const { run } = agents({ extensions: [other, broken, extension(SCRIPTED)] })

  await run()

  expect(sent[0]).not.toContain('FROM THE OTHER')
})

test('says which model no installed package gives, and why one did not load', async () => {
  const broken = extension("export default () => { throw new Error('broken on purpose') }")
  replying()

  await expect(agents({ model: 'gone/model' }).run()).rejects.toThrow('gone/model')
  await expect(agents({ model: 'gone/model', extensions: [] }).run()).rejects.toThrow('No installed package gives the model gone/model')
  await expect(agents({ model: 'absent/model', extensions: [broken] }).run()).rejects.toThrow('broken on purpose')
})

test('edits and runs commands as the shell allows, and says what it did', async () => {
  const { root, project, writer } = await writable()
  replying({ calls: [create] }, { calls: [command('echo done')] }, { calls: [command('git commit --allow-empty -m no')] })
  const { run } = agents({ project, writer })

  const result = await run({ access: 'write' })

  expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('beta')
  expect(result.edits).toBe(1)
  expect(result.commands).toEqual([{ command: 'echo done', exitCode: 0, edits: 1 }])
  expect(sent[3]).toContain('Blocked, so it did not run')
})

test('a probe runs commands and cannot edit', async () => {
  const { root, project, writer } = await writable()
  replying({ calls: [command('echo probed')] }, { calls: [create] })
  const { run } = agents({ project, writer: { shell: writer.shell } })

  await run({ access: 'probe' })

  expect(sent[1]).toContain('probed')
  expect(existsSync(join(root, 'b.txt'))).toBe(false)
})

test('stops reading once it should be writing', async () => {
  const { project, writer } = await writable()
  replying({ calls: [read] }, { calls: [read] })
  const { run, calls } = agents({ project, writer })

  await run({ access: 'write', writeBy: 1 })

  expect(sent[2]).toContain('Stop reading')
  expect(calls.map((call) => call.refused ?? false)).toEqual([false, true])
})

test('keeps the last two turns for the answer', async () => {
  script((turn) => ({ calls: turn < 4 ? [read] : [{ name: 'xsidian_answer', input: { done: true } }] }))
  const { run, calls } = agents()

  await run({ access: 'read', maxTurns: 4 })

  expect(calls.map((call) => call.refused ?? false)).toEqual([false, false, true])
})

test('every run starts from nothing', async () => {
  replying()
  const { run } = agents()

  await run({ prompt: 'first question' })
  replying()
  await run({ prompt: 'second question' })

  expect(sent[0]).not.toContain('first question')
})

test('is told of the skills only when it has access', async () => {
  const skills = [{ name: 'tidy', description: 'Tidies.', hidden: false, package: 'demo', documents: [], read: async () => '' }]
  const { run } = agents({ skills })

  replying()
  await run({ access: 'read' })
  expect(sent[0]).toContain('- tidy: Tidies.')

  replying()
  await run()
  expect(sent[0]).not.toContain('- tidy: Tidies.')
})

test('a failed run says what it spent', async () => {
  replying({ calls: [read] }, { error: 'the model is gone' })

  const error = await agents().run({ access: 'read' }).catch((error: unknown) => error)

  expect(error).toBeInstanceOf(AgentError)
  expect((error as AgentError).message).toContain('the model is gone')
  expect((error as AgentError).tokens.total).toBe(270)
})

test('does not start once stopped', async () => {
  replying()
  sent.length = 0

  await expect(agents().run({ signal: AbortSignal.abort() })).rejects.toThrow('Stopped')
  expect(sent).toHaveLength(0)
})
