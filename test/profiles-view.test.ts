// The view of "Models and profiles", over fakes: what it shows, what its keys change and what it asks to be done.
import { afterEach, expect, test } from 'bun:test'
import { sliceByColumn, visibleWidth } from '@earendil-works/pi-tui'
import { followed, PHASES, type Effort, type NamedProfile, type Phase, type Profile } from '../src/adapters/config.ts'
import type { Profiles } from '../src/adapters/profiles.ts'
import { createProfilesView, type ModelList, type ProfileActions } from '../src/adapters/tui/profiles.ts'
import { createScreen, type Screen } from '../src/adapters/tui/screen.ts'
import { XsidianError } from '../src/core/errors.ts'
import { FakeTerminal } from './fake-terminal.ts'

const ENTER = '\r'
const ESC = '\x1b'
const CTRL_C = '\x03'
const ALT_A = '\x1ba'
const ALT_J = '\x1bj'
const UP = '\x1b[A'
const DOWN = '\x1b[B'
const RIGHT = '\x1b[C'
const LEFT = '\x1b[D'
const BACKSPACE = '\x7f'

const ERGO = 'global.amazon.ergo-1.0'
const SONNET = 'global.anthropic.claude-sonnet-5-5'
const LITE = 'global.anthropic.claude-haiku-5-5'

/** What each model takes. One that is not here is of no installed package. */
const EFFORTS_OF: Record<string, Effort[]> = { [ERGO]: [], [SONNET]: ['low', 'high', 'max'], [LITE]: ['low'] }

const MODELS: ModelList = {
  options: [
    { value: SONNET, label: 'Claude Sonnet', hint: SONNET },
    { value: LITE, label: 'Claude Haiku', hint: LITE },
  ],
  left: 0,
  notes: [],
}

const copy = <T>(value: T): T => structuredClone(value)

/** Actions that keep the profiles in memory, and what was asked of them. */
function fakeActions(saved: Profiles, overrides: Partial<ProfileActions> = {}) {
  const state = copy(saved)
  const done: [string, ...unknown[]][] = []
  let inUse = state.default
  /** The rows the session was given. */
  let session = copy(state.profiles[state.default]!)
  const same = (a: Profile, b: Profile) => PHASES.every((phase) => a[phase]?.model === b[phase]?.model && a[phase]?.effort === b[phase]?.effort)
  const taken = (name: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw new XsidianError(`"${name}" cannot name a profile`)
    if (state.profiles[name]) throw new XsidianError(`There is already a profile called ${name}.`)
  }
  const note = (...what: [string, ...unknown[]]) => void done.push(copy(what))

  const actions: ProfileActions = {
    inUse: () => inUse,
    sessionHas: ({ name, rows }) => name === inUse && same(rows, session),
    resolve: (profile: NamedProfile, phase: Phase) => profile.rows[phase]?.model ?? profile.rows[followed(phase) ?? phase]?.model ?? ERGO,
    efforts: (model) => EFFORTS_OF[model],
    current: () => Object.fromEntries(PHASES.map((phase) => [phase, { model: ERGO }])),
    models: async () => copy(MODELS),
    save: async (name, rows) => {
      note('save', name, rows)
      state.profiles[name] = copy(rows)
      if (name === inUse) session = copy(rows)
      return copy(state)
    },
    use: async (name, rows) => {
      note('use', name, rows)
      inUse = name
      session = copy(rows)
    },
    makeDefault: async (name, rows) => {
      note('default', name, rows)
      state.profiles[name] = copy(rows)
      state.default = name
      inUse = name
      session = copy(rows)
      return copy(state)
    },
    create: async (name, rows) => {
      note('create', name, rows)
      taken(name)
      state.profiles[name] = copy(rows)
      return copy(state)
    },
    rename: async (from, to) => {
      note('rename', from, to)
      taken(to)
      state.profiles[to] = state.profiles[from]!
      delete state.profiles[from]
      if (state.default === from) state.default = to
      if (inUse === from) inUse = to
      return copy(state)
    },
    remove: async (name) => {
      note('remove', name)
      if (name === state.default) throw new XsidianError(`${name} is the default profile: make another one the default first.`)
      delete state.profiles[name]
      return copy(state)
    },
    ...overrides,
  }

  return { actions, done, state }
}

const SAVED: Profiles = {
  default: 'everyday',
  profiles: {
    everyday: { chat: { model: SONNET, effort: 'high' } },
    cheap: { work: { model: LITE } },
  },
}

let opened: Screen[] = []
afterEach(async () => {
  for (const screen of opened) await screen.close()
  opened = []
})

interface Size {
  columns?: number
  rows?: number
  saved?: Profiles
  overrides?: Partial<ProfileActions>
}

/** The view over a screen, as `/commands` opens it. */
async function open({ columns = 100, rows = 30, saved = SAVED, overrides }: Size = {}) {
  const terminal = Object.assign(new FakeTerminal(), { columns, rows })
  let interrupted = 0
  const screen = createScreen(terminal, { interrupt: () => interrupted++ })
  opened.push(screen)
  const fake = fakeActions(saved, overrides)
  let closed = false
  let view!: ReturnType<typeof createProfilesView>
  void screen
    .cover(({ close, redraw }) => (view = createProfilesView({ saved: copy(saved), actions: fake.actions, close, redraw })))
    .then(() => (closed = true))
  await terminal.press()
  const seen = () => terminal.onScreen()
  return { ...fake, terminal, screen, seen, view, closed: () => closed, interrupted: () => interrupted }
}

