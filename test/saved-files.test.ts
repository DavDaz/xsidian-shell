import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { openConversations } from '../src/adapters/conversations.ts'
import { tempDirectory } from './temp-repo.ts'

const DAY = 86_400_000
const ROOT = '/work/project'
const Body = z.strictObject({ said: z.array(z.string()), deep: z.unknown().optional() })

const top = (home: string) => join(home, '.xsidian-shell')
const all = (home: string) => join(top(home), 'conversations')
const mode = (path: string) => statSync(path).mode & 0o777

/** A clock that moves a second each time it is read, so no two saves are of the same moment. */
function clock(from = Date.parse('2026-12-01T00:00:00Z')) {
  let time = from
  return { now: () => new Date((time += 1000)), set: (to: number) => void (time = to), at: () => time }
}

function open(home = tempDirectory(), root = ROOT, time = clock()) {
  return { home, time, store: openConversations({ home, root, body: Body, now: time.now }) }
}

/** The files of every project, in full. */
const files = (home: string) =>
  existsSync(all(home)) ? readdirSync(all(home)).flatMap((folder) => readdirSync(join(all(home), folder)).map((name) => join(all(home), folder, name))) : []
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

let umask = 0
beforeEach(() => void (umask = process.umask(0)))
afterEach(() => void process.umask(umask))

test('with nothing saved there is nothing, and listing writes nothing', async () => {
  const { home, store } = open()

  expect(await store.list()).toEqual({ saved: [], broken: [] })
  expect(await store.tidy()).toBe(0)
  expect(existsSync(top(home))).toBe(false)
})

test('saves a file only the user can read, in folders only they can open', async () => {
  const { home, store } = open()

  await store.save('first words', { said: ['hello'] })

  const [file] = files(home)
  const { saved, broken } = await store.list()
  expect(broken).toEqual([])
  expect(saved).toEqual([{ id: saved[0]!.id, title: 'first words', savedAt: '2026-12-01T00:00:01.000Z' }])
  expect(read(file!)).toEqual({ version: 1, id: saved[0]!.id, root: ROOT, savedAt: saved[0]!.savedAt, title: 'first words', body: { said: ['hello'] } })
  expect(file).toEndWith(`/${saved[0]!.id}.json`)
  expect([top(home), all(home), dirname(file!), file!].map(mode)).toEqual([0o700, 0o700, 0o700, 0o600])
})

test('goes on writing the same file, and each project has its own', async () => {
  const { home, store } = open()
  const other = open(home, '/work/other').store

  await store.save('one', { said: ['a'] })
  await store.save('one', { said: ['a', 'b'] })
  await other.save('two', { said: ['c'] })

  expect(files(home)).toHaveLength(2)
  expect((await store.list()).saved.map(({ title }) => title)).toEqual(['one'])
  expect((await other.list()).saved.map(({ title }) => title)).toEqual(['two'])
})

test('lists the newest first', async () => {
  const { store } = open()
  for (const title of ['one', 'two', 'three']) {
    await store.save(title, { said: [] })
    store.startNew()
  }

  expect((await store.list()).saved.map(({ title }) => title)).toEqual(['three', 'two', 'one'])
})

test('a file someone else wrote since is left alone, and it goes on in a new one', async () => {
  const { home, store } = open()
  const second = open(home, ROOT, clock(Date.parse('2026-12-02T00:00:00Z'))).store
  await store.save('mine', { said: ['a'] })
  const id = (await store.list()).saved[0]!.id
  await second.open(id)
  await second.save('theirs', { said: ['a', 'b'] })
  const theirs = readFileSync(files(home)[0]!, 'utf8')

  await store.save('mine again', { said: ['a', 'c'] })

  expect(files(home)).toHaveLength(2)
  expect(readFileSync(files(home).find((path) => path.endsWith(`${id}.json`))!, 'utf8')).toBe(theirs)
  expect((await store.list()).saved.map(({ title }) => title).sort()).toEqual(['mine again', 'theirs'])
})

