// What a tool hands over is cut to these limits. Ported from the tools of pi-coding-agent, which gentle-shell uses
// (MIT, Copyright (c) 2025 Mario Zechner).

export const MAX_LINES = 2000
export const MAX_BYTES = 50 * 1024
export const MAX_MATCH_LENGTH = 500

export interface Cut {
  content: string
  /** The limit that was hit first. */
  truncatedBy?: 'lines' | 'bytes'
  totalLines: number
  outputLines: number
  /** The tail starts in the middle of a line. */
  lastLinePartial: boolean
}

interface Limits {
  maxLines?: number
  maxBytes?: number
}

const sizeOf = (text: string) => Buffer.byteLength(text, 'utf8')

function split(text: string): string[] {
  if (!text) return []
  const lines = text.split('\n')
  if (text.endsWith('\n')) lines.pop()
  return lines
}

/** The first whole lines that fit. */
export function truncateHead(text: string, { maxLines = MAX_LINES, maxBytes = MAX_BYTES }: Limits = {}): Cut {
  const lines = split(text)
  const totalLines = lines.length
  if (totalLines <= maxLines && sizeOf(text) <= maxBytes) {
    return { content: text, totalLines, outputLines: totalLines, lastLinePartial: false }
  }

  const kept: string[] = []
  let size = 0
  let truncatedBy: 'lines' | 'bytes' = 'lines'
  for (const line of lines.slice(0, maxLines)) {
    const next = sizeOf(line) + (kept.length > 0 ? 1 : 0)
    if (size + next > maxBytes) {
      truncatedBy = 'bytes'
      break
    }
    kept.push(line)
    size += next
  }

  return { content: kept.join('\n'), truncatedBy, totalLines, outputLines: kept.length, lastLinePartial: false }
}

/** The end of a line that is too long, starting on a whole character. */
function endOf(line: string, maxBytes: number): string {
  const bytes = Buffer.from(line, 'utf8')
  let start = Math.max(0, bytes.length - maxBytes)
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return bytes.subarray(start).toString('utf8')
}

/** The last lines that fit, for the output of a command: how it ended is what matters. */
export function truncateTail(text: string, { maxLines = MAX_LINES, maxBytes = MAX_BYTES }: Limits = {}): Cut {
  const lines = split(text)
  const totalLines = lines.length
  if (totalLines <= maxLines && sizeOf(text) <= maxBytes) {
    return { content: text, totalLines, outputLines: totalLines, lastLinePartial: false }
  }

  const kept: string[] = []
  let size = 0
  let truncatedBy: 'lines' | 'bytes' = 'lines'
  let lastLinePartial = false
  for (let index = lines.length - 1; index >= 0 && kept.length < maxLines; index--) {
    const line = lines[index]!
    const separator = kept.length > 0 ? 1 : 0
    const next = sizeOf(line) + separator
    if (size + next > maxBytes) {
      truncatedBy = 'bytes'
      const room = maxBytes - size - separator
      // A line too long for what is left is cut when nothing, or only blank lines, would be shown without it.
      if (kept.length === 0 || (line.trim() !== '' && room > 0 && kept.every((shown) => shown.trim() === ''))) {
        kept.unshift(endOf(line, room))
        lastLinePartial = true
      }
      break
    }
    kept.unshift(line)
    size += next
  }

  return { content: kept.join('\n'), truncatedBy, totalLines, outputLines: kept.length, lastLinePartial }
}

export function truncateLine(line: string, maxLength = MAX_MATCH_LENGTH): { text: string; wasTruncated: boolean } {
  if (line.length <= maxLength) return { text: line, wasTruncated: false }
  // Half of a pair of code units is not a character.
  const last = line.charCodeAt(maxLength - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? maxLength - 1 : maxLength
  return { text: `${line.slice(0, end)}... [truncated]`, wasTruncated: true }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}
