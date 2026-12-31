// The other two shapes of a tool in the history, beside the card: a block, painted when the terminal is known to be dark,
// and rows with a bar at their left.
import { getCapabilities, truncateToWidth, visibleWidth, wrapTextWithAnsi, type RgbColor } from '@earendil-works/pi-tui'
import { inside, plainCard, TITLE_ROOM, type Card } from './card.ts'
import { dim } from './paint.ts'

/** What starts a background, by the state it is of. */
export type Fill = (state: 'running' | 'ok' | 'failed' | 'left') => string | undefined

const FILLS = {
  running: ['42;38;20', 235],
  ok: ['26;46;26', 235],
  failed: ['46;26;26', 52],
  left: ['28;28;28', 235],
} as const

/** Only over a background known to be dark: on a light one the text of the terminal would not be read. */
export function fillFor(background: RgbColor | undefined): Fill | undefined {
  if (!background || (0.2126 * background.r + 0.7152 * background.g + 0.0722 * background.b) / 255 >= 0.5) return undefined
  return (state) => {
    const [rgb, indexed] = FILLS[state]
    return getCapabilities().trueColor ? `\x1b[48;2;${rgb}m` : `\x1b[48;5;${indexed}m`
  }
}

/** The title, whole over as many rows as it needs, with the hint at the right of the first. */
function heading({ title, hint }: Pick<Card, 'title' | 'hint'>, room: number): string[] {
  const shown = hint && room - hint.length - 1 >= TITLE_ROOM ? hint : undefined
  const [first = '', ...rest] = wrapTextWithAnsi(title, shown ? room - shown.length - 1 : room)
  return [shown ? first + ' '.repeat(room - visibleWidth(first) - shown.length) + dim(shown) : first, ...rest]
}

/** What cuts a line resets its colors, so the background starts again after it. */
const painted = (line: string, fill: string | undefined) => (fill ? `${fill}${line.replace(/\x1b\[(?:0|49)?m/g, (reset) => reset + fill)}\x1b[49m` : line)

export function block({ fill, ...parts }: Omit<Card, 'color'> & { fill?: string }, width: number): string[] {
  const room = inside(width)
  if (room === width || width < 1) return plainCard(parts, width).map((line) => painted(line, fill))

  const { rows, foot } = parts
  const lines = ['', ...heading(parts, width - 2), '', ...(rows.length > 0 ? [...rows, ''] : []), ...(foot ? [foot, ''] : [])]
  return lines.map((line) => {
    const shown = truncateToWidth(line, width - 2, '…')
    return painted(` ${shown}${' '.repeat(width - 1 - visibleWidth(shown))}`, fill)
  })
}

/** A long title is cut to stay on its line, unless `whole`. */
export function barred({ color, whole, ...parts }: Omit<Card, 'foot'> & { whole?: boolean }, width: number): string[] {
  if (inside(width) === width || width < 1) return plainCard(parts, width)
  const room = width - 2
  const hinted = parts.hint && room - parts.hint.length - 1 >= TITLE_ROOM ? parts.hint.length + 1 : 0
  const title = whole ? parts.title : truncateToWidth(parts.title, room - hinted, '…')
  return [...heading({ ...parts, title }, room), ...parts.rows].map((line) => `${color('▎')} ${truncateToWidth(line, width - 2, '…')}`)
}
