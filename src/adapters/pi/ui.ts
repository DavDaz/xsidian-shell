// What an extension sees as the screen: its questions and notices go to ours. What it draws goes to the stage, which only
// the conversation of the screen has; without one, it is told once that it cannot.
import type { ExtensionUIContext, ExtensionUIDialogOptions } from '@earendil-works/pi-coding-agent'
import { getKeybindings } from '@earendil-works/pi-tui'
import { clean, cleanLines, plain } from '../report.ts'
import type { Front } from '../terminal.ts'
import type { Stage } from '../tui/screen.ts'

/** The colours of Pi are not used where nothing is drawn, so what an extension paints stays as it wrote it. */
const PLAIN = new Proxy({}, { get: () => (...args: unknown[]) => args.at(-1) ?? '' })

/** Where Pi keeps the theme that `initTheme` sets, for every part of it to share. It does not export it. */
const THEME = Symbol.for('@earendil-works/pi-coding-agent:theme')

/** The signal of a question: the one given with it, its time, or both. */
function until({ signal, timeout }: ExtensionUIDialogOptions = {}): { signal?: AbortSignal } {
  const signals = [...(signal ? [signal] : []), ...(timeout ? [AbortSignal.timeout(timeout)] : [])]
  return signals.length > 0 ? { signal: AbortSignal.any(signals) } : {}
}

/** `ended`: once true, an extension of the session that ended draws nothing more. */
export function createUi({ print, prompts, interactive }: Front, stage?: Stage, ended: () => boolean = () => false): ExtensionUIContext {
  const told = new Set<string>()
  const missing = (what: string) => {
    if (!told.has(what)) print(`\nAn extension wants to ${what}, which xsidian-shell cannot show.`)
    told.add(what)
  }
  const statuses = new Map<string, string>()
  const drawing = () => (ended() ? undefined : stage)
  const theme = () => (stage ? (globalThis as Record<symbol, unknown>)[THEME] : PLAIN) as ExtensionUIContext['theme']
  const said = (text: string) => clean(plain(text))

  const answered = async <T>(ask: () => Promise<T>): Promise<Exclude<T, symbol> | undefined> => {
    if (!interactive) return undefined
    const answer = await ask()
    return prompts.isCancel(answer) ? undefined : (answer as Exclude<T, symbol>)
  }

  const ui: Partial<ExtensionUIContext> = {
    select: (title, options, opts) =>
      answered(() => prompts.select({ message: said(title), options: options.map((value) => ({ value, label: said(value) })), ...until(opts) })),
    confirm: async (title, message, opts) => {
      print(cleanLines(plain(message)))
      return (await answered(() => prompts.confirm({ message: said(title), initialValue: false, ...until(opts) }))) === true
    },
    input: (title, _placeholder, opts) => answered(() => prompts.text({ message: said(title), ...until(opts) })),
    editor: (title, prefill) => answered(() => prompts.text({ message: said(title), initialValue: prefill })),
    notify: (message) => print(`\n${cleanLines(plain(message))}`),
    setStatus: (key, text) => {
      if (stage) return drawing()?.status(key, text)
      if (text && statuses.get(key) !== text) print(cleanLines(plain(text)))
      statuses.set(key, text ?? '')
    },
    setWidget: ((key: string, content: string[] | ((tui: never, theme: never) => never) | undefined, options?: { placement?: string }) => {
      if (!stage) return missing('keep a panel on the screen')
      const panel = typeof content === 'function' ? (tui: unknown) => content(tui as never, theme() as never) : content
      drawing()?.panel(key, panel, options?.placement === 'belowEditor')
    }) as ExtensionUIContext['setWidget'],
    custom: (async (factory, options) => {
      if (!stage) return void missing('open its own window')
      return drawing()?.window(
        // Pi adds keys of its own to these, which no screen but its own has.
        (tui, done) => factory(tui, theme(), getKeybindings() as never, done),
        options?.overlay ? { options: options.overlayOptions, onHandle: options.onHandle } : undefined,
      )
    }) as ExtensionUIContext['custom'],
    setEditorText: (text) => drawing()?.setDraft(text),
    getEditorText: () => drawing()?.draft() ?? '',
    pasteToEditor: (text) => drawing()?.pasteDraft(text),
    setFooter: () => missing('change the foot of the screen'),
    setHeader: () => missing('change the head of the screen'),
    setEditorComponent: () => missing('change the editor'),
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setTitle: () => {},
    onTerminalInput: () => () => {},
    getEditorComponent: () => undefined,
    addAutocompleteProvider: () => {},
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'xsidian-shell has no themes' }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  }
  Object.defineProperty(ui, 'theme', { get: theme, enumerable: true })

  return ui as ExtensionUIContext
}
