// The program itself, with a home of its own and no way to reach AWS.
import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PHASES } from '../src/adapters/config.ts'
import { renderDocument } from '../src/core/task-document.ts'
import { fakeBedrock, REFUSED_KEY, type Answers } from './fake-bedrock.ts'
import { modelEntry, modelSource } from './package-source.ts'
import { alive, gone, pidIn, until } from './processes.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'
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

async function run(home: string, cwd: string, args: string[], { preload, slow, env }: { preload?: string; slow?: boolean; env?: Record<string, string> } = {}) {
  const child = Bun.spawn([...(slow ? SLOW_READER : []), process.execPath, ...(preload ? ['--preload', preload] : []), CLI, ...args], {
    cwd,
    env: { ...environment(home), ...env },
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

  expect(out).toContain('Profile current: gone/one, of triage, explore, plan, work, verify, chat, is of no installed package, so it is not used.')
  expect(out).toContain('It exports nothing.')
  expect(code).toBe(0)
  expect(marked('closed')).toBe(1)
})

test('a model saved of an installed package is used', async () => {
  const { home, project } = installed()
  write(home, '.xsidian-shell/settings.json', '{"model":"demo/one"}')

  const { out, code } = await run(home, project, ['what does a.ts do?'])

  expect(out).toContain('Profile current, the default: demo/one for triage, explore, plan, work, verify.')
  expect(out).toContain('It exports nothing.')
  expect(code).toBe(0)
})

/** A profiles.json with one profile, the default. */
const profile = (home: string, rows: Record<string, unknown>) => write(home, '.xsidian-shell/profiles.json', JSON.stringify({ default: 'mine', profiles: { mine: rows } }))

test('a model of a profile that no package gives is said by profile and agent, and the file is left', async () => {
  const { home, project } = installed()
  profile(home, { triage: { model: 'gone/one', effort: 'high' }, work: { model: 'demo/one' }, verify: { model: 'gone/two' } })
  write(project, 'xsidian-shell.config.json', '{"models":{"triage":"demo/one","verify":"demo/one"}}')
  const before = readFileSync(join(home, '.xsidian-shell/profiles.json'), 'utf8')

  const { out, code } = await run(home, project, ['what does a.ts do?'])

  expect(out).toContain('Profile mine: gone/one, of triage, is of no installed package, so it is not used.')
  expect(out).toContain('Profile mine: gone/two, of verify, is of no installed package, so it is not used.')
  expect(out).toContain('Profile mine, the default: demo/one for work.')
  expect(out).toContain('It exports nothing.')
  expect(code).toBe(0)
  expect(readFileSync(join(home, '.xsidian-shell/profiles.json'), 'utf8')).toBe(before)
})

test('the effort of the default profile reaches the model of a package, and is said', async () => {
  const { home, project } = installed()
  const asked = join(tempDirectory(), 'asked')
  write(
    home,
    '.xsidian-shell/packages/demo/index.js',
    `import { appendFileSync } from 'node:fs'
export default (xsidian) => {
  ${modelSource(triageData({ intent: 'question', summary: 'It exports nothing.' }))}
  xsidian.provider({ id: 'demo', models: [${JSON.stringify({ ...modelEntry('one'), efforts: ['high'] })}], create: (id, options) => { appendFileSync(${JSON.stringify(asked)}, JSON.stringify(options ?? null) + '\\n'); return new Scripted() } })
}
`,
  )
  profile(home, { triage: { effort: 'high' } })

  const { out, code } = await run(home, project, ['what does a.ts do?', '--model', 'demo/one'])

  expect(out).toContain('Profile mine, the default: demo/one · high for triage.')
  expect(code).toBe(0)
  expect(readFileSync(asked, 'utf8')).toContain('{"effort":"high"}')
})

test('a broken profiles.json is an error that names it, and nothing is run', async () => {
  const { home, project } = installed()
  write(home, '.xsidian-shell/profiles.json', '{')

  const { out, err, code } = await run(home, project, ['what does a.ts do?', '--model', 'demo/one'])

  expect(err).toContain('profiles.json is not valid JSON')
  expect(out).not.toContain('Tokens:')
  expect(code).toBe(1)
  expect(readFileSync(join(home, '.xsidian-shell/profiles.json'), 'utf8')).toBe('{')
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

test('update says how to use it, and updates what npm has newer', async () => {
  const home = tempDirectory()
  const scratch = tempDirectory()
  const registry = JSON.stringify(resolve(import.meta.dirname, 'fake-registry.ts'))
  write(scratch, 'registry.ts', `import { fakeRegistry, skill } from ${registry}\nglobalThis.fetch = (await fakeRegistry({ 'skills/a/SKILL.md': skill('a') }, { version: '1.1.0' })).fetch as typeof fetch\n`)
  write(home, '.xsidian-shell/packages/demo/xsidian-shell.json', JSON.stringify({ name: 'demo', version: '1.0.0', skills: [], follows: 'latest' }))
  const go = (...args: string[]) => run(home, scratch, args, { preload: join(scratch, 'registry.ts') })

  for (const args of [['update'], ['update', 'demo', '--extensions'], ['packages', '--extensions']]) {
    const { out, err, code } = await go(...args)
    expect(out).toBe('')
    expect(err).toContain('xsidian-shell update --extensions')
    expect(code).toBe(1)
  }
  expect((await go('packages')).out).toContain('demo 1.0.0')

  expect(await go('update', '--extensions')).toEqual({ out: 'Updated demo 1.0.0 → 1.1.0\nSkills:  a\n', err: '', code: 0 })
  expect(await go('update', 'demo')).toEqual({ out: 'demo 1.1.0 is up to date\n', err: '', code: 0 })
  expect((await go('update', 'lost')).code).toBe(1)

  // The registry has only demo.
  write(home, '.xsidian-shell/packages/other/xsidian-shell.json', JSON.stringify({ name: 'other', version: '1.0.0', skills: [], follows: 'latest' }))
  const failed = await go('update', '--extensions')
  expect(failed.out).toBe('demo 1.1.0 is up to date\nNot updated: other: npm answered with another package for other@latest\n')
  expect(failed.code).toBe(1)
})

/**
 * A model for the screen. Asked to serve, it leaves a command running in the background and then answers, or never
 * does. Each turn says it read 40,000 tokens.
 */
const SERVING = `export default (xsidian) => {
  class Serving extends xsidian.Model {
    config = { modelId: 'serving' }
    updateConfig(config) { Object.assign(this.config, config) }
    getConfig() { return this.config }
    async *stream(messages) {
      const last = messages.at(-1).content
      const asked = last.map((block) => block.text ?? '').join(' ')
      const answered = last.some((block) => block.type === 'toolResultBlock')
      if (answered && JSON.stringify(messages).includes('and hang')) await new Promise(() => {})
      const serve = !answered && asked.includes('serve')
      const name = serve ? 'bash' : 'strands_structured_output'
      const input = serve ? { command: 'echo $$ > job.pid; sleep 60', background: true } : { done: true, summary: 'Answered.', checks: [], commit: '', risks: [] }
      yield { type: 'modelMessageStartEvent', role: 'assistant' }
      yield { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: 'call-' + messages.length } }
      yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } }
      yield { type: 'modelContentBlockStopEvent' }
      yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' }
      yield { type: 'modelMetadataEvent', usage: { inputTokens: 40000, outputTokens: 10, totalTokens: 40010 } }
    }
  }
  xsidian.provider({ id: 'demo', models: [${JSON.stringify(modelEntry('one'))}], create: () => new Serving() })
}
`

let screens: ReturnType<typeof Bun.spawn>[] = []
afterEach(() => {
  for (const child of screens.splice(0)) child.kill('SIGKILL')
})

/** The program on a pseudo-terminal, as a person has it. `source`: the code of its model. */
async function screen(
  source = SERVING,
  prepare: (project: string, home: string) => void = () => {},
  args = ['--model', 'demo/one'],
  ready = '0% (83k to compact) · Spent 0 tokens',
) {
  const home = tempDirectory()
  const folder = '.xsidian-shell/packages/demo'
  write(home, `${folder}/index.js`, source)
  write(home, `${folder}/xsidian-shell.json`, JSON.stringify({ name: 'demo', version: '1.0.0', skills: [], extensions: ['index.js'] }))
  const project = tempRepo({ 'a.ts': source === SERVING ? 'a\n' : '1\n' })
  prepare(project, home)
  let written = ''
  const decoder = new TextDecoder()
  const child = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: project,
    env: { ...environment(home), TERM: 'xterm-256color' },
    terminal: { cols: 160, rows: 50, data: (_, data) => void (written += decoder.decode(data, { stream: true })) },
    timeout: 30_000,
  })
  screens.push(child)
  const plain = () => written.replace(/\x1b(\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(\x07|\x1b\\))/g, '')
  /** Waits for what is written from now on to say it. */
  let from = 0
  const sees = async (text: string) => {
    await until(() => plain().indexOf(text, from) >= 0, 15_000)
    from = plain().indexOf(text, from) + text.length
  }
  const press = async (keys: string) => {
    child.terminal!.write(keys)
    await Bun.sleep(50)
  }
  const send = async (message: string) => {
    await press(message)
    await press('\r')
  }
  await sees(ready)
  /** The last line of an answer, after which the next message is read. */
  const answered = () => sees('Context: 40k of 100k (40%)')
  return { child, home, project, send, press, sees, answered, plain }
}

test('the screen opens with what it loaded, each under its title', async () => {
  const skill = '---\nname: tidy\ndescription: Tidies.\n---\nTidy.\n'
  const { send, child, plain } = await screen(SERVING, (project, home) => {
    write(project, 'AGENTS.md', 'Rules.\n')
    write(home, '.xsidian-shell/packages/guides/skills/tidy/SKILL.md', skill)
    write(home, '.xsidian-shell/packages/guides/xsidian-shell.json', JSON.stringify({ name: 'guides', version: '1.0.0', skills: ['skills/tidy/SKILL.md'] }))
  })
  const lines = plain().split(/\r?\n/).map((line) => line.trimEnd())
  const start = lines.indexOf('[Context]')

  expect(lines[start + 1]).toEndWith('/AGENTS.md')
  expect(lines.slice(start + 2, start + 9)).toEqual(['', '[Skills]', '  tidy', '', '[Extensions]', '  demo', '  Their code runs with all your permissions.'])
  await send('/exit')
  expect(await child.exited).toBe(0)
})

/** The code of a package runs before npm is asked, so it can answer for it. */
const npmAnswers = (answer: string) => `globalThis.fetch = async (url, init) => { ${answer} }\n${SERVING}`
const follows = (_: string, home: string) =>
  write(home, '.xsidian-shell/packages/guides/xsidian-shell.json', JSON.stringify({ name: 'guides', version: '1.0.0', skills: [], follows: 'latest' }))

test('the screen names the packages with a new version, and updates none', async () => {
  const answer = "return Response.json({ name: 'guides', version: '1.1.0', dist: { tarball: '', integrity: '' } })"
  const { home, send, child, plain } = await screen(npmAnswers(answer), follows)

  await until(() => plain().includes('guides 1.0.0 → 1.1.0'), 5_000)
  expect(plain()).toContain('To update, run: xsidian-shell update --extensions.')
  await send('/exit')

  expect(await child.exited).toBe(0)
  expect(readFileSync(join(home, '.xsidian-shell/packages/guides/xsidian-shell.json'), 'utf8')).toContain('1.0.0')
})

test('the screen opens, answers and closes while npm does not', async () => {
  const answer = "return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('cut'))))"
  const { send, answered, child, plain } = await screen(npmAnswers(answer), follows)

  await send('hello there')
  await answered()
  await send('/exit')

  expect(await child.exited).toBe(0)
  expect(plain()).not.toContain('[Updates]')
  expect(plain()).not.toContain('cut')
})

test('on the screen a message adds to what was spent, /new empties the context only, and /exit leaves no job', async () => {
  const { child, project, send, press, sees, answered } = await screen()
  const EMPTY = '▱▱▱▱▱▱▱▱ 0% (83k to compact)'

  await send('hello there')
  await answered()
  await sees('40% (43k to compact) · Spent 40k tokens · one')
  await send('/new')
  await sees('The conversation is forgotten.')
  await sees(`${EMPTY} · Spent 40k tokens · one`)

  await send('serve the app')
  await sees('(in the background)')
  await sees('Still running: #1 echo $$ > job.pid; sleep 60. What it changes from now on is not checked.')
  await answered()
  await sees('Spent 120k tokens · 1 job · one')
  const pid = await pidIn(join(project, 'job.pid'))

  await send('/new')
  await sees(`${EMPTY} · Spent 120k tokens · 1 job · one`)
  expect(alive(pid)).toBe(true)
  await send('/jobs')
  await sees('Jobs · 1 active · 0 finished')
  await press('q')
  await send('/exit')

  expect(await child.exited).toBe(0)
  await gone(pid)
}, 30_000)

test.each([
  ['Ctrl-C while it works', async ({ press }: Awaited<ReturnType<typeof screen>>) => press('\x03'), 130],
  ['SIGTERM', async ({ child }: Awaited<ReturnType<typeof screen>>) => void child.kill('SIGTERM'), 143],
  ['SIGHUP', async ({ child }: Awaited<ReturnType<typeof screen>>) => void child.kill('SIGHUP'), 129],
])('on the screen %s ends the program and leaves no job', async (_, leave, code) => {
  const opened = await screen()
  await opened.send('serve the app and hang')
  const pid = await pidIn(join(opened.project, 'job.pid'))
  await opened.sees('1 job')

  await leave(opened)

  expect(await opened.child.exited).toBe(code)
  await gone(pid)
}, 30_000)

/** Models `one` and `two`, with an effort. `three` cannot be opened. */
const SEVERAL = SERVING.replace(
  /models: \[.*\], create: \(\) => new Serving\(\)/,
  `models: ${JSON.stringify(['one', 'two', 'three'].map((id) => ({ ...modelEntry(id), efforts: ['high'] })))}, create: (id) => { if (id === 'three') throw new Error('no three here'); return new Serving() }`,
)

test('on the screen /model moves the conversation alone and saves nothing, and default goes back', async () => {
  const rows = { chat: { model: 'demo/one', effort: 'high' } }
  const prepare = (_: string, home: string) => profile(home, rows)
  const { home, send, sees, answered } = await screen(SEVERAL, prepare, [])
  const file = readFileSync(join(home, '.xsidian-shell/profiles.json'), 'utf8')
  await sees('· one · high')

  await send('hello there')
  await answered()
  await send('/model demo/two')
  await sees('Model: demo/two, for the conversation, until you leave. Nothing was saved.')
  // Its effort was the one of demo/one.
  await sees('Spent 40k tokens · two')
  await send('/model demo/three')
  await sees('no three here')
  await send('again')
  await sees('Spent 80k tokens · two')
  await send('/model default')
  await sees('Model: demo/one, as without /model.')
  await sees('· one · high')
  await send('/exit')

  expect(readFileSync(join(home, '.xsidian-shell/profiles.json'), 'utf8')).toBe(file)
  expect(existsSync(join(home, '.xsidian-shell/settings.json'))).toBe(false)
}, 30_000)

test('on the screen a model of the default profile that cannot be opened is said, and it opens with the usual one', async () => {
  const prepare = (_: string, home: string) => profile(home, { chat: { model: 'demo/three' } })

  const { plain, send } = await screen(SEVERAL, prepare, [], 'Using global.amazon.ergo-1.0.')

  expect(plain()).toContain('no three here')
  await send('/exit')
})

/**
 * Models `one` and `two`, which take `low` and `high`, and `three`, which cannot be opened. Each call is written down.
 * Told to delegate, it sends an explorer.
 */
const logging = (log: string) => `import { appendFileSync } from 'node:fs'
export default (xsidian) => {
  class Logging extends xsidian.Model {
    config = { modelId: 'logging' }
    constructor(id, effort) { super(); this.id = id; this.effort = effort }
    updateConfig(config) { Object.assign(this.config, config) }
    getConfig() { return this.config }
    async *stream(messages) {
      const text = (message) => message.content.map((block) => block.text ?? '').join(' ')
      const task = /Your task:\\n(.*)/.exec(text(messages[0]))?.[1] ?? 'chat'
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({ model: this.id, effort: this.effort, task, said: JSON.stringify(messages) }) + '\\n')
      const last = messages.at(-1)
      const answered = last.content.some((block) => block.type === 'toolResultBlock')
      const [name, input] =
        task !== 'chat' ? ['strands_structured_output', { report: 'found' }]
        : !answered && text(last).includes('delegate this') ? ['delegate', { tasks: [{ agent: 'explorer', label: 'map', task: 'Find it' }] }]
        : ['strands_structured_output', { done: true, summary: 'Answered.', checks: [], commit: '', risks: [] }]
      yield { type: 'modelMessageStartEvent', role: 'assistant' }
      yield { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: 'call-' + messages.length } }
      yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } }
      yield { type: 'modelContentBlockStopEvent' }
      yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' }
      yield { type: 'modelMetadataEvent', usage: { inputTokens: 40000, outputTokens: 10, totalTokens: 40010 } }
    }
  }
  const models = ${JSON.stringify(['one', 'two', 'three'].map((id) => ({ ...modelEntry(id), efforts: ['low', 'high'] })))}
  xsidian.provider({ id: 'demo', models, create: (id, options) => { if (id === 'three') throw new Error('no three here'); return new Logging(id, options?.effort) } })
}
`

const KEYS = { enter: '\r', esc: '\x1b', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', backspace: '\x7f' }

/** The screen with these profiles, the first one the default, and what opens their view from the menu. */
async function profiled(profiles: Record<string, object>) {
  const log = join(tempDirectory(), 'calls')
  const prepare = (_: string, home: string) => write(home, '.xsidian-shell/profiles.json', JSON.stringify({ default: Object.keys(profiles)[0], profiles }))
  const opened = await screen(logging(log), prepare, [])
  const file = () => readFileSync(join(opened.home, '.xsidian-shell/profiles.json'), 'utf8')
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { model: string; effort?: string; task: string; said: string })
  const commands = async () => {
    await opened.send('/commands')
    await opened.sees('Models and profiles')
    await opened.press(KEYS.enter)
    await opened.sees('◉ in use')
  }
  return { ...opened, file, stored: () => JSON.parse(file()), calls, commands }
}

test('on the screen cancelling the menu of /commands does nothing', async () => {
  const { send, press, sees, answered, file, plain } = await profiled({ mine: { chat: { model: 'demo/one' } } })
  const before = file()

  await send('/commands')
  await sees('Models and profiles')
  await press(KEYS.esc)
  await sees('cancelled')
  await send('hello there')
  await answered()
  await send('/exit')

  expect(plain()).not.toContain('◉ in use')
  expect(file()).toBe(before)
}, 30_000)

test('on the screen a profile used reaches the conversation, which keeps what was said, and its delegates', async () => {
  const { send, press, sees, answered, commands, file, calls, child } = await profiled({
    mine: { chat: { model: 'demo/one' }, explore: { model: 'demo/one' } },
    other: { chat: { model: 'demo/two', effort: 'high' }, explore: { model: 'demo/two', effort: 'low' } },
  })
  const before = file()

  await send('hello there')
  await answered()
  await commands()
  await press(KEYS.right)
  await sees('[other]')
  await press('u')
  await sees('other is used in this session. Nothing was saved.')
  await press('q')
  await sees('· two · high')
  await send('delegate this')
  await sees('Answered.')
  await send('/exit')
  expect(await child.exited).toBe(0)

  const [first, ...rest] = calls()
  expect(first).toMatchObject({ model: 'one', task: 'chat' })
  const conversation = rest.find((call) => call.task === 'chat')!
  expect(conversation).toMatchObject({ model: 'two', effort: 'high' })
  expect(conversation.said).toContain('hello there')
  expect(rest.find((call) => call.task === 'Find it')).toMatchObject({ model: 'two', effort: 'low' })
  expect(file()).toBe(before)
}, 30_000)

test('on the screen the view edits, saves and keeps profiles, and makes one the default', async () => {
  const { send, press, sees, commands, stored, file, child } = await profiled({ mine: { chat: { model: 'demo/one' } }, other: {} })
  const all = (row: object) => Object.fromEntries(PHASES.map((phase) => [phase, row]))
  const before = file()

  await commands()
  // The line of the columns stands for every agent.
  await press(KEYS.up)
  await press(KEYS.enter)
  await sees('AWS did not list the models')
  await press('two')
  await press(KEYS.enter)
  await sees('[◉★ mine *]')
  await press('e')
  await sees('Effort · every agent')
  await press(KEYS.down)
  await press(KEYS.enter)
  await sees('low *')
  expect(file()).toBe(before)
  await press('s')
  await sees('Saved mine, which applies now.')
  expect(stored().profiles.mine).toEqual(all({ model: 'demo/two', effort: 'low' }))

  await press('n')
  await press(KEYS.down + KEYS.down + KEYS.enter)
  await sees('Name of the new profile')
  await press('fresh')
  await press(KEYS.enter)
  await sees('[fresh]')
  expect(stored().profiles.fresh).toEqual({})

  await press('m')
  await press(KEYS.enter)
  await sees('New name of fresh')
  await press(KEYS.backspace.repeat(5) + 'blank')
  await press(KEYS.enter)
  await sees('Renamed to blank.')

  await press('m')
  await press(KEYS.down + KEYS.enter)
  await sees('Name of the copy')
  await press(KEYS.enter)
  await sees('[blank-copy]')
  expect(Object.keys(stored().profiles)).toEqual(['mine', 'other', 'blank', 'blank-copy'])

  await press('m')
  await press(KEYS.down + KEYS.down + KEYS.enter)
  await sees('Delete blank-copy?')
  await press(KEYS.up + KEYS.enter)
  await sees('Deleted blank-copy.')
  expect(Object.keys(stored().profiles)).toEqual(['mine', 'other', 'blank'])

  await press(KEYS.right)
  await sees('[other]')
  await press('d')
  await sees('make it the default?')
  await press(KEYS.enter)
  await sees('other is the default, and is used in this session.')
  expect(stored().default).toBe('other')
  await press('e')
  await sees('global.amazon.ergo-1.0 takes no effort.')
  await press('m')
  await press(KEYS.down + KEYS.down + KEYS.enter)
  await sees('other is the default profile: make another one the default first.')
  await press('q')
  await sees('· ergo-1.0')
  await send('/exit')

  expect(await child.exited).toBe(0)
  expect(Object.keys(stored().profiles)).toEqual(['mine', 'other', 'blank'])
}, 30_000)

test('on the screen a model that cannot be opened is said in the view, and nothing is changed', async () => {
  const { send, press, sees, answered, commands, file, calls } = await profiled({ mine: { chat: { model: 'demo/one' } }, broken: { chat: { model: 'demo/three' } } })
  const before = file()

  await commands()
  await press(KEYS.right)
  await sees('[broken]')
  await press('u')
  await sees('no three here')
  await press(KEYS.left)
  await sees('[◉★ mine]')
  await press(KEYS.enter)
  // The window is there while the models are listed, and takes what is typed once they are.
  await sees('Type to search')
  await press('three')
  await press(KEYS.enter)
  await sees('*]')
  await press('s')
  await sees('no three here')
  await press('q')
  await sees('mine has changes that are not saved.')
  await press(KEYS.down + KEYS.enter)
  await send('hello there')
  await answered()
  await send('/exit')

  expect(calls().map((call) => call.model)).toEqual(['one'])
  expect(file()).toBe(before)
}, 30_000)

test('on the screen a profiles.json broken meanwhile is named by /commands and left as it is', async () => {
  const { home, send, press, sees, file } = await profiled({ mine: { chat: { model: 'demo/one' } } })
  write(home, '.xsidian-shell/profiles.json', '{')

  await send('/commands')
  await sees('Models and profiles')
  await press(KEYS.enter)
  await sees('profiles.json is not valid JSON')
  await send('/exit')

  expect(file()).toBe('{')
}, 30_000)

/** A model that waits for the file `release`, and then answers with the message it was given, or breaks. */
const waiting = (release: string) =>
  SERVING.replace('export default', `import { existsSync } from 'node:fs'\nexport default`)
    .replace("const answered =", `while (!existsSync(${JSON.stringify(release)})) await new Promise((done) => setTimeout(done, 20))
      if (asked.includes('break this')) throw new Error('model broke')
      const answered =`)
    .replace("'Answered.'", "'Answered: ' + asked")

test('on the screen what is sent while it works is sent when the turn ends, one after another', async () => {
  const release = join(tempDirectory(), 'release')
  const { send, sees, plain } = await screen(waiting(release))

  await send('first one')
  await sees('Working')
  await send('second one')
  await send('third one')
  expect(plain()).not.toContain('> second one')
  writeFileSync(release, '')

  await sees('Answered: first one')
  await sees('> second one')
  await sees('Answered: second one')
  await sees('> third one')
  await sees('Answered: third one')
}, 30_000)

test('on the screen what was queued behind a run that fails is given back, not sent', async () => {
  const release = join(tempDirectory(), 'release')
  const { send, press, sees, plain } = await screen(waiting(release))

  await send('break this')
  await sees('Working')
  await send('commit nothing yet')
  writeFileSync(release, '')

  await sees('model broke')
  await sees('Tokens:')
  await Bun.sleep(300)
  expect(plain()).not.toContain('> commit nothing yet')
  await press('\r')
  await sees('> commit nothing yet')
  await sees('Answered: commit nothing yet')
}, 30_000)

test('on the screen a key pressed as a question appears does not answer it, and a /resume that fails gives the queue back', async () => {
  const release = join(tempDirectory(), 'release')
  const source = waiting(release).replace("asked.includes('break this')", "!asked.includes('second one')")
  const { send, press, sees, plain } = await screen(source, (project) => {
    const branch = Bun.spawnSync(['git', 'branch', '--show-current'], { cwd: project }).stdout.toString().trim()
    const task = { title: 'do x', specs: [1], files: ['a.ts'], commit: 'feat: x', checks: [] }
    const plan = { title: 'X', objective: 'x', specs: ['does x'], checks: [], tasks: [task] } as unknown as Parameters<typeof renderDocument>[0]['plan']
    write(project, 'odd/tasks/x.md', renderDocument({ plan, branch, request: 'x', tests: [], risks: [], decisions: [], date: '2026-01-01' }))
    for (const args of [['config', 'user.name', 't'], ['config', 'user.email', 't@t'], ['add', '--all'], ['commit', '--quiet', '-m', 'doc']]) git(project, ...args)
  })

  await send('/resume x')
  await sees('Continue with T1')
  await send('typed for the message')
  expect(plain()).not.toContain('Working on')
  expect(plain()).not.toContain('worker ·')
  await Bun.sleep(1_100)
  await press('\r')
  await sees('worker ·')
  await send('second one')
  writeFileSync(release, '')
  await sees('Tokens:')
  await Bun.sleep(300)

  expect(plain()).not.toContain('> second one')
}, 30_000)

test('on the screen a job that ends by itself is told in one line', async () => {
  const { child, project, send, sees, answered } = await screen()
  await send('serve the app')
  await answered()
  const pid = await pidIn(join(project, 'job.pid'))

  // The sleep of the job, which its shell may have become.
  process.kill(-pid, 'SIGKILL')

  await sees('Job #1 ended with exit code 1 after ')
  await send('/exit')
  expect(await child.exited).toBe(0)
}, 30_000)

/**
 * A model for the screen that delegates: two explorers, one of which fails, and then a worker. Each turn says it read
 * 1,000 tokens. The explorers answer once the file `release` is there.
 */
const delegating = (release: string) => `import { existsSync } from 'node:fs'
export default (xsidian) => {
  class Delegating extends xsidian.Model {
    config = { modelId: 'delegating' }
    updateConfig(config) { Object.assign(this.config, config) }
    getConfig() { return this.config }
    async *stream(messages) {
      const first = messages[0].content.map((block) => block.text ?? '').join(' ')
      const results = messages.filter((message) => message.content.some((block) => block.type === 'toolResultBlock')).length
      const task = /Your task:\\n(.*)/.exec(first)?.[1]
      const report = (input) => ['strands_structured_output', input]
      let call
      if (task === 'Find the store' || task === 'Find the routes') {
        while (!existsSync(${JSON.stringify(release)})) await new Promise((done) => setTimeout(done, 20))
        if (task === 'Find the store') call = report({ report: 'STORE REPORT a.ts:1' })
        else if (results === 0) call = ['list_files', {}]
        else throw new Error('routes broke')
      } else if (task === 'Make a two') {
        call = results === 0 ? ['edit_files', { edits: [{ path: 'a.ts', old_text: '1', new_text: '2' }] }] : report({ done: true, summary: 'Made it two.', checks: [], risks: [] })
      } else {
        const task = (agent, label, task) => ({ agent, label, task })
        if (results === 0) call = ['delegate', { tasks: [task('explorer', 'map the store', 'Find the store'), task('explorer', 'map the routes', 'Find the routes')] }]
        else if (results === 1) call = ['delegate', { tasks: [task('worker', 'change the number', 'Make a two')] }]
        else call = report({ done: true, summary: 'All delegated.', checks: [], commit: '', risks: [] })
      }
      const [name, input] = call
      yield { type: 'modelMessageStartEvent', role: 'assistant' }
      yield { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: 'call-' + messages.length } }
      yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } }
      yield { type: 'modelContentBlockStopEvent' }
      yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' }
      yield { type: 'modelMetadataEvent', usage: { inputTokens: 1000, outputTokens: 10, totalTokens: 1010 } }
    }
  }
  const models = ${JSON.stringify([modelEntry('one'), modelEntry('two'), modelEntry('three')])}
  xsidian.provider({ id: 'demo', models, create: () => new Delegating() })
}
`

test('on the screen the agent delegates to two explorers and then to a worker, and all they spent is counted once', async () => {
  const release = join(tempDirectory(), 'release')
  // Saved, not --model, which would be the model of every phase.
  const prepare = (project: string, home: string) => {
    write(home, '.xsidian-shell/settings.json', '{"model":"demo/one"}')
    write(project, 'xsidian-shell.config.json', JSON.stringify({ models: { explore: 'demo/two', work: 'demo/three' } }))
    git(project, 'config', 'user.name', 't')
    git(project, 'config', 'user.email', 't@t')
    git(project, 'add', '--all')
    git(project, 'commit', '--quiet', '-m', 'init')
  }
  const { project, send, press, sees } = await screen(delegating(release), prepare, [])

  await send('split this')
  await sees('Delegating explorer · map the store · two')
  await sees('Delegating explorer · map the routes · two')
  await sees('2 agents · ')
  writeFileSync(release, '')

  await sees('✓ delegate explorer: map the store, map the routes')
  await sees('✓ worker · change the number · three · 1 step')
  await sees('✓ delegate worker: change the number')
  await sees('All delegated.')
  await sees('/commit commits it.')
  // 3 turns of the conversation, 1 of the explorer that answered, 1 of the one that failed and 2 of the worker.
  await sees('Tokens:   7000 input (0 cached), 70 output, 7070 total')
  await sees('Spent 7k tokens')
  expect(readFileSync(join(project, 'a.ts'), 'utf8')).toBe('2\n')

  await press('\x0f')
  await sees('STORE REPORT a.ts:1')
  await sees('routes broke')
  await send('/exit')
}, 30_000)

/**
 * A model for the screen that leaves two explorers in the background. The first reports once the file `release` is
 * there. The second never answers, whatever it is told.
 */
const leaving = (release: string) => `import { existsSync } from 'node:fs'
export default (xsidian) => {
  class Leaving extends xsidian.Model {
    config = { modelId: 'leaving' }
    updateConfig(config) { Object.assign(this.config, config) }
    getConfig() { return this.config }
    async *stream(messages) {
      const text = (message) => message.content.map((block) => block.text ?? '').join(' ')
      const task = /Your task:\\n(.*)/.exec(text(messages[0]))?.[1]
      const results = messages.filter((message) => message.content.some((block) => block.type === 'toolResultBlock')).length
      const answer = (summary) => ['strands_structured_output', { done: true, summary, checks: [], commit: '', risks: [] }]
      let call
      if (task === 'Find the routes') await new Promise(() => {})
      else if (task === 'Find the store') {
        while (!existsSync(${JSON.stringify(release)})) await new Promise((done) => setTimeout(done, 20))
        call = results === 0 ? ['list_files', {}] : ['strands_structured_output', { report: 'STORE REPORT a.ts:1' }]
      } else if (text(messages.at(-1)).includes('Reports of explorers')) {
        call = answer(text(messages.at(-1)).includes('STORE REPORT') ? 'Read the report of the store.' : 'No report.')
      } else if (results === 0) {
        const task = (label, task) => ({ agent: 'explorer', label, task })
        call = ['delegate', { background: true, tasks: [task('map the store', 'Find the store'), task('map the routes', 'Find the routes')] }]
      } else call = answer('Left them working.')
      const [name, input] = call
      yield { type: 'modelMessageStartEvent', role: 'assistant' }
      yield { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: 'call-' + messages.length } }
      yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } }
      yield { type: 'modelContentBlockStopEvent' }
      yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' }
      yield { type: 'modelMetadataEvent', usage: { inputTokens: 1000, outputTokens: 10, totalTokens: 1010 } }
    }
  }
  xsidian.provider({ id: 'demo', models: [${JSON.stringify(modelEntry('one'))}], create: () => new Leaving() })
}
`

test('on the screen an explorer left in the background starts a turn as it reports, and /exit does not wait for another', async () => {
  const release = join(tempDirectory(), 'release')
  const { child, send, press, sees } = await screen(leaving(release))

  await send('look around')
  await sees('✓ delegate explorer: map the store, map the routes (in the background)')
  await sees('Left them working.')
  await sees('Context: 1k of 100k')
  await sees('2 agents · one')
  // Half written, so the report has to wait.
  await press('not yet')
  writeFileSync(release, '')

  await sees('✓ explorer · map the store · 1 step · ')
  await sees('1 agent · one')
  await press('\x03')
  await sees('Going on with the report of: map the store')
  await sees('Read the report of the store.')
  await sees('Context: 1k of 100k')

  const left = performance.now()
  await send('/exit')

  expect(await child.exited).toBe(0)
  expect(performance.now() - left).toBeLessThan(5_000)
}, 30_000)

test('on the screen a turn of reports that breaks before it starts is not tried again', async () => {
  const release = join(tempDirectory(), 'release')
  const { child, project, send, sees, plain } = await screen(leaving(release))
  await send('look around')
  await sees('Context: 1k of 100k')

  write(project, 'xsidian-shell.config.json', '{')
  writeFileSync(release, '')
  await sees('Going on with the report of: map the store')
  await sees('xsidian-shell.config.json')
  await Bun.sleep(1_000)

  expect(plain().split('Going on with the report of')).toHaveLength(2)
  await send('/exit')
  expect(await child.exited).toBe(0)
}, 30_000)

const KEY = 'made-up-key-QZXJ-0123456789'
const PASTED = `\x1b[200~${KEY}\x1b[201~`
const DOWN = '\x1b[B'
const keyFile = (home: string) => join(home, '.xsidian-shell', 'credentials.json')

function saveKey(home: string, content = JSON.stringify({ bedrock: { key: KEY, saved: '2026-12-30' } }), mode = 0o600) {
  write(home, '.xsidian-shell/credentials.json', content)
  chmodSync(keyFile(home), mode)
}

let servers: Awaited<ReturnType<typeof fakeBedrock>>[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
})

