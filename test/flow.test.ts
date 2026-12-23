import { expect, test } from 'bun:test'
import { runFlow } from '../src/core/flow.ts'
import type { Project } from '../src/core/project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'

const project: Project = {
  root: '/repo',
  list: async () => ({ files: ['src/a.ts'], total: 1, hidden: 0, excluded: 0, truncated: false }),
  search: async () => ({ matches: [], truncated: false }),
  read: async (path) => ({ path, text: '', truncated: false }),
}

test('classifies the request with the files of the project', async () => {
  const { runner, requests } = fakeRunner({ area: 'backend', focuses: ['routes'] })

  expect(await runFlow({ project, runner }, 'add an endpoint')).toEqual({
    classification: { area: 'backend', focuses: ['routes'] },
    tokens: FAKE_TOKENS,
  })
  expect(requests[0]?.prompt).toContain('src/a.ts')
})
