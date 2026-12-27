// A list the person picks from. pi-tui's `SelectList` cuts long labels, and an option has to be read whole before it is picked.
import { getKeybindings, wrapTextWithAnsi, type Component } from '@earendil-works/pi-tui'
import { cleanLines } from '../report.ts'

export interface Item {
  label: string
  hint?: string
}

const MARK = '→ '
const INDENT = '  '

const bold = (text: string) => `\x1b[1m${text}\x1b[22m`
const dim = (text: string) => `\x1b[2m${text}\x1b[22m`

export function createChoice(items: Item[], initial: number, onPick: (index: number) => void): Component {
  let selected = initial

  return {
    render(width) {
      return items.flatMap(({ label, hint }, index) => {
        const text = `${cleanLines(label)}${hint ? dim(` (${cleanLines(hint)})`) : ''}`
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
      else if (keys.matches(data, 'tui.select.confirm')) onPick(selected)
    },
    invalidate() {},
  }
}
