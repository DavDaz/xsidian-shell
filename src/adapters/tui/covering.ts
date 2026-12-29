// A view over the whole terminal, drawn on its alternate screen. The main one and its scrollback stay as they are: what
// happens meanwhile is drawn there once the view is closed.
import { TuiMainScreen } from '@earendil-works/pi-tui'

const ENTER = '\x1b[?1049h'
const LEAVE = '\x1b[?1049l'
// A terminal with the Kitty protocol keeps what it was asked about the keys for each screen: the flags pi-tui asks for.
const PUSH_KEYS = '\x1b[>7u'
const POP_KEYS = '\x1b[<u'

/** What a line ends with, so that neither a color nor a link goes on in the next one. */
const RESET = '\x1b[0m\x1b]8;;\x07'

/** Gives the lines of a frame, none wider than `width` and no more than `height`. */
export type Cover = (width: number, height: number) => string[]

export class CoveringScreen extends TuiMainScreen {
  private view?: Cover
  private keys = false
  /** What is drawn of the view, and the size it was drawn for. */
  private drawn: { lines: string[]; size: string } | undefined

  cover(view: Cover | undefined): void {
    if (Boolean(view) !== Boolean(this.view)) {
      if (view) {
        this.keys = this.terminal.kittyProtocolActive
        this.terminal.write(ENTER + (this.keys ? PUSH_KEYS : ''))
      } else this.terminal.write(this.leaving())
    }
    this.view = view
    this.drawn = undefined
    this.requestRender()
  }

  private leaving = () => (this.keys ? POP_KEYS : '') + LEAVE

  protected override doRender(): void {
    if (!this.view) return super.doRender()
    if (this.stopped) return

    const { columns, rows } = this.terminal
    const size = `${columns}x${rows}`
    const lines = this.view(columns, rows)
    const before = this.drawn?.size === size ? this.drawn.lines : undefined
    const changed = Array.from({ length: Math.max(lines.length, before?.length ?? 0) }, (_, row) => row)
      .filter((row) => lines[row] !== before?.[row])
      .map((row) => `\x1b[${row + 1};1H\x1b[2K${lines[row] ?? ''}${RESET}`)
    this.drawn = { lines, size }
    if (changed.length > 0) this.terminal.write(`\x1b[?2026h${before ? '' : '\x1b[2J'}${changed.join('')}\x1b[?2026l`)
  }

  /** For a program that ends without closing the screen. */
  protected override getExitRestorePrefix(): string {
    return (this.view ? this.leaving() : '') + super.getExitRestorePrefix()
  }
}
