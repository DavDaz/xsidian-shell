import { expect, test } from 'bun:test'
import { classify } from '../src/core/phases/classify.ts'
import type { FileListing } from '../src/core/project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'

const reply = { area: 'frontend', focuses: ['existing screens'] }

function listing(overrides: Partial<FileListing> = {}): FileListing {
  return { files: ['web/app.tsx', 'api/server.ts'], total: 2, hidden: 0, excluded: 0, truncated: false, ...overrides }
}

test('returns the classification and the tokens', async () => {
  const { runner } = fakeRunner(reply)

  expect(await classify(runner, listing(), 'add a screen')).toEqual({
    data: { area: 'frontend', focuses: ['existing screens'] },
    tokens: FAKE_TOKENS,
  })
})

test('sends the request and the file list', async () => {
  const { runner, requests } = fakeRunner(reply)
  await classify(runner, listing(), 'add a budgets screen')

  expect(requests).toHaveLength(1)
  expect(requests[0]?.prompt).toContain('add a budgets screen')
  expect(requests[0]?.prompt).toContain('web/app.tsx\napi/server.ts')
  expect(requests[0]?.prompt).not.toContain('not shown')
})

test('says when the file list was cut', async () => {
  const { runner, requests } = fakeRunner(reply)
  await classify(runner, listing({ total: 50, truncated: true }), 'x y')

  expect(requests[0]?.prompt).toContain('48 more files not shown')
})

test.each([
  ['an unknown area', { area: 'mobile', focuses: ['a'] }],
  ['no focus', { area: 'both', focuses: [] }],
  ['four focuses', { area: 'both', focuses: ['a', 'b', 'c', 'd'] }],
  ['an empty focus', { area: 'both', focuses: [''] }],
])('rejects %s', async (_, invalid) => {
  expect(classify(fakeRunner(invalid).runner, listing(), 'x y')).rejects.toThrow()
})