/** The line of the screen that holds the text. */
const lineWith = (screen: string, text: string) => screen.split('\n').find((line) => line.includes(text)) ?? ''

/** The rows: the first is the line of the columns, which stands for every agent. */
const AGENTS = ['Agent ▾', 'orchestrator', 'xsidian-ai-explore', 'xsidian-ai-plan', 'xsidian-ai-triage', 'xsidian-ai-verify', 'xsidian-ai-worker', 'review-risk', 'review-resilience', 'review-readability', 'review-reliability', 'review-refuter', 'review-validator', 'judge-a', 'judge-b', 'judge-fix']

/** Moves to a row, from the one the view opens on, the orchestrator. */
const to = (agent: string) => {
  const by = AGENTS.indexOf(agent) - 1
  return Array.from({ length: Math.abs(by) }, () => (by < 0 ? UP : DOWN))
}

test('covers the terminal with the profiles as tabs and a row for each agent, the empty ones with what they come to', async () => {
  const { terminal, seen } = await open()

  expect(terminal.written).toContain('\x1b[?1049h')
  expect(seen()).toContain('Models and profiles')
  expect(seen()).toContain('[◉★ everyday]')
  expect(seen()).toContain('cheap')
  const at = AGENTS.map((agent) => seen().indexOf(agent))
  expect([...at].sort((a, b) => a - b)).toEqual(at)
  expect(at.every((index) => index >= 0)).toBe(true)
  expect(lineWith(seen(), 'orchestrator')).toContain(SONNET)
  expect(lineWith(seen(), 'orchestrator')).toContain('high')
  expect(seen()).not.toContain('All agents')
  expect(lineWith(seen(), 'Agent ▾')).toContain('Model')
  expect(lineWith(seen(), 'Agent ▾')).toContain('Effort')
  expect(lineWith(seen(), 'orchestrator')).toContain('›')
  expect(lineWith(seen(), 'xsidian-ai-worker')).toContain(`inherit → ${ERGO}`)
  expect(seen()).toContain('it converses with you')
  for (const key of ['←→', 'Enter', 'e effort', 's save', 'u use', 'd default', 'n new', 'm menu', 'q close']) expect(seen()).toContain(key)
})

test('the arrows and j and k move along the rows, and the one pointed at says what it does', async () => {
  const { terminal, seen } = await open()

  await terminal.press(DOWN)
  expect(lineWith(seen(), 'xsidian-ai-explore')).toContain('›')
  expect(seen()).toContain('reports what it found')
  await terminal.press('j')
  expect(lineWith(seen(), 'xsidian-ai-plan')).toContain('›')
  await terminal.press('k', UP, UP, UP, UP)
  expect(lineWith(seen(), 'Agent ▾')).toContain('›')
  expect(seen()).toContain('every agent, the orchestrator included')
})

test('left and right go from one profile to another, and stop at the ends', async () => {
  const { terminal, seen } = await open()

  await terminal.press(RIGHT, RIGHT)
  expect(seen()).toContain('[cheap]')
  expect(seen()).toContain('◉★ everyday')
  expect(lineWith(seen(), 'xsidian-ai-worker')).toContain(LITE)
  await terminal.press(LEFT, LEFT)
  expect(seen()).toContain('[◉★ everyday]')
})

test('Enter lists the models to search, with Inherit and a custom id first, and picking one changes the draft alone', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press(...to('xsidian-ai-worker'), ENTER)
  expect(seen()).toContain('Model · xsidian-ai-worker')
  for (const item of ['Inherit', 'Custom model id…', 'Claude Sonnet', 'Claude Haiku']) expect(seen()).toContain(item)
  await terminal.type('haik')
  await terminal.press(ENTER)

  expect(lineWith(seen(), 'xsidian-ai-worker')).toContain(LITE)
  expect(seen()).toContain('[◉★ everyday *]')
  expect(done).toEqual([])
})

test('Inherit leaves the row empty again, and Esc leaves it as it was', async () => {
  const { terminal, seen } = await open()

  await terminal.press(ENTER)
  await terminal.press(ESC)
  expect(lineWith(seen(), 'orchestrator')).toContain(SONNET)
  expect(seen()).not.toContain(' *]')

  // The one of the row is pointed at, after Inherit and Custom.
  await terminal.press(ENTER)
  await terminal.press(UP, UP, ENTER)
  expect(lineWith(seen(), 'orchestrator')).toContain(`inherit → ${ERGO}`)
})

test('a list of models that cannot be read says why, and Inherit and a custom id stay', async () => {
  const { terminal, seen } = await open({
    overrides: {
      models: async () => {
        throw new XsidianError('AWS did not list the models: AccessDenied')
      },
    },
  })

  await terminal.press(ENTER)

  expect(seen()).toContain('AWS did not list the models: AccessDenied')
  expect(seen()).toContain('Inherit')
  expect(seen()).toContain('Custom model id…')
})

test('what could not be listed and the models not enabled are said over the list', async () => {
  const { terminal, seen } = await open({ overrides: { models: async () => ({ ...copy(MODELS), left: 3, notes: ['AWS did not list the models'] }) } })

  await terminal.press(ENTER)

  expect(seen()).toContain('AWS did not list the models')
  expect(seen()).toContain('3 more are not enabled in your account')
})

