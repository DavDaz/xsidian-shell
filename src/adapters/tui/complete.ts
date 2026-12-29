// Completes the name of a command while it is written. Files are not completed.
import type { AutocompleteProvider } from '@earendil-works/pi-tui'
import { clean } from '../report.ts'

export interface Completion {
  /** Without its slash. */
  name: string
  description?: string
}

/** A slash and what follows, while it may still be the name of a command: not a path, and no argument yet. */
const NAME = /^\s*\/[^\s/]*$/

export function createCompletion(commands: () => Completion[]): AutocompleteProvider {
  return {
    async getSuggestions(lines, cursorLine, cursorCol) {
      const before = lines[cursorLine]?.slice(0, cursorCol) ?? ''
      if (cursorLine !== 0 || !NAME.test(before)) return null

      // By how it starts and not by the letters it has, as Enter runs the one pointed at.
      const prefix = before.trimStart()
      const written = prefix.slice(1).toLowerCase()
      const items = commands()
        .filter(({ name }) => name.toLowerCase().startsWith(written))
        // The one written whole goes first.
        .sort((a, b) => Number(b.name.toLowerCase() === written) - Number(a.name.toLowerCase() === written))
        .map(({ name, description }) => ({ value: name, label: clean(name), description: description && clean(description) }))
      return items.length > 0 ? { items, prefix } : null
    },

    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      const line = lines[cursorLine] ?? ''
      const start = `${line.slice(0, cursorCol - prefix.length)}/${item.value} `
      return { lines: lines.with(cursorLine, start + line.slice(cursorCol)), cursorLine, cursorCol: start.length }
    },

    shouldTriggerFileCompletion: () => false,
  }
}
