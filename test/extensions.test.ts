import { Model } from '@strands-agents/sdk'
import { expect, test } from 'bun:test'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_MODEL, type Effort } from '../src/adapters/config.ts'
import { loadExtensions, modelOptions, modelsOf } from '../src/adapters/extensions.ts'
import { listPackages } from '../src/adapters/packages.ts'
import { modelEntry, providerSource } from './package-source.ts'
import { tempDirectory, write } from './temp-repo.ts'

/** A home with these packages installed. The entries of each are its files named `index*`, in order. */
async function installedWith(packages: Record<string, Record<string, string>>, home = tempDirectory()) {
  for (const [name, files] of Object.entries(packages)) {
    const folder = `.xsidian-shell/packages/${name}`
    const extensions = Object.keys(files).filter((path) => path.startsWith('index')).sort()
    write(home, `${folder}/xsidian-shell.json`, JSON.stringify({ name, version: '1.0.0', skills: [], extensions }))
    for (const [path, content] of Object.entries(files)) write(home, `${folder}/${path}`, content)
  }
  return { home, packages: (await listPackages(home)).packages }
}

async function load(files: Record<string, Record<string, string>>, timeout?: number) {
  const { home, packages } = await installedWith(files)
  return loadExtensions(home, packages, timeout)
}

const ids = (loaded: Awaited<ReturnType<typeof load>>) => modelsOf(loaded).map((model) => model.id)

test('a TypeScript entry is given the Model of the host and adds its models', async () => {
  const entry = `import type { Extension } from 'xsidian'
const extension: Extension = async (xsidian) => {
  class Own extends xsidian.Model { updateConfig() {} getConfig() { return {} } async *stream() {} }
  await Bun.sleep(1)
  xsidian.provider({ id: 'my-1', models: [${JSON.stringify(modelEntry('fast', 'Fast\u001b[2J'))}], create: (modelId: string) => Object.assign(new Own(), { asked: modelId }) })
}
export default extension
`
  const loaded = await load({ demo: { 'index.ts': entry } })

  expect(loaded.names).toEqual(['demo'])
  expect(loaded.problems).toEqual([])
  expect(modelsOf(loaded)).toEqual([{ id: 'my-1/fast', name: 'Fast[2J', contextWindow: 100_000, maxTokens: 8_000 }])
  const model = modelOptions(loaded, { model: 'my-1/fast' }).create!()
  expect(model).toBeInstanceOf(Model)
  expect(model).toMatchObject({ asked: 'fast' })
})

test('a package with no code is not loaded, nor named', async () => {
  const loaded = await load({ plain: { 'other.js': 'throw new Error("run")' } })

  expect(loaded).toMatchObject({ names: [], problems: [] })
})

const good = providerSource('good')
const valid = `xsidian.provider({ id: 'ok', models: [${JSON.stringify(modelEntry('one'))}], create: () => {} })`
const registers = (provider: string) => `export default (xsidian) => { ${valid}\n xsidian.provider(${provider}) }`
const models = JSON.stringify([modelEntry('one')])

test.each([
  ['cannot be imported', 'export default (', 'Unexpected end of file'],
  ['has a missing import', "import 'no-such-dependency'\nexport default () => {}", 'no-such-dependency'],
  ['exports no function', 'export const other = 1', 'does not export a function'],
  ['throws', `export default (xsidian) => { ${valid}\n throw new Error('broken inside') }`, 'broken inside'],
  ['throws what is not an error', "export default () => { throw 'just text' }", 'just text'],
  ['rejects', "export default async () => { throw new Error('later') }", 'later'],
  ['takes too long', `export default async (xsidian) => { ${valid}\n await new Promise(() => {}) }`, 'took more than'],
  ['has capitals in its id', registers(`{ id: 'Bad', models: ${models}, create: () => {} }`), 'id'],
  ['has a slash in its id', registers(`{ id: 'a/b', models: ${models}, create: () => {} }`), 'id'],
  ['has no models', registers("{ id: 'x', models: [], create: () => {} }"), 'models'],
  ['has a model without a window', registers("{ id: 'x', models: [{ id: 'a', name: 'A', maxTokens: 1 }], create: () => {} }"), 'contextWindow'],
  ['has a model id with a space', registers(`{ id: 'x', models: ${JSON.stringify([modelEntry('a b')])}, create: () => {} }`), 'models'],
  ['has one model twice', registers(`{ id: 'x', models: ${JSON.stringify([modelEntry('a'), modelEntry('a')])}, create: () => {} }`), 'twice'],
  ['has no create', registers(`{ id: 'x', models: ${models} }`), 'create'],
  ['is nothing', registers('undefined'), 'Invalid'],
  ['has an id twice', registers(`{ id: 'ok', models: ${models}, create: () => {} }`), 'already registered'],
  ['has a login without how', registers(`{ id: 'x', models: ${models}, create: () => {}, login: { name: 'X', status() {} } }`), 'how'],
  ['has a login without status', registers(`{ id: 'x', models: ${models}, create: () => {}, login: { name: 'X', how: 'Do it.' } }`), 'status'],
  ['hides what it registered badly', `export default (xsidian) => { ${valid}\n try { xsidian.provider({}) } catch {} }`, 'id'],
])('a package that %s is named with the reason, adds nothing, and the rest go on', async (_, source, reason) => {
  const loaded = await load({ bad: { 'index.js': source }, zed: { 'index.js': good } }, 200)

  expect(loaded.names).toEqual(['zed'])
  expect(loaded.problems).toHaveLength(1)
  expect(loaded.problems[0]).toStartWith('bad: ')
  expect(loaded.problems[0]).toContain(reason)
  expect(ids(loaded)).toEqual(['good/one'])
})

