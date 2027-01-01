// The rule over the message being written: what the screen is doing, with a flower and a light that move while it works.
// The looks are those of gentle-shell, in the colors of the terminal's own palette.
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'
import { bold, dim, magenta } from './paint.ts'

/** How long each step of the movement lasts. */
export const BAR_STEP_MS = 80

const FLOWERS = ['✿', '❀', '❁', '✾']
const SHADES = [dim, same, bold, same]
/** Steps the light is out of the text before it enters again. */
const DARK_STEPS = 6

function same(text: string): string {
  return text
}

export interface BarState {
  label: string
  /** What the keys do, after the label. */
  keys?: string
  /** The step of the movement. Without one it is still. */
  step?: number
}

/** The text with a light that goes over it, brightest where it is. */
function lit(text: string, step: number): string {
  const letters = [...text]
  const light = (step % (letters.length + DARK_STEPS)) - DARK_STEPS / 2
  return letters
    .map((letter, index) => {
      const far = Math.abs(light - index)
      if (far > 2) return dim(letter)
      return magenta(far === 0 ? bold(letter) : far === 2 ? dim(letter) : letter)
    })
    .join('')
}

/** One row. `more` is what the editor says of the lines that do not fit in it. */
export function inputBar(width: number, { label, keys = '', step }: BarState, more?: string): string {
  const flower = step === undefined ? bold(FLOWERS[0]!) : SHADES[step % SHADES.length]!(FLOWERS[step % FLOWERS.length]!)
  const end = more ? dim(` ${more} ─`) : ''
  const said = `${dim('─ ')}${magenta(flower)} ${step === undefined ? dim(label) : lit(label, step)}${dim(keys)} `
  const start = truncateToWidth(said, Math.max(0, width - visibleWidth(end)), '…')
  const rule = '─'.repeat(Math.max(0, width - visibleWidth(start) - visibleWidth(end)))
  return truncateToWidth(start + dim(rule) + end, width, '')
}
