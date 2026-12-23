import { expect, test } from 'bun:test'
import { formatReport, formatTokens } from '../src/adapters/report.ts'

const finding = {
  summary: 'One controller',
  files: [
    { path: 'src/a.ts', reason: 'controller', exists: true },
    { path: 'src/ghost.ts', reason: 'service', exists: false },
  ],
  conventions: ['one module per feature'],
  questions: ['CSV or XLSX?'],
}

test('shows each review, the failed ones and the files that do not exist', () => {
  const report = formatReport('backend', [
    { focus: 'routes', finding },
    { focus: 'guards', error: 'throttled' },
  ])

  expect(report).toBe(
    [
      'Area: backend',
      '',
      '1. routes',
      '   One controller',
      '   - src/a.ts: controller',
      '   - src/ghost.ts: service (NOT FOUND)',
      '   ? CSV or XLSX?',
      '',
      '2. guards',
      '   FAILED: throttled',
    ].join('\n'),
  )
})

// File contents can steer the model, so its text must not control the terminal.
test('removes control characters from model text', () => {
  const report = formatReport('backend', [{ focus: 'a\u001b[2Jb', error: 'x\u0007\ny' }])

  expect(report).toContain('1. a[2Jb')
  expect(report).toContain('FAILED: x y')
})

test('shows how much of the input came from cache', () => {
  expect(formatTokens({ input: 100, output: 20, total: 120, cached: 60 })).toBe('100 input (60 cached), 20 output, 120 total')
})
