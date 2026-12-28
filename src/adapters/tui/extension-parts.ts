// What extensions draw on the screen: their components, and the panels and status they keep around the message. It is
// third-party code, so what it draws is kept within the width and to colors, and what it throws stays in it.
import { Container, Text, TruncatedText, truncateToWidth, visibleWidth, type Component, type TUI } from '@earendil-works/pi-tui'
import { colorsOnly } from '../report.ts'

export type Drawn = Component & { dispose?(): void; focused?: boolean }

/** A panel: lines of text, or what makes a component. */
export type Panel = string[] | ((tui: TUI) => Drawn)

const MAX_LINES = 10
const BROKEN = '(a part of an extension could not be drawn)'

/** Calls into the extension, whose failure must not take the screen with it. */
function kept(run: () => void): void {
  try {
    run()
  } catch {
    // What could not be drawn says so where it is drawn.
  }
}

export function fenced(inner: Drawn): Drawn {
  const outer: Drawn = {
    render(width) {
      try {
        // The screen stops on a line wider than it is.
        return inner.render(width).map((line) => {
          const safe = colorsOnly(line)
          return visibleWidth(safe) > width ? truncateToWidth(safe, width) : safe
        })
      } catch {
        return [truncateToWidth(BROKEN, width)]
      }
    },
    handleInput: (data) => kept(() => inner.handleInput?.(data)),
    invalidate: () => kept(() => inner.invalidate()),
    dispose: () => kept(() => inner.dispose?.()),
  }
  if (inner.wantsKeyRelease) outer.wantsKeyRelease = true
  // Where the cursor goes is asked of the component that has the focus.
  if ('focused' in inner) Object.defineProperty(outer, 'focused', { get: () => inner.focused, set: (value: boolean) => (inner.focused = value), enumerable: true })
  return outer
}

function textPanel(content: string[]): Drawn {
  const panel = new Container()
  const lines = content.flatMap((line) => line.split('\n'))
  for (const line of lines.slice(0, MAX_LINES)) panel.addChild(new Text(colorsOnly(line), 0, 0))
  if (lines.length > MAX_LINES) panel.addChild(new Text(`… (${lines.length - MAX_LINES} more lines)`, 0, 0))
  return panel
}

export function createParts(tui: TUI) {
  const over = new Map<string, Drawn>()
  const under = new Map<string, Drawn>()
  const statuses = new Map<string, string>()

  function make(content: Panel): Drawn {
    if (typeof content !== 'function') return textPanel(content)
    try {
      return fenced(content(tui))
    } catch {
      return new Text(BROKEN, 0, 0)
    }
  }

  function remove(key: string): void {
    for (const panels of [over, under]) {
      panels.get(key)?.dispose?.()
      panels.delete(key)
    }
  }

  return {
    panel(key: string, content: Panel | undefined, below = false): void {
      remove(key)
      if (content) (below ? under : over).set(key, make(content))
    },
    status(key: string, text: string | undefined): void {
      if (text) statuses.set(key, colorsOnly(text.replace(/\s+/g, ' ')))
      else statuses.delete(key)
    },
    /** What goes over the message. */
    over: (): Component[] => [...over.values()],
    /** What goes under it, with the status on one line at the end. */
    under(): Component[] {
      const line = [...statuses.keys()].sort().map((key) => statuses.get(key)).join('  ')
      return [...under.values(), ...(line ? [new TruncatedText(line, 0, 0)] : [])]
    },
    clear(): void {
      for (const key of [...over.keys(), ...under.keys()]) remove(key)
      statuses.clear()
    },
  }
}
