// A list the person picks from. pi-tui's `SelectList` cuts long labels, and an option has to be read whole before it is picked.
import { getKeybindings, matchesKey, wrapTextWithAnsi, type Component } from '@earendil-works/pi-tui'
import { cleanLines } from '../report.ts'

export interface Item {
  label: string
  hint?: string
}

const MARK = '→ '
const INDENT = '  '

const bold = (text: string) => `\x1b[1m${text}\x1b[22m`
const dim = (text: string) => `\x1b[2m${text}\x1b[22m`

/** `box`: what comes before each label, when several can be marked. */
function list(items: Item[], initial: number, onKey: (data: string, selected: number) => void, box?: (index: number) => string): Component {
  let selected = initial

  return {
    render(width) {
      return items.flatMap(({ label, hint }, index) => {
        const text = `${box?.(index) ?? ''}${cleanLines(label)}${hint ? dim(` (${cleanLines(hint)})`) : ''}`
        return wrapTextWithAnsi(text, Math.max(1, width - MARK.length)).map((line, at) => {
          const row = `${at === 0 && index === selected ? MARK : INDENT}${line}`
          return index === selected ? bold(row) : row
        })
      })
    },
    handleInput(data) {
      const keys = getKeybindings()
      const step = keys.matches(data, 'tui.select.up') ? -1 : keys.matches(data, 'tui.select.down') ? 1 : 0
      if (step) selected = (selected + step + items.length) % items.length
      else onKey(data, selected)
    },
    invalidate() {},
  }
}

export function createChoice(items: Item[], initial: number, onPick: (index: number) => void): Component {
  return list(items, initial, (data, selected) => {
    if (getKeybindings().matches(data, 'tui.select.confirm')) onPick(selected)
  })
}

/** Space marks and Enter sends what is marked, or the one pointed at when nothing is. */
export function createChoices(items: Item[], onPick: (indexes: number[]) => void): Component {
  const marked = new Set<number>()

  return list(
    items,
    0,
    (data, selected) => {
      if (matchesKey(data, 'space')) {
        if (!marked.delete(selected)) marked.add(selected)
      } else if (getKeybindings().matches(data, 'tui.select.confirm')) {
        onPick(marked.size > 0 ? [...marked].sort((a, b) => a - b) : [selected])
      }
    },
    (index) => (marked.has(index) ? '[x] ' : '[ ] '),
  )
}
