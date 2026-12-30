// A list too long to walk through: what is typed narrows it, and a few of what is left are shown.
import { fuzzyFilter, getKeybindings, Input, truncateToWidth, type Component, type Focusable } from '@earendil-works/pi-tui'
import { clean } from '../report.ts'
import type { Item } from './choice.ts'

const SHOWN = 10
const MARK = '→ '
const INDENT = '  '

const bold = (text: string) => `\x1b[1m${text}\x1b[22m`
const dim = (text: string) => `\x1b[2m${text}\x1b[22m`

/** `initial`: the one pointed at before anything is typed. `onPick` gets its place in `items`. `shown`: how many fit. */
export function createSearch(items: Item[], initial: number, query: string, onPick: (index: number) => void, shown = () => SHOWN): Component & Focusable {
  const input = new Input()
  input.setValue(clean(query))
  const found = () => fuzzyFilter(items.map((item, index) => ({ ...item, index })), input.getValue(), ({ label, hint }) => `${label} ${hint ?? ''}`)
  let selected = query ? 0 : initial

  return {
    get focused() {
      return input.focused
    },
    set focused(value: boolean) {
      input.focused = value
    },
    render(width) {
      const matches = found()
      // The window follows the one pointed at, which stays in the middle of it.
      const size = shown()
      const from = Math.max(0, Math.min(selected - Math.floor(size / 2), matches.length - size))
      const rows = matches.slice(from, from + size).map(({ label, hint }, at) => {
        const chosen = from + at === selected
        const row = `${chosen ? MARK : INDENT}${clean(label)}${hint ? dim(`  ${clean(hint)}`) : ''}`
        return truncateToWidth(chosen ? bold(row) : row, width)
      })
      const count = matches.length === 0 ? 'Nothing matches' : `${matches.length} of ${items.length}`
      return [...input.render(width), ...rows, dim(`${INDENT}${count}`)]
    },
    handleInput(data) {
      const keys = getKeybindings()
      const total = found().length
      const step = keys.matches(data, 'tui.select.up') ? -1 : keys.matches(data, 'tui.select.down') ? 1 : 0
      if (step) selected = total && (selected + step + total) % total
      else if (keys.matches(data, 'tui.select.confirm')) {
        const match = found()[selected]
        if (match) onPick(match.index)
      } else {
        const before = input.getValue()
        input.handleInput(data)
        if (input.getValue() !== before) selected = 0
      }
    },
    invalidate() {},
  }
}
