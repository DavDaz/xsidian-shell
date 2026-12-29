import type { Terminal } from '@earendil-works/pi-tui'

const DRAWN = 40

// Control sequences and the strings that set links and titles. pi-tui's own stripping knows only some of them.
const SEQUENCES = /\x1b(\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(\x07|\x1b\\))/g
const plain = (written: string) => written.replace(SEQUENCES, '')

/** A terminal in memory: it keeps what is written to it and sends the keys a test presses. */
export class FakeTerminal implements Terminal {
  written = ''
  stopped = false
  columns = 60
  rows = 30
  kittyProtocolActive = false
  private input: (data: string) => void = () => {}

  start(onInput: (data: string) => void): void {
    this.input = onInput
    this.stopped = false
  }
  stop(): void {
    this.stopped = true
  }
  async drainInput(): Promise<void> {}
  write(data: string): void {
    this.written += data
  }
  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
  setProgramStatus(): void {}

  /** Sends each sequence as one key press, then waits for the screen to draw. */
  async press(...keys: string[]): Promise<void> {
    for (const key of keys) this.input(key)
    await Bun.sleep(DRAWN)
  }

  /** Types text one character at a time. */
  async type(text: string): Promise<void> {
    await this.press(...text)
  }

  /** Everything written so far, without the terminal sequences. */
  text(): string {
    return plain(this.written)
  }

  /** The last frame drawn: what a person sees of the lines that changed. */
  lastFrame(): string {
    return plain(this.written.slice(this.written.lastIndexOf('\x1b[?2026h')))
  }

  /** What is left on screen: enough of a terminal to replay moves, line clearing, overwriting and the alternate screen. */
  onScreen(): string {
    let lines: string[] = ['']
    let row = 0
    let column = 0
    /** The main screen, while the alternate one is shown. */
    let main: { lines: string[]; row: number; column: number } | undefined
    for (const [token, count, across, command] of this.written.matchAll(/\x1b\[([0-9]*)(?:;([0-9]*))?([ABGHJK])|\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(?:\x07|\x1b\\))|\r|\n|[^\x1b\r\n]/g)) {
      const times = Number(count || 1)
      if (token === '\x1b[?1049h') (main = { lines, row, column }), (lines = ['']), (row = 0), (column = 0)
      else if (token === '\x1b[?1049l' && main) ({ lines, row, column } = main), (main = undefined)
      else if (command === 'A') row = Math.max(0, row - times)
      else if (command === 'B') row += times
      else if (command === 'G') column = times - 1
      else if (command === 'H') (row = times - 1), (column = Number(across || 1) - 1)
      else if (command === 'J') lines.length = 1, (lines[0] = '')
      else if (command === 'K') lines[row] = ''
      else if (token === '\r') column = 0
      else if (token === '\n') row++
      else if (!token.startsWith('\x1b')) {
        const line = (lines[row] ?? '').padEnd(column)
        lines[row] = line.slice(0, column) + token + line.slice(column + 1)
        column++
      }
      // Clearing leaves the cursor where it was, on a line that is not there until something is written.
      while (command !== 'J' && lines.length <= row) lines.push('')
    }
    return lines.map((line) => line.trimEnd()).join('\n')
  }

  /** What is written from now on. */
  async after(action: () => unknown): Promise<string> {
    const from = this.written.length
    await action()
    await Bun.sleep(DRAWN)
    return plain(this.written.slice(from))
  }
}
