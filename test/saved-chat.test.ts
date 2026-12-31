import { expect, test } from 'bun:test'
import { SavedChat } from '../src/core/saved-chat.ts'

const at = { head: 'abc', branch: 'main', hashes: [{ file: 'a.ts', hash: '123' }] }
const saved: SavedChat = {
  words: { said: ['add it'], lastMessage: 'add it', wanted: [], decided: [{ question: 'Which format?', answer: 'CSV' }], note: 'Since your last message.', ...at },
  changes: {
    stamp: 'two',
    seen: ['one'],
    pending: ['a.ts'],
    theirs: [],
    byChecks: [],
    unjudged: [{ item: 2, reason: 'permissions' }],
    unreviewed: ['a.ts'],
    moved: false,
    broken: false,
    blocked: { files: ['a.ts'], problems: '- a.ts: No owner check' },
    last: { status: 'rejected', commit: 'feat: two', review: 'rejected' },
    ...at,
  },
}

test('the state of a chat is plain data that comes back as it was', () => {
  expect(SavedChat.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved)
})

test('what a new chat or a repository without commits lacks is optional', () => {
  const { note: _, head: __, branch: ___, ...words } = saved.words
  const { blocked: ____, last: _____, head: ______, branch: _______, ...changes } = saved.changes
  const bare = { words, changes }

  expect(SavedChat.safeParse(bare).success).toBe(true)
})

const inWords = (more: object) => ({ ...saved, words: { ...saved.words, ...more } })
const inChanges = (more: object) => ({ ...saved, changes: { ...saved.changes, ...more } })

test.each([
  ['an unknown field', { ...saved, approved: true }],
  ['a missing half', { words: saved.words }],
  ['an unknown field of the words', inWords({ approved: true })],
  ['a missing field', inChanges({ broken: undefined })],
  ['an unknown field of the last change', inChanges({ last: { status: 'verified', diff: '' } })],
  ['a status that does not exist', inChanges({ last: { status: 'approved' } })],
  ['a risk outside the list', inChanges({ unjudged: [{ item: 9, reason: 'x' }] })],
  ['an unknown field of what is blocked', inChanges({ blocked: { files: [], problems: '', fixed: true } })],
])('rejects %s', (_, data) => {
  expect(SavedChat.safeParse(data).success).toBe(false)
})
