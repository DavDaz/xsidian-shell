// What the view of the profiles does to their file, on a home of its own, and to the models of the session.
import { expect, test } from 'bun:test'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_MODEL, defaultConfig, PHASES, type ModelFlags, type Profile } from '../src/adapters/config.ts'
import type { Loaded } from '../src/adapters/extensions.ts'
import { profileActions, type ProfileSession } from '../src/adapters/profile-session.ts'
import { loadProfiles } from '../src/adapters/profiles.ts'
import { XsidianError } from '../src/core/errors.ts'
import { tempDirectory, write } from './temp-repo.ts'

const FILE = '.xsidian-shell/profiles.json'
const SONNET = 'global.anthropic.claude-sonnet-5-5'

const model = (id: string) => ({ id, name: `Model ${id}`, contextWindow: 100_000, maxTokens: 8_000, efforts: ['high' as const] })
const loaded: Loaded = { providers: [{ id: 'demo', models: [model('one'), model('two')], create: () => ({}) as never }], names: ['demo'], problems: [] }

const EVERYDAY: Profile = { chat: { model: 'demo/one' } }
const CHEAP: Profile = { chat: { model: 'demo/two' }, work: { model: 'demo/gone' } }

const stored = (home: string) => JSON.parse(readFileSync(join(home, FILE), 'utf8'))

/** A session with the profiles of the file, as the screen has them. `fails`: a model that cannot be opened. */
function session(overrides: Partial<ProfileSession> & { flags?: Partial<ModelFlags>; fails?: string } = {}) {
  const home = overrides.home ?? tempDirectory()
  if (!overrides.home) write(home, FILE, JSON.stringify({ default: 'everyday', profiles: { everyday: EVERYDAY, cheap: CHEAP } }))
  const flags: ModelFlags = { defaults: { name: 'everyday', rows: EVERYDAY }, ...overrides.flags }
  const applied: Pick<ModelFlags, 'picked' | 'used' | 'defaults'>[] = []
  const given: ProfileSession = {
    home,
    config: overrides.config ?? defaultConfig(),
    flags,
    loaded: overrides.loaded ?? loaded,
    offered: overrides.offered,
    apply: async (changes) => {
      const next = { ...flags, ...changes }
      const chat = (next.used ?? next.defaults)?.rows.chat?.model
      if (chat && chat === overrides.fails) throw new XsidianError(`no ${chat} here`)
      applied.push(changes)
      Object.assign(flags, changes)
    },
  }
  return { actions: profileActions(given), flags, applied, home }
}

test('the profile in use is the one used in the session, or else the default', () => {
  expect(session().actions.inUse()).toBe('everyday')
  expect(session({ flags: { used: { name: 'cheap', rows: CHEAP } } }).actions.inUse()).toBe('cheap')
})

test('saving the profile in use applies it, and another one is only written', async () => {
  const { actions, applied, flags, home } = session()

  await actions.save('cheap', { plan: { model: 'demo/two' } })
  expect(applied).toEqual([])
  expect(stored(home).profiles.cheap).toEqual({ plan: { model: 'demo/two' } })

  const result = await actions.save('everyday', { chat: { model: 'demo/two' } })
  expect(result.profiles.everyday).toEqual({ chat: { model: 'demo/two' } })
  // The default one, so it counts where the default does, below --model and the project.
  expect(applied).toEqual([{ defaults: { name: 'everyday', rows: { chat: { model: 'demo/two' } } } }])
  expect(flags.used).toBeUndefined()
})

test('saving the default while another is used keeps it for the session without moving anything', async () => {
  const { actions, applied, flags } = session({ flags: { used: { name: 'cheap', rows: CHEAP } } })

  await actions.save('everyday', { chat: { model: 'demo/two' } })

  expect(applied).toEqual([])
  expect(flags.defaults).toEqual({ name: 'everyday', rows: { chat: { model: 'demo/two' } } })
  expect(flags.used).toEqual({ name: 'cheap', rows: CHEAP })
})