test('while the models are listed it says so, and Esc gives up on them', async () => {
  let answer!: (list: ModelList) => void
  const { terminal, seen, closed } = await open({ overrides: { models: () => new Promise((resolve) => (answer = resolve)) } })

  await terminal.press(ENTER)
  expect(seen()).toContain('Listing models…')
  await terminal.press('s', 'u', ESC)
  answer(copy(MODELS))
  await terminal.press()

  expect(seen()).not.toContain('Claude Haiku')
  expect(seen()).not.toContain('Listing models…')
  expect(closed()).toBe(false)
})

test('on a model that is not listed the list points at the custom id, not at Inherit', async () => {
  const { terminal, seen } = await open({ saved: { default: 'one', profiles: { one: { chat: { model: 'us.acme.one-1' } } } } })

  await terminal.press(ENTER)
  await terminal.press(ENTER)

  expect(seen()).toContain('Model id · orchestrator')
})

test('a profile that is gone from the file meanwhile does not break the view', async () => {
  const { terminal, seen, closed } = await open({ overrides: { create: async () => ({ default: 'cheap', profiles: { cheap: {}, fresh: {} } }) } })

  await terminal.press('n', ENTER)
  await terminal.type('fresh')
  await terminal.press(ENTER)

  expect(seen()).toContain('everyday has changes that are not saved.')
  await terminal.press(DOWN, ENTER)
  expect(seen()).toContain('[fresh]')
  await terminal.press('q')
  expect(closed()).toBe(true)
})

test('a custom id is written in a field, without spaces and never a key', async () => {
  const { terminal, seen, done } = await open()
  const custom = async () => {
    await terminal.press(ENTER)
    await terminal.type('custom')
    await terminal.press(ENTER)
  }

  await custom()
  expect(seen()).toContain('Model id · orchestrator')
  await terminal.type('us.some model')
  await terminal.press(ENTER)
  expect(seen()).toContain('A model id has no spaces')
  await terminal.press(ESC)
  expect(seen()).not.toContain(' *]')

  await custom()
  await terminal.type('ABSKQmVkcm9ja0FQSUtleS1tYWRlLXVwUVpYSg==')
  await terminal.press(ENTER)
  expect(seen()).toContain('it was not sent, shown or kept')
  expect(seen()).not.toContain('ABSKQm')
  await terminal.press(ESC)

  await custom()
  await terminal.type('us.acme.one-1')
  await terminal.press(ENTER)
  expect(lineWith(seen(), 'orchestrator')).toContain('us.acme.one-1')
  await terminal.press('s')
  expect(done).toEqual([['save', 'everyday', { chat: { model: 'us.acme.one-1' } }]])
})

test('e offers Inherit and the levels of the model of the row', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press('e')
  expect(seen()).toContain('Effort · orchestrator')
  for (const level of ['Inherit', 'low', 'high', 'max']) expect(seen()).toContain(level)
  expect(seen()).not.toContain('medium')
  await terminal.press(DOWN, ENTER)
  expect(lineWith(seen(), 'orchestrator')).toContain('max')

  await terminal.press('e')
  await terminal.press(UP, UP, UP, ENTER)
  await terminal.press('s')
  expect(done).toEqual([['save', 'everyday', { chat: { model: SONNET } }]])
})

test('a model that takes no effort says so', async () => {
  const { terminal, seen } = await open()

  await terminal.press(...to('xsidian-ai-worker'), 'e')

  expect(seen()).toContain(`${ERGO} takes no effort.`)
  expect(seen()).not.toContain('Effort ·')
})

test('an effort a model does not take is said under its row, and can be taken out', async () => {
  const { terminal, seen, done } = await open({ saved: { default: 'one', profiles: { one: { work: { effort: 'high' } } } } })

  await terminal.press(...to('xsidian-ai-worker'))
  expect(seen()).toContain(`${ERGO} takes no effort, so high is not sent.`)
  await terminal.press('e')
  await terminal.press(ENTER)
  await terminal.press('s')

  expect(done).toEqual([['save', 'one', {}]])
})

test('the line of the columns sets the model and the effort of every agent, the orchestrator included', async () => {
  const { terminal, seen, done } = await open()
  const all = (row: object) => Object.fromEntries(PHASES.map((phase) => [phase, row]))

  await terminal.press(...to('Agent ▾'), ENTER)
  expect(seen()).toContain('Model · every agent')
  await terminal.type('sonnet')
  await terminal.press(ENTER)
  for (const agent of AGENTS.slice(1)) expect(lineWith(seen(), agent)).toContain(SONNET)
  await terminal.press('e')
  expect(seen()).toContain('Effort · every agent')
  // The orchestrator kept its own, so leaving them as they are comes first.
  await terminal.press(DOWN, DOWN, ENTER)
  for (const agent of AGENTS.slice(1)) expect(lineWith(seen(), agent)).toContain('low')
  await terminal.press('s')

  expect(done).toEqual([['save', 'everyday', all({ model: SONNET, effort: 'low' })]])
})

test('on the first line e offers only the levels every resulting model takes', async () => {
  const rows = Object.fromEntries(PHASES.map((phase) => [phase, { model: phase === 'work' ? LITE : SONNET }]))
  const { terminal, seen } = await open({ saved: { default: 'one', profiles: { one: rows } } })

  await terminal.press(...to('Agent ▾'), 'e')

  expect(seen()).toContain('low')
  expect(lineWith(seen(), 'high')).toBe('')
})

/** The lines of a frame that the window covers part of, without the sequences. */
const plain = (line: string) => line.replace(/\x1b(\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(\x07|\x1b\\))/g, '')

