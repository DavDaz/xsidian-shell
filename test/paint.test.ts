import { expect, test } from 'bun:test'
import { stripVTControlCharacters } from 'node:util'
import { paint } from '../src/adapters/tui/paint.ts'

const BOLD = '\x1b[1m'
const DIM = '\x1b[2m'
const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const CYAN = '\x1b[36m'

/** The sequence that opens a line once painted, or none. */
const color = (line: string) => /^(\x1b\[[0-9;]*m)/.exec(paint(line))?.[1]

test.each([
  ['> add a screen', BOLD],
  ['  · read src/a.ts', DIM],
  ['Tokens:   10 input', DIM],
  ['Context: 4k of 200k (2%)', DIM],
  ['Verified: every check passed.', GREEN],
  ['Not verified: you refused a command.', YELLOW],
  ['INCOMPLETE: the worker did not finish.', YELLOW],
  ['FAILED: a check still fails.', RED],
  ['REJECTED: the review blocks it.', RED],
  ['Route: answer', undefined],
  ['- passed: bun test', undefined],
  ['+ not in a diff', undefined],
])('%p', (line, expected) => {
  expect(color(line)).toBe(expected!)
})

const DIFF = [
  'Diff:',
  'diff --git a/a.ts b/a.ts',
  'index 1..2 100644',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  ' same',
  '(.env changed, its content is not shown)',
  'diff --git a/b.ts b/b.ts',
  '+more',
  '',
  '- item of a list',
  'Risk: none',
].join('\n')

test('colors the lines of a diff, and nothing after it', () => {
  const lines = paint(DIFF).split('\n')

  expect(lines[5]).toStartWith(CYAN)
  expect(lines[6]).toStartWith(RED)
  expect(lines[7]).toStartWith(GREEN)
  expect(lines[11]).toStartWith(GREEN)
  for (const plainLine of [0, 3, 4, 8, 9, 13, 14]) expect(lines[plainLine]).not.toContain('\x1b')
})

test('changes no letter', () => {
  expect(stripVTControlCharacters(paint(DIFF))).toBe(DIFF)
})

test('the titles of what was loaded stand out, and only those', () => {
  expect(paint('[Context]\n  ~/app/AGENTS.md\n[Skills]\n[Extensions]\n[Updates]\n[Other]')).toBe(
    `${CYAN}[Context]\x1b[39m\n  ~/app/AGENTS.md\n${CYAN}[Skills]\x1b[39m\n${CYAN}[Extensions]\x1b[39m\n${CYAN}[Updates]\x1b[39m\n[Other]`,
  )
})
