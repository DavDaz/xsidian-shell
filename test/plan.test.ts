import { expect, test } from 'bun:test'
import { plan, planBrief, revisionBrief } from '../src/core/phases/plan.ts'
import { taskBrief } from '../src/core/phases/work.ts'
import { fakeRunner } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

const reply = {
  feature: 'budgets',
  title: 'Budgets',
  objective: 'Add budgets.',
  specs: ['It lists budgets'],
  checks: ['pnpm test'],
  tasks: [{ title: 'Add it', specs: [1], files: ['a.ts'], commit: 'feat: add budgets' }],
}

test('plans with read access and a bounded reading budget', async () => {
  const { runner, requests } = fakeRunner(reply)
  const brief = planBrief({
    request: 'add a budgets screen',
    context: 'NOTES',
    answers: [{ question: 'Format?', answer: 'CSV' }],
    explorations: [],
    triage: triageData({ summary: 'SUMMARY' }),
    files: ['src/a.ts'],
    sequences: 'SEQUENCES',
    documented: 'DOCUMENTED',
  })

  const response = await plan(runner, brief, 8)

  expect(response.data).toEqual(reply)
  expect(requests[0]?.instructions).toContain('one layer')
  expect(requests[0]?.instructions).toContain('project notes ask of every change')
  expect(requests[0]?.instructions).toContain('never a folder')
  expect(requests[0]?.instructions).toContain('the next file of a numbered sequence')
  expect(requests[0]?.instructions).toContain('including end-to-end tests')
  expect(requests[0]?.instructions).toContain('no made-up variables or credentials')
  expect(requests[0]).toMatchObject({ access: 'read', maxTurns: 8, readBudget: 80_000 - brief.length })
  for (const part of ['add a budgets screen', 'NOTES', 'CSV', 'SUMMARY', 'src/a.ts', 'SEQUENCES', 'DOCUMENTED']) expect(requests[0]?.prompt).toContain(part)
})

test('a revision is planned from the document and the comment', () => {
  const brief = revisionBrief({ context: 'NOTES', document: '# Doc', comment: 'one task only', files: [], sequences: 'SEQUENCES', documented: 'DOCUMENTED' })

  for (const part of ['NOTES', '# Doc', 'one task only', 'SEQUENCES', 'DOCUMENTED']) expect(brief).toContain(part)
})

test('a task brief carries the document and names the task alone', () => {
  const brief = taskBrief({
    context: 'NOTES',
    path: 'odd/tasks/budgets.md',
    document: `# Budgets\n${'x'.repeat(30_000)}END`,
    task: { id: 'T2', specs: ['S1'], title: 'Add the screen', files: ['a.ts'], commit: 'feat: x', status: 'pending' },
  })

  for (const part of ['NOTES', 'odd/tasks/budgets.md', 'T2 (S1): Add the screen', 'a.ts']) expect(brief).toContain(part)
  expect(brief).not.toContain('END')
  expect(brief.length).toBeLessThan(21_000)
})

test('a decision nobody was asked about goes to the planner', () => {
  const triage = triageData({ openQuestions: [{ question: 'Which format?', options: ['CSV', 'JSON'] }] })
  const brief = planBrief({ request: 'r', context: '', answers: [], explorations: [], triage, files: [] })

  for (const part of ['Which format?', 'recommended: CSV', 'nobody was asked']) expect(brief).toContain(part)
})

test('the planner is told the risks and asked to mark each task', async () => {
  const { runner, requests } = fakeRunner(reply)
  const triage = triageData({ risks: [{ item: 2, reason: 'permissions' }] })
  const brief = planBrief({ request: 'r', context: '', answers: [], explorations: [], triage, files: [] })

  await plan(runner, brief, 8)

  expect(brief).toContain('item 2 (permissions)')
  expect(requests[0]?.instructions).toContain('risks')
  expect(requests[0]?.instructions).toContain('authentication')
  expect(requests[0]?.instructions).toContain('optional field')
  expect(requests[0]?.instructions).toContain('only when a short look cannot tell whether one of 1 to 5 applies')
})