test.each([
  ['Enter', ENTER, 'Model · xsidian-ai-worker'],
  ['e', 'e', 'Effort · xsidian-ai-worker'],
])('%s opens a framed window in the middle, with the table in sight around it, and Esc closes only it', async (_, key, title) => {
  const { terminal, seen, view, closed, done } = await open({ saved: { default: 'one', profiles: { one: { work: { model: SONNET } } } } })
  await terminal.press(...to('xsidian-ai-worker'))
  const before = view.render(100, 30).map(plain)

  await terminal.press(key)

  const lines = view.render(100, 30).map(plain)
  const top = lines.findIndex((line) => line.includes(`╭─ ${title}`))
  expect(top).toBeGreaterThan(1)
  const left = lines[top]!.indexOf('╭')
  const right = lines[top]!.indexOf('╮', left)
  expect(left).toBeGreaterThan(2)
  expect(right).toBeLessThan(97)
  const bottom = lines.findIndex((line, row) => row > top && line[left] === '╰' && line[right] === '╯')
  expect(bottom).toBeGreaterThan(top + 1)
  // What is outside the window is the table, as it was.
  for (let row = 0; row < bottom; row++) {
    if (row < top) continue
    expect(lines[row]!.slice(0, left)).toBe(before[row]!.slice(0, left))
    expect(lines[row]!.slice(right + 1)).toBe(before[row]!.slice(right + 1))
  }
  expect(seen()).toContain('Models and profiles')
  expect(seen()).toContain('[◉★ one]')
  // The start of the names and the keys, beside and under it.
  expect(seen()).toContain('│   orches')
  expect(seen()).toContain('Esc/q close')

  await terminal.press(ESC)
  expect(seen()).not.toContain(title)
  expect(view.render(100, 30).map(plain)).toEqual(before)
  expect(closed()).toBe(false)
  expect(done).toEqual([])
})

test.each([30, 60])('in a terminal of %p rows the window is over the table, not under it', async (rows) => {
  const { terminal, view } = await open({ rows })
  const lines = () => view.render(100, rows).map(plain)
  const at = (text: string) => lines().findIndex((line) => line.includes(text))
  const header = at('Agent ▾')
  const lower = at('review-risk')

  for (const [key, title] of [['e', '╭─ Effort ·'], [ENTER, '╭─ Model ·']] as const) {
    await terminal.press(key)
    const top = at(title)
    const bottom = lines().findLastIndex((line) => line.includes('╰') && line.indexOf('╰') > 0)
    expect(top).toBeGreaterThan(0)
    expect(top).toBeLessThan(lower)
    expect(bottom).toBeGreaterThan(header)
    await terminal.press(ESC)
  }
})

test('the efforts are one under another, pointing at the one the row has', async () => {
  const { terminal, seen } = await open()

  await terminal.press('e')

  const lines = seen().split('\n')
  const at = ['Inherit', 'low', '→ high', 'max'].map((level) => lines.findIndex((line) => new RegExp(`│ +${level.startsWith('→') ? level : `${level}`} +│`).test(line)))
  expect(at[0]).toBeGreaterThan(0)
  expect(at).toEqual([0, 1, 2, 3].map((row) => at[0]! + row))
})

const YELLOW = /\x1b\[33m(.*?)\x1b\[39m/g

/** What is in yellow in the row of an agent, or in the tabs, as drawn. */
const yellowIn = (lines: string[], text: string) => [...lines.find((line) => plain(line).includes(text))!.matchAll(YELLOW)].map((found) => plain(found[1]!))

const changedRows = (view: ReturnType<typeof createProfilesView>) => {
  const lines = view.render(100, 30)
  return AGENTS.slice(1).flatMap((agent) => {
    const found = yellowIn(lines, agent)
    return found.length > 0 ? [[agent, ...found]] : []
  })
}

test('what is changed and not saved is yellow and starred, the model and the effort each by itself', async () => {
  const { terminal, view } = await open({ saved: { default: 'one', profiles: { one: { chat: { model: SONNET, effort: 'high' }, work: { model: SONNET } } } } })
  expect(changedRows(view)).toEqual([])

  await terminal.press('e')
  await terminal.press(DOWN, ENTER)
  expect(changedRows(view)).toEqual([['orchestrator', 'max *']])
  expect(yellowIn(view.render(100, 30), '[◉★ one')).toContain('*')

  await terminal.press(...Array.from({ length: 5 }, () => DOWN), ENTER)
  await terminal.type('haik')
  await terminal.press(ENTER)
  expect(changedRows(view)).toEqual([
    ['orchestrator', 'max *'],
    ['xsidian-ai-worker', `${LITE} *`],
  ])
})

test('putting a value back takes its color and its star away', async () => {
  const { terminal, view, seen } = await open()

  await terminal.press('e')
  await terminal.press(DOWN, ENTER)
  expect(changedRows(view)).toHaveLength(1)
  await terminal.press('e')
  await terminal.press(UP, ENTER)

  expect(changedRows(view)).toEqual([])
  expect(seen()).not.toContain('*')
})

test('s gives every cell its usual color back and says it was saved', async () => {
  const { terminal, view, seen } = await open()

  await terminal.press(ENTER)
  await terminal.type('haik')
  await terminal.press(ENTER)
  expect(changedRows(view)).toEqual([['orchestrator', `${LITE} *`, '– *']])
  await terminal.press('s')

  expect(changedRows(view)).toEqual([])
  expect(seen()).toContain('Saved everyday, which applies now.')
  expect(seen()).not.toContain('*')
})

test('an effort that is not sent is dim and says so, with the why under the table', async () => {
  const { terminal, view, seen } = await open({ saved: { default: 'one', profiles: { one: { work: { effort: 'low' }, chat: { model: SONNET, effort: 'high' } } } } })

  const row = () => view.render(100, 30).find((line) => line.includes('xsidian-ai-worker'))!
  expect(row()).toContain('\x1b[2mlow (not sent)\x1b[22m')
  expect(lineWith(seen(), 'orchestrator')).not.toContain('not sent')
  await terminal.press(...to('xsidian-ai-worker'))
  expect(seen()).toContain(`${ERGO} takes no effort, so low is not sent.`)
  // With less room the sign is shorter, and it stays.
  expect(view.render(50, 16).map(plain).find((line) => line.includes('xsidian-ai-worker'))).toContain('low ✗')
})

test('an effort of a model that --model or the project replaces is not sent either', async () => {
  const { terminal, seen } = await open({ overrides: { resolve: () => LITE } })
  await terminal.press()

  expect(lineWith(seen(), 'orchestrator')).toContain('high (not sent)')
  expect(seen()).toContain('so high is not sent')
})

test('after using changes and discarding them, it says the session does not have the profile as saved', async () => {
  const { terminal, seen } = await open()
  const note = 'This session does not have everyday as it is saved'

  await terminal.press('e')
  await terminal.press(DOWN, ENTER)
  await terminal.press('u')
  // What it has is what is shown.
  expect(seen()).not.toContain(note)
  await terminal.press(RIGHT)
  await terminal.press(DOWN, ENTER)
  expect(seen()).toContain('[cheap]')
  await terminal.press(LEFT)
  expect(seen()).toContain(note)
  await terminal.press('u')
  expect(seen()).not.toContain(note)
})

test('changing the model of a row drops an effort the new one does not take, and says so', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press(ENTER)
  await terminal.type('haik')
  await terminal.press(ENTER)

  expect(seen()).toContain(`Dropped the effort high of orchestrator, which ${LITE} does not take.`)
  await terminal.press('s')
  expect(done).toEqual([['save', 'everyday', { chat: { model: LITE } }]])
})

test('s saves the draft, which is no longer marked', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press(RIGHT, ...to('xsidian-ai-worker'), ENTER)
  await terminal.press(UP, UP, UP, ENTER)
  expect(seen()).toContain(' *]')
  await terminal.press('s')

  expect(done).toEqual([['save', 'cheap', {}]])
  expect(seen()).not.toContain(' *]')
  expect(seen()).toContain('Saved cheap.')
})

