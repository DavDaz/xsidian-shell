import { expect, test } from 'bun:test'
import type { AgentRunner } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { reviewAll } from '../src/core/phases/review.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'

const finding = {
  summary: 'Reports live in one controller',
  files: [{ path: 'src/a.ts', reason: 'the controller' }],
  conventions: ['one module per feature'],
  questions: [],
}

/** Fails for the focuses that contain "broken", answers the rest. */
function partlyBroken(): AgentRunner {
  const { runner } = fakeRunner(finding)
  return {
    run: (request) => (request.prompt.includes('broken') ? Promise.reject(new AgentError('throttled', FAKE_TOKENS)) : runner.run(request)),
  }
}

test('runs one reviewer per focus with read access and the turn limit', async () => {
  const { runner, requests } = fakeRunner(finding)
  await reviewAll(runner, fakeProject(), 'add a screen', ['routes', 'styles'], 7)

  expect(requests.map((request) => [request.access, request.maxTurns])).toEqual([['read', 7], ['read', 7]])
  expect(requests[0]?.prompt).toContain('add a screen')
  expect(requests[0]?.prompt).toContain('routes')
  expect(requests[1]?.prompt).toContain('styles')
})

test('starts every reviewer before any of them finishes', async () => {
  let started = 0
  const gate = Promise.withResolvers<void>()
  const { runner } = fakeRunner(finding)
  const slow: AgentRunner = {
    async run(request) {
      if (++started === 3) gate.resolve()
      await gate.promise
      return runner.run(request)
    },
  }

  const { reviews } = await reviewAll(slow, fakeProject(), 'x y', ['a', 'b', 'c'], 5)
  expect(reviews).toHaveLength(3)
})

test('marks cited files that do not exist', async () => {
  const cited = { ...finding, files: [{ path: 'src/a.ts', reason: 'real' }, { path: 'src/ghost.ts', reason: 'invented' }] }
  const { reviews } = await reviewAll(fakeRunner(cited).runner, fakeProject(), 'x y', ['a'], 5)

  expect(reviews[0]?.finding?.files.map((file) => file.exists)).toEqual([true, false])
})

test('keeps the other reviewers when one fails, and counts what every one spent', async () => {
  const { reviews, tokens } = await reviewAll(partlyBroken(), fakeProject(), 'x y', ['a', 'broken', 'c'], 5)

  expect(reviews.map((review) => review.focus)).toEqual(['a', 'broken', 'c'])
  expect(reviews.map((review) => review.error)).toEqual([undefined, 'throttled', undefined])
  expect(tokens).toEqual({ input: 30, output: 15, total: 45, cached: 12 })
})

test('stops when every reviewer fails', async () => {
  expect(reviewAll(partlyBroken(), fakeProject(), 'x y', ['broken one', 'broken two'], 5)).rejects.toThrow(
    'Every reviewer failed',
  )
  expect(reviewAll(partlyBroken(), fakeProject(), 'x y', ['broken one', 'broken two'], 5)).rejects.toThrow('30 tokens')
})

test('tells the reviewer how many turns it can read and how long the report is', async () => {
  const { runner, requests } = fakeRunner(finding)
  await reviewAll(runner, fakeProject(), 'x y', ['a'], 15)

  expect(requests[0]?.instructions).toContain('13 turns')
  expect(requests[0]?.instructions).toContain('8 files')
})

test('cuts a report that is too long instead of asking again', async () => {
  const long = {
    summary: 's',
    files: Array.from({ length: 20 }, () => ({ path: 'src/a.ts', reason: 'r' })),
    conventions: Array(20).fill('c'),
    questions: Array(20).fill('q'),
  }
  const { reviews } = await reviewAll(fakeRunner(long).runner, fakeProject(), 'x y', ['a'], 5)
  const found = reviews[0]?.finding

  expect([found?.files.length, found?.conventions.length, found?.questions.length]).toEqual([8, 5, 3])
})