test('opening one gives its body and makes it the file in course', async () => {
  const { home, store } = open()
  await store.save('old', { said: ['a'] })
  const later = open(home, ROOT, clock(Date.parse('2026-12-02T00:00:00Z'))).store
  const id = (await later.list()).saved[0]!.id

  expect(await later.open(id)).toEqual({ said: ['a'] })
  await later.save('old', { said: ['a', 'b'] })

  expect(files(home)).toHaveLength(1)
  expect(await later.open(id)).toEqual({ said: ['a', 'b'] })
})

test('after /new the next save uses another file, also with saves still going', async () => {
  const { home, store } = open()

  const first = store.save('one', { said: ['a'] })
  const again = store.save('one', { said: ['a', 'b'] })
  store.startNew()
  const next = store.save('two', { said: ['c'] })
  await Promise.all([first, again, next])

  expect(files(home).map((path) => read(path).body.said).sort()).toEqual([['a', 'b'], ['c']])
})

test('quick saves do not cross, and each keeps what it was given', async () => {
  const { home, store } = open()
  const body = { said: [] as string[] }

  await Promise.all(
    Array.from({ length: 10 }, (_, index) => {
      body.said.push(String(index))
      return store.save(`title ${index}`, body)
    }),
  )

  expect(files(home)).toHaveLength(1)
  expect(read(files(home)[0]!).body.said).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
})

test('a save that fails does not stop the ones after it', async () => {
  const { home, store } = open()
  writeFileSync(top(home), 'in the way')

  await expect(store.save('one', { said: [] })).rejects.toThrow('is not a folder')
  rmSync(top(home))
  await store.save('two', { said: [] })

  expect(files(home)).toHaveLength(1)
})

test('removing the file in course makes the next save start another', async () => {
  const { home, store } = open()
  await store.save('one', { said: ['a'] })
  const id = (await store.list()).saved[0]!.id

  await store.remove(id)
  expect(files(home)).toEqual([])
  await store.save('one', { said: ['a', 'b'] })

  expect(files(home)).toHaveLength(1)
  expect(files(home)[0]).not.toContain(id)
})

test('removing another one keeps the file in course', async () => {
  const { home, store } = open()
  await store.save('one', { said: [] })
  const id = (await store.list()).saved[0]!.id
  store.startNew()
  await store.save('two', { said: [] })

  await store.remove(id)
  await store.save('two', { said: ['b'] })

  expect(files(home)).toHaveLength(1)
  expect(read(files(home)[0]!).body.said).toEqual(['b'])
})

test.each(['../outside', '..', '', 'a/b', `${'0'.repeat(8)}-0000-4000-8000-000000000000/../../../outside`])('an id that is not one is refused: %p', async (id) => {
  const { home, store } = open()
  await store.save('one', { said: [] })
  const outside = join(all(home), 'outside.json')
  writeFileSync(outside, 'kept')

  await expect(store.open(id)).rejects.toThrow('is not the id of a saved conversation')
  await expect(store.remove(id)).rejects.toThrow('is not the id of a saved conversation')
  expect(readFileSync(outside, 'utf8')).toBe('kept')
})

const ID = '0b1c2d3e-0000-4000-8000-000000000000'
const envelope = (changes: object = {}) =>
  JSON.stringify({ version: 1, id: ID, root: ROOT, savedAt: '2026-01-01T00:00:00.000Z', title: 'old', body: { said: [] }, ...changes })

