import { expect, test } from 'bun:test'
import { catalog, offered, parseSkill, withSkills, type Skill } from '../src/adapters/skills.ts'

const header = (yaml: string) => `---\n${yaml}\n---\nBody`

test('reads the name and the description, on one line', () => {
  expect(parseSkill(header('name: tidy\ndescription: >\n  Tidies\n  the code.'), 'skills/x/SKILL.md')).toEqual({ name: 'tidy', description: 'Tidies the code.', hidden: false })
})

test('takes the name of its folder, or of its file, when it gives none', () => {
  expect(parseSkill(header('description: D'), 'skills/tidy/SKILL.md')?.name).toBe('tidy')
  expect(parseSkill(header('description: D'), 'skills/loose.md')?.name).toBe('loose')
  expect(parseSkill(header('name: "has space"\ndescription: D'), 'skills/tidy/SKILL.md')?.name).toBe('tidy')
})

test('one that is only for the person is marked', () => {
  expect(parseSkill(header('description: D\ndisable-model-invocation: true'), 'skills/a/SKILL.md')?.hidden).toBe(true)
})

test('a long description is cut', () => {
  expect(parseSkill(header(`description: ${'a'.repeat(3000)}`), 'skills/a/SKILL.md')!.description.length).toBeLessThanOrEqual(1024)
})

test.each([
  ['no header', '# Title'],
  ['no description', header('name: a')],
  ['an empty description', header('name: a\ndescription: "  "')],
  ['a header that is not YAML', header('description: [')],
])('a file with %s is not a skill', (_, text) => {
  expect(parseSkill(text, 'skills/a/SKILL.md')).toBeUndefined()
})

function made(name: string, extra: Partial<Skill> = {}): Skill {
  return { name, description: `Does ${name}.`, hidden: false, package: 'demo', documents: [], read: async () => name, ...extra }
}

test('offers one skill of each name, and none that is only for the person', () => {
  const skills = [made('a'), made('b', { hidden: true }), made('a', { package: 'other' }), made('c')]

  const { offered: chosen, repeated } = offered(skills)

  expect(chosen.map((skill) => `${skill.package}/${skill.name}`)).toEqual(['demo/a', 'demo/c'])
  expect(repeated.map((skill) => `${skill.package}/${skill.name}`)).toEqual(['other/a'])
})

test('lists the skills with what each one does', () => {
  const { text, left } = catalog([made('a'), made('b')])

  expect(text).toContain('read_skill')
  expect(text).toContain('Before your first other tool call')
  expect(text).not.toContain('otherwise leave it')
  expect(text).toContain('- a: Does a.\n- b: Does b.')
  expect(left).toEqual([])
})

test('leaves out the ones that do not fit, and says which', () => {
  const skills = [made('a', { description: 'x'.repeat(5000) }), made('b', { description: 'y'.repeat(5000) }), made('c')]

  const { text, left } = catalog(skills)

  expect(text).toContain('- c: Does c.')
  expect(left.map((skill) => skill.name)).toEqual(['b'])
  expect(text.length).toBeLessThan(9_000)
})

test('with no skills the instructions are the same', () => {
  expect(withSkills('Do it.', [])).toBe('Do it.')
  expect(withSkills('Do it.', [made('a')])).toStartWith('Do it.\n\n')
})
