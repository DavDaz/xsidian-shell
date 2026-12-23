// Questions to the person at the terminal.
import * as clack from '@clack/prompts'
import type { Question } from '../core/schemas.ts'
import { clean } from './report.ts'

export type Prompts = Pick<typeof clack, 'select' | 'text' | 'isCancel'>
export type ApprovePrompts = Pick<typeof clack, 'confirm' | 'isCancel'>

/** Every character of a command must be seen, so control and invisible ones are escaped, not removed. */
function visible(command: string): string {
  return command.replace(/[^\P{C}\n\t]|[\p{Zl}\p{Zp}]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`)
}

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
              ...(index + 1 === (recommended ?? 1) ? { hint: 'recommended' } : {}),
            })),
            initialValue: options[(recommended ?? 1) - 1],
          })
        : await prompts.text({ message, validate: (value) => (value?.trim() ? undefined : 'Write an answer') })

    return prompts.isCancel(answer) ? undefined : String(answer).trim()
  }
}

/** Says no when nobody can be asked. The default answer is always no. */
export function createApprove(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: ApprovePrompts = clack,
): (command: string) => Promise<boolean> {
  return async (command) => {
    if (!interactive) return false

    const answer = await prompts.confirm({ message: `Run this command?\n${visible(command)}`, initialValue: false })
    return !prompts.isCancel(answer) && answer === true
  }
}