test.each([
  ['is not JSON', '{'],
  ['is of another version', envelope({ version: 2 })],
  ['has a field it does not know', envelope({ more: true })],
  ['has a body it does not know', envelope({ body: { said: 'no' } })],
  ['is of another id', envelope({ id: '0b1c2d3e-0000-4000-8000-000000000001' })],
  ['is of another project', envelope({ root: '/work/other' })],
])('a file that %s is said, and neither opened, overwritten nor tidied away', async (_, content) => {
  const { home, store, time } = open()
  await store.save('good', { said: [] })
  const broken = join(dirname(files(home)[0]!), `${ID}.json`)
  writeFileSync(broken, content)
  time.set(Date.parse('2026-12-31T00:00:00Z') + 60 * DAY)
  store.startNew()

  const listed = await store.list()
  expect(listed.broken).toEqual([broken])
  expect(listed.saved.map(({ title }) => title)).toEqual(['good'])
  await expect(store.open(ID)).rejects.toThrow(broken)
  await store.save('next', { said: [] })
  await store.tidy()

  expect(readFileSync(broken, 'utf8')).toBe(content)
})

test('writes nothing through a link, and reads through none', async () => {
  const { home, store } = open()
  const elsewhere = tempDirectory()
  symlinkSync(elsewhere, top(home))

  await expect(store.save('one', { said: [] })).rejects.toThrow('is not a folder')
  expect(await store.list()).toEqual({ saved: [], broken: [] })
  expect(readdirSync(elsewhere)).toEqual([])

  rmSync(top(home))
  mkdirSync(top(home))
  symlinkSync(elsewhere, all(home))
  await expect(store.save('one', { said: [] })).rejects.toThrow('is not a folder')
  await expect(store.list()).rejects.toThrow('is not a folder')
  await expect(store.tidy()).rejects.toThrow('is not a folder')
  expect(readdirSync(elsewhere)).toEqual([])
})

test('a link where the file in course was is not followed', async () => {
  const { home, store } = open()
  await store.save('one', { said: [] })
  const [file] = files(home)
  const elsewhere = join(tempDirectory(), 'elsewhere')
  writeFileSync(elsewhere, readFileSync(file!))
  rmSync(file!)
  symlinkSync(elsewhere, file!)
  const before = readFileSync(elsewhere, 'utf8')

  await store.save('two', { said: ['b'] })

  expect(readFileSync(elsewhere, 'utf8')).toBe(before)
  expect(lstatSync(file!).isSymbolicLink()).toBe(true)
  expect((await store.list()).broken).toEqual([file!])
  expect((await store.list()).saved.map(({ title }) => title)).toEqual(['two'])
})

test('a folder others can write to loses that permission', async () => {
  const { home, store } = open()
  await store.save('one', { said: [] })
  const project = dirname(files(home)[0]!)
  chmodSync(top(home), 0o775)
  chmodSync(all(home), 0o777)
  chmodSync(project, 0o775)

  await store.save('one', { said: [] })

  expect([top(home), all(home), project].map(mode)).toEqual([0o755, 0o700, 0o700])
})

test('takes out what has the shape of a key, wherever it is, and nothing else', async () => {
  const { home, store } = open()
  const long = 'A1b2'.repeat(8)
  const keys = [`ABSK${long}`, `bedrock-api-key-${long}`, `AWS_BEARER_TOKEN_BEDROCK="${long}"`]
  const others = 'ABSK <key> AWS_BEARER_TOKEN_BEDROCK=$KEY "quoted" \\ ñ\n'

  await store.save(`use ${keys[0]} now`, {
    said: [`${keys[1]} and ${keys[0]}, ${keys[0]}`, others],
    deep: { list: [[{ line: `export ${keys[2]}`, count: 3, on: true, none: null }]], [keys[0]!]: 'named' },
  })

  expect(read(files(home)[0]!)).toMatchObject({ title: 'use [API key] now' })
  expect(read(files(home)[0]!).body).toEqual({
    said: ['[API key] and [API key], [API key]', others],
    deep: { list: [[{ line: 'export AWS_BEARER_TOKEN_BEDROCK="[API key]"', count: 3, on: true, none: null }]], '[API key]': 'named' },
  })
  expect(readFileSync(files(home)[0]!, 'utf8')).not.toContain(long)
})

