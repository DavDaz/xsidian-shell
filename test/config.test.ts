import { expect, test } from 'bun:test'
import { compactAtOf, CONFIG_FILE, DEFAULT_MODEL, loadConfig, namesProvider, PHASES, readCompactAt, resolveModel, type ModelFlags, type NamedProfile, type Row } from '../src/adapters/config.ts'
import { JUDGE_PHASES, REVIEW_PHASES } from '../src/core/schemas.ts'
import { tempDirectory, write } from './temp-repo.ts'

function directoryWith(config: string): string {
  const root = tempDirectory()
  write(root, CONFIG_FILE, config)
  return root
}

test('uses defaults when there is no file', async () => {
  const { config, path } = await loadConfig(tempDirectory())

  expect(path).toBeUndefined()
  expect(resolveModel(config, {}, 'explore').model).toBe(DEFAULT_MODEL)
  expect(config.limits).toEqual({ triageTurns: 4, exploreTurns: 15, planTurns: 8, workTurns: 40, verifyTurns: 12, probeTurns: 20, chatTurns: 100 })
  expect(config.verify).toEqual([])
})

test('asks to rename a file with the name it had before', async () => {
  const root = tempDirectory()
  write(root, 'xsidian.config.json', '{}')

  expect(loadConfig(root)).rejects.toThrow(`rename it to ${CONFIG_FILE}`)
})

test('reads the new file when the old one is still there', async () => {
  const root = directoryWith('{"models":{"triage":"small"}}')
  write(root, 'xsidian.config.json', '{"models":{"triage":"old"}}')

  expect((await loadConfig(root)).config.models.triage).toBe('small')
})

test('fills what a partial file leaves out', async () => {
  const { config } = await loadConfig(directoryWith('{"models":{"triage":"small"},"limits":{"workTurns":5}}'))

  expect(PHASES.map((phase) => resolveModel(config, {}, phase).model)).toEqual(['small', ...Array(14).fill(DEFAULT_MODEL)])
  expect(config.limits.workTurns).toBe(5)
  expect(config.limits.exploreTurns).toBe(15)
})

test.each([
  ['not JSON', '{', 'not valid JSON'],
  ['an unknown field', '{"aws":{"accessKeyId":"x"}}', 'accessKeyId'],
  ['a model of the old flow', '{"models":{"classify":"x"}}', 'classify'],
  ['a wrong type', '{"limits":{"exploreTurns":"ten"}}', 'limits.exploreTurns'],
])('rejects %s', async (_, content, message) => {
  expect(loadConfig(directoryWith(content))).rejects.toThrow(message)
})

test('a flag wins over the file, which wins over the default', async () => {
  const { config } = await loadConfig(directoryWith('{"aws":{"profile":"file","region":"us-east-2"}}'))

  expect(resolveModel(config, { profile: 'flag' })).toEqual({
    model: DEFAULT_MODEL,
    region: 'us-east-2',
    profile: 'flag',
  })
})

test('each phase uses its own model', async () => {
  const { config } = await loadConfig(directoryWith('{"models":{"triage":"small","explore":"big"}}'))

  expect(resolveModel(config, {}).model).toBe('small')
  expect(resolveModel(config, {}, 'explore').model).toBe('big')
  expect(resolveModel(config, { model: 'flag' }, 'explore').model).toBe('flag')
})

const EVERY = { triage: 1, explore: 1, plan: 1, work: 1, verify: 1, chat: 1 }
/** A profile with this row for every agent. */
const everywhere = (name: string, row: Row): NamedProfile => ({ name, rows: Object.fromEntries(Object.keys(EVERY).map((phase) => [phase, row])) })

test('the first that names a model wins: /model, the profile used, --model, the project, the default profile, the default', async () => {
  const project = (await loadConfig(directoryWith('{"models":{"chat":"project"}}'))).config
  const none = (await loadConfig(tempDirectory())).config
  const defaults = everywhere('mine', { model: 'default-profile' })
  const used = everywhere('other', { model: 'used' })
  const chat = (flags: ModelFlags, config = project) => resolveModel(config, flags, 'chat').model

  expect(chat({ picked: 'picked', used, model: 'flag', defaults })).toBe('picked')
  expect(chat({ used, model: 'flag', defaults })).toBe('used')
  expect(chat({ model: 'flag', defaults })).toBe('flag')
  expect(chat({ defaults })).toBe('project')
  expect(chat({ defaults }, none)).toBe('default-profile')
  expect(chat({}, none)).toBe(DEFAULT_MODEL)
})

