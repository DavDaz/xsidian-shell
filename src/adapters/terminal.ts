// Questions to the person at the terminal.
import * as clack from '@clack/prompts'
import type { Question } from '../core/schemas.ts'
import { clean } from './report.ts'

export type Prompts = Pick<typeof clack, 'select' | 'text' | 'isCancel'>

/** Gives no answer, instead of waiting forever, when nobody can be asked. */
export function createAsk(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: Prompts = clack,
): (question: Question) => Promise<string | undefined> {
  return async ({ question, options, recommended }) => {
    if (!interactive) return undefined

    const message = clean(question)
    const answer =
      options.length > 0
        ? await prompts.select<string>({
            message,
            options: options.map((value, index) => ({
              value,
              label: clean(value),
              ...(index + 1 === recommended ? { hint: 'recommended' } : {}),
            })),
            initialValue: options[(recommended ?? 1) - 1],
          })
        : await prompts.text({ message, validate: (value) => (value?.trim() ? undefined : 'Write an answer') })

    return prompts.isCancel(answer) ? undefined : String(answer).trim()
  }
}