test('saving the profile used in the session applies it as the one used', async () => {
  const { actions, applied } = session({ flags: { used: { name: 'cheap', rows: CHEAP } } })

  await actions.save('cheap', EVERYDAY)

  expect(applied).toEqual([{ used: { name: 'cheap', rows: EVERYDAY } }])
})

test('a model that cannot be opened leaves the file and the session as they were', async () => {
  const { actions, flags, home } = session({ fails: 'demo/three', flags: { picked: 'demo/two' } })
  const file = readFileSync(join(home, FILE), 'utf8')
  const before = structuredClone(flags)

  for (const act of [actions.save, actions.makeDefault, actions.use]) await expect(act('everyday', { chat: { model: 'demo/three' } })).rejects.toThrow('no demo/three here')

  expect(readFileSync(join(home, FILE), 'utf8')).toBe(file)
  expect(flags).toEqual(before)
})

test('a file that cannot be written puts the session back', async () => {
  const { actions, flags, home } = session()
  write(home, FILE, 'not json')
  const before = structuredClone(flags)

  await expect(actions.save('everyday', CHEAP)).rejects.toThrow(join(home, FILE))
  await expect(actions.makeDefault('cheap', CHEAP)).rejects.toThrow('is not valid JSON')

  expect(flags).toMatchObject(before)
  expect(flags.used).toBeUndefined()
  expect(readFileSync(join(home, FILE), 'utf8')).toBe('not json')
})

test('when the session cannot be put back either, both reasons are said', async () => {
  const { actions, flags, home } = session({ fails: EVERYDAY.chat!.model })
  write(home, FILE, 'not json')

  const failed = actions.save('everyday', { chat: { model: 'demo/two' } })

  await expect(failed).rejects.toThrow(/is not valid JSON[^]*this session goes on with what was not saved[^]*no demo/)
  expect(flags.defaults!.rows.chat!.model).toBe('demo/two')
})

test('use applies the rows given, forgets what /model picked and writes nothing', async () => {
  const { actions, flags, home } = session({ flags: { picked: 'demo/two' } })
  const file = readFileSync(join(home, FILE), 'utf8')

  await actions.use('cheap', EVERYDAY)

  expect(flags.used).toEqual({ name: 'cheap', rows: EVERYDAY })
  expect(flags.picked).toBeUndefined()
  expect(readFileSync(join(home, FILE), 'utf8')).toBe(file)
})

test('default saves it, makes it the default and uses it, forgetting what /model picked', async () => {
  const { actions, flags, home } = session({ flags: { picked: 'demo/one' } })

  const result = await actions.makeDefault('cheap', CHEAP)

  expect(result.default).toBe('cheap')
  expect(stored(home)).toEqual({ default: 'cheap', profiles: { everyday: EVERYDAY, cheap: CHEAP } })
  expect(flags.defaults).toEqual({ name: 'cheap', rows: CHEAP })
  expect(flags.used).toEqual({ name: 'cheap', rows: CHEAP })
  expect(flags.picked).toBeUndefined()
})

test('renaming renames it in the session too', async () => {
  const { actions, flags } = session({ flags: { used: { name: 'everyday', rows: EVERYDAY } } })

  const result = await actions.rename('everyday', 'daily')

  expect(result.default).toBe('daily')
  expect(flags.used?.name).toBe('daily')
  expect(flags.defaults?.name).toBe('daily')
  expect(actions.inUse()).toBe('daily')
})

test('deleting the one used in the session leaves it with what it has, under no name of a profile', async () => {
  const { actions, flags, home } = session({ flags: { used: { name: 'cheap', rows: CHEAP } } })

  await actions.remove('cheap')

  expect(Object.keys(stored(home).profiles)).toEqual(['everyday'])
  expect(flags.used?.rows).toEqual(CHEAP)
  // One made later with that name is not the one in use.
  expect(actions.inUse()).not.toBe('cheap')
  await actions.create('cheap', {})
  expect(actions.inUse()).not.toBe('cheap')
})

