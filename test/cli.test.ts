// The program itself, with a home of its own and no way to reach AWS.
import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { modelEntry, modelSource } from './package-source.ts'
import { tempDirectory, tempRepo, write } from './temp-repo.ts'
import { triageData } from './triage-data.ts'

const CLI = resolve(import.meta.dirname, '../src/cli.ts')

/** Nothing of the environment of the tests, so no real credential and no real home. */
const environment = (home: string) => ({
  PATH: process.env.PATH!,
  HOME: home,
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'none',
  AWS_SECRET_ACCESS_KEY: 'none',
  AWS_ENDPOINT_URL_BEDROCK: 'http://127.0.0.1:1',
  AWS_ENDPOINT_URL_BEDROCK_RUNTIME: 'http://127.0.0.1:1',
  AWS_CONFIG_FILE: '/dev/null',
  AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
  AWS_EC2_METADATA_DISABLED: 'true',
})

/** A shell pipe to a reader that starts late, so output is still waiting when the program ends. */
const SLOW_READER = ['bash', '-c', 'set -o pipefail; "$@" | { sleep 1; cat; }', 'bash']

async function run(home: string, cwd: string, args: string[], { preload, slow }: { preload?: string; slow?: boolean } = {}) {
  const child = Bun.spawn([...(slow ? SLOW_READER : []), process.execPath, ...(preload ? ['--preload', preload] : []), CLI, ...args], {
    cwd,
    env: environment(home),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 20_000,
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { out, err, code }
}

/**
 * A home with a package whose model answers that it is a question. It says when it is loaded and closed, and
 * leaves a timer running, as a package that keeps something open.
 */
function installed(summary = 'It exports nothing.', onClose = '') {
  const home = tempDirectory()
  const marks = tempDirectory()
  const folder = '.xsidian-shell/packages/demo'
  const source = `import { appendFileSync } from 'node:fs'
export default (xsidian) => {
  const mark = (name) => appendFileSync(${JSON.stringify(marks)} + '/' + name, '.')
  mark('loaded')
  setInterval(() => {}, 1000)
  ${modelSource(triageData({ intent: 'question', summary }))}
  class Demo extends Scripted { close() { mark('closed'); ${onClose} } }
  xsidian.provider({ id: 'demo', models: [${JSON.stringify(modelEntry('one'))}], create: () => new Demo() })
}
`
  write(home, `${folder}/index.js`, source)
  write(home, `${folder}/xsidian-shell.json`, JSON.stringify({ name: 'demo', version: '1.0.0', skills: [], extensions: ['index.js'] }))
  const marked = (name: string) => (existsSync(join(marks, name)) ? readFileSync(join(marks, name), 'utf8').length : 0)
  return { home, marked, project: tempRepo({ 'a.ts': 'a\n' }) }
}

test('a request runs on the model of a package, closes it and ends, with all its output', async () => {
  const summary = `${'long answer '.repeat(30_000)}the end`
  // Written straight to the stream as the run ends, which a program that just exits would cut.
  const { home, project, marked } = installed(summary, "process.stdout.write('y'.repeat(2_000_000) + 'all of it\\n')")

  const { out, err, code } = await run(home, project, ['what does a.ts do?', '--model', 'demo/one'], { slow: true })

  expect(err).toBe('')
  expect(code).toBe(0)
  expect(out).toContain('Extensions: demo. Their code runs with all your permissions.')
  expect(out).toContain('all of it')
  expect(out).toContain('the end')
  expect(out).toContain('Tokens:   100 input')
  expect([marked('loaded'), marked('closed')]).toEqual([1, 1])
})

test('a model saved and given by no package is said, and the run goes on with the usual one', async () => {
  const { home, project, marked } = installed()
  write(home, '.xsidian-shell/settings.json', '{"model":"gone/one"}')
  write(project, 'xsidian-shell.config.json', '{"models":{"triage":"demo/one"}}')

  const { out, code } = await run(home, project, ['what does a.ts do?'])

  expect(out).toContain('The model saved with /model, gone/one, is of no installed package, so it is not used.')
  expect(out).toContain('It exports nothing.')
  expect(code).toBe(0)
  expect(marked('closed')).toBe(1)
})

test('a model saved of an installed package is used', async () => {
  const { home, project } = installed()
  write(home, '.xsidian-shell/settings.json', '{"model":"demo/one"}')

  const { out, code } = await run(home, project, ['what does a.ts do?'])

  expect(out).toContain('Model: demo/one, chosen with /model.')
  expect(out).toContain('It exports nothing.')
  expect(code).toBe(0)
})

test.each([
  ['--model', ['--model', 'gone/one'], {}],
  ['the configuration', [], { models: { verify: 'gone/one' } }],
])('a model no package gives in %s is an error before anything is asked of a model', async (_, args, config) => {
  const { home, project, marked } = installed()
  write(project, 'xsidian-shell.config.json', JSON.stringify(config))

  const { out, err, code } = await run(home, project, ['what does a.ts do?', ...args])

  expect(err).toContain('No installed package gives the model gone/one')
  expect(out).not.toContain('Tokens:')
  expect(code).toBe(1)
  expect(marked('loaded')).toBe(1)
})

test('a package that does not load is named, and the run goes on', async () => {
  const { home, project } = installed()
  write(home, '.xsidian-shell/packages/broken/index.js', "export default () => { throw new Error('broken inside') }")
  write(home, '.xsidian-shell/packages/broken/xsidian-shell.json', JSON.stringify({ name: 'broken', version: '1.0.0', skills: [], extensions: ['index.js'] }))

  const { out, code } = await run(home, project, ['what does a.ts do?', '--model', 'demo/one'])

  expect(out).toContain('Extensions: demo. Their code runs with all your permissions.\nNot loaded: broken: broken inside')
  expect(code).toBe(0)
})

test.each([
  ['a promise nobody handles', "Promise.reject(new Error('left \u001b[2Jalone'))"],
  ['a timer', "setTimeout(() => { throw new Error('left \u001b[2Jalone') }, 0)"],
])('what a package fails at in %s is said, and the run goes on', async (_, failing) => {
  const { home, project } = installed()
  write(home, '.xsidian-shell/packages/careless/index.js', `export default () => { ${failing} }`)
  write(home, '.xsidian-shell/packages/careless/xsidian-shell.json', JSON.stringify({ name: 'careless', version: '1.0.0', skills: [], extensions: ['index.js'] }))

  const { out, err, code } = await run(home, project, ['what does a.ts do?', '--model', 'demo/one'])

  expect(err).toBe('')
  expect(out).toContain('An error nobody handled, probably of a package: left')
  expect(out).not.toContain('\u001b[2J')
  expect(out).toContain('It exports nothing.')
  expect(code).toBe(0)
})

test('doctor, packages, remove, --help and --version run no code of a package', async () => {
  const { home, project, marked } = installed()

  for (const args of [['doctor'], ['packages'], ['--help'], ['--version'], ['remove', 'demo']]) {
    expect((await run(home, project, args)).code).toBe(0)
  }
  expect(marked('loaded')).toBe(0)
  expect(existsSync(join(home, '.xsidian-shell', 'packages', 'demo'))).toBe(false)
})

test('add without a terminal warns, saves no code and says why nothing was installed', async () => {
  const home = tempDirectory()
  const scratch = tempDirectory()
  const registry = JSON.stringify(resolve(import.meta.dirname, 'fake-registry.ts'))
  const files = { 'package.json': JSON.stringify({ name: 'demo', xsidian: { extensions: ['index.js'] } }), 'index.js': 'export default () => {}' }
  write(scratch, 'registry.ts', `import { fakeRegistry } from ${registry}\nglobalThis.fetch = (await fakeRegistry(${JSON.stringify(files)})).fetch as typeof fetch\n`)

  const { out, err, code } = await run(home, scratch, ['add', 'npm:demo'], { preload: join(scratch, 'registry.ts') })

  expect(out).toContain('brings code (extensions) that runs with all your permissions')
  expect(err).toContain('its code was not accepted: nothing was installed')
  expect(code).toBe(1)
  expect(existsSync(join(home, '.xsidian-shell', 'packages', 'demo'))).toBe(false)
})