test('what /model picked is for the conversation alone', async () => {
  const { config } = await loadConfig(tempDirectory())
  const flags: ModelFlags = { picked: 'picked', defaults: everywhere('mine', { model: 'default-profile' }) }

  expect(PHASES.map((phase) => resolveModel(config, flags, phase).model)).toEqual([...Array(5).fill('default-profile'), 'picked', ...Array(9).fill('default-profile')])
})

test('a profile used in the session replaces the default one, also where it names nothing', async () => {
  const { config } = await loadConfig(directoryWith('{"models":{"work":"project"}}'))
  const flags: ModelFlags = { used: { name: 'empty', rows: {} }, defaults: everywhere('mine', { model: 'default-profile', effort: 'high' }) }

  expect(resolveModel(config, flags, 'work').model).toBe('project')
  expect(resolveModel(config, flags, 'verify')).toEqual({ model: DEFAULT_MODEL, region: undefined, profile: undefined })
  expect(resolveModel(config, { ...flags, model: 'flag' }, 'verify').model).toBe('flag')
})

test('a row with a model gives its effort only to that model', async () => {
  const none = (await loadConfig(tempDirectory())).config
  const project = (await loadConfig(directoryWith('{"models":{"work":"project","plan":"row"}}'))).config

  for (const layer of ['used', 'defaults'] as const) {
    const flags: ModelFlags = { [layer]: everywhere('mine', { model: 'row', effort: 'high' }) }
    expect(resolveModel(none, flags, 'work').effort).toBe('high')
    expect(resolveModel(none, { ...flags, picked: 'picked' }, 'chat')).not.toHaveProperty('effort')
    expect(resolveModel(none, { ...flags, picked: 'row' }, 'chat').effort).toBe('high')
  }
  const defaults = everywhere('mine', { model: 'row', effort: 'high' })
  expect(resolveModel(project, { defaults }, 'work')).not.toHaveProperty('effort')
  // The same model, whoever named it.
  expect(resolveModel(project, { defaults }, 'plan').effort).toBe('high')
  expect(resolveModel(none, { defaults, model: 'flag' }, 'work')).not.toHaveProperty('effort')
})

test('a row without a model gives its effort to whichever is used', async () => {
  const { config } = await loadConfig(directoryWith('{"models":{"work":"project"}}'))
  const defaults = everywhere('mine', { effort: 'low' })

  expect(resolveModel(config, { defaults }, 'work')).toMatchObject({ model: 'project', effort: 'low' })
  expect(resolveModel(config, { defaults }, 'verify')).toMatchObject({ model: DEFAULT_MODEL, effort: 'low' })
  expect(resolveModel(config, { defaults, model: 'flag' }, 'verify')).toMatchObject({ model: 'flag', effort: 'low' })
  expect(resolveModel(config, { defaults, picked: 'picked' }, 'chat')).toMatchObject({ model: 'picked', effort: 'low' })
})

// Only what loaded the packages knows whether one gives it.
test('a model of a package of a profile is kept', async () => {
  const { config } = await loadConfig(tempDirectory())

  expect(resolveModel(config, { defaults: everywhere('mine', { model: 'claude-bridge/claude-opus-5-6' }) }, 'work').model).toBe('claude-bridge/claude-opus-5-6')
})

test('excludes tool folders by default, and the file can replace the list', async () => {
  expect((await loadConfig(tempDirectory())).config.exclude).toEqual(['.agents', '.claude', '.engram', '.codegraph'])
  expect((await loadConfig(directoryWith('{"exclude":[]}'))).config.exclude).toEqual([])
})

test('the format command is optional, and cannot be empty', async () => {
  expect((await loadConfig(tempDirectory())).config.format).toBeUndefined()
  expect((await loadConfig(directoryWith('{"format":"npx prettier --write"}'))).config.format).toBe('npx prettier --write')
  expect(loadConfig(directoryWith('{"format":""}'))).rejects.toThrow('format')
})

test('the context window is optional, and reaches the model', async () => {
  const capped = (await loadConfig(directoryWith('{"contextWindow":200000}'))).config

  expect((await loadConfig(tempDirectory())).config.contextWindow).toBeUndefined()
  expect(resolveModel(capped, {}, 'work').contextWindow).toBe(200_000)
  expect(loadConfig(directoryWith('{"contextWindow":0}'))).rejects.toThrow('contextWindow')
})

