// The questions of a run, asked on the screen. They take and give what clack's do, so `terminal.ts` works with either.
import { CANCEL_SYMBOL, isCancel, type confirm, type multiselect, type password, type select, type text } from '@clack/prompts'
import { Editor, Text, type Component, type EditorTheme, type TUI } from '@earendil-works/pi-tui'
import { holdsKey } from '../bedrock-auth.ts'
import { cleanLines } from '../report.ts'
import type { Front } from '../terminal.ts'
import { createChoice, createChoices } from './choice.ts'
import { createSearch } from './search.ts'
import { createSecret } from './secret.ts'

/** Those of a run, and the ones only the screen asks: several options, and one of a list to search. */
export type ScreenPrompts = Front['prompts'] & { multiselect: typeof multiselect; pick: typeof pick }

/** `query`: what is already written in the search. */
declare function pick(question: {
  message: string
  options: { value: string; label: string; hint?: string }[]
  initialValue?: string
  query?: string
}): Promise<string | symbol>

/** What a question puts under its message, and which part takes the keys. */
export interface Open {
  parts: Component[]
  focus: Component
}

/**
 * Shows a question until it is answered. `shown` is the answer as it stays in the history.
 * Gives the cancel symbol when the person cancels.
 */
export type Hold = <T>(message: string, open: (answer: (value: T, shown: string) => void) => Open) => Promise<T | typeof CANCEL_SYMBOL>

export function createPrompts(tui: TUI, theme: EditorTheme, hold: Hold): ScreenPrompts {
  const selectOne = <Value>({ message, options, initialValue }: Parameters<typeof select<Value>>[0]) => {
    const items = options.map(({ value, label, hint }) => ({ label: label ?? String(value), hint }))
    const initial = Math.max(0, options.findIndex((option) => option.value === initialValue))

    return hold<Value>(message, (answer) => {
      const choice = createChoice(items, initial, (index) => answer(options[index]!.value, items[index]!.label))
      return { parts: [choice], focus: choice }
    })
  }

  const selectSeveral = <Value>({ message, options }: Parameters<typeof multiselect<Value>>[0]) => {
    const items = options.map(({ value, label, hint }) => ({ label: label ?? String(value), hint }))

    return hold<Value[]>(message, (answer) => {
      const choices = createChoices(items, (indexes) =>
        answer(
          indexes.map((index) => options[index]!.value),
          indexes.map((index) => items[index]!.label).join(', '),
        ),
      )
      return { parts: [choices, new Text('Space marks, Enter sends', 0, 0)], focus: choices }
    })
  }

  const yesOrNo = ({ message, initialValue = true }: Parameters<typeof confirm>[0]) =>
    selectOne<boolean>({
      message,
      options: [
        { value: true, label: 'Yes' },
        { value: false, label: 'No' },
      ],
      initialValue,
    })

  const write = ({ message, initialValue = '', validate }: Parameters<typeof text>[0]) =>
    hold<string>(message, (answer) => {
      const editor = new Editor(tui, theme)
      const problem = new Text('', 0, 0)
      editor.setText(cleanLines(initialValue))
      editor.onSubmit = (value) => {
        const wrong = typeof validate === 'function' ? validate(value) : undefined
        if (!wrong) return answer(value, value)
        // Submitting empties the editor, and what was typed should not be lost, unless it is a key, which is not left in sight.
        editor.setText(holdsKey(value) ? '' : value)
        problem.setText(cleanLines(String(wrong instanceof Error ? wrong.message : wrong)))
      }
      return { parts: [editor, problem], focus: editor }
    })

  const secret = ({ message }: Parameters<typeof password>[0]) =>
    hold<string>(message, (answer) => {
      const field = createSecret((value) => answer(value, '(hidden)'))
      return { parts: [field, new Text('Enter sends, Esc cancels', 0, 0)], focus: field }
    })

  const search: ScreenPrompts['pick'] = ({ message, options, initialValue, query = '' }) =>
    hold<string>(message, (answer) => {
      const initial = Math.max(0, options.findIndex((option) => option.value === initialValue))
      const found = createSearch(options, initial, query, (index) => answer(options[index]!.value, options[index]!.label))
      return { parts: [found], focus: found }
    })

  return { select: selectOne, multiselect: selectSeveral, confirm: yesOrNo, text: write, password: secret, pick: search, isCancel } as ScreenPrompts
}
