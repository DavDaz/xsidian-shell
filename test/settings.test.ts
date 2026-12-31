import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { changeSettings, loadSettings, saveSettings } from '../src/adapters/settings.ts'
import { tempDirectory, write } from './temp-repo.ts'

test('has nothing chosen at first', async () => {
  expect(await loadSettings(tempDirectory())).toEqual({})
})

test('keeps the model chosen, until it is forgotten', async () => {
  const home = tempDirectory()

  await saveSettings(home, { model: 'global.anthropic.claude-sonnet-5-6' })
  expect(await loadSettings(home)).toEqual({ model: 'global.anthropic.claude-sonnet-5-6' })
  expect(await Bun.file(join(home, '.xsidian-shell', 'settings.json')).exists()).toBe(true)

  await saveSettings(home, {})
  expect(await loadSettings(home)).toEqual({})
})

test('changes one choice and leaves the others', async () => {
  const home = tempDirectory()

  await changeSettings(home, { model: 'demo/one' })
  await changeSettings(home, { compactAt: 150_000 })
  expect(await loadSettings(home)).toEqual({ model: 'demo/one', compactAt: 150_000 })

  await changeSettings(home, { model: undefined })
  expect(await loadSettings(home)).toEqual({ compactAt: 150_000 })
  await changeSettings(home, { compactAt: undefined })
  expect(await loadSettings(home)).toEqual({})
})

test.each(['{', '{"modle":"x"}', '{"model":""}', '{"compactAt":19999}'])('says which file is wrong: %s', async (content) => {
  const home = tempDirectory()
  write(home, '.xsidian-shell/settings.json', content)

  await expect(loadSettings(home)).rejects.toThrow('settings.json')
})

test('saving conversations can be turned off, and nothing said leaves it on', async () => {
  const home = tempDirectory()
  write(home, '.xsidian-shell/settings.json', '{"model":"demo/one"}')
  expect((await loadSettings(home)).saveConversations).toBeUndefined()

  await changeSettings(home, { saveConversations: false })
  expect(await loadSettings(home)).toEqual({ model: 'demo/one', saveConversations: false })

  write(home, '.xsidian-shell/settings.json', '{"saveConversations":"no"}')
  await expect(loadSettings(home)).rejects.toThrow('settings.json')
})
