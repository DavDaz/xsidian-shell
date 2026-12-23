import { expect, test } from 'bun:test'
import type { AgentRunner } from '../src/core/agent-runner.ts'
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
    run: (request) => (request.prompt.includes('broken') ? Promise.reject(new Error('throttled')) : runner.run(request)),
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

test('keeps the other reviewers when one fails, and adds up their tokens', async () => {
  const { reviews, tokens } = await reviewAll(partlyBroken(), fakeProject(), 'x y', ['a', 'broken', 'c'], 5)

  expect(reviews.map((review) => review.focus)).toEqual(['a', 'broken', 'c'])
  expect(reviews.map((review) => review.error)).toEqual([undefined, 'throttled', undefined])
  expect(tokens).toEqual({ input: FAKE_TOKENS.input * 2, output: FAKE_TOKENS.output * 2, total: FAKE_TOKENS.total * 2 })
})

test('stops when every reviewer fails', async () => {
  expect(reviewAll(partlyBroken(), fakeProject(), 'x y', ['broken one', 'broken two'], 5)).rejects.toThrow(
    'Every reviewer failed',
  )
})
