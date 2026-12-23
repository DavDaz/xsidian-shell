import { expect, test } from 'bun:test'
import { formatReport, formatStep, formatTokens } from '../src/adapters/report.ts'
import type { FlowResult } from '../src/core/flow.ts'
import { FAKE_TOKENS } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

const finding = {
  summary: 'One controller',
  files: [
    { path: 'src/a.ts', reason: 'controller', exists: true },
    { path: 'src/ghost.ts', reason: 'service', exists: false },
  ],
  conventions: ['one module per feature'],
  questions: ['CSV or XLSX?'],
}

function result(overrides: Partial<FlowResult> = {}): FlowResult {
  return {
    route: { name: 'small', reason: 'Because.' },
    triage: triageData({ summary: 'Add an alias' }),
    explorations: [],
    answers: [],
    tokens: FAKE_TOKENS,
    ...overrides,
  }
}

test('a small change shows the route, what will be done, the risk and that nothing is written yet', () => {
  expect(formatReport(result())).toBe(
    [
      'Route: small. Because.',
      '',
      'Add an alias',
      '',
      'Risk: none',
      'xsidian cannot write yet: this route arrives in phase 5.',
    ].join('\n'),
  )
})

test('a large change lists its risks and the phase that brings it', () => {
  const report = formatReport(
    result({
      route: { name: 'large', reason: 'Because.' },
      triage: triageData({ risks: [{ item: 6, reason: 'no test' }, { item: 2, reason: 'permissions' }] }),
    }),
  )

  expect(report).toContain('Risk: item 6 (no test), item 2 (permissions)')
  expect(report).toContain('phase 6')
})

test('an answer is only the route and the answer, keeping its lines', () => {
  const report = formatReport(
    result({ route: { name: 'answer', reason: 'Because.' }, triage: triageData({ summary: 'First line\n  - second' }) }),
  )

  expect(report).toBe(['Route: answer. Because.', '', 'First line\n  - second'].join('\n'))
})

test('shows each exploration, the failed ones and the files that do not exist', () => {
  const report = formatReport(
    result({ explorations: [{ focus: 'routes', finding }, { focus: 'guards', error: 'throttled' }] }),
  )

  expect(report).toContain(
    [
      '1. routes',
      '   One controller',
      '   - src/a.ts: controller',
      '   - src/ghost.ts: service (NOT FOUND)',
      '',
      '2. guards',
      '   FAILED: throttled',
    ].join('\n'),
  )
})

test('shows the decisions that were made', () => {
  const report = formatReport(result({ answers: [{ question: 'Which format?', answer: 'CSV' }] }))

  expect(report).toContain('Decisions:\n- Which format? CSV')
})

test('says what is missing when a question got no answer', () => {
  const report = formatReport(
    result({
      route: { name: 'ask', reason: 'Because.' },
      unanswered: { question: 'Which format?', options: ['CSV', 'XLSX'] },
    }),
  )

  expect(report).toContain('No answer to: Which format? (CSV / XLSX)')
  expect(report).toContain('in the request')
  expect(report).not.toContain('Risk:')
})

test('says what is missing when the request is still unclear', () => {
  const report = formatReport(
    result({
      route: { name: 'stop', reason: 'The request is still unclear.' },
      triage: triageData({ openQuestions: [{ question: 'Better how?', options: [] }] }),
    }),
  )

  expect(report).toContain('Missing: Better how?')
  expect(report).not.toContain('Risk:')
})

// The full findings are in findings.json; the terminal only needs the gist.
test('cuts a long exploration summary and leaves its questions out', () => {
  const report = formatReport(
    result({ explorations: [{ focus: 'routes', finding: { ...finding, summary: 'word '.repeat(200) } }] }),
  )

  expect(report).not.toContain('CSV or XLSX?')
  expect(report).toContain('…')
  expect(Math.max(...report.split('\n').map((line) => line.length))).toBeLessThan(320)
})

// File contents can steer the model, so its text must not control the terminal.
test('removes control characters from model text', () => {
  const report = formatReport(
    result({ triage: triageData({ summary: 'a\u001b[2Jb' }), explorations: [{ focus: 'f\u0007', error: 'x\u0007\ny' }] }),
  )

  expect(report).not.toMatch(/[\u0007\u001b]/)
  expect(report).toContain('a[2Jb')
  expect(report).toContain('FAILED: x y')
})

test('shows what each step spent', () => {
  expect(formatStep({ name: 'explore', turns: [9, 12], tokens: FAKE_TOKENS })).toBe(
    'explore   10 input (4 cached), 5 output, 15 total, turns: 9 + 12',
  )
})

test('shows how much of the input came from cache', () => {
  expect(formatTokens({ input: 100, output: 20, total: 120, cached: 60 })).toBe('100 input (60 cached), 20 output, 120 total')
})
