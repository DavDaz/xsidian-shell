// How the screen's `edit` matches: every text against the file as it was, all of them or none, forgiving what a model
// gets wrong when it copies. Ported from pi-coding-agent, which gentle-shell uses (MIT, Copyright (c) 2025 Mario Zechner).
import { XsidianError } from '../core/errors.ts'
import type { Replacement } from '../core/project.ts'

interface Match {
  index: number
  start: number
  length: number
  newText: string
}

const toLf = (text: string) => text.replace(/\r\n?/g, '\n')

/** What two texts that look the same may differ in: spaces at the end of a line, quotes, dashes and kinds of space. */
const loosen = (text: string) =>
  text
    .normalize('NFKC')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/[\u2018-\u201B]/g, "'")
    .replace(/[\u201C-\u201F]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')

const apply = (text: string, matches: Match[], offset = 0) =>
  matches.reduceRight(
    (result, { start, length, newText }) => result.slice(0, start - offset) + newText + result.slice(start - offset + length),
    text,
  )

/** Where each line starts and ends, its line break included. */
function lineSpans(text: string): { start: number; end: number }[] {
  let start = 0
  return (text.match(/[^\n]*\n|[^\n]+/g) ?? []).map((line) => {
    const span = { start, end: start + line.length }
    start = span.end
    return span
  })
}

/**
 * Matches found in the loosened text, as changes of the whole lines they touch in the text itself, so the lines around
 * them keep what they had.
 */
function onLines(text: string, loose: string, matches: Match[]): Match[] {
  const lines = lineSpans(text)
  const looseLines = lineSpans(loose)
  if (lines.length !== looseLines.length) throw new XsidianError('The edit cannot be made without changing other lines, copy the text exactly')

  const groups: { first: number; last: number; matches: Match[] }[] = []
  for (const match of matches) {
    const first = looseLines.findIndex((line) => match.start < line.end)
    const last = looseLines.findIndex((line) => match.start + match.length <= line.end)
    const group = groups.at(-1)
    if (group && first <= group.last) {
      group.last = Math.max(group.last, last)
      group.matches.push(match)
    } else groups.push({ first, last, matches: [match] })
  }

  return groups.map(({ first, last, matches }) => {
    const from = looseLines[first]!.start
    const start = lines[first]!.start
    return {
      index: matches[0]!.index,
      start,
      length: lines[last]!.end - start,
      newText: apply(loose.slice(from, looseLines[last]!.end), matches, from),
    }
  })
}

/** The changes of a text with LF line ends. */
function changes(text: string, edits: readonly Replacement[], path: string): Match[] {
  const single = edits.length === 1
  const wanted = edits.map(({ oldText, newText }) => ({ oldText: toLf(oldText), newText: toLf(newText) }))
  wanted.forEach(({ oldText }, index) => {
    if (!oldText) throw new XsidianError(`${single ? 'oldText' : `edits[${index}].oldText`} must not be empty in ${path}.`)
  })

  // One text that needs it makes all of them be matched loosely, as they must share the positions.
  const exact = wanted.every(({ oldText }) => text.includes(oldText))
  const base = exact ? text : loosen(text)

  const matches = wanted.map(({ oldText, newText }, index): Match => {
    const sought = base.includes(oldText) ? oldText : loosen(oldText)
    const start = base.indexOf(sought)
    const which = single ? 'the text' : `edits[${index}]`
    if (start === -1) {
      throw new XsidianError(`Could not find ${which} in ${path}. The oldText must match exactly including all whitespace and newlines.`)
    }
    // Loosely, so a second place that only differs a little counts too.
    const occurrences = loosen(base).split(loosen(oldText)).length - 1
    if (occurrences > 1) {
      throw new XsidianError(`Found ${occurrences} occurrences of ${which} in ${path}. The text must be unique. Please provide more context to make it unique.`)
    }
    return { index, start, length: sought.length, newText }
  })

  matches.sort((a, b) => a.start - b.start)
  for (const [at, match] of matches.entries()) {
    const before = matches[at - 1]
    if (before && before.start + before.length > match.start) {
      throw new XsidianError(`edits[${before.index}] and edits[${match.index}] overlap in ${path}. Merge them into one edit or target disjoint regions.`)
    }
  }

  return exact ? matches : onLines(text, base, matches)
}

/** The line end of the line where `offset` is, or of the one before for a last line without it. */
function lineEnd(text: string, offset: number): string {
  let at = text.indexOf('\n', offset)
  if (at === -1) at = text.lastIndexOf('\n', offset)
  if (at === -1) return text.includes('\r') ? '\r' : '\n'
  return text[at - 1] === '\r' ? '\r\n' : '\n'
}

/** The text with the edits made. What no edit touches keeps its bytes, line ends and byte order mark included. */
export function replaceAll(content: string, edits: readonly Replacement[], path: string): string {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = content.slice(bom.length)
  const plain = toLf(text)
  const matches = changes(plain, edits, path)
  if (apply(plain, matches) === plain) throw new XsidianError(`No changes made to ${path}. The replacement produced identical content.`)

  // A position in the text with LF ends is, in the original, as far plus one for each CRLF before it.
  let shift = 0
  let crlf = text.indexOf('\r\n')
  const original = (offset: number) => {
    while (crlf !== -1 && crlf - shift < offset) {
      shift++
      crlf = text.indexOf('\r\n', crlf + 2)
    }
    return offset + shift
  }

  let result = ''
  let copied = 0
  for (const { start, length, newText } of matches) {
    const from = original(start)
    result += text.slice(copied, from) + newText.replaceAll('\n', lineEnd(text, from))
    copied = original(start + length)
  }
  return bom + result + text.slice(copied)
}
