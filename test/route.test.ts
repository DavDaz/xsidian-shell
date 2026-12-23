import { expect, test } from 'bun:test'
import { route, type Progress, type Route } from '../src/core/route.ts'
import type { Triage } from '../src/core/schemas.ts'
import { triageData } from './triage-data.ts'

const fresh = { clarified: false, explored: false, decided: false }
const question = { question: 'CSV or XLSX?', options: ['CSV', 'XLSX'] }

test.each<[string, Partial<Triage>, Progress, Route['name']]>([
  ['an unclear request', { intent: 'unclear' }, fresh, 'clarify'],
  ['a request still unclear after one question', { intent: 'unclear' }, { ...fresh, clarified: true }, 'stop'],
  ['code not understood', { evidence: 'needs_exploration' }, fresh, 'explore'],
  ['a question', { intent: 'question' }, fresh, 'answer'],
  ['an open decision', { openQuestions: [question] }, fresh, 'ask'],
  ['a change resumable from the diff', {}, fresh, 'small'],
  ['a change that is not resumable', { resumable: false }, fresh, 'large'],
])('%s', (_, data, done, expected) => {
  expect(route(triageData(data), done).name).toBe(expected)
})

// The first line that applies wins.
test.each<[string, Partial<Triage>, Route['name']]>([
  ['unclear over exploring', { intent: 'unclear', evidence: 'needs_exploration' }, 'clarify'],
  ['exploring over answering', { intent: 'question', evidence: 'needs_exploration' }, 'explore'],
  ['answering over asking', { intent: 'question', openQuestions: [question] }, 'answer'],
  ['asking over size', { resumable: false, openQuestions: [question] }, 'ask'],
])('prefers %s', (_, data, expected) => {
  expect(route(triageData(data), fresh).name).toBe(expected)
})

test('explores only once, then follows the other fields', () => {
  const data = triageData({ evidence: 'needs_exploration' })

  expect(route(data, { ...fresh, explored: true }).name).toBe('small')
})

test('does not ask again once decided', () => {
  const data = triageData({ openQuestions: [question], resumable: false })

  expect(route(data, { ...fresh, decided: true }).name).toBe('large')
})

test('every route says why it was taken', () => {
  expect(route(triageData({}), fresh).reason).toContain('diff')
})

test('a change across two layers is large, even if it could be resumed', () => {
  const chosen = route(triageData({ layers: ['database', 'API'] }), fresh)

  expect(chosen.name).toBe('large')
  expect(chosen.reason).toContain('database, API')
})

test('one layer stays small', () => {
  expect(route(triageData({ layers: ['API'] }), fresh).name).toBe('small')
})
