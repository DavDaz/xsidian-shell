// The view of /agents: the runs of the agents of this session on the left and, on the right, all that the one pointed at
// did. As the view of gentle-shell, with its keys. /jobs is the same view over the commands left running.
import { matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'
import { cyan, dim, yellow } from './paint.ts'
import type { ShownRun } from './steps.ts'

/** From this width on, the list and the run are side by side. */
const SPLIT = 60
const LIST_SHARE = 0.32
const LIST_WIDTH = { min: 22, max: 34 }
/** The two borders, and the keys. */
const CHROME = 3
const SMALLEST = { width: 12, height: CHROME + 1 }

export interface AgentsView {
  /** The lines of a frame, which fill the terminal. */
  render(width: number, height: number): string[]
  /** Answers a key. */
  press(key: string): void
}

export interface AgentsViewOptions {
  title: string
  /** Said when there is nothing to list. */
  none: string
  /** What the keys call one of the list. */
  noun: string
  /** Stops the one pointed at, when what is listed can be stopped. */
  stop?(run: ShownRun): void
  /** Which of them `stop` stops, all when it is not given. */
  stops?(run: ShownRun): boolean
  /** Oldest first. */
  runs(): readonly ShownRun[]
  /** Whether a question is under the view. */
  asked(): boolean
  close(): void
}

const any = (key: string, ...names: Parameters<typeof matchesKey>[1][]) => names.some((name) => matchesKey(key, name))

/** Cut or filled to a width. */
export function pad(line: string, width: number): string {
  const shown = truncateToWidth(line, width, '…')
  return shown + ' '.repeat(Math.max(0, width - visibleWidth(shown)))
}

export function createAgentsView({ title: listTitle, none, noun, stop, stops, runs, asked, close }: AgentsViewOptions): AgentsView {
  const applies = stops ?? (() => true)
  let picked: ShownRun | undefined
  /** The run has the whole width. */
  let inside = false
  /** The first line shown of the run. Undefined while its end is followed. */
  let top: number | undefined
  /** As last drawn, which is what a key moves over. */
  let page = 1
  let last = 0

  /** Those at work first, and then the newest. */
  function listed(): ShownRun[] {
    const newest = [...runs()].reverse()
    return [...newest.filter((run) => !run.ended()), ...newest.filter((run) => run.ended())]
  }

  function current(all: ShownRun[]): ShownRun | undefined {
    if (!picked || !all.includes(picked)) picked = all[0]
    return picked
  }

  function move(by: number): void {
    const all = listed()
    const run = current(all)
    if (!run) return
    const next = all[Math.min(all.length - 1, Math.max(0, all.indexOf(run) + by))]
    if (next !== picked) top = undefined
    picked = next
  }

  function scroll(by: number): void {
    const to = Math.max(0, (top ?? last) + by)
    top = to >= last ? undefined : to
  }

  function list(all: ShownRun[], width: number, height: number): string[] {
    const at = all.indexOf(current(all)!)
    const from = Math.max(0, at - height + 1)
    return all.slice(from, from + height).map((run) => {
      // The glyph has a color of its own, which would end the one around it.
      const line = run === picked ? `${cyan('›')} ${run.glyph()} ${cyan(run.name)}` : `  ${run.glyph()} ${run.name}`
      return truncateToWidth(line, width, '…')
    })
  }

  function detail(run: ShownRun, width: number, height: number): string[] {
    const head = [run.title, dim(run.spent()), ''].slice(0, Math.max(0, height - 1))
    const body = run.whole(width)
    page = Math.max(1, height - head.length)
    last = Math.max(0, body.length - page)
    // What was above may be shorter than it was, on a wider terminal.
    const from = Math.min(top ?? last, last)
    return [...head, ...body.slice(from, from + page)]
  }

  function keys(split: boolean): string {
    if (asked()) return yellow('A question is waiting. q closes this and shows it.')
    const pointed = current(listed())
    const key = stop && (pointed ? applies(pointed) : !stops) ? 's stop · ' : ''
    if (inside) return dim(`↑↓ scroll · ${key}f follow · Esc back · q close`)
    const move = `↑↓ ${noun} · ${key}`
    return dim(split ? `${move}PgUp/PgDn scroll · f follow · Enter expand · q close` : `${move}Enter open · q close`)
  }

  return {
    render(width, height) {
      if (width < SMALLEST.width || height < SMALLEST.height) return height > 0 ? [truncateToWidth('q closes', width, '')] : []

      const all = listed()
      const run = current(all)
      const inner = width - 4
      const rows = height - CHROME
      const split = !inside && width >= SPLIT
      const active = all.filter((one) => !one.ended()).length
      const title = truncateToWidth(` ${listTitle} · ${active} active · ${all.length - active} finished `, width - 3, '…')

      let body: (row: number) => string
      if (!run) {
        // Said whole, whatever the width.
        const words = none.split(' ').reduce<string[]>((lines, word) => {
          const joined = `${lines.at(-1) ?? ''} ${word}`.trim()
          return lines.length > 0 && joined.length <= inner ? [...lines.slice(0, -1), joined] : [...lines, word]
        }, [])
        body = (row) => dim(words[row] ?? '')
      } else if (split) {
        const side = Math.min(LIST_WIDTH.max, Math.max(LIST_WIDTH.min, Math.floor(inner * LIST_SHARE)))
        const left = list(all, side, rows)
        const right = detail(run, inner - side - 3, rows)
        body = (row) => `${pad(left[row] ?? '', side)} ${dim('│')} ${right[row] ?? ''}`
      } else {
        const lines = inside ? detail(run, inner, rows) : list(all, inner, rows)
        body = (row) => lines[row] ?? ''
      }

      const framed = (line: string) => `${dim('│')} ${pad(line, inner)} ${dim('│')}`
      return [
        `${dim('╭─')}${title}${dim(`${'─'.repeat(Math.max(0, width - 3 - visibleWidth(title)))}╮`)}`,
        ...Array.from({ length: rows }, (_, row) => framed(body(row))),
        framed(keys(split)),
        dim(`╰${'─'.repeat(width - 2)}╯`),
      ]
    },
    press(key) {
      if (any(key, 'q', 'ctrl+c')) close()
      else if (stop && any(key, 's')) {
        const run = current(listed())
        if (run && applies(run)) stop(run)
      }
      else if (any(key, 'escape')) inside ? (inside = false) : close()
      else if (key === 'F' || any(key, 'enter', 'tab', 'shift+f')) inside = !inside && runs().length > 0
      else if (any(key, 'f')) top = undefined
      else if (any(key, 'pageDown', 'ctrl+j')) scroll(page)
      else if (any(key, 'pageUp', 'ctrl+k')) scroll(-page)
      else if (any(key, 'down', 'j')) inside ? scroll(1) : move(1)
      else if (any(key, 'up', 'k')) inside ? scroll(-1) : move(-1)
    },
  }
}