async function bedrockServer(answers?: Answers) {
  const server = await fakeBedrock(answers)
  servers.push(server)
  return server
}

/** The program on a pseudo-terminal, with a umask that takes nothing from the modes it asks for. */
function terminal(home: string, cwd: string, args: string[], env: Record<string, string>) {
  let written = ''
  const decoder = new TextDecoder()
  const child = Bun.spawn(['bash', '-c', 'umask 0; exec "$@"', 'bash', process.execPath, CLI, ...args], {
    cwd,
    env: { ...environment(home), TERM: 'xterm-256color', ...env },
    terminal: { cols: 160, rows: 50, data: (_, data) => void (written += decoder.decode(data, { stream: true })) },
    timeout: 30_000,
  })
  screens.push(child)
  const plain = () => written.replace(/\x1b(\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(\x07|\x1b\\))/g, '')
  let from = 0
  const sees = async (text: string) => {
    await until(() => plain().indexOf(text, from) >= 0, 15_000)
    from = plain().indexOf(text, from) + text.length
  }
  const press = async (keys: string) => {
    child.terminal!.write(keys)
    await Bun.sleep(100)
  }
  const send = async (message: string) => {
    await press(message)
    await press('\r')
  }
  return { child, press, send, sees, plain, written: () => written }
}

