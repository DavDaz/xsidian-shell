import { expect, test } from 'bun:test'
import { SavedChat } from '../src/core/saved-chat.ts'

const saved: SavedChat = {
  said: ['add it'],
  lastMessage: 'add it',
  wanted: [],
  decided: [{ question: 'Which format?', answer: 'CSV' }],
  note: 'Since your last message.',
  pending: ['a.ts'],
  theirs: [],
  byChecks: [],
  unjudged: [{ item: 2, reason: 'permissions' }],
  unreviewed: ['a.ts'],
  broken: false,
  blocked: { files: ['a.ts'], problems: '- a.ts: No owner check' },
  last: { status: 'rejected', commit: 'feat: two', review: 'rejected' },
  head: 'abc',
  branch: 'main',
  hashes: [{ file: 'a.ts', hash: '123' }],
}

test('the state of a chat is plain data that comes back as it was', () => {
  expect(SavedChat.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved)
})

test('what a new chat or a repository without commits lacks is optional', () => {
  const { note: _, blocked: __, last: ___, head: ____, branch: _____, ...bare } = saved

  expect(SavedChat.safeParse(bare).success).toBe(true)
})

test.each([
  ['an unknown field', { ...saved, approved: true }],
  ['a missing field', { ...saved, broken: undefined }],
  ['an unknown field of the last change', { ...saved, last: { status: 'verified', diff: '' } }],
  ['a status that does not exist', { ...saved, last: { status: 'approved' } }],
  ['a risk outside the list', { ...saved, unjudged: [{ item: 9, reason: 'x' }] }],
  ['an unknown field of what is blocked', { ...saved, blocked: { files: [], problems: '', fixed: true } }],
])('rejects %s', (_, data) => {
  expect(SavedChat.safeParse(data).success).toBe(false)
})
