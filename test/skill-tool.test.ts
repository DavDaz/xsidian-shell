import { expect, test } from 'bun:test'
import type { StreamOptions, Message } from '@strands-agents/sdk'
import { z } from 'zod'
import { createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { createSkillTool } from '../src/adapters/strands/coding-tools/skill.ts'
import { createTools } from '../src/adapters/strands/tools.ts'
import type { Skill } from '../src/adapters/skills.ts'
import type { Access } from '../src/core/agent-runner.ts'
import { fakeProject } from './fake-project.ts'
import { ScriptedModel } from './scripted-model.ts'

const documents: Record<string, string> = { 'guides/forms.md': 'About forms.', 'guides/dialogs.md': 'About dialogs.', 'rules.md': 'Rules.' }

function made(name: string, guide = `Guide of ${name}.`, own = documents): Skill {
  return {
    name,
    description: `Does ${name}.`,
    hidden: false,
    package: 'demo',
    documents: Object.keys(own).sort(),
    read: async (path) => {
      if (path === undefined) return guide
      if (own[path] === undefined) throw new Error(`${name} has no document ${path}`)
      return own[path]!
    },
  }
}

const project = fakeProject(['a.ts'], { 'a.ts': 'x'.repeat(100) })

function tools(skills: Skill[], budget?: number, access: Access = 'read') {
  const all = createTools(access, project, budget, undefined, [], undefined, skills)
  const call = (name: string, input: object) => all.find((tool) => tool.name === name)!.invoke(input as never) as Promise<string>
  return { names: all.map((tool) => tool.name), call, skill: (input: object) => call('read_skill', input) }
}

test('there is a tool for skills only when there are some, and none without access', () => {
  expect(tools([]).names).toEqual(['list_files', 'search_code', 'read_file'])
  expect(tools([made('a')]).names).toEqual(['list_files', 'search_code', 'read_file', 'read_skill'])
  expect(tools([made('a')], undefined, 'none').names).toEqual([])
})

test('gives the guide of a skill with the names of its documents', async () => {
  const { skill } = tools([made('a')])

  expect(await skill({ skill: 'a' })).toBe('Guide of a.\n\nDocuments of this skill, read one with path:\nguides/dialogs.md\nguides/forms.md\nrules.md')
})

test('a skill with no documents gives its guide alone', async () => {
  expect(await tools([made('a', 'Guide.', {})]).skill({ skill: 'a' })).toBe('Guide.')
})

test('gives one document, or the names in one folder', async () => {
  const { skill } = tools([made('a')])

  expect(await skill({ skill: 'a', path: './rules.md' })).toBe('Rules.')
  expect(await skill({ skill: 'a', path: 'guides/' })).toBe('guides/dialogs.md\nguides/forms.md')
})

test('refuses a skill or a document there is not', async () => {
  const { skill } = tools([made('a'), made('b')])

  await expect(skill({ skill: 'c' })).rejects.toThrow('a, b')
  await expect(skill({ skill: 'a', path: '../secret' })).rejects.toThrow('no document')
})

test('a long guide is read in parts', async () => {
  const guide = Array.from({ length: 900 }, (_, index) => `line ${index + 1}`).join('\n')
  const { skill } = tools([made('a', guide, {})])

  expect(await skill({ skill: 'a' })).toEndWith('line 400\n(cut: read again with from: 401)')
  expect(await skill({ skill: 'a', from: 801 })).toStartWith('line 801\n')
})

test('takes from the same allowance as the files', async () => {
  const { skill, call } = tools([made('a', 'y'.repeat(1500), {})], 2_000)

  await skill({ skill: 'a' })

  expect(await call('read_file', { path: 'a.ts' })).toContain('report now')
  expect(await skill({ skill: 'a' })).toContain('report now')
})

/** A model that answers at once, and keeps what it was given. */
class Spy extends ScriptedModel {
  seen: { system: string; tools: string[] }[] = []

  constructor() {
    super(() => ({ name: 'strands_structured_output', input: { done: true } }))
  }

  override async *stream(messages: Message[], options?: StreamOptions) {
    this.seen.push({ system: String(options?.systemPrompt), tools: (options?.toolSpecs ?? []).map((spec) => spec.name) })
    yield* super.stream(messages, options)
  }
}

async function given(skills: Skill[], access: Access) {
  const model = new Spy()
  await createStrandsRunner({ model: 'unused' }, project, model, undefined, undefined, skills).run({
    access,
    instructions: 'Do it.',
    prompt: 'p',
    schema: z.object({ done: z.boolean() }),
    maxTurns: 3,
  })
  return model.seen[0]!
}

test('an agent is told which skills there are', async () => {
  const seen = await given([made('a')], 'read')

  expect(seen.system).toStartWith('Do it.\n\n')
  expect(seen.system).toContain('- a: Does a.')
  expect(seen.tools).toContain('read_skill')
})

test('with no skills, or without access, it is given what it was given before', async () => {
  expect(await given([], 'read')).toEqual({ system: 'Do it.', tools: ['list_files', 'search_code', 'read_file', 'strands_structured_output'] })
  expect(await given([made('a')], 'none')).toEqual({ system: 'Do it.', tools: ['strands_structured_output'] })
})

test.each(['', 'SKILL.md', './SKILL.md'])('asked for %p, it gives the guide', async (path) => {
  expect(await tools([made('a', 'Guide.', {})]).skill({ skill: 'a', path })).toBe('Guide.')
})

/** The tool of the agent of the screen, which reads with the limits and the notices of `read`. */
const onScreen = (skills: Skill[]) => (input: object) => createSkillTool(skills).invoke(input as never) as Promise<string>

test('the agent of the screen reads a guide, a document and the names in a folder', async () => {
  const skill = onScreen([made('a')])

  expect(await skill({ skill: 'a' })).toBe('Guide of a.\n\nDocuments of this skill, read one with path:\nguides/dialogs.md\nguides/forms.md\nrules.md')
  expect(await skill({ skill: 'a', path: './rules.md' })).toBe('Rules.')
  expect(await skill({ skill: 'a', path: 'guides/' })).toBe('guides/dialogs.md\nguides/forms.md')
})

test('on the screen a long guide is read in parts, as a file is', async () => {
  const guide = Array.from({ length: 3000 }, (_, index) => `line ${index + 1}`).join('\n')
  const skill = onScreen([made('a', guide, {})])

  expect(await skill({ skill: 'a' })).toEndWith('line 2000\n\n[Showing lines 1-2000 of 3000. Use offset=2001 to continue.]')
  expect(await skill({ skill: 'a', offset: 10, limit: 2 })).toBe('line 10\nline 11\n\n[2989 more lines in file. Use offset=12 to continue.]')
})

test('on the screen a line that does not fit is said so', async () => {
  expect(await onScreen([made('a', 'x'.repeat(60_000), {})])({ skill: 'a' })).toBe('[Line 1 is 58.6KB, exceeds 50.0KB limit, and cannot be read]')
})

test('on the screen too, a skill or a document there is not is refused', async () => {
  const skill = onScreen([made('a'), made('b')])

  await expect(skill({ skill: 'c' })).rejects.toThrow('a, b')
  await expect(skill({ skill: 'a', path: '../secret' })).rejects.toThrow('no document')
})
