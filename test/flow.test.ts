import { expect, test } from 'bun:test'
import { runFlow } from '../src/core/flow.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'

test('classifies, reviews each focus and saves the findings', async () => {
  const classifier = fakeRunner({ area: 'backend', focuses: ['routes'] })
  const reviewer = fakeRunner({ summary: 'ok', files: [], conventions: [], questions: [] })
  const saved: unknown[] = []

  const result = await runFlow(
    {
      project: fakeProject(),
      classifier: classifier.runner,
      reviewer: reviewer.runner,
      reviewTurns: 15,
      saveFindings: async (findings) => {
        saved.push(findings)
        return '/repo/.xsidian/tasks/1/findings.json'
      },
    },
    'add an endpoint',
  )

  expect(classifier.requests[0]?.prompt).toContain('src/a.ts')
  expect(reviewer.requests[0]?.prompt).toContain('routes')
  expect(saved).toEqual([{ request: 'add an endpoint', classification: result.classification, reviews: result.reviews }])
  expect(result.findingsPath).toBe('/repo/.xsidian/tasks/1/findings.json')
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 2)
})
