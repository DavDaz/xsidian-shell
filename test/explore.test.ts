import { expect, test } from 'bun:test'
import type { AgentRunner } from '../src/core/agent-runner.ts'
import { AgentError } from '../src/core/errors.ts'
import { exploreAll } from '../src/core/phases/explore.ts'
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

test('runs one explorer per focus with read access and the turn limit', async () => {
  const { runner, requests } = fakeRunner(finding)
  await exploreAll(runner, fakeProject(), 'add a screen', ['routes', 'styles'], 7)

  expect(requests.map((request) => [request.access, request.maxTurns])).toEqual([['read', 7], ['read', 7]])
  expect(requests[0]?.prompt).toContain('add a screen')
  expect(requests[0]?.prompt).toContain('routes')
  expect(requests[1]?.prompt).toContain('styles')
})

test('starts every explorer before any of them finishes', async () => {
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

  const { explorations } = await exploreAll(slow, fakeProject(), 'x y', ['a', 'b', 'c'], 5)
  expect(explorations).toHaveLength(3)
})

test('marks cited files that do not exist', async () => {
  const cited = { ...finding, files: [{ path: 'src/a.ts', reason: 'real' }, { path: 'src/ghost.ts', reason: 'invented' }] }
  const { explorations } = await exploreAll(fakeRunner(cited).runner, fakeProject(), 'x y', ['a'], 5)

  expect(explorations[0]?.finding?.files.map((file) => file.exists)).toEqual([true, false])
})

test('keeps the other explorers when one fails, and counts what every one spent', async () => {
  const { explorations, tokens } = await exploreAll(partlyBroken(), fakeProject(), 'x y', ['a', 'broken', 'c'], 5)

  expect(explorations.map((exploration) => exploration.focus)).toEqual(['a', 'broken', 'c'])
  expect(explorations.map((exploration) => exploration.error)).toEqual([undefined, 'throttled', undefined])
  expect(tokens).toEqual({ input: 30, output: 15, total: 45, cached: 12, cacheWrite: 0 })
})

test('stops when every explorer fails', async () => {
  expect(exploreAll(partlyBroken(), fakeProject(), 'x y', ['broken one', 'broken two'], 5)).rejects.toThrow(
    'Every explorer failed',
  )
})

test('keeps what was spent when every explorer fails', async () => {
  const error = await exploreAll(partlyBroken(), fakeProject(), 'x y', ['broken'], 5).catch((thrown: unknown) => thrown)

  expect(error).toBeInstanceOf(AgentError)
  expect((error as AgentError).tokens).toEqual(FAKE_TOKENS)
})

test('gives every explorer the project context', async () => {
  const { runner, requests } = fakeRunner(finding)
  await exploreAll(runner, fakeProject(), 'x y', ['a', 'b'], 5, 'uses tabs')

  expect(requests.map((request) => request.prompt.includes('uses tabs'))).toEqual([true, true])
})

test('tells the explorer how many turns it can read and how long the report is', async () => {
  const { runner, requests } = fakeRunner(finding)
  await exploreAll(runner, fakeProject(), 'x y', ['a'], 15)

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
  const { explorations } = await exploreAll(fakeRunner(long).runner, fakeProject(), 'x y', ['a'], 5)
  const found = explorations[0]?.finding

  expect([found?.files.length, found?.conventions.length, found?.questions.length]).toEqual([8, 5, 3])
})

// What an explorer reads is sent again on every turn, so it is the main cost.
test('gives each explorer a reading budget of 40,000 characters', async () => {
  const { runner, requests } = fakeRunner(finding)
  await exploreAll(runner, fakeProject(), 'x y', ['a'], 5)

  expect(requests[0]?.readBudget).toBe(40_000)
})

test('gives every explorer the file names', async () => {
  const { runner, requests } = fakeRunner(finding)
  await exploreAll(runner, fakeProject(['src/routes.ts', 'web/styles.css']), 'x y', ['a'], 5)

  expect(requests[0]?.prompt).toContain('src/routes.ts\nweb/styles.css')
})

test('asks each explorer for the language of the request', async () => {
  const { runner, requests } = fakeRunner(finding)
  await exploreAll(runner, fakeProject(), 'x y', ['a'], 5)

  expect(requests[0]?.instructions).toContain('in the language of their request')
  expect(requests[0]?.instructions).not.toContain('Answer in English')
})