test('nothing is written until something is saved, and then the rest of the file is what there was', async () => {
  const home = tempDirectory()
  const { actions } = session({ home, flags: { defaults: { name: 'current', rows: {} } } })

  await actions.use('current', EVERYDAY)
  expect(() => statSync(join(home, FILE))).toThrow()
  await actions.create('fresh', EVERYDAY)

  expect(await loadProfiles(home)).toEqual({ default: 'current', profiles: { current: {}, fresh: EVERYDAY } })
})

test('an agent runs, with a profile, on what it would if it were used', () => {
  const project = { ...defaultConfig(), models: { work: 'demo/two' } }
  const { actions } = session({ config: project, flags: { picked: 'demo/two', model: 'demo/one' } })
  const rows: Profile = { chat: { model: SONNET }, work: { model: SONNET }, plan: { model: 'demo/gone' } }

  // The one in use: below what was picked, --model and the project.
  expect(actions.resolve({ name: 'everyday', rows }, 'chat')).toBe('demo/two')
  expect(actions.resolve({ name: 'everyday', rows }, 'work')).toBe('demo/one')
  // Another one: as it would be once used.
  expect(actions.resolve({ name: 'cheap', rows }, 'chat')).toBe(SONNET)
  expect(actions.resolve({ name: 'cheap', rows }, 'work')).toBe(SONNET)
  // A model that no package gives is passed over.
  expect(actions.resolve({ name: 'cheap', rows }, 'plan')).toBe('demo/one')
  expect(session().actions.resolve({ name: 'everyday', rows: {} }, 'plan')).toBe(DEFAULT_MODEL)
})

test('the levels are those of the catalog or of the package, and a model of no package has none to tell', () => {
  const { actions } = session()

  expect(actions.efforts(DEFAULT_MODEL)).toEqual([])
  expect(actions.efforts(SONNET)).toContain('high')
  expect(actions.efforts('us.acme.unknown')).toEqual([])
  expect(actions.efforts('demo/one')).toEqual(['high'])
  expect(actions.efforts('demo/gone')).toBeUndefined()
})

test('what is in use is the model each agent runs with now, and the effort it is sent', () => {
  const rows: Profile = { plan: { effort: 'high' }, verify: { model: 'demo/two', effort: 'high' } }
  const { actions } = session({ flags: { defaults: { name: 'everyday', rows }, picked: 'demo/one', model: undefined } })

  const current = actions.current()

  // The agents that follow another are left to follow it.
  expect(Object.keys(current).sort()).toEqual(PHASES.filter((phase) => !/^(review|judge)-/.test(phase)).sort())
  expect(current.chat).toEqual({ model: 'demo/one' })
  // Ergo takes none.
  expect(current.plan).toEqual({ model: DEFAULT_MODEL })
  expect(current.verify).toEqual({ model: 'demo/two', effort: 'high' })
})

test('what is in use keeps an agent of a review that does not run as the verifier', () => {
  const rows: Profile = { verify: { model: 'demo/two' }, 'review-risk': { model: 'demo/one' }, 'review-refuter': { effort: 'high' } }
  const { actions } = session({ flags: { defaults: { name: 'everyday', rows }, model: undefined } })

  const current = actions.current()

  expect(current['review-risk']).toEqual({ model: 'demo/one' })
  expect(current['review-refuter']).toEqual({ model: 'demo/two', effort: 'high' })
  expect(current).not.toHaveProperty('review-validator')
})

test('what is in use keeps a judge or the fix agent that does not run as the one it follows', () => {
  const rows: Profile = { verify: { model: 'demo/two' }, work: { model: 'demo/one' }, 'judge-b': { model: 'demo/one' }, 'judge-fix': { model: 'demo/two' } }
  const { actions } = session({ flags: { defaults: { name: 'everyday', rows }, model: undefined } })

  const current = actions.current()

  expect(current['judge-b']).toEqual({ model: 'demo/one' })
  expect(current['judge-fix']).toEqual({ model: 'demo/two' })
  expect(current).not.toHaveProperty('judge-a')
})

