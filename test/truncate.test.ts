import { expect, test } from 'bun:test'
import { formatSize, truncateHead, truncateLine, truncateTail } from '../src/adapters/strands/coding-tools/truncate.ts'

const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n')

test('a text within both limits is not cut', () => {
  expect(truncateHead('a\nb\n')).toMatchObject({ content: 'a\nb\n', totalLines: 2, outputLines: 2 })
  expect(truncateHead('a\nb\n').truncatedBy).toBeUndefined()
  expect(truncateTail('a\nb\n').content).toBe('a\nb\n')
})

test('the head keeps the first whole lines', () => {
  expect(truncateHead(lines(3000))).toMatchObject({ truncatedBy: 'lines', totalLines: 3000, outputLines: 2000 })
  expect(truncateHead(lines(3000)).content.endsWith('line 2000')).toBe(true)
  expect(truncateHead('aaaa\nbbbb\ncccc', { maxBytes: 9 })).toMatchObject({ content: 'aaaa\nbbbb', truncatedBy: 'bytes' })
})

test('the head of a text whose first line does not fit is empty', () => {
  expect(truncateHead('aaaa\nb', { maxBytes: 3 })).toMatchObject({ content: '', outputLines: 0, truncatedBy: 'bytes' })
})

test('the tail keeps the last whole lines', () => {
  const cut = truncateTail(lines(3000))

  expect(cut).toMatchObject({ truncatedBy: 'lines', outputLines: 2000, lastLinePartial: false })
  expect(cut.content.startsWith('line 1001\n')).toBe(true)
  expect(cut.content.endsWith('line 3000')).toBe(true)
})

test('the tail of one long line is its end, without breaking a character', () => {
  expect(truncateTail('abcdefé', { maxBytes: 3 })).toMatchObject({ content: 'fé', lastLinePartial: true })
  expect(truncateTail('abcdé', { maxBytes: 1 }).content).toBe('')
})

test('blank lines after a long one do not take its place', () => {
  expect(truncateTail('abcdefgh\n\n', { maxBytes: 5 }).content).toContain('h')
})

test('a long line of a search is cut and says so', () => {
  expect(truncateLine('short')).toEqual({ text: 'short', wasTruncated: false })
  expect(truncateLine('x'.repeat(600))).toEqual({ text: `${'x'.repeat(500)}... [truncated]`, wasTruncated: true })
})

test.each([
  [10, '10B'],
  [2048, '2.0KB'],
  [3 * 1024 * 1024, '3.0MB'],
])('%p bytes are written %p', (bytes, text) => {
  expect(formatSize(bytes)).toBe(text)
})
