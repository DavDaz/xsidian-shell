// The field of a secret: what is typed or pasted in it is counted, and never drawn.
import { Input, truncateToWidth, type Component, type Focusable } from '@earendil-works/pi-tui'

const DOTS = 40

export function createSecret(onSubmit: (value: string) => void): Component & Focusable {
  // Only for how it takes keys and pastes: it is never asked to draw.
  const input = new Input()
  input.onSubmit = onSubmit

  return {
    get focused() {
      return input.focused
    },
    set focused(value: boolean) {
      input.focused = value
    },
    render(width) {
      const { length } = input.getValue()
      const counted = length > 0 ? `${'•'.repeat(Math.min(length, DOTS))} (${length} characters)` : ''
      return [truncateToWidth(`> ${counted}`, width)]
    },
    handleInput: (data) => input.handleInput(data),
    invalidate() {},
  }
}
