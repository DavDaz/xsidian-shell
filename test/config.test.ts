import { expect, test } from 'bun:test'
import { CONFIG_FILE, DEFAULT_MODEL, loadConfig, resolveModel } from '../src/adapters/config.ts'
import { tempDirectory, write } from './temp-repo.ts'

function directoryWith(config: string): string {
  const root = tempDirectory()
  write(root, CONFIG_FILE, config)
  return root
}

test('uses defaults when there is no file', async () => {
  const { config, path } = await loadConfig(tempDirectory())

  expect(path).toBeUndefined()
  expect(config.models.review).toBe(DEFAULT_MODEL)
  expect(config.limits).toEqual({ reviewTurns: 15, proposeTurns: 15, workTurns: 40 })
  expect(config.verify).toEqual([])
})

test('fills what a partial file leaves out', async () => {
  const { config } = await loadConfig(directoryWith('{"models":{"classify":"small"},"limits":{"workTurns":5}}'))

  expect(config.models).toEqual({ classify: 'small', review: DEFAULT_MODEL, propose: DEFAULT_MODEL, work: DEFAULT_MODEL })
  expect(config.limits.workTurns).toBe(5)
  expect(config.limits.reviewTurns).toBe(15)
})

test.each([
  ['not JSON', '{', 'not valid JSON'],
  ['an unknown field', '{"aws":{"accessKeyId":"x"}}', 'accessKeyId'],
  ['a wrong type', '{"limits":{"reviewTurns":"ten"}}', 'limits.reviewTurns'],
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
  const { config } = await loadConfig(directoryWith('{"models":{"classify":"small","review":"big"}}'))

  expect(resolveModel(config, {}).model).toBe('small')
  expect(resolveModel(config, {}, 'review').model).toBe('big')
  expect(resolveModel(config, { model: 'flag' }, 'review').model).toBe('flag')
})

test('excludes tool folders by default, and the file can replace the list', async () => {
  expect((await loadConfig(tempDirectory())).config.exclude).toEqual(['.agents', '.claude', '.engram', '.codegraph'])
  expect((await loadConfig(directoryWith('{"exclude":[]}'))).config.exclude).toEqual([])
})
