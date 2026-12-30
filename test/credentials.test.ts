import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, watch } from 'node:fs'
import { join } from 'node:path'
import { loadKey, removeKey, saveKey } from '../src/adapters/credentials.ts'
import { isSensitive } from '../src/adapters/git-project.ts'
import { isSecret } from '../src/adapters/open-files.ts'
import { saveSettings } from '../src/adapters/settings.ts'
import { tempDirectory, write } from './temp-repo.ts'

const KEY = 'made-up-key-0123456789'
const SAVED = { key: KEY, saved: '2026-12-30' }

const folder = (home: string) => join(home, '.xsidian-shell')
const file = (home: string) => join(folder(home), 'credentials.json')
const mode = (path: string) => statSync(path).mode & 0o777

/** Nothing is taken from the mode that is asked for, so what is asked for is what is seen. */
let umask = 0
beforeEach(() => void (umask = process.umask(0)))
afterEach(() => void process.umask(umask))

test('with nothing saved there is no key', async () => {
  expect(await loadKey(tempDirectory())).toBeUndefined()
})

test('saves a key that only the user can read, in a folder only they can open', async () => {
  const home = tempDirectory()

  await saveKey(home, KEY, '2026-12-30')

  expect(await loadKey(home)).toEqual(SAVED)
  expect([mode(folder(home)), mode(file(home))]).toEqual([0o700, 0o600])
  expect(readdirSync(folder(home))).toEqual(['credentials.json'])
})

test('a folder that was there keeps its mode', async () => {
  const home = tempDirectory()
  mkdirSync(folder(home), { mode: 0o755 })

  await saveKey(home, KEY, '2026-12-30')

  expect([mode(folder(home)), mode(file(home))]).toEqual([0o755, 0o600])
})

test('replaces the file, also one others could read, without writing into it', async () => {
  const home = tempDirectory()
  await saveKey(home, 'an-earlier-made-up-key', '2026-01-01')
  chmodSync(file(home), 0o644)
  const before = lstatSync(file(home)).ino
  const seen: string[] = []
  const watching = watch(folder(home), (_, name) => void seen.push(String(name)))

  await saveKey(home, KEY, '2026-12-30')
  await Bun.sleep(50)
  watching.close()

  expect(lstatSync(file(home)).ino).not.toBe(before)
  expect(mode(file(home))).toBe(0o600)
  expect(readdirSync(folder(home))).toEqual(['credentials.json'])
  // What it is written in first is also a file the agent does not read.
  const temporary = seen.find((name) => name !== 'credentials.json')!
  expect(isSecret(join(folder(home), temporary), false)).toBe(true)
  expect(isSensitive(`~/.xsidian-shell/${temporary}`)).toBe(true)
})

test('writes nothing through a link planted where the file goes', async () => {
  const home = tempDirectory()
  const elsewhere = join(tempDirectory(), 'elsewhere')
  mkdirSync(folder(home))
  symlinkSync(elsewhere, file(home))

  await expect(loadKey(home)).rejects.toThrow('is a link')
  await saveKey(home, KEY, '2026-12-30')

  expect(existsSync(elsewhere)).toBe(false)
  expect(lstatSync(file(home)).isSymbolicLink()).toBe(false)
  expect(await loadKey(home)).toEqual(SAVED)
})

test('neither reads, writes nor removes through a folder that is a link', async () => {
  const home = tempDirectory()
  const elsewhere = tempDirectory()
  write(elsewhere, 'credentials.json', JSON.stringify({ bedrock: SAVED }))
  symlinkSync(elsewhere, folder(home))

  await expect(loadKey(home)).rejects.toThrow('is not a folder')
  await expect(saveKey(home, KEY, '2026-12-30')).rejects.toThrow('is not a folder')
  await expect(removeKey(home)).rejects.toThrow('is not a folder')

  expect(readFileSync(join(elsewhere, 'credentials.json'), 'utf8')).toBe(JSON.stringify({ bedrock: SAVED }))
})

