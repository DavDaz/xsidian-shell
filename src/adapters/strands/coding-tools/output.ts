// What a command of the screen prints: its end is kept for the model, and all of it goes to a file when it is too long,
// which only the person can read and which is removed when xsidian-shell ends.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatSize, MAX_BYTES, MAX_LINES, truncateTail } from './truncate.ts'

let folder: string | undefined
let saved = 0

function newFile(): string {
  if (!folder) {
    const created = mkdtempSync(join(tmpdir(), 'xsidian-shell-'))
    process.once('exit', () => rmSync(created, { recursive: true, force: true }))
    folder = created
  }
  return join(folder, `command-${++saved}.log`)
}

export function collectOutput() {
  /** All of it until there is a file, then only the end. */
  let kept = ''
  let file: string | undefined
  let failed: string | undefined
  let size = 0
  let breaks = 0
  /** The size of the line in course, which the end kept may no longer hold whole. */
  let line = 0

  const save = (write: () => void) => {
    try {
      write()
    } catch (error) {
      failed = (error as Error).message
    }
  }

  return {
    add(text: string): void {
      size += Buffer.byteLength(text, 'utf8')
      const parts = text.split('\n')
      breaks += parts.length - 1
      line = (parts.length > 1 ? 0 : line) + Buffer.byteLength(parts.at(-1)!, 'utf8')
      kept += text

      if (file) save(() => appendFileSync(file!, text))
      else if (!failed && (size > MAX_BYTES || breaks >= MAX_LINES)) {
        save(() => {
          const path = newFile()
          writeFileSync(path, kept, { mode: 0o600, flag: 'wx' })
          file = path
        })
      }
      // Twice what is shown, so the whole last lines are there.
      if (kept.length > MAX_BYTES * 2) kept = kept.slice(-MAX_BYTES * 2)
    },

    /** What the model is told, the notice of what was left out included. Empty when nothing was printed. */
    text(): string {
      const total = kept === '' ? 0 : breaks + (kept.endsWith('\n') ? 0 : 1)
      const cut = truncateTail(kept)
      if (!cut.truncatedBy && total === cut.totalLines) return cut.content

      const full = failed ? `Could not save the full output: ${failed}` : `Full output: ${file}`
      const first = total - cut.outputLines + 1
      if (cut.lastLinePartial) {
        const whole = line > 0 ? ` (line is ${formatSize(line)})` : ''
        return `${cut.content}\n\n[Showing last ${formatSize(Buffer.byteLength(cut.content, 'utf8'))} of line ${total}${whole}. ${full}]`
      }
      const why = cut.truncatedBy === 'lines' ? '' : ` (${formatSize(MAX_BYTES)} limit)`
      return `${cut.content}\n\n[Showing lines ${first}-${total} of ${total}${why}. ${full}]`
    },
  }
}
