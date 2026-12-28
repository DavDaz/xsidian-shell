import { expect, test } from 'bun:test'
import { triage, type TriageInput } from '../src/core/phases/triage.ts'
import type { FileListing } from '../src/core/project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

function listing(overrides: Partial<FileListing> = {}): FileListing {
  return { files: ['web/app.tsx', 'api/server.ts'], total: 2, hidden: 0, excluded: 0, truncated: false, ...overrides }
}

function input(overrides: Partial<TriageInput> = {}): TriageInput {
  return { listing: listing(), context: '', answers: [], explorations: [], maxTurns: 4, ...overrides }
}

async function sent(overrides: Partial<TriageInput> = {}, request = 'add a budgets screen') {
  const { runner, requests } = fakeRunner(triageData())
  await triage(runner, request, input(overrides))
  return requests[0]!
}

test('returns the triage and the tokens', async () => {
  const { runner } = fakeRunner(triageData())

  expect(await triage(runner, 'add an alias', input())).toEqual({ data: triageData(), tokens: FAKE_TOKENS, turns: 3 })
})

test('runs on one agent that may read, with the turn limit', async () => {
  const request = await sent({ maxTurns: 3 })

  expect([request.access, request.maxTurns]).toEqual(['read', 3])
})

test('sends the request, the context and the file names', async () => {
  const { prompt } = await sent({ context: 'uses tabs' })

  expect(prompt).toContain('add a budgets screen')
  expect(prompt).toContain('uses tabs')
  expect(prompt).toContain('web/app.tsx\napi/server.ts')
  expect(prompt).not.toContain('not shown')
})

test('says when the file list was cut', async () => {
  const { prompt } = await sent({ listing: listing({ total: 50, truncated: true }) })

  expect(prompt).toContain('48 more files not shown')
})

test('sends the answers and the findings of an earlier step', async () => {
  const { prompt } = await sent({
    answers: [{ question: 'Which screen?', answer: 'budgets' }],
    explorations: [
      { focus: 'routes', finding: { summary: 'One router', files: [], conventions: [], questions: ['CSV?'] } },
      { focus: 'broken', error: 'throttled' },
    ],
  })

  expect(prompt).toContain('Which screen?')
  expect(prompt).toContain('budgets')
  expect(prompt).toContain('One router')
  expect(prompt).toContain('CSV?')
  expect(prompt).not.toContain('throttled')
})

test('gives the tools only what the prompt left of the reading budget', async () => {
  const short = await sent()
  const long = await sent({ context: 'x'.repeat(6_000) })

  expect(short.readBudget).toBe(40_000 - short.prompt.length)
  expect(short.readBudget! - long.readBudget!).toBeGreaterThan(6_000)
})

test('keeps the file names to a quarter of the budget', async () => {
  const files = Array.from({ length: 2000 }, (_, index) => `web/screens/a-rather-long-screen-name-${index}.tsx`)
  const { prompt, readBudget } = await sent({ listing: listing({ files, total: 2000 }) })

  expect(prompt).toContain('web/screens/ (2000 files)')
  expect(readBudget).toBeGreaterThan(29_000)
})

test('explains how to size a request and what is high risk', async () => {
  const { instructions } = await sent()

  expect(instructions).toContain('git diff')
  expect(instructions).toContain('6.')
})

test('says what is not a high risk, and when a doubtful case counts', async () => {
  const { instructions } = await sent()

  for (const part of [
    'cannot be rebuilt',
    'Not saving new records',
    'Not adding a flag, command or optional field, nor a change that was requested',
    'unrequested behavior also uses does count',
    'only when a short look cannot tell whether one of 1 to 5 applies',
  ]) {
    expect(instructions).toContain(part)
  }
})

test('tells the agent how many turns it can read', async () => {
  expect((await sent({ maxTurns: 4 })).instructions).toContain('2 turns')
})

test.each([
  ['an unknown intent', { intent: 'chat' }],
  ['four focuses', { focuses: ['a', 'b', 'c', 'd'] }],
  ['a risk outside the list', { risks: [{ item: 7, reason: 'x' }] }],
  ['five options', { openQuestions: [{ question: 'q', options: ['a', 'b', 'c', 'd', 'e'] }] }],
])('rejects %s', async (_, invalid) => {
  expect(triage(fakeRunner({ ...triageData(), ...invalid }).runner, 'x y', input())).rejects.toThrow()
})

test('says that a product decision does not make a request unclear', async () => {
  expect((await sent()).instructions).toContain('is not unclear')
})

test('asks for options with a recommendation, and settles a decision the person cannot make', async () => {
  const { instructions } = await sent()

  expect(instructions).toContain('2 to 4 options')
  expect(instructions).toContain('recommended')
  expect(instructions).toContain('do not know')
})

test('asks for the language of the request, and keeps the reason of a risk in English', async () => {
  const { instructions } = await sent()

  expect(instructions).toContain('in the language of their request')
  expect(instructions).toContain('the reason of each risk is in English')
  expect(instructions).not.toContain('Answer in English')
})