test('an action that fails says why and leaves the draft as it was', async () => {
  const fail = async () => {
    throw new XsidianError('no three here\nat \u001b[2J all')
  }
  const { terminal, seen } = await open({ overrides: { save: fail, use: fail } })

  await terminal.press('e')
  await terminal.press(DOWN, ENTER)
  await terminal.press('s')
  expect(seen()).toContain('no three here')
  expect(seen()).toContain(' *]')
  expect(lineWith(seen(), 'orchestrator')).toContain('max')

  await terminal.press(DOWN)
  expect(seen()).not.toContain('no three here')
  await terminal.press('u')
  expect(seen()).toContain('no three here')
  expect(terminal.written).not.toContain('\u001b[2J all')
})

test('u uses what is seen, unsaved changes included, and marks it in use without saving', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press(RIGHT, 'u')

  expect(done).toEqual([['use', 'cheap', { work: { model: LITE } }]])
  expect(seen()).toContain('[◉ cheap]')
  expect(seen()).toContain('★ everyday')
  expect(seen()).toContain('Nothing was saved')
})

test('keys pressed while an action is under way do not run it again', async () => {
  let finish!: () => void
  let uses = 0
  const { terminal, seen, closed } = await open({
    overrides: {
      use: () => {
        uses++
        return new Promise<void>((resolve) => (finish = resolve))
      },
    },
  })

  await terminal.press('u', 'u', 'q', 's')
  await terminal.press('u', ESC)

  expect(uses).toBe(1)
  expect(seen()).toContain('Applying…')
  expect(closed()).toBe(false)
  finish()
  await terminal.press()
  expect(seen()).not.toContain('Applying…')
})

test('d asks first, and then saves it as the default and uses it', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press(RIGHT, 'd')
  expect(seen()).toContain('make it the default?')
  await terminal.press(DOWN, ENTER)
  expect(done).toEqual([])

  await terminal.press('d')
  await terminal.press(ENTER)
  expect(done).toEqual([['default', 'cheap', { work: { model: LITE } }]])
  expect(seen()).toContain('[◉★ cheap]')
})

test.each([
  ['a copy of the one shown', [], { chat: { model: SONNET, effort: 'high' } }],
  ['what is in use', [DOWN], Object.fromEntries(PHASES.map((phase) => [phase, { model: ERGO }]))],
  ['nothing', [DOWN, DOWN], {}],
])('n makes a profile from %s', async (_, keys, rows) => {
  const { terminal, seen, done } = await open()

  await terminal.press('n')
  for (const source of ['Copy of everyday', 'From what is in use', 'Empty']) expect(seen()).toContain(source)
  await terminal.press(...keys, ENTER)
  await terminal.type('fresh')
  await terminal.press(ENTER)

  expect(done).toEqual([['create', 'fresh', rows]])
  expect(seen()).toContain('[fresh]')
})

test('a name that is taken or not valid is said, and stays in the field to be fixed', async () => {
  const { terminal, seen, state } = await open()

  await terminal.press('n')
  await terminal.press(ENTER)
  await terminal.type('cheap')
  await terminal.press(ENTER)
  expect(seen()).toContain('There is already a profile called cheap.')
  await terminal.type('er')
  await terminal.press(ENTER)

  expect(Object.keys(state.profiles)).toEqual(['everyday', 'cheap', 'cheaper'])
})