test('tidy keeps 30 days and at most 20 of the project, and never the one in course', async () => {
  const { home, store, time } = open()
  const start = time.at()
  const ids: string[] = []
  for (let index = 0; index < 23; index++) {
    time.set(start + index * DAY)
    await store.save(`title ${index}`, { said: [] })
    ids.push((await store.list()).saved[0]!.id)
    store.startNew()
  }
  await store.open(ids[0]!)
  time.set(start + 23 * DAY)

  expect(await store.tidy()).toBe(2)
  const titles = (await store.list()).saved.map(({ title }) => title)
  expect(titles).toHaveLength(21)
  expect(titles).toContain('title 0')
  expect(titles).not.toContain('title 1')
  expect(titles).not.toContain('title 2')

  // 40 days after the start, those saved before the 10th are over 30 days old.
  time.set(start + 40 * DAY)
  expect(await store.tidy()).toBe(7)
  expect((await store.list()).saved.map(({ title }) => title)).toEqual([...Array.from({ length: 13 }, (_, index) => `title ${22 - index}`), 'title 0'])
  expect(files(home)).toHaveLength(14)
})

test('the 30 days apply to every project, and emptied folders go', async () => {
  const home = tempDirectory()
  const old = open(home, '/work/old')
  await old.store.save('old', { said: [] })
  const oldFolder = dirname(files(home)[0]!)
  const mixed = open(home, '/work/mixed')
  await mixed.store.save('stale', { said: [] })
  mixed.store.startNew()
  mixed.time.set(Date.parse('2027-01-09T00:00:00Z'))
  await mixed.store.save('fresh', { said: [] })
  const { store, time } = open(home)
  time.set(Date.parse('2027-01-10T00:00:00Z'))

  expect(await store.tidy()).toBe(2)

  expect(existsSync(oldFolder)).toBe(false)
  expect((await mixed.store.list()).saved.map(({ title }) => title)).toEqual(['fresh'])
})

test('tidy removes what a killed save left, and no file it does not know', async () => {
  const { home, store } = open()
  await store.save('one', { said: [] })
  const project = dirname(files(home)[0]!)
  const left = join(project, 'save-0b1c2d3e-0000-4000-8000-000000000000.tmp')
  const writing = join(project, 'save-0b1c2d3e-0000-4000-8000-000000000001.tmp')
  const unknown = join(project, 'notes.txt')
  for (const path of [left, writing, unknown]) writeFileSync(path, 'x')
  const before = new Date(Date.now() - 2 * 60_000)
  utimesSync(left, before, before)
  utimesSync(unknown, before, before)

  expect(await store.tidy()).toBe(0)

  expect([left, writing, unknown].map((path) => existsSync(path))).toEqual([false, true, true])
  expect((await store.list()).broken).toEqual([])
})

test('one that is read becomes the file in course only once it is taken', async () => {
  const { home, store } = open()
  await store.save('one', { said: ['a'] })
  const first = store.current()!
  store.startNew()
  await store.save('two', { said: ['b'] })
  const second = store.current()!

  const held = await store.read(first)

  expect(held.body).toEqual({ said: ['a'] })
  expect(store.current()).toBe(second)
  held.take()
  await store.save('one', { said: ['a', 'c'] })
  expect(store.current()).toBe(first)
  expect(files(home)).toHaveLength(2)
})

test('tidy goes on with the other folders when one cannot be read, and says it', async () => {
  const home = tempDirectory()
  const folders: string[] = []
  for (const root of ['/work/one', '/work/two', '/work/three']) {
    await open(home, root).store.save(root, { said: [] })
    folders.push(files(home).map(dirname).find((folder) => !folders.includes(folder))!)
  }
  const { store, time } = open(home)
  time.set(Date.parse('2027-03-01T00:00:00Z'))
  const locked = [...folders].sort()[1]!
  chmodSync(locked, 0o000)

  try {
    await expect(store.tidy()).rejects.toThrow(locked)
  } finally {
    chmodSync(locked, 0o700)
  }

  expect(folders.filter((folder) => existsSync(folder))).toEqual([locked])
})