test.each([
  ['is not JSON', `{"bedrock":{"key":"${KEY}"`],
  ['has a field it does not know', JSON.stringify({ bedrock: SAVED, [KEY]: true })],
  ['has a key that cannot be one', JSON.stringify({ bedrock: { key: `${KEY}\nmore`, saved: '2026-12-30' } })],
])('a file that %s is an error that says what to do, without its content', async (_, content) => {
  const home = tempDirectory()
  write(home, '.xsidian-shell/credentials.json', content)
  chmodSync(file(home), 0o600)

  const error = await loadKey(home).then(
    () => undefined,
    (thrown: Error) => thrown,
  )

  expect(error?.name).toBe('XsidianError')
  expect(error?.message).toContain(file(home))
  expect(error?.message).toContain('/login')
  expect(error?.message).toContain('/logout')
  expect(error?.message).not.toContain(KEY)
})

test('a file others can read is not used, and the error says how to close it', async () => {
  const home = tempDirectory()
  await saveKey(home, KEY, '2026-12-30')
  chmodSync(file(home), 0o640)

  await expect(loadKey(home)).rejects.toThrow(`Others can read ${file(home)}: run chmod 600`)
})

test('removing says whether there was a key', async () => {
  const home = tempDirectory()
  expect(await removeKey(home)).toBe(false)
  await saveKey(home, KEY, '2026-12-30')

  expect(await removeKey(home)).toBe(true)
  expect(existsSync(file(home))).toBe(false)
  expect(await loadKey(home)).toBeUndefined()
})

test('the choice of /model is kept apart, and does not touch the key', async () => {
  const home = tempDirectory()
  await saveKey(home, KEY, '2026-12-30')

  await saveSettings(home, { model: 'global.amazon.ergo-1.0' })

  expect(await loadKey(home)).toEqual(SAVED)
  expect(readFileSync(join(folder(home), 'settings.json'), 'utf8')).not.toContain(KEY)
})

const LEFT = 'credentials-0b1c2d3e-0000-4000-8000-000000000000.key'

test.each([
  ['saving', async (home: string) => saveKey(home, KEY, '2026-12-30'), ['credentials.json', 'notes.key']],
  ['removing', async (home: string) => void (await removeKey(home)), ['notes.key']],
])('%s removes what a save that was killed left', async (_, act, left) => {
  const home = tempDirectory()
  write(home, `.xsidian-shell/${LEFT}`, KEY)
  const before = new Date(Date.now() - 2 * 60_000)
  utimesSync(join(folder(home), LEFT), before, before)
  write(home, '.xsidian-shell/notes.key', 'of the person')

  await act(home)

  expect(readdirSync(folder(home)).sort()).toEqual(left)
})

test('removing says there was a key when only one that was left is there', async () => {
  const home = tempDirectory()
  write(home, `.xsidian-shell/${LEFT}`, KEY)

  expect(await removeKey(home)).toBe(true)
})

test.each([
  [0o777, 0o755],
  [0o775, 0o755],
  [0o770, 0o750],
  [0o722, 0o700],
])('saving in a folder of mode %o takes from others the writing in it', async (before, after) => {
  const home = tempDirectory()
  mkdirSync(folder(home))
  chmodSync(folder(home), before)

  await saveKey(home, KEY, '2026-12-30')

  expect([mode(folder(home)), mode(file(home))]).toEqual([after, 0o600])
})

test('two that save at once do not take from each other what they are writing', async () => {
  const home = tempDirectory()

  await Promise.all(Array.from({ length: 40 }, (_, index) => saveKey(home, `${KEY}${index}`, '2026-12-30')))

  expect((await loadKey(home))?.key).toStartWith(KEY)
  expect(readdirSync(folder(home))).toEqual(['credentials.json'])
})

test('a linked folder with no key in it is no trouble for who never logged in', async () => {
  const home = tempDirectory()
  symlinkSync(tempDirectory(), folder(home))

  expect(await loadKey(home)).toBeUndefined()
  expect(await removeKey(home)).toBe(false)
  await expect(saveKey(home, KEY, '2026-12-30')).rejects.toThrow('is not a folder')
})