test('m renames the profile, which stays the default and in use', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press('m')
  for (const item of ['Rename', 'Duplicate', 'Delete']) expect(seen()).toContain(item)
  await terminal.press(ENTER)
  await terminal.press(...Array.from({ length: 8 }, () => BACKSPACE))
  await terminal.type('daily')
  await terminal.press(ENTER)

  expect(done).toEqual([['rename', 'everyday', 'daily']])
  expect(seen()).toContain('[◉★ daily]')
})

test('m duplicates, offering its name with -copy', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press(RIGHT, 'm')
  await terminal.press(DOWN, ENTER)
  expect(seen()).toContain('cheap-copy')
  await terminal.press(ENTER)

  expect(done).toEqual([['create', 'cheap-copy', { work: { model: LITE } }]])
  expect(seen()).toContain('[cheap-copy]')
})

test('m deletes once asked, and the default one is refused', async () => {
  const { terminal, seen, done, state } = await open()
  const remove = async () => {
    await terminal.press('m')
    await terminal.press(DOWN, DOWN, ENTER)
  }

  await remove()
  expect(seen()).toContain('everyday is the default profile: make another one the default first.')
  expect(Object.keys(state.profiles)).toHaveLength(2)

  await terminal.press(RIGHT)
  await remove()
  expect(seen()).toContain('Delete cheap?')
  // No is pointed at.
  await terminal.press(ENTER)
  expect(Object.keys(state.profiles)).toHaveLength(2)

  await remove()
  await terminal.press(UP, ENTER)
  expect(done.at(-1)).toEqual(['remove', 'cheap'])
  expect(Object.keys(state.profiles)).toEqual(['everyday'])
  expect(seen()).toContain('[◉★ everyday]')
})

const LEAVING = [
  ['a tab', RIGHT],
  ['Esc', ESC],
  ['q', 'q'],
  ['Ctrl-C', CTRL_C],
] as const

test.each(LEAVING)('leaving a changed profile by %s asks Save, Discard or Stay', async (_, key) => {
  const changed = async () => {
    const view = await open()
    await view.terminal.press('e')
    await view.terminal.press(DOWN, ENTER)
    await view.terminal.press(key)
    expect(view.seen()).toContain('everyday has changes that are not saved.')
    return view
  }
  const left = (view: Awaited<ReturnType<typeof open>>) => (key === RIGHT ? view.seen().includes('[cheap]') : view.closed())

  const stays = await changed()
  await stays.terminal.press(DOWN, DOWN, ENTER)
  expect(left(stays)).toBe(false)
  expect(stays.seen()).toContain(' *]')

  const escapes = await changed()
  await escapes.terminal.press(ESC)
  expect(left(escapes)).toBe(false)
  expect(escapes.seen()).toContain(' *]')

  const saves = await changed()
  await saves.terminal.press(ENTER)
  expect(saves.done).toEqual([['save', 'everyday', { chat: { model: SONNET, effort: 'max' } }]])
  expect(left(saves)).toBe(true)

  const discards = await changed()
  await discards.terminal.press(DOWN, ENTER)
  expect(discards.done).toEqual([])
  expect(left(discards)).toBe(true)
})

test.each(LEAVING.slice(1))('with nothing changed, %s closes it at once and gives the main screen back', async (_, key) => {
  const { terminal, closed, interrupted } = await open()

  await terminal.press(key)

  expect(closed()).toBe(true)
  expect(terminal.written).toContain('\x1b[?1049l')
  expect(interrupted()).toBe(0)
})

test('Ctrl-C closes it also from a list, asking about the changes', async () => {
  const { terminal, closed } = await open()
  await terminal.press(ENTER)
  await terminal.press(CTRL_C)
  expect(closed()).toBe(true)

  const changed = await open()
  await changed.terminal.press('e')
  await changed.terminal.press(DOWN, ENTER)
  await changed.terminal.press(ENTER)
  await changed.terminal.press(CTRL_C)
  expect(changed.seen()).toContain('has changes that are not saved')
})

test('Alt+A and Alt+J do nothing while it is open, and what is printed meanwhile is seen once it closes', async () => {
  const { terminal, screen, seen } = await open()

  await terminal.press(ALT_A, ALT_J)
  screen.later('Job 1 ended')
  await terminal.press()

  expect(seen()).toContain('Models and profiles')
  expect(seen()).not.toContain('Agents ·')
  expect(seen()).not.toContain('Jobs ·')
  expect(seen()).not.toContain('Job 1 ended')
  await terminal.press('q')
  expect(seen()).toContain('Job 1 ended')
})

test('cleans the text of models and of the file before it is shown', async () => {
  const hidden = 'bad\u001b[2J\u0007‮'
  const { terminal, seen } = await open({
    saved: { default: 'one', profiles: { one: { chat: { model: `${hidden}-model` } } } },
    overrides: { models: async () => ({ options: [{ value: `${hidden}-id`, label: `${hidden}-name`, hint: `${hidden}-hint` }], left: 0, notes: [`${hidden}-note`] }) },
  })

  await terminal.press(ENTER)

  expect(seen()).toContain('-name')
  expect(terminal.written).not.toContain('bad\u001b')
  expect(terminal.written).not.toContain('\u001b[2J\u0007')
  expect(terminal.written).not.toContain('‮')
})

