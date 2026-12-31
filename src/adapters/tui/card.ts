// A closed rounded card, as those of Gentle Shell: a title in its top rule, rows between two sides, and its foot.
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import { dim } from './paint.ts'

/** Under this width a frame leaves no room, so none is drawn. */
const NARROWEST = 12

/** The room a title keeps before the hint is left out. */
export const TITLE_ROOM = 10

export interface Card {
  title: string
  /** At the right of the top rule. */
  hint?: string
  /** Drawn at `inside` the width of the card. */
  rows: readonly string[]
  /** Words of the bottom rule. */
  foot?: string
  color(text: string): string
}

/** The width of a row of a card this wide. */
export const inside = (width: number) => Math.max(1, width < NARROWEST ? width : width - 4)

const fit = (line: string, width: number) => truncateToWidth(line, width, '…')

/** What is drawn where there is no room for a shape. */
export function plainCard({ title, rows, foot }: Pick<Card, 'title' | 'rows' | 'foot'>, width: number): string[] {
  if (width < 1) return []
  return [...wrapTextWithAnsi(title, width), ...rows, ...(foot ? wrapTextWithAnsi(foot, width) : [])].map((line) => fit(line, width))
}

/** A title or foot that does not fit in its rule goes on over rows: nothing of it is cut. */
export function card({ title, hint, rows, foot, color }: Card, width: number): string[] {
  if (width < NARROWEST) return plainCard({ title, rows, foot }, width)

  const side = color('│')
  const row = (line: string) => {
    const shown = fit(line, width - 4)
    return `${side} ${shown}${' '.repeat(width - 4 - visibleWidth(shown))} ${side}`
  }
  /** What a rule has for words, between its corners and the line that leads to them. */
  const room = width - 5
  const rule = (left: string, right: string, words: string, end = '') => {
    const used = end ? visibleWidth(end) + 3 : 0
    if (!words) return color(`${left}${'─'.repeat(width - 2 - used)}`) + (end ? ` ${dim(end)} ${color('─')}` : '') + color(right)
    const fill = '─'.repeat(room - visibleWidth(words) - used)
    return `${color(`${left}─`)} ${words} ${color(fill)}${end ? ` ${dim(end)} ${color('─')}` : ''}${color(right)}`
  }

  const shownHint = hint && room - hint.length - 3 >= TITLE_ROOM ? hint : undefined
  const [first = '', ...rest] = wrapTextWithAnsi(title, shownHint ? room - shownHint.length - 3 : room)
  const under = foot && visibleWidth(foot) > room ? wrapTextWithAnsi(foot, width - 4) : []

  return [
    rule('╭', '╮', first, shownHint),
    ...[...rest, ...rows, ...under].map(row),
    rule('╰', '╯', under.length > 0 ? '' : (foot ?? '')),
  ]
}