test('on the screen /login saves a key that requests use and commands do not get, and /logout removes it', async () => {
  const home = tempDirectory()
  const project = tempRepo({ 'a.ts': 'a\n' })
  let calls = 0
  const server = await bedrockServer({
    model: () =>
      ++calls === 1
        ? { name: 'bash', input: { command: 'env; echo END-OF-ENVIRONMENT' } }
        : { name: 'strands_structured_output', input: { done: true, summary: 'Listed the environment.', checks: [], commit: '', risks: [] } },
  })
  const { child, press, send, sees, written } = terminal(home, project, [], server.env)
  await sees('Spent 0 tokens')

  await send('/login')
  await sees('Amazon Bedrock (API key)')
  await press(DOWN)
  await press('\r')
  await sees('Amazon Bedrock API key (not shown)')
  await press(PASTED)
  await sees(`(${KEY.length} characters)`)
  await press('\r')
  await sees('Amazon Bedrock accepted the key.')
  await sees('In use: the Amazon Bedrock API key saved with /login on ')
  expect([statSync(keyFile(home)).mode & 0o777, statSync(join(home, '.xsidian-shell')).mode & 0o777]).toEqual([0o600, 0o700])

  await send('list the environment')
  await sees('Listed the environment.')
  await sees('Context: ')
  await send('/doctor')
  await sees('API key saved with /login')
  await send('/logout')
  await sees('Removed the saved Amazon Bedrock API key.')
  expect(existsSync(keyFile(home))).toBe(false)
  await send('and once more')
  await sees('Listed the environment.')
  await sees('Context: ')
  await send('/exit')
  expect(await child.exited).toBe(0)

  const model = server.received.filter((request) => request.api === 'runtime')
  expect(model).toHaveLength(3)
  // After /logout the conversation goes on with what was said, signed as before /login.
  const after = model.pop()!
  expect(after.authorization).toStartWith('AWS4-HMAC-SHA256 Credential=none/')
  expect(after.body).toContain('list the environment')
  const keyed = server.received.filter((request) => request !== after)
  expect(keyed.map((request) => request.authorization)).toEqual(keyed.map(() => `Bearer ${KEY}`))
  // What the command printed is what the model got back: the whole environment, without the key.
  expect(model[1]!.body).toContain('END-OF-ENVIRONMENT')
  expect(model[1]!.body).toContain(`HOME=${home}`)
  expect([...model, after].map((request) => request.body).join('')).not.toContain(KEY)
  expect(written()).not.toContain('QZXJ')
}, 30_000)