test('where the conversation is summarized is optional, and is only for it', async () => {
  const early = (await loadConfig(directoryWith('{"compactAt":200000}'))).config

  expect((await loadConfig(tempDirectory())).config.compactAt).toBeUndefined()
  expect(resolveModel(early, {}, 'chat').compactAt).toBe(200_000)
  expect(resolveModel(early, {}, 'work')).not.toHaveProperty('compactAt')
  expect(loadConfig(directoryWith('{"compactAt":19999}'))).rejects.toThrow('compactAt')
})

test('tells the model of a package from one of Bedrock', () => {
  expect(namesProvider('claude-bridge/claude-opus-5-6')).toBe(true)
  expect(namesProvider(DEFAULT_MODEL)).toBe(false)
  expect(namesProvider('arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.nova-pro-v1:0')).toBe(false)
})

test('what /autocompact chose wins in its session, and afterwards the project does', async () => {
  const project = (await loadConfig(directoryWith('{"compactAt":200000}'))).config
  const none = (await loadConfig(tempDirectory())).config

  expect(compactAtOf(none, {})).toEqual({ from: 'default' })
  expect(compactAtOf(none, { savedCompactAt: 150_000 })).toEqual({ at: 150_000, from: 'chosen' })
  expect(compactAtOf(project, { savedCompactAt: 150_000 })).toEqual({ at: 200_000, from: 'project' })
  expect(compactAtOf(project, { pickedCompactAt: 150_000 })).toEqual({ at: 150_000, from: 'chosen' })
  expect(compactAtOf(project, { pickedCompactAt: 'off' })).toEqual({ from: 'default' })

  expect(resolveModel(none, { savedCompactAt: 150_000 }, 'chat').compactAt).toBe(150_000)
  expect(resolveModel(none, { savedCompactAt: 150_000 }, 'work')).not.toHaveProperty('compactAt')
})

test.each([
  ['150k', 150_000],
  ['150K', 150_000],
  ['1m', 1_000_000],
  ['20000', 20_000],
  ['off', 'off'],
  ['OFF', 'off'],
])('/autocompact takes %p', (text, at) => {
  expect(readCompactAt(text)).toBe(at as never)
})

test.each(['19999', '19k', '0', '-150k', '150.000', '1.5m', 'on', '150k now', '9'.repeat(30)])('/autocompact does not take %p', (text) => {
  expect(() => readCompactAt(text)).toThrow('/autocompact 150k')
})

test('the review agents come after the others, each with a model the project may name', async () => {
  expect(PHASES.slice(6, 12)).toEqual(['review-risk', 'review-resilience', 'review-readability', 'review-reliability', 'review-refuter', 'review-validator'])
  for (const phase of REVIEW_PHASES) {
    const { config } = await loadConfig(directoryWith(JSON.stringify({ models: { [phase]: 'mine', verify: 'other' } })))
    expect(resolveModel(config, {}, phase).model).toBe('mine')
    expect(resolveModel(config, {}, 'verify').model).toBe('other')
  }
})

/** A profile with these rows. */
const named = (rows: NamedProfile['rows']): NamedProfile => ({ name: 'mine', rows })

test.each(REVIEW_PHASES)('%s that says nothing takes what verify has, at each level of the precedence', async (phase) => {
  const project = (await loadConfig(directoryWith('{"models":{"verify":"project"}}'))).config
  const none = (await loadConfig(tempDirectory())).config
  const used = named({ verify: { model: 'used', effort: 'low' } })
  const defaults = named({ verify: { model: 'default-profile', effort: 'high' } })

  for (const [config, flags] of [
    [project, { used, model: 'flag', defaults }],
    [project, { model: 'flag', defaults }],
    [project, { defaults }],
    [none, { defaults }],
    [none, { used: named({}), defaults }],
    [none, { used: named({ verify: { effort: 'max' } }), model: 'flag' }],
    [none, {}],
  ] as const) {
    expect(resolveModel(config, flags, phase)).toEqual(resolveModel(config, flags, 'verify'))
  }
  expect(resolveModel(none, { defaults }, phase)).toMatchObject({ model: 'default-profile', effort: 'high' })
  // What /model picked is still for the conversation alone.
  expect(resolveModel(none, { picked: 'picked', defaults }, phase).model).toBe('default-profile')
})

