import { expect, test } from 'bun:test'
import { runFlow, type FlowDependencies } from '../src/core/flow.ts'
import type { Question } from '../src/core/schemas.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

const finding = { summary: 'One router', files: [], conventions: [], questions: [] }
const format = { question: 'CSV or XLSX?', options: ['CSV', 'XLSX'] }

function setup(triages: unknown[], answer: (question: Question) => string | undefined = () => 'yes') {
  const triager = fakeRunner(...triages)
  const explorer = fakeRunner(finding)
  const asked: Question[] = []
  const saved: unknown[] = []
  const steps: string[] = []
  const dependencies: FlowDependencies = {
    project: fakeProject(['src/a.ts', 'README.md'], { 'README.md': 'uses tabs' }),
    triager: triager.runner,
    explorer: explorer.runner,
    limits: { triageTurns: 4, exploreTurns: 15 },
    ask: async (question) => {
      asked.push(question)
      return answer(question)
    },
    saveFindings: async (findings) => {
      saved.push(findings)
      return '/repo/.xsidian/tasks/1/findings.json'
    },
    onStep: (step) => steps.push(`${step.name} ${step.turns.join('+')}`),
  }

  return { dependencies, triager, explorer, asked, saved, steps }
}

test('a small change takes one triage and writes nothing', async () => {
  const { dependencies, triager, explorer, saved, steps } = setup([triageData()])

  const result = await runFlow(dependencies, 'add an alias')

  expect(result.route.name).toBe('small')
  expect(triager.requests[0]?.prompt).toContain('uses tabs')
  expect(triager.requests[0]?.prompt).toContain('src/a.ts')
  expect(triager.requests[0]?.maxTurns).toBe(4)
  expect([explorer.requests.length, saved.length, result.findingsPath]).toEqual([0, 0, undefined])
  expect(steps).toEqual(['triage 3'])
  expect(result.tokens).toEqual(FAKE_TOKENS)
})

test('explores each focus, saves the findings and triages again with them', async () => {
  const first = triageData({ evidence: 'needs_exploration', focuses: ['routes', 'styles'] })
  const { dependencies, triager, explorer, saved, steps } = setup([first, triageData()])

  const result = await runFlow(dependencies, 'add a screen')

  expect(explorer.requests.map((request) => request.maxTurns)).toEqual([15, 15])
  expect(explorer.requests[0]?.prompt).toContain('uses tabs')
  expect(triager.requests[1]?.prompt).toContain('One router')
  expect(saved).toEqual([{ request: 'add a screen', triage: first, explorations: result.explorations }])
  expect(result.findingsPath).toBe('/repo/.xsidian/tasks/1/findings.json')
  expect(steps).toEqual(['triage 3', 'explore 3+3', 'triage 3'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 4)
})

test('explores only once, with the request as focus when none was given', async () => {
  const unsure = triageData({ evidence: 'needs_exploration' })
  const { dependencies, triager, explorer } = setup([unsure])

  const result = await runFlow(dependencies, 'add a screen')

  expect(explorer.requests).toHaveLength(1)
  expect(explorer.requests[0]?.prompt).toContain('Your focus:\nadd a screen')
  expect(triager.requests).toHaveLength(2)
  expect(result.route.name).toBe('small')
})

test('asks one clarification, then stops if the request is still unclear', async () => {
  const unclear = triageData({ intent: 'unclear', openQuestions: [{ question: 'Better how?', options: [] }] })
  const { dependencies, triager, asked } = setup([unclear], () => 'faster')

  const result = await runFlow(dependencies, 'make it better')

  expect(asked.map((question) => question.question)).toEqual(['Better how?'])
  expect(triager.requests[1]?.prompt).toContain('faster')
  expect(triager.requests).toHaveLength(2)
  expect(result.route.name).toBe('stop')
})

test('asks a general question when an unclear request brings none', async () => {
  const { dependencies, asked } = setup([triageData({ intent: 'unclear' }), triageData()])

  await runFlow(dependencies, 'make it better')

  expect(asked[0]?.question).toContain('What')
})

test('asks every open decision and does not triage again', async () => {
  const scope = { question: 'Which screen?', options: [] }
  const data = triageData({ openQuestions: [format, scope], resumable: false })
  const { dependencies, triager } = setup([data], (question) => (question.question === scope.question ? 'budgets' : 'CSV'))

  const result = await runFlow(dependencies, 'export the report')

  expect(triager.requests).toHaveLength(1)
  expect(result.route.name).toBe('large')
  expect(result.answers).toEqual([
    { question: 'CSV or XLSX?', answer: 'CSV' },
    { question: 'Which screen?', answer: 'budgets' },
  ])
})

test('stops at a question that gets no answer', async () => {
  const data = triageData({ openQuestions: [format, { question: 'Which screen?', options: [] }] })
  const { dependencies, asked } = setup([data], () => undefined)

  const result = await runFlow(dependencies, 'export the report')

  expect(asked).toHaveLength(1)
  expect(result.route.name).toBe('ask')
  expect(result.unanswered).toEqual(format)
})

test('triages three times at most', async () => {
  const unclear = triageData({ intent: 'unclear' })
  const unsure = triageData({ evidence: 'needs_exploration' })
  const { dependencies, triager } = setup([unclear, unsure, unsure])

  await runFlow(dependencies, 'make it better')

  expect(triager.requests).toHaveLength(3)
})