/** Long names, many profiles and notes. */
const CROWDED: Profiles = {
  default: 'profile-number-0-with-a-long-name',
  profiles: Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`profile-number-${index}-with-a-long-name`, { chat: { model: SONNET, effort: 'high' as Effort } } satisfies Profile])),
}

test.each([
  [100, 30],
  [60, 20],
  [50, 16],
  [34, 10],
  [24, 6],
  [12, 4],
  [5, 1],
])('at %px%p no line is wider, there are no more than fit, and the row pointed at stays in sight', async (columns, rows) => {
  const { terminal, view, seen } = await open({ columns, rows, saved: CROWDED })
  const fits = () => {
    const lines = view.render(columns, rows)
    expect(lines.length).toBeLessThanOrEqual(rows)
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(columns)
  }
  const roomy = columns >= 24 && rows >= 6

  fits()
  await terminal.press(UP)
  for (const agent of AGENTS) {
    fits()
    // The mark and the start of the name, which a narrow terminal cuts.
    if (roomy) expect(seen()).toContain(`› ${agent.slice(0, 8)}`)
    await terminal.press(DOWN)
  }
  for (let tab = 0; tab < 5; tab++) await terminal.press(RIGHT)
  fits()
  if (roomy) expect(seen()).toContain('[pro')

  // Every list and field fits too.
  await terminal.press(...Array.from({ length: AGENTS.length }, () => UP))
  for (const keys of [[ENTER], ['e'], ['n'], ['n', ENTER], ['m'], ['d']]) {
    for (const key of keys) await terminal.press(key)
    fits()
    await terminal.press(ESC)
  }
})

test.each([
  [100, 30],
  [60, 20],
  [50, 16],
  [37, 10],
  [34, 10],
  [24, 6],
])('at %px%p a window over wide characters leaves every line as wide as the terminal, and its frame in place', async (columns, rows) => {
  // At both an odd and an even column.
  const wide = { one: 'us.acme.' + '界'.repeat(40), two: 'us.acme.a' + '界'.repeat(40) }
  const saved: Profiles = { default: 'one', profiles: { one: { chat: { model: wide.one }, explore: { model: wide.two }, plan: { model: wide.one }, triage: { model: wide.two }, verify: { model: wide.one }, work: { model: wide.two } } } }
  const { terminal, view } = await open({ columns, rows, saved })
  const check = (title: string) => {
    const lines = view.render(columns, rows)
    expect(lines.length).toBeLessThanOrEqual(rows)
    for (const line of lines) {
      expect(visibleWidth(line)).toBe(columns)
      expect(['╮', '│', '╯']).toContain(plain(sliceByColumn(line, columns - 1, 1, true)))
    }
    expect(lines.map(plain).join('\n')).toContain(title)
  }

  for (const [keys, title] of [[[ENTER], 'Model ·'], [['n'], 'New profile'], [['m'], 'Profile ·']] as const) {
    for (const key of keys) await terminal.press(key)
    check(title)
    await terminal.press(ESC)
  }
})

test('on a tiny terminal a window takes the whole room, framed and with its title', async () => {
  const { terminal, view } = await open({ columns: 30, rows: 8 })

  await terminal.press('e')

  const lines = view.render(30, 8).map(plain)
  expect(lines).toHaveLength(8)
  expect(lines[0]).toStartWith('╭─ Effort · orchestrator')
  expect(lines.at(-1)).toBe(`╰${'─'.repeat(28)}╯`)
  expect(lines.join('\n')).not.toContain('Models and profiles')
  expect(lines.join('\n')).toContain('→ high')
})

test('the list of models keeps the one pointed at in sight in a short terminal', async () => {
  const options = Array.from({ length: 30 }, (_, index) => ({ value: `m-${index}`, label: `Model number ${index}`, hint: `m-${index}` }))
  const { terminal, seen } = await open({ columns: 50, rows: 12, overrides: { models: async () => ({ options, left: 40, notes: ['AWS did not list the models: '.repeat(8)] }) } })

  await terminal.press(ENTER)
  // The model of the row is not listed, so the custom id is pointed at.
  for (let index = 0; index < 19; index++) await terminal.press(DOWN)

  expect(seen()).toContain('→ Model number 18')
})

test('with different efforts, e on the first line points at leaving them as they are', async () => {
  const saved = { default: 'one', profiles: { one: Object.fromEntries(PHASES.map((phase) => [phase, { model: SONNET, effort: phase === 'work' ? 'low' : 'high' } as const])) } }
  const { terminal, seen } = await open({ saved })

  await terminal.press(...to('Agent ▾'), 'e')
  expect(seen()).toContain('→ Leave them as they are')
  await terminal.press(ENTER)
  expect(lineWith(seen(), 'orchestrator')).toMatch(/high +│/)
  expect(lineWith(seen(), 'xsidian-ai-worker')).toMatch(/low +│/)

  await terminal.press('e', DOWN, ENTER)
  expect(lineWith(seen(), 'orchestrator')).toContain('– *')
})

test('it points at leaving them also when no level is taken by all of them', async () => {
  const { terminal, seen } = await open({ saved: { default: 'one', profiles: { one: { chat: { model: SONNET, effort: 'high' } } } } })

  await terminal.press(...to('Agent ▾'), 'e')
  expect(seen()).toContain('→ Leave them as they are')
  await terminal.press(ENTER)

  expect(lineWith(seen(), 'orchestrator')).toMatch(/high +│/)
})

