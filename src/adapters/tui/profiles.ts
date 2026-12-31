// The view of "Models and profiles": the profiles as tabs and, under them, a table of the agents with their model and
// effort. What is changed is a draft until it is saved or used. What is chosen or asked is in a window over the table.
// It knows nothing of files or of AWS.
import { getKeybindings, Input, matchesKey, sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from '@earendil-works/pi-tui'
import { holdsKey, KEY_NOT_TAKEN } from '../bedrock-auth.ts'
import { EFFORTS, followed, PHASES, sameRows, type Effort, type NamedProfile, type Phase, type Profile, type Row } from '../config.ts'
import type { Profiles } from '../profiles.ts'
import { clean, cleanLines, formatError, visible } from '../report.ts'
import { pad } from './agents.ts'
import { createChoice } from './choice.ts'
import { cyan, dim, green, red, yellow } from './paint.ts'
import { createSearch } from './search.ts'
import { shortModel } from './steps.ts'

export interface ModelList {
  options: { value: string; label: string; hint?: string }[]
  /** How many are left out, as the account has not enabled them. */
  left: number
  /** What could not be listed, and why. */
  notes: string[]
}

export interface ProfileActions {
  /** The profile the session runs with. */
  inUse(): string
  /** Whether the session has this profile, with these rows. */
  sessionHas(profile: NamedProfile): boolean
  /** The model an agent runs on with this profile. */
  resolve(profile: NamedProfile, phase: Phase): string
  /** The levels of effort a model takes. Undefined when no installed package gives it. */
  efforts(model: string): Effort[] | undefined
  /** What each agent runs with now. */
  current(): Profile
  /** `current`: the model of the row, listed also when the account has not enabled it. */
  models(current: string): Promise<ModelList>
  save(name: string, rows: Profile): Promise<Profiles>
  use(name: string, rows: Profile): Promise<void>
  makeDefault(name: string, rows: Profile): Promise<Profiles>
  create(name: string, rows: Profile): Promise<Profiles>
  rename(from: string, to: string): Promise<Profiles>
  remove(name: string): Promise<Profiles>
}

export interface ProfilesViewOptions {
  /** As they are saved. */
  saved: Profiles
  actions: ProfileActions
  close(): void
  /** What is shown changed without a key. */
  redraw(): void
}

export interface ProfilesView {
  /** The lines of a frame, which fill the terminal. */
  render(width: number, height: number): string[]
  press(key: string): void
}

interface Agent {
  name: string
  /** Whom the title of a window says it changes. */
  who: string
  /** Those a change of the row is given to. */
  phases: readonly Phase[]
  does: string
}

const one = (name: string, phase: Phase, does: string): Agent => ({ name, who: name, phases: [phase], does })

/** The rows of the table. The first is the line of its columns, which stands for every agent. */
const AGENTS: Agent[] = [
  { name: 'Agent ▾', who: 'every agent', phases: PHASES, does: 'Sets them all: the model (Enter) or the effort (e) of every agent, the orchestrator included.' },
  one('orchestrator', 'chat', 'The agent of the screen: it converses with you, edits and delegates.'),
  one('xsidian-ai-explore', 'explore', 'Reads the code and reports what it found, for a request or the screen.'),
  one('xsidian-ai-plan', 'plan', 'Writes the document of a large change, and rewrites it when you change it.'),
  one('xsidian-ai-triage', 'triage', 'Sizes a request before anything is done.'),
  one('xsidian-ai-verify', 'verify', 'Reviews a risky change in a copy of the project.'),
  one('xsidian-ai-worker', 'work', 'Makes the changes: small ones, tasks, corrections and what is delegated.'),
  one('review-risk', 'review-risk', 'Looks for what a change could expose, lose or break for good.'),
  one('review-resilience', 'review-resilience', 'Looks at how a change behaves when something fails.'),
  one('review-readability', 'review-readability', 'Looks at what others read or depend on: APIs, messages, docs.'),
  one('review-reliability', 'review-reliability', 'Looks for wrong behavior that no test pins.'),
  one('review-refuter', 'review-refuter', 'Tries to disprove what would block a change.'),
  one('review-validator', 'review-validator', 'Checks the correction of what a review blocked.'),
  one('judge-a', 'judge-a', 'Judges the changes for /judge, without seeing what the other finds.'),
  one('judge-b', 'judge-b', 'Judges the same changes for /judge, apart from the first.'),
  one('judge-fix', 'judge-fix', 'Corrects what the judges of /judge block.'),
]

/** The view opens on the orchestrator. */
const FIRST = 1

const ofAll = (agent: Agent) => agent.phases.length > 1

const nameOf = (phase: Phase) => AGENTS.find((agent) => !ofAll(agent) && agent.phases[0] === phase)!.name

const KEYS = ['←→ profile', '↑↓ row', 'Enter model', 'e effort', 's save', 'u use', 'd default', 'n new', 'm menu', 'Esc/q close']
const SHORT_KEYS = ['q close', 'Enter model', 'e s u d n m']

const NAME_WIDTH = 18
/** From this width on, the effort has a column of its own. */
const WIDE = 70
/** The two borders. */
const CHROME = 2
const SMALLEST = { width: 24, height: CHROME + 4 }
/** From this size on a window leaves the table in sight around it. Under it, it takes the whole room. */
const ROOMY = { width: 36, height: 10 }
/** The columns inside a window: of a question or a field, and of the list of models. */
const NARROW_WINDOW = 44
const WIDE_WINDOW = 76
/** What the lists show of the models at most. */
const LISTED = 10
/** What a list or a field keeps of the height, under what is said over it. */
const COMPONENT = 4
const RESET = '\x1b[0m'

/** Text of the file, of a model or of a package: nothing in it is obeyed by the terminal. */
const shown = (text: string) => clean(visible(text))

const reason = (error: unknown) => visible(cleanLines(formatError(error)))

const any = (key: string, ...names: Parameters<typeof matchesKey>[1][]) => names.some((name) => matchesKey(key, name))

const wrap = (text: string, width: number) => wrapTextWithAnsi(text, width)

const plain = (text: string) => text

/** Text cut to a width, without the sequences that would end the color around it. */
const cut = (text: string, width: number) => (visibleWidth(text) <= width ? text : `${sliceByColumn(text, 0, Math.max(0, width - 1), true)}…`)

/** A value of the table: yellow and with a star while it is not saved. */
const value = (text: string, changed: boolean, paint = plain) => (changed ? yellow(`${text} *`) : paint(text))

/** Lines inside a frame with its title. */
function framed(title: string, body: string[], width: number, rows: number, border: (text: string) => string): string[] {
  const named = truncateToWidth(` ${title} `, width - 3, '…')
  return [
    `${border('╭─')}${named}${border(`${'─'.repeat(Math.max(0, width - 3 - visibleWidth(named)))}╮`)}`,
    ...Array.from({ length: rows }, (_, row) => `${border('│')} ${pad(body[row] ?? '', width - 4)} ${border('│')}`),
    border(`╰${'─'.repeat(width - 2)}╯`),
  ]
}

/**
 * A line of a window drawn over one of the table, by columns. A wide character that an edge of the window would cut
 * leaves its column empty, which `compositeTuiLine` of pi-tui puts at the end of the line instead, moving the rest.
 */
function over(line: string, window: string, column: number, width: number, total: number): string {
  const end = column + width
  const left = sliceByColumn(line, 0, column, true)
  const right = sliceByColumn(line, end, total - end, true)
  const space = (columns: number) => ' '.repeat(Math.max(0, columns))
  return `${left}${space(column - visibleWidth(left))}${RESET}${window}${RESET}${space(total - end - visibleWidth(right))}${right}`
}

/** The keys, broken only between one and the next. */
function wrapKeys(keys: string[], width: number): string[] {
  const lines = keys.reduce<string[]>((done, key) => {
    const joined = done.length > 0 ? `${done.at(-1)} · ${key}` : key
    return done.length > 0 && visibleWidth(joined) <= width ? [...done.slice(0, -1), joined] : [...done, key]
  }, [])
  return lines.map((line) => dim(truncateToWidth(line, width, '…')))
}

/** The lines around the one pointed at, when they do not all fit. */
function around<T>(lines: readonly T[], at: number, height: number): T[] {
  const from = Math.max(0, Math.min(at - Math.floor(height / 2), lines.length - height))
  return lines.slice(from, from + height)
}

/** Without what says nothing, so two that are the same compare as such. */
function tidy(row: Row): Row | undefined {
  const { model, effort } = row
  return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined
}

/** What all have, or undefined when they differ. */
const shared = <T>(values: T[]) => (values.every((value) => value === values[0]) ? { value: values[0]! } : undefined)

interface Dialog {
  title: string
  said: string[]
  component: Component
  keys: string[]
  /** The columns it would take inside its frame. */
  width: number
  /** `q` closes the view from it, as it takes no text. */
  quits: boolean
  /** It asks about the changes that are not saved. */
  leaving?: true
}

export function createProfilesView({ saved: given, actions, close, redraw }: ProfilesViewOptions): ProfilesView {
  let saved = given
  let tab = Object.hasOwn(saved.profiles, actions.inUse()) ? actions.inUse() : saved.default
  /** As saved. Empty for one that another program took out of the file meanwhile. */
  const stored = (name: string): Profile => structuredClone(saved.profiles[name] ?? {})
  let draft = stored(tab)
  let at = FIRST
  /** The window over the table, while one is open. */
  let dialog: Dialog | undefined
  /** What the last key came to. */
  let notice: { text: string; paint: (text: string) => string } | undefined
  /** What is being done, so that no key does it again. */
  let busy: string | undefined
  /** How many models the list shows, as last drawn. */
  let listed = LISTED
  /** Nothing fits, as last drawn. */
  let tiny = false

  const say = (text: string, paint = plain) => void (notice = { text, paint })
  const refuse = (text: string) => say(text, red)
  const saidSaved = (text: string) => say(text, green)
  const changed = () => !sameRows(draft, stored(tab))
  const rows = () => ({ name: tab, rows: structuredClone(draft) })
  /** The model of a row, or what it comes to when it names none. */
  const modelOf = (phase: Phase) => draft[phase]?.model ?? actions.resolve(rows(), phase)

  function open(name: string): void {
    tab = name
    draft = stored(name)
    notice = undefined
  }

  function set(phase: Phase, row: Row): void {
    const kept = tidy(row)
    if (kept) draft[phase] = kept
    else delete draft[phase]
  }

  function act(label: string, work: () => Promise<void>): void {
    busy = label
    notice = undefined
    void work()
      .catch((error: unknown) => refuse(reason(error)))
      .finally(() => {
        busy = undefined
        redraw()
      })
  }

  function choose(title: string, said: string[], labels: string[], pick: (index: number) => void, initial = 0): Dialog {
    const component = createChoice(
      labels.map((label) => ({ label })),
      initial,
      (index) => {
        dialog = undefined
        pick(index)
      },
    )
    return (dialog = { title, said, component, keys: ['↑↓', 'Enter picks', 'Esc back'], width: NARROW_WINDOW, quits: true })
  }

  /** Stays open until `submit` closes it, so what is wrong can be fixed. */
  function field(title: string, initial: string, submit: (value: string) => void): void {
    const input = new Input()
    input.setValue(initial)
    input.onSubmit = (written) => {
      if (!holdsKey(written)) return submit(written.trim())
      input.setValue('')
      refuse(KEY_NOT_TAKEN)
    }
    dialog = { title, said: [], component: input, keys: ['Enter accepts', 'Esc back'], width: NARROW_WINDOW, quits: false }
  }

  function save(then?: () => void): void {
    act('Saving…', async () => {
      saved = await actions.save(tab, structuredClone(draft))
      draft = stored(tab)
      saidSaved(actions.inUse() === tab ? `Saved ${tab}, which applies now.` : `Saved ${tab}.`)
      then?.()
    })
  }

  function leave(then: () => void): void {
    if (!changed()) return then()
    choose('Unsaved changes', [`${tab} has changes that are not saved.`], ['Save', 'Discard', 'Stay'], (index) => {
      if (index === 0) save(then)
      else if (index === 1) {
        draft = stored(tab)
        then()
      }
    }).leaving = true
  }

  function setModel(agent: Agent, model: string | undefined): void {
    dialog = undefined
    const dropped = new Map<string, { effort: Effort; model: string; names: string[] }>()
    for (const phase of agent.phases) {
      if (draft[phase]?.model === model) continue
      const effort = draft[phase]?.effort
      set(phase, { model, effort })
      if (!effort) continue
      const used = modelOf(phase)
      if (actions.efforts(used)?.includes(effort)) continue
      set(phase, { model })
      const key = `${effort} ${used}`
      const group = dropped.get(key) ?? { effort, model: used, names: [] }
      dropped.set(key, { ...group, names: [...group.names, nameOf(phase)] })
    }
    const said = [...dropped.values()].map((one) => `Dropped the effort ${one.effort} of ${one.names.join(', ')}, which ${shown(one.model)} does not take.`)
    if (said.length > 0) say(said.join('\n'))
  }

  function customModel(agent: Agent): void {
    field(`Model id · ${agent.who}`, '', (id) => {
      if (!/^[^\s\p{C}]+$/u.test(id)) return refuse('A model id has no spaces nor hidden characters.')
      setModel(agent, id)
    })
  }

  function pickModel(agent: Agent, { options, left, notes }: ModelList): void {
    const current = shared(agent.phases.map((phase) => draft[phase]?.model))?.value
    const items = [
      { label: 'Inherit' },
      { label: 'Custom model id…' },
      ...options.map(({ label, hint }) => ({ label: shown(label), hint: hint && shown(hint) })),
    ]
    const found = options.findIndex((option) => option.value === current)
    // A model that is not listed was written by hand, or the rows differ: Enter must not take any out.
    const initial = found >= 0 ? found + 2 : agent.phases.some((phase) => draft[phase]?.model) ? 1 : 0
    const component = createSearch(
      items,
      initial,
      '',
      (index) => {
        if (index === 0) setModel(agent, undefined)
        else if (index === 1) customModel(agent)
        else setModel(agent, options[index - 2]!.value)
      },
      () => listed,
    )
    const said = [
      ...notes.map(shown),
      ...(left > 0 ? [`${left} more are not enabled in your account and left out: Custom model id… takes one by name.`] : []),
    ]
    dialog = { title: `Model · ${agent.who}`, said, component, keys: ['Type to search', 'Enter picks', 'Esc back'], width: WIDE_WINDOW, quits: false }
  }

  function openModels(agent: Agent): void {
    const waiting: Dialog = {
      title: `Model · ${agent.who}`,
      said: [],
      component: { render: () => [dim('Listing models…')], invalidate: () => {} },
      keys: ['Esc back'],
      width: WIDE_WINDOW,
      quits: false,
    }
    dialog = waiting
    void actions
      .models(shared(agent.phases.map((phase) => draft[phase]?.model))?.value ?? modelOf(agent.phases[0]!))
      .catch((error: unknown) => ({ options: [], left: 0, notes: [reason(error)] }))
      .then((list) => {
        // Given up meanwhile.
        if (dialog !== waiting) return
        pickModel(agent, list)
        redraw()
      })
  }

  function openEffort(agent: Agent): void {
    const models = agent.phases.map(modelOf)
    const levels = EFFORTS.filter((level) => models.every((model) => actions.efforts(model)?.includes(level)))
    const none = [...new Set(models.filter((model) => !actions.efforts(model)?.length))].map((model) =>
      actions.efforts(model) ? `${shown(model)} takes no effort.` : `No installed package gives ${shown(model)}.`,
    )
    const why = levels.length > 0 ? [] : none.length > 0 ? none : ['No level is taken by every one of their models.']
    // Still offered to take out one that is there.
    if (levels.length === 0 && !agent.phases.some((phase) => draft[phase]?.effort)) return say(why.join('\n'))

    const current = shared(agent.phases.map((phase) => draft[phase]?.effort))
    // They differ, or it is none of the list: Enter must not take any out.
    const other = !current || (levels.length > 0 && current.value !== undefined && !levels.includes(current.value))
    const items = [
      ...(other ? [{ label: ofAll(agent) ? 'Leave them as they are' : 'Leave it as it is' }] : []),
      { label: 'Inherit', effort: undefined },
      ...levels.map((level) => ({ label: level, effort: level })),
    ]
    choose(
      `Effort · ${agent.who}`,
      why,
      items.map(({ label }) => label),
      (index) => {
        const item = items[index]!
        if ('effort' in item) for (const phase of agent.phases) set(phase, { model: draft[phase]?.model, effort: item.effort })
      },
      other ? 0 : Math.max(0, items.findIndex(({ label }) => label === current?.value)),
    )
  }

  function newProfile(): void {
    choose('New profile', ['From what?'], [`Copy of ${tab}`, 'From what is in use', 'Empty'], (source) => {
      const from = source === 0 ? structuredClone(draft) : source === 1 ? actions.current() : {}
      create('Name of the new profile', '', from)
    })
  }

  function create(title: string, initial: string, from: Profile): void {
    field(title, initial, (name) =>
      act('Saving…', async () => {
        saved = await actions.create(name, from)
        dialog = undefined
        leave(() => open(name))
      }),
    )
  }

  function rename(): void {
    field(`New name of ${tab}`, tab, (name) => {
      if (name === tab) return void (dialog = undefined)
      act('Saving…', async () => {
        saved = await actions.rename(tab, name)
        dialog = undefined
        tab = name
        saidSaved(`Renamed to ${name}.`)
      })
    })
  }

  function remove(): void {
    const name = tab
    const run = () =>
      act('Saving…', async () => {
        saved = await actions.remove(name)
        const inUse = actions.inUse()
        open(Object.hasOwn(saved.profiles, inUse) ? inUse : saved.default)
        say(`Deleted ${name}. The session goes on with the models it has.`)
      })
    // The default one is refused, which needs no question.
    if (name === saved.default) return run()
    choose(`Delete · ${name}`, [`Delete ${name}?`], ['Yes', 'No'], (index) => void (index === 0 && run()), 1)
  }

  function menu(): void {
    choose(`Profile · ${tab}`, [], ['Rename', 'Duplicate', 'Delete'], (index) => {
      if (index === 0) rename()
      else if (index === 1) create('Name of the copy', `${tab}-copy`, structuredClone(draft))
      else remove()
    })
  }

  function use(): void {
    const name = tab
    act('Applying…', async () => {
      await actions.use(name, structuredClone(draft))
      say(`${name} is used in this session. Nothing was saved.`)
    })
  }

  function askDefault(): void {
    const name = tab
    const asks = `Save ${name} and make it the default? It counts for every project, for requests and resume too.`
    choose(`Default · ${name}`, [asks], ['Yes', 'No'], (index) => {
      if (index !== 0) return
      act('Saving…', async () => {
        saved = await actions.makeDefault(name, structuredClone(draft))
        draft = stored(name)
        saidSaved(`${name} is the default, and is used in this session.`)
      })
    })
  }

  function tabs(width: number): string {
    const names = Object.keys(saved.profiles)
    const inUse = actions.inUse()
    const labels = names.map((name) => {
      const marks = `${name === inUse ? '◉' : ''}${name === saved.default ? '★' : ''}`
      const before = marks ? `${marks} ` : ''
      if (name !== tab) return cut(`${before}${name}`, width)
      const star = changed()
      const kept = cut(name, Math.max(4, width - visibleWidth(`[${before}${star ? ' *' : ''}]‹  ›`)))
      // The color of the star ends the one around it, so the end is colored again.
      return star ? `${cyan(`[${before}${kept} `)}${yellow('*')}${cyan(']')}` : cyan(`[${before}${kept}]`)
    })

    const selected = names.indexOf(tab)
    const line = (from: number, to: number) => `${from > 0 ? '‹ ' : ''}${labels.slice(from, to).join('  ')}${to < labels.length ? ' ›' : ''}`
    let from = selected
    let to = selected + 1
    for (;;) {
      if (to < labels.length && visibleWidth(line(from, to + 1)) <= width) to++
      else if (from > 0 && visibleWidth(line(from - 1, to)) <= width) from--
      else break
    }
    // The one pointed at goes without the marks of more on each side when they leave it no room.
    const tabbed = visibleWidth(line(from, to)) <= width ? line(from, to) : labels[selected]!
    const legend = `◉ in use · ★ default${changed() ? ' · * not saved' : ''}`
    const space = width - visibleWidth(tabbed) - visibleWidth(legend)
    return space >= 3 ? `${tabbed}${' '.repeat(space)}${dim(legend)}` : truncateToWidth(tabbed, width, '…')
  }

  /** What a row of one agent says, and what of it is not saved. */
  function values(phase: Phase) {
    const row = draft[phase]
    const saved = stored(tab)[phase]
    const used = actions.resolve(rows(), phase)
    const model = row?.model
    const effort = row?.effort
    // As `resolveModel` and `sentEffort` decide it.
    const other = followed(phase)
    const follows = other !== undefined && !model && !effort
    const from = follows ? draft[other] : row
    const taken = from?.effort !== undefined && (from.model === undefined || from.model === used) && Boolean(actions.efforts(used)?.includes(from.effort))
    const sent = !follows && taken
    /** The effort of the followed row that one which says nothing is sent. */
    const inherited = follows && taken ? from!.effort : undefined
    return { model, used, effort, sent, inherited, newModel: model !== saved?.model, newEffort: effort !== saved?.effort }
  }

  function modelValue(phase: Phase, width: number): string {
    const { model, used, newModel } = values(phase)
    const room = width - (newModel ? 2 : 0)
    const short = (name: string) => shortModel(visible(name))
    const note = model !== undefined && !actions.efforts(model) ? ' (no package gives it)' : ''
    const forms =
      model === undefined
        ? [`inherit → ${shown(used)}`, `inherit → ${short(used)}`, `→ ${short(used)}`]
        : [`${shown(model)}${note}`, `${short(model)}${note}`]
    return value(forms.find((form) => visibleWidth(form) <= room) ?? cut(forms.at(-1)!, room), newModel)
  }

  /** `wide`: it has a column, so there is room to say it in words. */
  function effortValue(phase: Phase, wide: boolean): string {
    const { effort, sent, inherited, newEffort } = values(phase)
    if (effort === undefined) {
      const none = inherited ? `→ ${inherited}` : '–'
      return newEffort ? value(none, true) : inherited || wide ? dim(none) : ''
    }
    if (sent) return value(effort, newEffort)
    return value(`${effort}${wide ? ' (not sent)' : ' ✗'}`, newEffort, dim)
  }

  function lines(width: number): string[] {
    const wide = width >= WIDE
    const efforts = new Map(AGENTS.filter((agent) => !ofAll(agent)).map((agent) => [agent, effortValue(agent.phases[0]!, wide)]))
    const effortWidth = Math.max('Effort'.length, ...[...efforts.values()].map(visibleWidth))
    const modelWidth = width - 2 - NAME_WIDTH - 4 - effortWidth

    return AGENTS.map((agent, index) => {
      const mark = index === at ? `${cyan('›')} ${cyan(pad(agent.name, NAME_WIDTH))}` : `  ${pad(agent.name, NAME_WIDTH)}`
      let rest: string
      if (ofAll(agent)) rest = dim(wide ? `  ${pad('Model', modelWidth)}  Effort` : ' Model · Effort')
      else if (wide) rest = `  ${pad(modelValue(agent.phases[0]!, modelWidth), modelWidth)}  ${efforts.get(agent)}`
      else {
        const effort = efforts.get(agent)
        const after = effort ? ` · ${effort}` : ''
        rest = ` ${modelValue(agent.phases[0]!, width - 3 - NAME_WIDTH - visibleWidth(after))}${after}`
      }
      return truncateToWidth(`${mark}${rest}`, width, '…')
    })
  }

  /** More on the row pointed at. */
  function detail(agent: Agent): string[] {
    if (ofAll(agent)) return []
    const { model, used, effort, sent } = values(agent.phases[0]!)
    if (model !== undefined && actions.efforts(model) === undefined) {
      return [`No installed package gives ${shown(model)}, so ${shown(used)} is used${effort ? `, and ${effort} is not sent` : ''}.`]
    }
    if (model !== undefined && model !== used) {
      return [`${shown(used)} is used here, as --model, the project or /model comes first${effort ? `, so ${effort} is not sent` : ''}.`]
    }
    if (effort === undefined || sent) return [`Model: ${shown(used)}`]
    const why = actions.efforts(used)?.length ? `does not take ${effort}, so it is not sent.` : `takes no effort, so ${effort} is not sent.`
    return [`Model: ${shown(used)}`, `${shown(used)} ${why}`]
  }

  /** What the session has, when the table shows something else: discarding does not take back what was used. */
  function outdated(): string[] {
    if (tab !== actions.inUse() || actions.sessionHas({ name: tab, rows: stored(tab) }) || actions.sessionHas(rows())) return []
    return [`This session does not have ${tab} as it is saved: u uses what is shown.`]
  }

  const status = (width: number) =>
    busy ? [dim(truncateToWidth(busy, width, '…'))] : (notice?.text.split('\n') ?? []).flatMap((line) => wrap(line, width)).map(notice?.paint ?? plain)

  function table(width: number, height: number, said: string[]): string[] {
    const agent = AGENTS[at]!
    const parts = {
      gap: [''],
      does: wrap(agent.does, width),
      detail: detail(agent).flatMap((line) => wrap(line, width)).map(dim),
      note: outdated().flatMap((line) => wrap(line, width)),
      status: said,
      keys: wrapKeys(KEYS, width),
    }
    const room = () => height - 1 - parts.gap.length * 2 - parts.does.length - parts.detail.length - parts.note.length - parts.status.length - parts.keys.length
    // What goes to show every row, and then what goes to show any.
    const spare = [
      () => (parts.gap = []),
      () => (parts.keys = wrapKeys(SHORT_KEYS, width)),
      () => (parts.detail = parts.detail.slice(0, 1)),
      () => (parts.detail = []),
    ]
    const needed = [
      () => (parts.does = parts.does.slice(0, 1)),
      () => (parts.note = parts.note.slice(0, 1)),
      () => (parts.keys = parts.keys.slice(0, 1)),
      () => (parts.status = parts.status.slice(0, 2)),
      () => (parts.status = parts.status.slice(0, 1)),
      () => (parts.note = parts.status.length > 0 ? [] : parts.note),
      () => (parts.does = parts.status.length + parts.note.length > 0 ? [] : parts.does),
    ]
    for (const less of spare) if (room() < AGENTS.length) less()
    for (const less of needed) if (room() < 1) less()

    const shownRows = around(lines(width), at, Math.max(1, room()))
    return [tabs(width), ...parts.gap, ...shownRows, ...parts.gap, ...parts.does, ...parts.detail, ...parts.note, ...parts.status, ...parts.keys]
  }

  /** What a window holds, no more lines than `height`. */
  function asked({ said, component, keys }: Dialog, width: number, height: number): string[] {
    const hint = wrapKeys(keys, width).slice(0, 1)
    const last = status(width).slice(0, Math.max(1, height - hint.length - COMPONENT))
    const room = height - hint.length - last.length
    const above = said.flatMap((line) => wrap(line, width)).slice(0, Math.max(1, room - COMPONENT))
    const space = Math.max(1, room - above.length)
    // The field of the search and its count take two lines.
    listed = Math.max(1, Math.min(LISTED, space - 2))
    const body = component.render(width)
    const pointed = body.findIndex((line) => line.includes('→ '))
    // The cursor of a field, which only the main screen would draw.
    const drawn = around(body, Math.max(0, pointed), space).map((line) => line.replaceAll('\x1b_pi:fc\x07', '\x1b[7m').replaceAll('\x1b_pi:/fc\x07', '\x1b[27m'))
    return [...above, ...drawn, ...last, ...hint]
  }

  function move(by: number): void {
    at = Math.max(0, Math.min(AGENTS.length - 1, at + by))
  }

  function turn(by: number): void {
    const names = Object.keys(saved.profiles)
    const next = names[names.indexOf(tab) + by]
    if (next !== undefined) leave(() => open(next))
  }

  function pressed(key: string): void {
    const agent = AGENTS[at]!
    if (any(key, 'q', 'escape')) leave(close)
    else if (any(key, 'left')) turn(-1)
    else if (any(key, 'right')) turn(1)
    else if (any(key, 'up', 'k')) move(-1)
    else if (any(key, 'down', 'j')) move(1)
    else if (getKeybindings().matches(key, 'tui.select.confirm')) openModels(agent)
    else if (any(key, 'e')) openEffort(agent)
    else if (any(key, 's')) save()
    else if (any(key, 'u')) use()
    else if (any(key, 'd')) askDefault()
    else if (any(key, 'n')) newProfile()
    else if (any(key, 'm')) menu()
  }

  return {
    render(width, height) {
      tiny = width < SMALLEST.width || height < SMALLEST.height
      if (tiny) return height > 0 ? [truncateToWidth(changed() ? 'Unsaved: enlarge it' : 'q closes', width, '')] : []
      const under = table(width - 4, height - CHROME, dialog ? [] : status(width - 4))
      const screen = framed('Models and profiles', under, width, height - CHROME, dim)
      if (!dialog) return screen

      const roomy = width >= ROOMY.width && height >= ROOMY.height
      const wide = roomy ? Math.min(dialog.width + 4, width - 6) : width
      const tall = roomy ? height - 4 : height
      const body = asked(dialog, wide - 4, tall - CHROME)
      const window = framed(dialog.title, body, wide, roomy ? body.length : tall - CHROME, cyan)
      if (!roomy) return window

      const left = Math.floor((width - wide) / 2)
      // Over the middle of the table, which in a tall terminal is far over the middle of the screen.
      const top = Math.max(1, Math.min(height - 1 - window.length, 1 + Math.floor((under.length - window.length) / 2)))
      return screen.map((line, row) => (window[row - top] === undefined ? line : over(line, window[row - top]!, left, wide, width)))
    },
    press(key) {
      if (busy) {
        // It goes on, and what it comes to is not seen. Any other key could do it twice.
        if (any(key, 'ctrl+c')) close()
        return
      }
      // No question can be read, so none is asked.
      if (tiny) {
        if (!changed() && any(key, 'q', 'escape', 'ctrl+c')) close()
        return
      }
      if (any(key, 'ctrl+c')) {
        const wasAsking = dialog?.leaving
        dialog = undefined
        if (!wasAsking) leave(close)
      } else if (!dialog) {
        notice = undefined
        pressed(key)
      } else if (any(key, 'escape')) {
        dialog = undefined
        notice = undefined
      } else if (dialog.quits && any(key, 'q')) {
        dialog = undefined
        leave(close)
      } else dialog.component.handleInput?.(key)
    },
  }
}