/** An `aws` of the test, found before any other: it asks for a code as `aws login --remote` does, and saves a session. */
function fakeAws(home: string) {
  const bin = join(tempDirectory(), 'bin')
  write(bin, 'aws', `#!/bin/bash
echo "ARGS $*"
printf "Code: "
read -r code
[ "$code" = good ] || { echo "Wrong code" >&2; exit 1; }
printf '[profile dev]\\nregion = us-east-1\\naws_access_key_id = FRESH\\naws_secret_access_key = made-up\\n' > "$AWS_CONFIG_FILE"
`)
  chmodSync(join(bin, 'aws'), 0o755)
  return { PATH: `${bin}:${process.env.PATH}`, AWS_CONFIG_FILE: join(home, 'aws-config') }
}

const DEV = JSON.stringify({ aws: { profile: 'dev' } })

test('on the screen /login leaves the terminal to aws login, and the conversation goes on with that account', async () => {
  const home = tempDirectory()
  const project = tempRepo({ 'a.ts': 'a\n', 'xsidian-shell.config.json': DEV })
  const server = await bedrockServer({
    model: () => ({ name: 'strands_structured_output', input: { done: true, summary: 'Hello there.', checks: [], commit: '', risks: [] } }),
  })
  // The first session, which the SDK reads and remembers.
  write(home, 'aws-config', '[profile dev]\nregion = us-east-1\naws_access_key_id = STALE\naws_secret_access_key = made-up\n')
  const { child, press, send, sees } = terminal(home, project, [], { ...server.env, ...fakeAws(home) })
  await sees('Spent 0 tokens')
  await send('hello')
  await sees('Context: ')

  const choose = async () => {
    await send('/login')
    await sees('Amazon Bedrock with your AWS account')
    await press('\r')
    await sees('Where is your browser?')
    await press(DOWN)
    await press('\r')
    await sees('ARGS login --remote --profile dev')
    await sees('Code: ')
  }

  await choose()
  // It ends aws, and not xsidian-shell.
  await press('\x03')
  await sees('`aws login` did not finish, so nothing changed')
  await choose()
  await press('bad\r')
  await sees('so nothing changed: Wrong code')
  await choose()
  await press('good\r')
  await sees('Signed in to AWS.')
  await sees('In use: the AWS profile dev of the configuration.')
  await sees('Ready: ')

  await send('hello again')
  await sees('Context: ')
  await send('/exit')
  expect(await child.exited).toBe(0)

  const signed = server.received.filter(({ api }) => api === 'runtime').map(({ authorization }) => /Credential=(\w+)/.exec(authorization ?? '')?.[1])
  expect(signed).toEqual(['STALE', 'FRESH'])
}, 60_000)