test('Ctrl-C leaves an action that does not end', async () => {
  const { terminal, closed } = await open({ overrides: { use: () => new Promise(() => {}) } })

  await terminal.press('u')
  await terminal.press(CTRL_C)

  expect(closed()).toBe(true)
})

test('picking the model a row already has keeps its effort', async () => {
  const { terminal, seen } = await open({ saved: { default: 'one', profiles: { one: { chat: { effort: 'low' } } } } })

  await terminal.press(ENTER)
  await terminal.press(ENTER)

  expect(lineWith(seen(), 'orchestrator')).toContain('low (not sent)')
  expect(seen()).not.toContain('Dropped')
  expect(seen()).not.toContain('not saved')
})

test('renaming a profile to its own name changes nothing', async () => {
  const { terminal, seen, done } = await open()

  await terminal.press('m')
  await terminal.press(ENTER)
  await terminal.press(ENTER)

  expect(done).toEqual([])
  expect(seen()).not.toContain('already a profile')
  expect(seen()).not.toContain('New name of')
})

test('where nothing fits, the keys only close it, and not over unsaved changes', async () => {
  const { terminal, view, done, closed } = await open()
  await terminal.press('e')
  await terminal.press(DOWN, ENTER)

  expect(view.render(20, 5).join('')).toContain('Unsaved')
  await terminal.press()
  view.render(20, 5)
  view.press('q')
  view.press('s')
  view.press(ENTER)
  expect(done).toEqual([])
  expect(closed()).toBe(false)

  view.render(100, 30)
  view.press('s')
  await terminal.press()
  expect(view.render(20, 5)).toEqual(['q closes'])
  view.press('q')
  await terminal.press()
  expect(closed()).toBe(true)
})

/** Each column of a line with the colors and dimming on it. */
function styled(line: string): string[] {
  let on: string[] = []
  return [...line.matchAll(/\x1b\[([0-9;]*)m|\x1b[\]_][^\x07\x1b]*\x07|([\s\S])/gu)].flatMap(([, code, char]) => {
    if (code === '0') on = []
    else if (code === '39') on = on.filter((one) => !/^3/.test(one))
    else if (code === '22') on = on.filter((one) => one !== '1' && one !== '2')
    else if (code) on = [...on, code]
    return char ? Array.from({ length: visibleWidth(char) }, () => `${char} ${on.join()}`) : []
  })
}

test.each([ENTER, 'e'])('the window of %j changes no character or color of the table around it', async (key) => {
  const { terminal, view } = await open({ saved: { default: 'one', profiles: { one: { chat: { model: SONNET, effort: 'high' }, verify: { effort: 'low' }, work: { model: LITE } } } } })
  const before = view.render(100, 30).map(styled)

  await terminal.press(key)

  const after = view.render(100, 30)
  const top = after.findIndex((line, row) => row > 0 && plain(line).includes('╭─'))
  const left = plain(after[top]!).indexOf('╭')
  const right = plain(after[top]!).indexOf('╮')
  const bottom = after.findIndex((line, row) => row > top && plain(line)[left] === '╰')
  after.map(styled).forEach((line, row) => {
    const outside = (cells: string[]) => (row < top || row > bottom ? cells : [...cells.slice(0, left), ...cells.slice(right + 1)])
    expect(outside(line)).toEqual(outside(before[row]!))
  })
})

const FOLLOWING: Profiles = {
  default: 'one',
  profiles: {
    one: {
      verify: { model: SONNET, effort: 'high' },
      'review-refuter': { model: LITE },
      'review-validator': { effort: 'low' },
    },
  },
}

test('a review row that says nothing shows the model and the effort it takes from verify, and one that says something its own', async () => {
  const { seen } = await open({ saved: FOLLOWING })

  expect(lineWith(seen(), 'review-risk')).toContain(`inherit → ${SONNET}`)
  expect(lineWith(seen(), 'review-risk')).toMatch(/→ high +│/)
  expect(lineWith(seen(), 'review-refuter')).toContain(LITE)
  expect(lineWith(seen(), 'review-refuter')).not.toContain('high')
  expect(lineWith(seen(), 'review-validator')).toContain(`inherit → ${SONNET}`)
  expect(lineWith(seen(), 'review-validator')).toMatch(/ low +│/)
})

test('an effort of verify that is not sent is not shown as taken', async () => {
  // As --model or the project can name another model than the one verify names.
  const { seen } = await open({ saved: FOLLOWING, overrides: { resolve: () => LITE } })

  expect(lineWith(seen(), 'review-risk')).not.toContain('high')
})

test('a judge row that says nothing shows what it takes from verify, and that of the fix agent from work', async () => {
  const { seen } = await open({ saved: { default: 'one', profiles: { one: { verify: { model: SONNET, effort: 'high' }, work: { model: LITE } } } } })

  for (const judge of ['judge-a', 'judge-b']) {
    expect(lineWith(seen(), judge)).toContain(`inherit → ${SONNET}`)
    expect(lineWith(seen(), judge)).toMatch(/→ high +│/)
  }
  expect(lineWith(seen(), 'judge-fix')).toContain(`inherit → ${LITE}`)
  expect(lineWith(seen(), 'judge-fix')).not.toContain('high')
})

test('the review rows say what each does, and a short terminal reaches the last', async () => {
  const { terminal, seen } = await open({ columns: 60, rows: 12 })

  await terminal.press(...to('review-risk'))
  expect(seen()).toContain('expose, lose')
  await terminal.press(...Array.from({ length: 5 }, () => DOWN))
  expect(lineWith(seen(), 'review-validator')).toContain('›')
  expect(seen()).toContain('correction')
})