test('what verify has at a higher level comes before the own model of a review agent at a lower one', async () => {
  const none = (await loadConfig(tempDirectory())).config
  const verify = (await loadConfig(directoryWith('{"models":{"verify":"project"}}'))).config
  const lens = (await loadConfig(directoryWith('{"models":{"verify":"project","review-risk":"project-risk"}}'))).config
  const defaults = named({ 'review-risk': { model: 'own' } })

  expect(resolveModel(none, { defaults }, 'review-risk').model).toBe('own')
  expect(resolveModel(verify, { defaults }, 'review-risk').model).toBe('project')
  expect(resolveModel(none, { defaults, model: 'flag' }, 'review-risk').model).toBe('flag')
  expect(resolveModel(lens, { defaults }, 'review-risk').model).toBe('project-risk')
  expect(resolveModel(lens, { used: named({ verify: { model: 'used' } }) }, 'review-risk').model).toBe('used')
})

test('a review agent with a model of its own never takes the effort of verify', async () => {
  const none = (await loadConfig(tempDirectory())).config
  const verify = { model: 'same', effort: 'high' } as const

  expect(resolveModel(none, { defaults: named({ verify, 'review-risk': { model: 'same' } }) }, 'review-risk')).not.toHaveProperty('effort')
  expect(resolveModel(none, { defaults: named({ verify, 'review-risk': { model: 'own' } }) }, 'review-risk')).not.toHaveProperty('effort')
  expect(resolveModel(none, { defaults: named({ verify, 'review-risk': { model: 'own', effort: 'low' } }) }, 'review-risk')).toMatchObject({ model: 'own', effort: 'low' })
})

test('a review row with only an effort uses the model of verify with that effort', async () => {
  const none = (await loadConfig(tempDirectory())).config
  const defaults = named({ verify: { model: 'shared', effort: 'high' }, 'review-refuter': { effort: 'low' } })

  expect(resolveModel(none, { defaults }, 'review-refuter')).toMatchObject({ model: 'shared', effort: 'low' })
  expect(resolveModel(none, { defaults, model: 'flag' }, 'review-refuter')).toMatchObject({ model: 'flag', effort: 'low' })
})

test('the whole row of verify is taken, so its effort counts only for its model', async () => {
  const project = (await loadConfig(directoryWith('{"models":{"review-validator":"other"}}'))).config

  const resolved = resolveModel(project, { defaults: named({ verify: { model: 'shared', effort: 'high' } }) }, 'review-validator')

  expect(resolved.model).toBe('other')
  expect(resolved).not.toHaveProperty('effort')
})

test('the agents of /judge come after those of a review, each with a model the project may name', async () => {
  expect(PHASES.slice(12)).toEqual(['judge-a', 'judge-b', 'judge-fix'])
  for (const phase of JUDGE_PHASES) {
    const { config } = await loadConfig(directoryWith(JSON.stringify({ models: { verify: 'other', work: 'other', [phase]: 'mine' } })))
    expect(resolveModel(config, {}, phase).model).toBe('mine')
    expect(resolveModel(config, {}, 'verify').model).toBe('other')
    expect(resolveModel(config, {}, 'work').model).toBe('other')
  }
})

const FOLLOWED = [['judge-a', 'verify'], ['judge-b', 'verify'], ['judge-fix', 'work']] as const

test.each(FOLLOWED)('%s that says nothing takes what %s has, at each level of the precedence', async (phase, followed) => {
  const project = (await loadConfig(directoryWith(`{"models":{"${followed}":"project"}}`))).config
  const none = (await loadConfig(tempDirectory())).config
  const used = named({ [followed]: { model: 'used', effort: 'low' } })
  const defaults = named({ [followed]: { model: 'default-profile', effort: 'high' } })

  for (const [config, flags] of [
    [project, { used, model: 'flag', defaults }],
    [project, { model: 'flag', defaults }],
    [project, { defaults }],
    [none, { defaults }],
    [none, { used: named({}), defaults }],
    [none, { used: named({ [followed]: { effort: 'max' } }), model: 'flag' }],
    [none, {}],
  ] as const) {
    expect(resolveModel(config, flags, phase)).toEqual(resolveModel(config, flags, followed))
  }
  expect(resolveModel(none, { defaults }, phase)).toMatchObject({ model: 'default-profile', effort: 'high' })
})

test.each(FOLLOWED)('a %s row with only an effort uses the model of %s with that effort', async (phase, followed) => {
  const none = (await loadConfig(tempDirectory())).config
  const defaults = named({ [followed]: { model: 'shared', effort: 'high' }, [phase]: { effort: 'low' } })

  expect(resolveModel(none, { defaults }, phase)).toMatchObject({ model: 'shared', effort: 'low' })
})