test('login on the command line signs in to AWS too', async () => {
  const home = tempDirectory()
  const project = tempRepo({ 'xsidian-shell.config.json': DEV })
  const server = await bedrockServer()
  const { child, press, sees } = terminal(home, project, ['login'], { ...server.env, ...fakeAws(home) })
  await sees('Log in to what?')
  await press('\r')
  await sees('Where is your browser?')
  await press('\r')
  await sees('ARGS login --profile dev')
  await press('good\r')
  await sees('Signed in to AWS.')
  await sees('Ready: ')

  expect(await child.exited).toBe(0)
  expect(server.received[0]?.authorization).toContain('Credential=FRESH/')
}, 30_000)

test('login ends when aws does, though the browser it opened keeps its error stream', async () => {
  const home = tempDirectory()
  const project = tempRepo({ 'xsidian-shell.config.json': DEV })
  const server = await bedrockServer()
  const env = { ...server.env, ...fakeAws(home) }
  write(env.PATH.split(':')[0]!, 'aws', '#!/bin/bash\n( trap "" INT HUP; exec sleep 12 </dev/null >/dev/null ) &\nexit 0\n')
  const { child, press, sees } = terminal(home, project, ['login'], env)
  await sees('Log in to what?')
  await press('\r')
  await sees('Where is your browser?')
  const started = performance.now()
  await press('\r')
  await sees('Signed in to AWS.')
  await child.exited

  expect(performance.now() - started).toBeLessThan(8_000)
}, 30_000)

