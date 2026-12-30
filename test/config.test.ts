import { expect, test } from 'bun:test'
import { compactAtOf, CONFIG_FILE, DEFAULT_MODEL, loadConfig, namesProvider, PHASES, readCompactAt, resolveModel } from '../src/adapters/config.ts'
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

  expect(PHASES.map((phase) => resolveModel(config, {}, phase).model)).toEqual(['small', DEFAULT_MODEL, DEFAULT_MODEL, DEFAULT_MODEL, DEFAULT_MODEL, DEFAULT_MODEL])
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

test('a model chosen on the screen runs every step, and one saved gives way to the flag and the file', async () => {
  const { config } = await loadConfig(directoryWith('{"models":{"work":"from-file"}}'))
  const models = (flags: Parameters<typeof resolveModel>[1]) => (['work', 'verify'] as const).map((phase) => resolveModel(config, flags, phase).model)

  expect(models({ saved: 'saved' })).toEqual(['from-file', 'saved'])
  expect(models({ saved: 'saved', model: 'flag' })).toEqual(['flag', 'flag'])
  expect(models({ saved: 'saved', model: 'flag', picked: 'picked' })).toEqual(['picked', 'picked'])
})

// Only what loaded the packages knows whether one gives it.
test('a model of a package that was saved is kept', async () => {
  const { config } = await loadConfig(tempDirectory())

  expect(resolveModel(config, { saved: 'claude-bridge/claude-opus-5-6' }, 'work').model).toBe('claude-bridge/claude-opus-5-6')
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
