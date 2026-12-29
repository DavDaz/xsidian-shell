import { visibleWidth } from '@earendil-works/pi-tui'
import { expect, test } from 'bun:test'
import { card, inside } from '../src/adapters/tui/card.ts'

const plain = (lines: string[]) => lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''))
const color = (text: string) => `\x1b[35m${text}\x1b[39m`

test('a card is closed, with its title and hint in the top rule', () => {
  expect(plain(card({ title: '✓ $ npm test', hint: 'ctrl+o to expand', rows: ['one'], color }, 40))).toEqual([
    '╭─ ✓ $ npm test ──── ctrl+o to expand ─╮',
    '│ one                                  │',
    '╰──────────────────────────────────────╯',
  ])
})

test('a foot goes in the bottom rule, or on rows above it when it does not fit', () => {
  expect(plain(card({ title: 'name', rows: [], foot: '✓ 2 steps', color }, 20)).at(-1)).toBe('╰─ ✓ 2 steps ──────╯')

  const long = plain(card({ title: 'name', rows: [], foot: '✓ 2 steps · 41k tokens', color }, 20))
  expect(long.at(-1)).toBe('╰──────────────────╯')
  expect(long.slice(1, -1).join(' ').replace(/│| +/g, ' ').replace(/ +/g, ' ').trim()).toBe('✓ 2 steps · 41k tokens')
})

test.each([12, 20, 40, 60, 100])('at %p columns every line is as wide, and the title is whole', (width) => {
  const title = `$ echo ${'漢字'.repeat(20)} 🎉🎉 ${'x'.repeat(130)} && rm -rf build`
  const lines = plain(card({ title, hint: 'ctrl+o to expand', rows: ['y'.repeat(300), '漢'.repeat(80)], foot: title, color }, width))

  for (const line of lines) expect(visibleWidth(line)).toBe(width)
  const head = lines.slice(0, lines.findIndex((line) => line.includes('yyy')))
  const said = head.map((line) => line.replace(/^╭─ |^│ /, '').replace(/( ─*)?( ctrl\+o to expand ─)?╮$| *│$/, '')).join('')
  expect(said.replace(/ /g, '')).toBe(title.replace(/ /g, ''))
})

test.each([0, 1, 2, 4, 8, 11])('at %p columns there is no frame and no line is wider', (width) => {
  const lines = card({ title: '$ npm test 漢字🎉', rows: ['some output'], foot: 'done', hint: 'ctrl+o to expand', color }, width)

  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width)
  expect(plain(lines).join('')).not.toContain('╭')
  expect(inside(width)).toBeGreaterThan(0)
})