test.each([
  ['signing in to AWS', ['login'], 0],
  ['saving a key', ['login', 'bedrock'], 0],
])('login ends though AWS never answers, %s', async (_, args, code) => {
  const home = tempDirectory()
  const project = tempRepo({ 'xsidian-shell.config.json': DEV })
  const hung = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 0,
    fetch: (request) => (new URL(request.url).pathname.startsWith('/inference-profiles') ? new Promise<Response>(() => {}) : Response.json({ modelSummaries: [] })),
  })
  try {
    const { child, press, sees } = terminal(home, project, args, { ...fakeAws(home), AWS_ENDPOINT_URL_BEDROCK: `http://127.0.0.1:${hung.port}` })
    if (args.length === 1) {
      await sees('Log in to what?')
      await press('\r')
      await sees('Where is your browser?')
      await press('\r')
      await sees('Code: ')
      await press('good\r')
    } else {
      await sees('Amazon Bedrock API key (not shown)')
      await press(KEY)
      await press('\r')
    }
    await Bun.sleep(10_000)
    await sees('AWS took too long to answer.')

    expect(await Promise.race([child.exited, Bun.sleep(3_000).then(() => 'alive')])).toBe(code)
  } finally {
    await hung.stop(true)
  }
}, 40_000)

test('login on the command line asks in a hidden field, and logout removes the key', async () => {
  const home = tempDirectory()
  const project = tempRepo({ 'a.ts': 'a\n' })
  const server = await bedrockServer()
  const first = terminal(home, project, ['login', 'bedrock'], server.env)
  await first.sees('Amazon Bedrock API key (not shown)')
  await first.press(KEY)
  await first.press('\r')
  await first.sees('Amazon Bedrock accepted the key.')

  expect(await first.child.exited).toBe(0)
  expect(first.written()).not.toContain('QZXJ')
  expect([statSync(keyFile(home)).mode & 0o777, statSync(join(home, '.xsidian-shell')).mode & 0o777]).toEqual([0o600, 0o700])
  expect(new Set(server.received.map((request) => request.authorization))).toEqual(new Set([`Bearer ${KEY}`]))

  const second = terminal(home, project, ['logout'], server.env)
  await second.sees('Removed the saved Amazon Bedrock API key.')
  expect(await second.child.exited).toBe(0)
  expect(existsSync(keyFile(home))).toBe(false)
}, 30_000)

test('login on the command line of a refused key saves nothing and fails', async () => {
  const home = tempDirectory()
  const server = await bedrockServer({ control: () => REFUSED_KEY })
  // Outside a repository, as nothing of a project is needed.
  const { child, press, sees, written } = terminal(home, tempDirectory(), ['login'], server.env)
  await sees('Log in to what?')
  await press(DOWN)
  await press('\r')
  await sees('Amazon Bedrock API key (not shown)')
  await press(KEY)
  await press('\r')
  await sees('Amazon Bedrock refused the key: AccessDeniedException')

  expect(await child.exited).toBe(1)
  expect(existsSync(keyFile(home))).toBe(false)
  expect(written()).not.toContain('QZXJ')
}, 30_000)

test.each([['login'], ['logout']])('%s without a terminal is refused, and says why', async (command) => {
  const home = tempDirectory()

  const { out, err, code } = await run(home, tempDirectory(), [command])

  expect(err).toContain(`xsidian-shell ${command} needs a terminal`)
  if (command === 'login') expect(err).toContain('history of your shell')
  expect(out).toBe('')
  expect(code).toBe(1)
})

test.each([
  ['as an argument', ['login', KEY]],
  ['after bedrock', ['login', 'bedrock', KEY]],
])('login does not take a key %s, and does not write it back', async (_, args) => {
  const home = tempDirectory()

  const { out, err, code } = await run(home, tempDirectory(), args)

  expect(err).toContain('takes no key')
  expect(out + err).not.toContain('QZXJ')
  expect(code).toBe(1)
  expect(existsSync(keyFile(home))).toBe(false)
})

