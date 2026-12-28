// What an extension sees as the screen: its questions and notices go to ours. What draws in the screen of Pi is not
// there yet, and says so once.
import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import { clean, cleanLines } from '../report.ts'
import type { Front } from '../terminal.ts'

/** The colours of Pi are not used, so what an extension paints stays as it wrote it. */
const PLAIN = new Proxy({}, { get: () => (...args: unknown[]) => args.at(-1) ?? '' })

export function createUi({ print, prompts, interactive }: Front): ExtensionUIContext {
  const told = new Set<string>()
  const missing = (what: string) => {
    if (!told.has(what)) print(`\nAn extension wants to ${what}, which xsidian-shell cannot show yet.`)
    told.add(what)
  }
  const statuses = new Map<string, string>()

  const answered = async <T>(ask: () => Promise<T | symbol>): Promise<T | undefined> => {
    if (!interactive) return undefined
    const answer = await ask()
    return prompts.isCancel(answer) ? undefined : (answer as T)
  }

  const ui = {
    select: (title: string, options: string[]) =>
      answered(() => prompts.select({ message: clean(title), options: options.map((value) => ({ value, label: clean(value) })) })),
    confirm: async (title: string, message: string) => {
      print(cleanLines(message))
      return (await answered(() => prompts.confirm({ message: clean(title), initialValue: false }))) === true
    },
    input: (title: string) => answered(() => prompts.text({ message: clean(title) })),
    editor: (title: string, prefill?: string) => answered(() => prompts.text({ message: clean(title), initialValue: prefill })),
    notify: (message: string) => print(`\n${cleanLines(message)}`),
    setStatus: (key: string, text: string | undefined) => {
      if (text && statuses.get(key) !== text) print(cleanLines(text))
      statuses.set(key, text ?? '')
    },
    setWidget: () => missing('keep a panel on the screen'),
    setFooter: () => missing('change the foot of the screen'),
    setHeader: () => missing('change the head of the screen'),
    custom: async () => void missing('open its own window'),
    setEditorComponent: () => missing('change the editor'),
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setTitle: () => {},
    onTerminalInput: () => () => {},
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => '',
    getEditorComponent: () => undefined,
    addAutocompleteProvider: () => {},
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'xsidian-shell has no themes' }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
    theme: PLAIN,
  }

  return ui as unknown as ExtensionUIContext
}
