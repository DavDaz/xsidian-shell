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
  const worker = fakeRunner({ done: true, summary: 'Added it', checks: ['bun test'] })
  /** What the tree holds before the worker runs. */
  const tree = { dirty: [] as string[], interactive: true }
  const explorer = fakeRunner(finding)
  const verifier = fakeRunner({ requirements: [{ id: 'R1', verdict: 'met', reason: 'seen' }], findings: [] })
  const asked: Question[] = []
  const saved: unknown[] = []
  const steps: string[] = []
  const handed: unknown[] = []
  const dependencies: FlowDependencies = {
    project: fakeProject(['src/a.ts', 'README.md'], { 'README.md': 'uses tabs' }),
    triager: triager.runner,
    explorer: explorer.runner,
    limits: { triageTurns: 4, exploreTurns: 15, workTurns: 20 },
    writer: {
      worker: worker.runner,
      workspace: {
        changes: async () => (worker.requests.length > 0 ? ['src/a.ts'] : tree.dirty),
        create: async () => {},
        edit: async () => {},
        replace: async () => {},
        write: async () => {},
        diff: async () => 'THE DIFF',
        checkpoint: async () => {},
      },
      shell: { run: async () => ({ approved: true, exitCode: 0, output: '' }) },
      verify: [],
      retry: async () => true,
      verifier: { runner: verifier.runner, maxTurns: 12 },
      correct: async () => true,
      newCommand: async () => undefined,
      onBaseline: (checks) => void steps.push(`before ${checks.map((check) => check.status).join(' ')}`),
      get interactive() {
        return tree.interactive
      },
    },
    ask: async (question) => {
      asked.push(question)
      return answer(question)
    },
    saveFindings: async (findings) => {
      saved.push(findings)
      return '/repo/.xsidian-shell/tasks/1/findings.json'
    },
    onStep: (step) => steps.push(`${step.name} ${step.turns.join('+')}`),
    large: async (input) => {
      handed.push(input)
      return { status: 'finished', tasks: [], unpassed: [], skippedHooks: [], tokens: FAKE_TOKENS }
    },
  }

  return { dependencies, triager, explorer, verifier, worker, tree, asked, saved, steps, handed }
}

test('a small change takes one triage, then the worker does it', async () => {
  const { dependencies, triager, explorer, saved, steps } = setup([triageData()])

  const result = await runFlow(dependencies, 'add an alias')

  expect(result.route.name).toBe('small')
  expect(triager.requests[0]?.prompt).toContain('uses tabs')
  expect(triager.requests[0]?.prompt).toContain('src/a.ts')
  expect(triager.requests[0]?.maxTurns).toBe(4)
  expect([explorer.requests.length, saved.length, result.findingsPath]).toEqual([0, 0, undefined])
  expect(steps).toEqual(['triage 3', 'work 3'])
  expect(result.work).toMatchObject({ status: 'verified', diff: 'THE DIFF' })
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 2)
})