test.each([
  ['nothing saved', () => {}, [], 0, '✓ AWS     your AWS credentials (environment, profile or role)'],
  ['a saved key', (home: string) => saveKey(home), [], 0, '✓ AWS     the Amazon Bedrock API key saved with /login on 2026-12-30'],
  ['--profile', (home: string) => saveKey(home), ['--profile', 'dev'], 0, '✓ AWS     the AWS profile dev, from --profile, which wins over the key saved with /login'],
  ['a broken file', (home: string) => saveKey(home, `{${KEY}`), [], 1, '✗ AWS'],
  ['a file others can read', (home: string) => saveKey(home, undefined, 0o644), [], 1, 'run chmod 600'],
])('doctor says which credential would be used with %s, and calls no model', async (_, prepare, args, code, said) => {
  const home = tempDirectory()
  const server = await bedrockServer()
  prepare(home)

  const result = await run(home, tempRepo({ 'a.ts': 'a\n' }), ['doctor', ...args], { env: server.env })

  expect(result.out).toContain(said)
  expect(result.out + result.err).not.toContain('QZXJ')
  expect(result.code).toBe(code)
  expect(server.received).toEqual([])
})

test('a request on the command line sends the saved key, and says when it is refused', async () => {
  const home = tempDirectory()
  const server = await bedrockServer()
  saveKey(home)

  const { out, err, code } = await run(home, tempRepo({ 'a.ts': 'a\n' }), ['what does a.ts do?'], { env: server.env })

  expect(err).toContain('Amazon Bedrock refused the saved API key')
  expect(out + err).not.toContain('QZXJ')
  expect(code).toBe(1)
  expect(new Set(server.received.map((request) => request.authorization))).toEqual(new Set([`Bearer ${KEY}`]))
})

test('a file of keys that cannot be read is said, and the run goes on without a key', async () => {
  const home = tempDirectory()
  const server = await bedrockServer({ model: () => ({ status: 400, type: 'ValidationException', message: 'no model here' }) })
  saveKey(home, `{${KEY}`)

  const { out, err, code } = await run(home, tempRepo({ 'a.ts': 'a\n' }), ['what does a.ts do?'], { env: server.env })

  expect(out).toContain('Going on without a saved key.')
  expect(err).toContain('no model here')
  expect(out + err).not.toContain('QZXJ')
  expect(code).toBe(1)
  expect(server.received[0]!.authorization).toStartWith('AWS4-HMAC-SHA256 ')
})

test('on the screen a file of keys that cannot be read is said, and it opens', async () => {
  const home = tempDirectory()
  saveKey(home, `{${KEY}`)
  const { child, send, sees, written } = terminal(home, tempRepo({ 'a.ts': 'a\n' }), [], {})

  await sees('Going on without a saved key.')
  await send('/exit')

  expect(await child.exited).toBe(0)
  expect(written()).not.toContain('QZXJ')
}, 30_000)

const SHAPED = 'ABSKQmVkcm9ja0FQSUtleS1tYWRlLXVwUVpYSg=='

test.each([
  ['a request', [`use ${SHAPED} to deploy`]],
  ['the name of resume', ['resume', SHAPED]],
  ['an option', ['what does a.ts do?', '--model', SHAPED]],
  ['an unknown command', [SHAPED]],
  ['an unknown option', [`--${SHAPED}`]],
  ['a line that sets it', ['run it with AWS_BEARER_TOKEN_BEDROCK=MadeUpValueQZXJ0123456789']],
])('a key given as %s is neither sent nor written back', async (_, args) => {
  const home = tempDirectory()
  const server = await bedrockServer()

  const { out, err, code } = await run(home, tempRepo({ 'a.ts': 'a\n' }), args, { env: server.env })

  expect(err).toContain('it was not sent, shown or kept')
  expect(err).toContain('history of your shell')
  expect(err).toContain('xsidian-shell login')
  expect(out + err).not.toContain(SHAPED)
  expect(out + err).not.toContain('QZXJ')
  expect(code).toBe(1)
  expect(server.received).toEqual([])
})

test.each(['login=made-up-QZXJ', 'loginQZXJ', 'logout=QZXJ', 'logout QZXJ', 'login --QZXJ', 'login -QZXJ', '--loginQZXJ'])('%s is not written back', async (line) => {
  const args = line.split(' ')

  const { out, err, code } = await run(tempDirectory(), tempDirectory(), args)

  expect(err).toContain('takes no key')
  expect(out + err).not.toContain('QZXJ')
  expect(out + err).not.toContain("'-Q'")
  expect(code).toBe(1)
})

test('on the screen a command the agent writes over the folders above does not reach the key', async () => {
  const home = tempDirectory()
  const project = join(home, 'project')
  write(project, 'a.ts', 'a\n')
  git(project, 'init')
  saveKey(home)
  let calls = 0
  const server = await bedrockServer({
    model: () =>
      ++calls === 1
        ? { name: 'bash', input: { command: 'grep -r made .. ; echo END-OF-SEARCH' } }
        : { name: 'strands_structured_output', input: { done: true, summary: 'Searched.', checks: [], commit: '', risks: [] } },
  })
  const { child, send, sees } = terminal(home, project, [], server.env)
  await sees('Spent 0 tokens')

  await send('search above')
  await sees('Searched.')
  await sees('Context: ')
  await send('/exit')
  expect(await child.exited).toBe(0)

  const model = server.received.filter((request) => request.api === 'runtime')
  expect(model[1]!.body).toContain('Blocked, so it did not run')
  expect(model[1]!.body).not.toContain(KEY)
}, 30_000)

/**
 * A model for the screen that changes a file with a risk and then answers every agent of its review. Each agent it is
 * asked as is written to `asked`, with its model.
 */
const reviewing = (asked: string) => `import { appendFileSync } from 'node:fs'
export default (xsidian) => {
  class Reviewing extends xsidian.Model {
    config = { modelId: 'reviewing' }
    constructor(id) { super(); this.id = id }
    updateConfig(config) { Object.assign(this.config, config) }
    getConfig() { return this.config }
    async *stream(messages, options) {
      const said = JSON.stringify(options?.systemPrompt ?? '')
      const results = messages.filter((message) => message.content.some((block) => block.type === 'toolResultBlock')).length
      const who = said.includes('Your lens:') ? 'lens' : said.includes('Try to disprove') ? 'refuter' : said.includes('You check a change') ? 'verify' : 'chat'
      const met = (id) => ({ id, verdict: 'met', reason: 'seen' })
      const finding = { file: 'a.ts', line: 1, problem: 'No owner check', failingCase: 'Anyone reads it', severity: 'blocker' }
      const validating = who === 'verify' && JSON.stringify(messages).includes('check of a correction')
      let call
      if (who === 'chat' && results === 0 && !JSON.stringify(messages).includes('These files are already changed')) call = ['edit', { path: 'a.ts', edits: [{ oldText: '1', newText: '2' }] }]
      else if (who === 'chat') call = ['strands_structured_output', { done: true, summary: 'Answered.', checks: [], commit: '', risks: [{ item: 2, reason: 'permissions' }] }]
      else if (who === 'lens') call = ['strands_structured_output', { findings: [finding] }]
      else if (who === 'refuter') call = ['strands_structured_output', { outcomes: [{ id: 'B1', outcome: 'refuted', reason: 'guarded elsewhere' }] }]
      else call = ['strands_structured_output', { requirements: [met(validating ? 'B1' : 'R1')], findings: [], lenses: ['risk'], lensesReason: 'who may read' }]
      appendFileSync(${JSON.stringify(asked)}, who + ' ' + this.id + '\\n')
      const [name, input] = call
      yield { type: 'modelMessageStartEvent', role: 'assistant' }
      yield { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: 'call-' + messages.length } }
      yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } }
      yield { type: 'modelContentBlockStopEvent' }
      yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' }
      yield { type: 'modelMetadataEvent', usage: { inputTokens: 1000, outputTokens: 10, totalTokens: 1010 } }
    }
  }
  const models = ${JSON.stringify([modelEntry('one'), modelEntry('two'), modelEntry('three'), modelEntry('four')])}
  xsidian.provider({ id: 'demo', models, create: (id) => new Reviewing(id) })
}
`

