import { expect, test } from 'bun:test'
import { chmodSync, readdirSync, readFileSync, statSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { PHASES } from '../src/adapters/config.ts'
import { createProfile, deleteProfile, loadProfiles, renameProfile, saveProfile, setDefaultProfile } from '../src/adapters/profiles.ts'
import { loadSettings } from '../src/adapters/settings.ts'
import { tempDirectory, write } from './temp-repo.ts'

const FILE = '.xsidian-shell/profiles.json'
const SETTINGS = '.xsidian-shell/settings.json'
const read = (home: string, path = FILE) => readFileSync(join(home, path), 'utf8')
const stored = (home: string) => JSON.parse(read(home))
/** Every agent but those that follow another: of a review and of /judge. */
const everywhere = (model: string) => Object.fromEntries(PHASES.filter((phase) => !/^(review|judge)-/.test(phase)).map((phase) => [phase, { model }]))

/** A home whose file has a default profile and another. */
function withFile(content: unknown = { default: 'one', profiles: { one: { work: { model: 'a', effort: 'high' } }, two: {} } }) {
  const home = tempDirectory()
  write(home, FILE, typeof content === 'string' ? content : JSON.stringify(content))
  return home
}

test('without the file there is one empty profile, the default, and nothing is written', async () => {
  const home = tempDirectory()

  expect(await loadProfiles(home)).toEqual({ default: 'current', profiles: { current: {} } })
  expect(() => statSync(join(home, '.xsidian-shell'))).toThrow()
})

test('the model saved by the old /model is that of every agent of the first profile, and stays saved', async () => {
  const home = tempDirectory()
  write(home, SETTINGS, '{"model":"demo/one","compactAt":150000}')

  expect(await loadProfiles(home)).toEqual({ default: 'current', profiles: { current: everywhere('demo/one') } })
  expect(await loadSettings(home)).toEqual({ model: 'demo/one', compactAt: 150_000 })
  expect(() => statSync(join(home, FILE))).toThrow()
})

test('the first write keeps that profile, and takes the model out of the settings', async () => {
  const home = tempDirectory()
  write(home, SETTINGS, '{"model":"demo/one","compactAt":150000}')

  const result = await createProfile(home, 'cheap', { work: { model: 'small' } })

  const expected = { default: 'current', profiles: { current: everywhere('demo/one'), cheap: { work: { model: 'small' } } } }
  expect(result).toEqual(expected)
  expect(stored(home)).toEqual(expected)
  expect(await loadSettings(home)).toEqual({ compactAt: 150_000 })
})

test('settings that cannot be written do not fail a save that is done', async () => {
  const home = tempDirectory()
  write(home, SETTINGS, '{"model":"demo/one"}')
  chmodSync(join(home, SETTINGS), 0o400)

  const result = await createProfile(home, 'cheap', {})

  expect(Object.keys(result.profiles)).toEqual(['current', 'cheap'])
  expect(stored(home)).toEqual(result)
  // Left as it was, and the file of the profiles wins over it.
  expect(await loadSettings(home)).toEqual({ model: 'demo/one' })
  expect(await loadProfiles(home)).toEqual(result)
})

test('with the file, the model of the settings is ignored and left', async () => {
  const home = withFile()
  write(home, SETTINGS, '{"model":"demo/one"}')

  await createProfile(home, 'three', {})

  expect((await loadProfiles(home)).profiles.one).toEqual({ work: { model: 'a', effort: 'high' } })
  expect(await loadSettings(home)).toEqual({ model: 'demo/one' })
})

test('each change reads the file again and changes only what it names', async () => {
  const home = withFile()
  await loadProfiles(home)
  write(home, FILE, JSON.stringify({ default: 'one', profiles: { one: {}, two: {}, added: { chat: { effort: 'max' } } } }))

  await saveProfile(home, 'two', { verify: { effort: 'off' } })

  expect(stored(home)).toEqual({ default: 'one', profiles: { one: {}, two: { verify: { effort: 'off' } }, added: { chat: { effort: 'max' } } } })
})

test('renames a profile, which stays the default', async () => {
  const home = withFile()

  await renameProfile(home, 'one', 'first')

  expect(stored(home)).toEqual({ default: 'first', profiles: { first: { work: { model: 'a', effort: 'high' } }, two: {} } })
  await renameProfile(home, 'two', 'second')
  expect(stored(home).default).toBe('first')
  expect(Object.keys(stored(home).profiles).sort()).toEqual(['first', 'second'])
})

test('saves a profile as the default', async () => {
  const home = withFile()

  await setDefaultProfile(home, 'two', { chat: { model: 'b' } })

  expect(stored(home)).toEqual({ default: 'two', profiles: { one: { work: { model: 'a', effort: 'high' } }, two: { chat: { model: 'b' } } } })
})

test('deletes a profile, though not the default one', async () => {
  const home = withFile()
  const before = read(home)

  await expect(deleteProfile(home, 'one')).rejects.toThrow('make another one the default')
  expect(read(home)).toBe(before)
  await expect(deleteProfile(home, 'none')).rejects.toThrow('no profile called none')

  await deleteProfile(home, 'two')
  expect(Object.keys(stored(home).profiles)).toEqual(['one'])
})

test('refuses a taken name', async () => {
  const home = withFile()
  const before = read(home)

  await expect(createProfile(home, 'two', {})).rejects.toThrow('already a profile called two')
  await expect(renameProfile(home, 'one', 'two')).rejects.toThrow('already a profile called two')
  await expect(renameProfile(home, 'none', 'three')).rejects.toThrow('no profile called none')
  expect(read(home)).toBe(before)
})

test.each(['', ' a', '-a', '.a', '_a', 'a b', 'a/b', 'é', 'a'.repeat(65), 'a\n', '__proto__', 'constructor', 'prototype'])('cannot be named %p', async (name) => {
  const home = withFile()
  const before = read(home)

  // One after another: started together, those not yet awaited would reject with nobody to handle it.
  const changes = [() => createProfile(home, name, {}), () => renameProfile(home, 'two', name), () => saveProfile(home, name, {}), () => setDefaultProfile(home, name, {})]
  for (const change of changes) await expect(change()).rejects.toThrow('cannot name a profile')
  expect(read(home)).toBe(before)
})

test.each(['a', '9', 'A.b_c-d', 'toString', 'a'.repeat(64)])('can be named %p', async (name) => {
  const home = withFile()

  await createProfile(home, name, {})

  expect(Object.hasOwn((await loadProfiles(home)).profiles, name)).toBe(true)
})

test.each([
  ['is not JSON', '{'],
  ['has an unknown field', '{"default":"a","profiles":{"a":{}},"other":1}'],
  ['has an agent that does not run', '{"default":"a","profiles":{"a":{"refuter":{}}}}'],
  ['has an unknown field in a row', '{"default":"a","profiles":{"a":{"work":{"modle":"x"}}}}'],
  ['has an empty model', '{"default":"a","profiles":{"a":{"work":{"model":""}}}}'],
  ['has an effort there is not', '{"default":"a","profiles":{"a":{"work":{"effort":"minimal"}}}}'],
  ['has a default that is no profile of it', '{"default":"b","profiles":{"a":{}}}'],
  ['has a default every object has', '{"default":"toString","profiles":{"a":{}}}'],
  ['has a name with a space', '{"default":"a","profiles":{"a":{},"b c":{}}}'],
  ['has a profile called __proto__', '{"default":"a","profiles":{"a":{},"__proto__":{}}}'],
  ['has a profile called constructor', '{"default":"a","profiles":{"a":{},"constructor":{}}}'],
  ['has no profiles', '{"default":"a"}'],
])('a file that %s is an error that names it, and is not overwritten', async (_, content) => {
  const home = withFile(content)
  write(home, SETTINGS, '{"model":"demo/one"}')

  await expect(loadProfiles(home)).rejects.toThrow('profiles.json')
  await expect(createProfile(home, 'new', {})).rejects.toThrow('profiles.json')
  expect(read(home)).toBe(content)
  expect(await loadSettings(home)).toEqual({ model: 'demo/one' })
})

test('replaces the file rather than writing into it, and leaves nothing else', async () => {
  const home = withFile()
  const before = statSync(join(home, FILE)).ino

  await saveProfile(home, 'two', { chat: { model: 'b' } })

  expect(statSync(join(home, FILE)).ino).not.toBe(before)
  expect(readdirSync(join(home, '.xsidian-shell'))).toEqual(['profiles.json'])
})

test('writes nothing into a folder that is a link', async () => {
  const home = tempDirectory()
  const elsewhere = tempDirectory()
  symlinkSync(elsewhere, join(home, '.xsidian-shell'))

  await expect(createProfile(home, 'new', {})).rejects.toThrow('not a folder')
  expect(readdirSync(elsewhere)).toEqual([])
})

test('a file saved before the review agents still loads, and takes their rows', async () => {
  const six = { triage: { model: 'a' }, explore: {}, plan: {}, work: {}, verify: { model: 'b', effort: 'high' as const }, chat: {} }
  const home = withFile({ default: 'one', profiles: { one: six } })

  expect((await loadProfiles(home)).profiles.one).toEqual(six)
  await saveProfile(home, 'one', { ...six, 'review-risk': { model: 'c' }, 'review-validator': { effort: 'low' } })
  expect((await loadProfiles(home)).profiles.one).toMatchObject({ 'review-risk': { model: 'c' }, 'review-validator': { effort: 'low' } })
})

test('a file saved before the agents of /judge still loads, and takes their rows', async () => {
  const before = { work: { model: 'a' }, verify: { model: 'b' }, 'review-validator': { effort: 'low' as const } }
  const home = withFile({ default: 'one', profiles: { one: before } })
  const judges = { 'judge-a': { model: 'c' }, 'judge-b': { effort: 'high' as const }, 'judge-fix': { model: 'd' } }

  expect((await loadProfiles(home)).profiles.one).toEqual(before)
  await saveProfile(home, 'one', { ...before, ...judges })
  expect((await loadProfiles(home)).profiles.one).toEqual({ ...before, ...judges })
})
