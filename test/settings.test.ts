import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { loadSettings, saveSettings } from '../src/adapters/settings.ts'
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

test.each(['{', '{"modle":"x"}', '{"model":""}'])('says which file is wrong: %s', async (content) => {
  const home = tempDirectory()
  write(home, '.xsidian-shell/settings.json', content)

  await expect(loadSettings(home)).rejects.toThrow('settings.json')
})