test('a provider id another package registered is an error for the second one', async () => {
  const loaded = await load({ a: { 'index.js': good }, b: { 'index.js': good } })

  expect(loaded.names).toEqual(['a'])
  expect(loaded.problems).toEqual(['b: the provider good is already registered'])
})

test('one entry that fails takes the others of its package with it', async () => {
  const loaded = await load({ demo: { 'index.js': good, 'index2.js': 'export default 1' } })

  expect(loaded.names).toEqual([])
  expect(ids(loaded)).toEqual([])
})

test('what is registered after its time is not added', async () => {
  const late = `export default async (xsidian) => { await Bun.sleep(100)\n ${valid} }`
  const loaded = await load({ late: { 'index.js': late } }, 20)
  await Bun.sleep(150)

  expect(ids(loaded)).toEqual([])
})

test.each([
  ['a path', '../../outside.js'],
  ['a link', 'link.js'],
])('an entry that leads outside its package by %s is not run', async (_, entry) => {
  const { home } = await installedWith({ demo: {} })
  write(home, '.xsidian-shell/packages/outside.js', 'throw new Error("it ran")')
  write(home, '.xsidian-shell/outside.js', 'throw new Error("it ran")')
  symlinkSync(join(home, '.xsidian-shell', 'outside.js'), join(home, '.xsidian-shell', 'packages', 'demo', 'link.js'))

  const loaded = await loadExtensions(home, [{ name: 'demo', version: '1.0.0', skills: [], extensions: [entry] }])

  expect(loaded.names).toEqual([])
  expect(loaded.problems[0]).toContain('outside its package')
})

test('the window of a model of a package is the smaller of its own and the one of the configuration', async () => {
  const loaded = await load({ demo: { 'index.js': good } })
  const window = (contextWindow?: number) => modelOptions(loaded, { model: 'good/one', ...(contextWindow ? { contextWindow } : {}) }).contextWindow

  expect([window(), window(5_000), window(500_000)]).toEqual([100_000, 5_000, 100_000])
})

test('a model of Bedrock is left as it is, and one no package gives is an error', async () => {
  const loaded = await load({ demo: { 'index.js': good } })
  const arn = 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.nova-pro-v1:0'

  for (const model of [DEFAULT_MODEL, arn]) expect(modelOptions(loaded, { model })).toEqual({ model })
  for (const model of ['gone/one', 'good/two', 'good']) {
    if (model.includes('/')) expect(() => modelOptions(loaded, { model })).toThrow(`No installed package gives the model ${model}`)
  }
})

test('a provider may say how it is logged in to, with texts that cannot steer the terminal', async () => {
  const entry = `export default (xsidian) => {
  xsidian.provider({ id: 'x', models: ${models}, create: () => {}, login: { name: 'X\u001b[2J', how: 'Run\u001b[2J\\n x login.', answer: { loggedIn: true, detail: 'yes' }, async status() { return this.answer } } })
}`
  const { providers } = await load({ demo: { 'index.js': entry } })

  expect(providers[0]!.login).toMatchObject({ name: 'X[2J', how: 'Run[2J x login.' })
  expect(await providers[0]!.login!.status()).toEqual({ loggedIn: true, detail: 'yes' })
  expect((await load({ plain: { 'index.js': good } })).providers[0]).not.toHaveProperty('login')
})

test('a package is given the effort only when there is one its model takes', async () => {
  const entry = `export default (xsidian) => {
  class Own extends xsidian.Model { updateConfig() {} getConfig() { return {} } async *stream() {} }
  xsidian.provider({
    id: 'my',
    models: [${JSON.stringify({ ...modelEntry('deep'), efforts: ['off', 'high'] })}, ${JSON.stringify(modelEntry('plain'))}],
    create: (...given) => Object.assign(new Own(), { given }),
  })
}
`
  const loaded = await load({ demo: { 'index.js': entry } })
  const given = (model: string, effort?: Effort) => {
    const options = modelOptions(loaded, { model, ...(effort ? { effort } : {}) })
    return [(options.create!() as unknown as { given: unknown[] }).given, options.effort]
  }

  expect(modelsOf(loaded).map((model) => model.efforts)).toEqual([['off', 'high'], undefined])
  expect(given('my/deep', 'high')).toEqual([['deep', { effort: 'high' }], 'high'])
  expect(given('my/deep', 'off')).toEqual([['deep', { effort: 'off' }], 'off'])
  expect(given('my/deep', 'low')).toEqual([['deep'], undefined])
  expect(given('my/deep')).toEqual([['deep'], undefined])
  expect(given('my/plain', 'high')).toEqual([['plain'], undefined])
})

test('a package whose model names an effort there is not is not loaded', async () => {
  const entry = `export default (xsidian) => { xsidian.provider({ id: 'my', models: [${JSON.stringify({ ...modelEntry('one'), efforts: ['minimal'] })}], create: () => {} }) }`

  const loaded = await load({ demo: { 'index.js': entry } })

  expect(loaded.providers).toEqual([])
  expect(loaded.problems[0]).toContain('efforts')
})

test('a model of Bedrock keeps the effort only when the catalog says it takes it', async () => {
  const loaded = await load({})

  expect(modelOptions(loaded, { model: 'us.anthropic.claude-sonnet-4-6', effort: 'high' })).toEqual({ model: 'us.anthropic.claude-sonnet-4-6', effort: 'high' })
  expect(modelOptions(loaded, { model: 'us.anthropic.claude-sonnet-4-6', effort: 'xhigh' })).toEqual({ model: 'us.anthropic.claude-sonnet-4-6' })
  expect(modelOptions(loaded, { model: DEFAULT_MODEL, effort: 'high' })).toEqual({ model: DEFAULT_MODEL })
})