test('the list of models is that of Bedrock and the packages, and says why one could not be read', async () => {
  const offered = async () => {
    throw new Error('AccessDenied')
  }

  const list = await session({ offered }).actions.models('demo/one')

  expect(list.options.map((option) => option.value)).toEqual(['demo/one', 'demo/two'])
  expect(list.left).toBe(0)
  expect(list.notes.join(' ')).toContain('AWS did not list the models: Error: AccessDenied')
})

test('the models the account has not enabled are left out and counted, but the one of the row', async () => {
  const offered = async () => [
    { id: DEFAULT_MODEL, enabled: true },
    { id: SONNET, enabled: false },
  ]
  const { actions } = session({ offered })

  const left = await actions.models(DEFAULT_MODEL)
  const kept = await actions.models(SONNET)

  expect(left.left).toBe(1)
  expect(left.options.map((option) => option.value)).not.toContain(SONNET)
  expect(kept.left).toBe(0)
  expect(kept.options.map((option) => option.value)).toContain(SONNET)
})

test('the list of models is asked for once, and again after one that could not be read', async () => {
  let asked = 0
  let fails = true
  const offered = async () => {
    asked++
    if (fails) throw new Error('AccessDenied')
    return [{ id: DEFAULT_MODEL, enabled: true }, { id: SONNET, enabled: false }]
  }
  const { actions } = session({ offered })

  // With the models of a package the rest still comes, with why.
  expect((await actions.models(DEFAULT_MODEL)).notes).toHaveLength(1)
  fails = false
  const [first, second] = await Promise.all([actions.models(DEFAULT_MODEL), actions.models(SONNET)])
  const third = await actions.models(DEFAULT_MODEL)

  expect(asked).toBe(2)
  // Each row sees its own model, though the account has not enabled it.
  expect(second.options.map((option) => option.value)).toContain(SONNET)
  expect(first.options.map((option) => option.value)).not.toContain(SONNET)
  expect(third).toEqual(first)
})

test('a list that fails altogether is asked for again', async () => {
  let asked = 0
  const offered = async () => {
    if (asked++ === 0) throw new Error('AccessDenied')
    return [{ id: DEFAULT_MODEL, enabled: true }]
  }
  const { actions } = session({ offered, loaded: { providers: [], names: [], problems: [] } })

  await expect(actions.models(DEFAULT_MODEL)).rejects.toThrow('AccessDenied')
  expect((await actions.models(DEFAULT_MODEL)).options).toHaveLength(1)
  expect((await actions.models(DEFAULT_MODEL)).options).toHaveLength(1)
  expect(asked).toBe(2)
})

test('the session has a profile when it is the one in use with those rows, but the models no package gives', async () => {
  const { actions } = session()

  expect(actions.sessionHas({ name: 'everyday', rows: EVERYDAY })).toBe(true)
  expect(actions.sessionHas({ name: 'everyday', rows: { ...EVERYDAY, work: { model: 'demo/gone' } } })).toBe(true)
  expect(actions.sessionHas({ name: 'everyday', rows: { chat: { model: 'demo/two' } } })).toBe(false)
  expect(actions.sessionHas({ name: 'cheap', rows: EVERYDAY })).toBe(false)

  await actions.use('everyday', { chat: { model: 'demo/two' } })
  expect(actions.sessionHas({ name: 'everyday', rows: EVERYDAY })).toBe(false)
})

test('a review agent runs on what verify does, also when its own model is of no package', () => {
  const rows: Profile = { verify: { model: 'demo/two', effort: 'high' }, 'review-risk': { model: 'demo/gone' }, 'review-refuter': { model: 'demo/one' } }
  const { actions } = session({ flags: { defaults: { name: 'everyday', rows } } })

  expect(actions.resolve({ name: 'everyday', rows }, 'review-risk')).toBe('demo/two')
  expect(actions.resolve({ name: 'everyday', rows }, 'review-refuter')).toBe('demo/one')
  expect(actions.resolve({ name: 'everyday', rows }, 'review-validator')).toBe('demo/two')
})