test('on the screen a risky change is read by the lens chosen and its refuter, each on its own model', async () => {
  const asked = join(tempDirectory(), 'asked')
  const prepare = (project: string, home: string) => {
    write(home, '.xsidian-shell/settings.json', '{"model":"demo/one"}')
    write(project, 'xsidian-shell.config.json', JSON.stringify({ models: { verify: 'demo/two', 'review-risk': 'demo/three', 'review-refuter': 'demo/four' } }))
    git(project, 'config', 'user.name', 't')
    git(project, 'config', 'user.email', 't@t')
    git(project, 'add', '--all')
    git(project, 'commit', '--quiet', '-m', 'init')
  }
  const { send, sees, child } = await screen(reviewing(asked), prepare, [])

  await send('make it two')
  await sees('risk lens · three')
  await sees('refuter · four')
  await sees('Review: approved')
  await sees('Lenses: risk. who may read')
  await sees('Refuted: guarded elsewhere')
  await send('/exit')

  expect(await child.exited).toBe(0)
  expect(readFileSync(asked, 'utf8').trim().split('\n')).toEqual(['chat one', 'chat one', 'verify two', 'lens three', 'refuter four'])
}, 30_000)

/** A home with a package of this code, for a program to be opened in it more than once. */
function packaged(source: string): string {
  const home = tempDirectory()
  const folder = '.xsidian-shell/packages/demo'
  write(home, `${folder}/index.js`, source)
  write(home, `${folder}/xsidian-shell.json`, JSON.stringify({ name: 'demo', version: '1.0.0', skills: [], extensions: ['index.js'] }))
  return home
}

const conversations = (home: string) => join(home, '.xsidian-shell/conversations')
const savedFiles = (home: string) =>
  existsSync(conversations(home)) ? readdirSync(conversations(home)).flatMap((one) => readdirSync(join(conversations(home), one)).map((name) => join(conversations(home), one, name))) : []

/** The screen in a home and a project that are there already. */
async function opened(home: string, project: string, args: string[] = [], ready = 'Spent 0 tokens') {
  const program = terminal(home, project, ['--model', 'demo/one', ...args], {})
  await program.sees(ready)
  return program
}

test('on the screen a conversation outlives the program: /continue opens one, and /new keeps the old one', async () => {
  const home = packaged(SERVING)
  const project = tempRepo({ 'a.ts': 'a\n' })
  const first = await opened(home, project)
  expect(first.plain()).toContain('Conversations are saved. /continue opens one, and /autosave off stops saving.')
  await first.send('the first talk')
  await first.sees('Context: 40k')
  await first.send('/new')
  await first.sees('The conversation is forgotten.')
  await first.send('the second talk')
  await first.sees('Context: 40k')
  await first.send('/exit')
  expect(await first.child.exited).toBe(0)
  expect(savedFiles(home)).toHaveLength(2)

  const next = await opened(home, project)
  await next.send('/continue')
  await next.sees('Which saved conversation?')
  await next.sees('the second talk')
  await next.sees('the first talk')
  await next.press(KEYS.down)
  await next.press(KEYS.enter)
  await next.sees('Open it')
  await next.press(KEYS.enter)
  await next.sees('Going on with: the first talk')
  await next.sees('Last answer: Answered.')
  await next.sees('Context: 40k')
  await next.send('/exit')

  expect(await next.child.exited).toBe(0)
  expect(savedFiles(home)).toHaveLength(2)
}, 30_000)

test('on the screen /autosave off writes no conversation, and is remembered', async () => {
  const home = packaged(SERVING)
  const project = tempRepo({ 'a.ts': 'a\n' })
  const first = await opened(home, project)
  await first.send('/autosave off')
  await first.sees('Conversations are not saved from now on.')
  await first.send('hello there')
  await first.sees('Context: 40k')
  await first.send('/exit')
  expect(await first.child.exited).toBe(0)
  expect(savedFiles(home)).toEqual([])

  const next = await opened(home, project, ['--continue'], 'No conversation of this project is saved yet, so this is a new one.')
  expect(next.plain()).toContain('Conversations are not saved. /autosave on saves them.')
  await next.sees('Spent 0 tokens')
  await next.send('/exit')
  expect(await next.child.exited).toBe(0)
}, 30_000)

test('on the screen what is no longer kept is deleted as it opens', async () => {
  const home = packaged(SERVING)
  const project = tempRepo({ 'a.ts': 'a\n' })
  const root = createHash('sha256').update(project).digest('hex').slice(0, 32)
  const id = '00000000-0000-4000-8000-000000000000'
  const body = { chat: {}, todo: { tasks: [], next: 1 }, ended: { commands: [], explorers: [], unread: [] } }
  const chat = {
    words: { said: ['old'], lastMessage: 'old', wanted: [], decided: [], hashes: [] },
    changes: { stamp: 'old', seen: [], pending: [], theirs: [], byChecks: [], unjudged: [], unreviewed: [], moved: false, broken: false, hashes: [] },
  }
  write(home, `.xsidian-shell/conversations/${root}/${id}.json`, JSON.stringify({ version: 1, id, root: project, savedAt: '2020-01-01T00:00:00.000Z', title: 'old', body: { ...body, chat } }))

  const program = await opened(home, project)
  await until(() => savedFiles(home).length === 0, 10_000)
  await program.send('/exit')

  expect(await program.child.exited).toBe(0)
}, 30_000)

/** As `reviewing`, with a task written first, and a finding the refuter does not disprove. */
const blocking = (asked: string) =>
  reviewing(asked)
    .replace('results === 0 && !JSON', 'results === 1 && !JSON')
    .replace("else if (who === 'chat') call =", "else if (who === 'chat' && results === 0) call = ['todo', { action: 'write', tasks: [{ title: 'Check the owner', status: 'in_progress' }] }]\n      else if (who === 'chat') call =")
    .replace("outcome: 'refuted'", "outcome: 'corroborated'")

test('a program killed after a review blocked a change goes on with --continue, and /commit still refuses', async () => {
  const home = packaged(blocking(join(tempDirectory(), 'asked')))
  const project = tempRepo({ 'a.ts': '1\n' })
  git(project, 'config', 'user.name', 't')
  git(project, 'config', 'user.email', 't@t')
  git(project, 'commit', '--quiet', '-m', 'init')
  const first = await opened(home, project)
  await first.send('make it two')
  await first.sees('Let the worker correct it?')
  await Bun.sleep(1_200)
  await first.press(KEYS.esc)
  await first.sees('Context: ')
  await until(() => savedFiles(home).length === 1, 10_000)
  first.child.kill('SIGKILL')
  await first.child.exited

  const next = await opened(home, project, ['--continue'], 'Going on with: make it two')
  await next.sees('- make it two')
  await next.sees('[in_progress] #1 Check the owner')
  await next.sees('/commit would answer: Not committed: the review blocks what was changed.')
  await next.send('/commit')
  await next.sees('Not committed: the review blocks what was changed.')
  await next.send('/exit')

  expect(await next.child.exited).toBe(0)
  expect(Bun.spawnSync(['git', 'log', '--format=%s'], { cwd: project }).stdout.toString().trim()).toBe('init')
}, 30_000)

test.each([
  ['with a request', ['--continue', 'what does a.ts do?']],
  ['with another command', ['--continue', 'doctor']],
  ['without a terminal', ['--continue']],
])('--continue %s is refused, and says why', async (_, args) => {
  const { out, err, code } = await run(tempDirectory(), tempRepo({ 'a.ts': 'a\n' }), args)

  expect(err).toContain('--continue opens the screen with the last conversation of this project, so it takes no request or command and needs a terminal.')
  expect(out).toBe('')
  expect(code).toBe(1)
})

test('the help says how a conversation is saved and gone on with', async () => {
  const { out } = await run(tempDirectory(), tempDirectory(), ['--help'])
  const help = out.replace(/\s+/g, ' ')

  expect(help).toContain('xsidian-shell --continue')
  expect(help).toContain('~/.xsidian-shell/conversations')
  expect(help).toContain('/autosave off')
})
