// Colors what is printed on the screen by what each line says. It takes text already cleaned and changes no letter.

const style = (on: number, off: number) => (text: string) => `\x1b[${on}m${text}\x1b[${off}m`

export const bold = style(1, 22)
export const dim = style(2, 22)
export const italic = style(3, 23)
export const underline = style(4, 24)
export const strikethrough = style(9, 29)
// The colors of the terminal's own palette, which reads on a light and on a dark background.
export const red = style(31, 39)
export const green = style(32, 39)
export const yellow = style(33, 39)
export const magenta = style(35, 39)
export const cyan = style(36, 39)

const LINES: [RegExp, (text: string) => string][] = [
  [/^> /, bold],
  [/^\[(Context|Skills|Extensions|Updates)\]$/, cyan],
  [/^( {2}· |Tokens: |Context: )/, dim],
  [/^Verified: /, green],
  [/^(Not verified: |INCOMPLETE: )/, yellow],
  [/^(FAILED: |REJECTED: )/, red],
]

/** What a line of a diff may start with. Anything else ends it. */
const IN_DIFF = /^([ +\-@\\]|diff |index |new file |deleted file |old mode |new mode |Binary )/

function diffLine(line: string): string {
  if (line.startsWith('+++ ') || line.startsWith('--- ')) return line
  if (line.startsWith('+')) return green(line)
  if (line.startsWith('-')) return red(line)
  return line.startsWith('@@') ? cyan(line) : line
}

export function paint(text: string): string {
  let inDiff = false
  return text
    .split('\n')
    .map((line) => {
      inDiff = line.startsWith('diff --git ') || (inDiff && IN_DIFF.test(line))
      if (inDiff) return diffLine(line)
      const found = LINES.find(([pattern]) => pattern.test(line))
      return found ? found[1](line) : line
    })
    .join('\n')
}