test('explores each focus, saves the findings and triages again with them', async () => {
  const first = triageData({ evidence: 'needs_exploration', focuses: ['routes', 'styles'] })
  const { dependencies, triager, explorer, saved, steps } = setup([first, triageData()])

  const result = await runFlow(dependencies, 'add a screen')

  expect(explorer.requests.map((request) => request.maxTurns)).toEqual([15, 15])
  expect(explorer.requests[0]?.prompt).toContain('uses tabs')
  expect(triager.requests[1]?.prompt).toContain('One router')
  expect(saved).toEqual([{ request: 'add a screen', triage: first, explorations: result.explorations }])
  expect(result.findingsPath).toBe('/repo/.xsidian-shell/tasks/1/findings.json')
  expect(steps).toEqual(['triage 3', 'explore 3+3', 'triage 3', 'work 3'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 5)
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

test('asks every open decision, then sizes the request again with the answers', async () => {
  const scope = { question: 'Which screen?', options: [] }
  const data = triageData({ openQuestions: [format, scope], resumable: false })
  const { dependencies, triager, asked } = setup([data, triageData({ openQuestions: [format] })], (question) =>
    question.question === scope.question ? 'budgets' : 'CSV',
  )

  const result = await runFlow(dependencies, 'export the report')

  expect(triager.requests).toHaveLength(2)
  expect(triager.requests[1]?.prompt).toContain('budgets')
  expect(asked).toHaveLength(2)
  expect(result.route.name).toBe('small')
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

test.each([
  ['uncommitted changes', { dirty: ['x.ts'] }, 'uncommitted'],
  ['no terminal', { interactive: false }, 'terminal'],
])('does not start the worker with %s', async (_, state, message) => {
  const { dependencies, worker, tree } = setup([triageData()])
  Object.assign(tree, state)

  const result = await runFlow(dependencies, 'add an alias')

  expect(worker.requests).toHaveLength(0)
  expect(result.blocked).toContain(message)
  expect(result.work).toBeUndefined()
})

test('a large change is handed to the large route, with what was learned', async () => {
  const observed = triageData({ resumable: false })
  const { dependencies, worker, handed } = setup([observed])

  const result = await runFlow(dependencies, 'rewrite it all')

  expect(worker.requests).toHaveLength(0)
  expect(handed).toEqual([{ request: 'rewrite it all', context: expect.stringContaining('uses tabs'), answers: [], explorations: [], triage: observed }])
  expect(result.large?.status).toBe('finished')
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 2)
})

test('with uncommitted changes, a large change is not planned', async () => {
  const { dependencies, tree, handed } = setup([triageData({ resumable: false })])
  tree.dirty = ['x.ts']

  const result = await runFlow(dependencies, 'rewrite it all')

  expect(handed).toEqual([])
  expect(result.blocked).toContain('uncommitted')
})

test.each([
  ['an open decision', { openQuestions: [format] }],
  ['code to explore', { evidence: 'needs_exploration' as const }],
])('with uncommitted changes, a change with %s stops after triage', async (_, data) => {
  const { dependencies, triager, explorer, asked, tree } = setup([triageData(data)])
  tree.dirty = ['x.ts']

  const result = await runFlow(dependencies, 'export the report')

  expect([triager.requests.length, explorer.requests.length, asked.length]).toEqual([1, 0, 0])
  expect(result.blocked).toContain('uncommitted')
})

test('with uncommitted changes, a question is still answered', async () => {
  const { dependencies, tree } = setup([triageData({ intent: 'question' })])
  tree.dirty = ['x.ts']

  const result = await runFlow(dependencies, 'where is it?')

  expect(result.route.name).toBe('answer')
  expect(result.blocked).toBeUndefined()
})

test('a risky small change is reviewed against the request', async () => {
  const risks = [{ item: 2, reason: 'permissions' }]
  const { dependencies, verifier, steps } = setup([triageData({ risks })])

  const result = await runFlow(dependencies, 'change who can read')

  expect(result.work?.review?.status).toBe('approved')
  for (const part of ['R1. change who can read', 'item 2 (permissions)']) expect(verifier.requests[0]?.prompt).toContain(part)
  expect(steps.at(-1)).toBe('verify 3')
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 3)
})

test('a small change without risk is not reviewed', async () => {
  const { dependencies, verifier } = setup([triageData()])

  await runFlow(dependencies, 'add an alias')

  expect(verifier.requests).toHaveLength(0)
})

test('a small change with configured commands runs them first, and keeps their failures apart', async () => {
  const { dependencies, worker, steps } = setup([triageData()])
  dependencies.writer.verify = ['bun test']
  dependencies.writer.shell = { run: async () => ({ approved: true, exitCode: 1, output: 'BOOM' }) }

  const result = await runFlow(dependencies, 'add an alias')

  expect(steps).toEqual(['triage 3', 'before failed', 'work 3'])
  expect(result.work).toMatchObject({ status: 'unverified' })
  expect(worker.requests).toHaveLength(1)
  expect(worker.requests[0]?.prompt).toContain('already failed before your change')
})

test('a configured command that fails before a small change can be replaced, and the new one checks it', async () => {
  const { dependencies, worker, steps } = setup([triageData()])
  const commands: string[] = []
  const replaced: string[] = []
  dependencies.writer.verify = ['bun test']
  dependencies.writer.shell = {
    run: async (command) => (commands.push(command), { approved: true, exitCode: command === 'bun test' ? 1 : 0, output: 'BOOM' }),
  }
  dependencies.writer.newCommand = async ({ command }) => (replaced.push(command), '  bun run test  ')

  const result = await runFlow(dependencies, 'add an alias')

  expect(replaced).toEqual(['bun test'])
  expect(commands).toEqual(['bun test', 'bun run test', 'bun run test'])
  expect(steps).toEqual(['triage 3', 'before passed', 'work 3'])
  expect(result.work).toMatchObject({ status: 'verified' })
  expect(worker.requests[0]?.prompt).toContain('bun run test')
  expect(worker.requests[0]?.prompt).not.toContain('already failed')
})

test('a small change does not start when the commands leave files', async () => {
  const { dependencies, worker, tree } = setup([triageData()])
  dependencies.writer.verify = ['bun test']
  dependencies.writer.shell = {
    run: async () => {
      tree.dirty = ['report.xml']
      return { approved: true, exitCode: 0, output: '' }
    },
  }

  const result = await runFlow(dependencies, 'add an alias')

  expect(result.blocked).toContain('report.xml')
  expect(worker.requests).toHaveLength(0)
})

test('a small change is formatted with the configured command', async () => {
  const { dependencies } = setup([triageData()])
  const commands: string[] = []
  dependencies.writer.format = 'fmt'
  dependencies.writer.shell = { run: async (command) => (commands.push(command), { approved: true, exitCode: 0, output: '' }) }

  await runFlow(dependencies, 'add an alias')

  expect(commands[0]).toStartWith('fmt ')
})

test('the steps of a review are each told under their own name', async () => {
  const { dependencies, steps } = setup([triageData({ risks: [{ item: 2, reason: 'permissions' }] })])
  const lens = fakeRunner({ findings: [] })
  dependencies.writer.verifier.lenses = { risk: lens.runner, resilience: lens.runner, readability: lens.runner, reliability: lens.runner }

  const result = await runFlow(dependencies, 'add an alias')

  expect(steps).toEqual(['triage 3', 'work 3', 'verify 3', 'review-risk 3', 'review-resilience 3', 'review-readability 3', 'review-reliability 3'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 7)
})
