// Commands left in the background: how they start, what is read of them, how they stop and that none is left.
import { afterEach, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createJobs, type Job, type Jobs } from '../src/adapters/jobs.ts'
import { createShell, type Approval } from '../src/adapters/shell.ts'
import { createBashTool } from '../src/adapters/strands/coding-tools/bash.ts'
import { createJobsTool } from '../src/adapters/strands/coding-tools/jobs.ts'
import { MAX_BYTES } from '../src/adapters/strands/coding-tools/truncate.ts'
import type { Actions } from '../src/core/agent-runner.ts'
import { alive, gone, pidIn, until } from './processes.ts'
import { tempDirectory, write } from './temp-repo.ts'

const CONFIG = 'xsidian-shell.config.json'

let opened: Jobs[] = []
afterEach(async () => {
  for (const jobs of opened.splice(0)) await jobs.close()
})

function open({ answer = 'once' as Approval, graceMs = 200 } = {}) {
  const root = tempDirectory()
  const asked: [string, boolean][] = []
  const blocked: string[] = []
  const restored: string[] = []
  const ended: Job[] = []
  const shell = createShell(root, async (command, remembered) => (asked.push([command, remembered]), answer), {
    graceMs,
    onBlocked: (command) => blocked.push(command),
    onRestored: (command) => restored.push(command),
  })
  const jobs = createJobs(shell, { onEnd: (job) => ended.push(job) })
  opened.push(jobs)
  const actions: Actions = { edits: 0, commands: [] }
  const bashTool = createBashTool(shell, actions, jobs)
  const jobsTool = createJobsTool(jobs)
  const bash = async (input: object, cancelSignal?: AbortSignal) =>
    (await bashTool.invoke(input as never, cancelSignal ? ({ cancelSignal } as never) : undefined)) as string
  const start = (command: string) => bash({ command, background: true })
  const job = async (input: object) => (await jobsTool.invoke(input as never)) as string
  return { root, shell, jobs, actions, bash, start, job, asked, blocked, restored, ended }
}

const failure = (run: Promise<unknown>) => run.then(() => '', (error: Error) => error.message)

test('a command that goes on is a job: what it printed, how to read it and how to stop it', async () => {
  const { start, job, jobs, actions } = open()

  const said = await start('echo ready; sleep 30')

  expect(said).toBe('Job #1 runs in the background. What it printed so far:\n\nready\n\n\nRead what it prints later with jobs (action "output", id 1), and stop it with jobs (action "stop", id 1).')
  expect(jobs.running().map((one) => [one.id, one.command])).toEqual([[1, 'echo ready; sleep 30']])
  expect(await job({ action: 'list' })).toMatch(/^#1 running for \ds: echo ready; sleep 30$/)
  expect(await job({ action: 'output', id: 1 })).toMatch(/^Job #1 running for \ds: echo ready; sleep 30\n\nready\n$/)
  // It has no exit code yet, so it is not a command that was seen to run.
  expect(actions.commands).toEqual([])
})

test('says it printed nothing yet', async () => {
  const { start, job } = open()

  expect(await start('sleep 30')).toContain('What it printed so far:\n\n(no output)\n\n')
  expect(await job({ action: 'output', id: 1 })).toEndWith('\n\n(no output)')
})

test('both its outputs are kept in order, and it has no input to wait for', async () => {
  const { start, jobs } = open({ graceMs: 10_000 })

  await start('echo out; echo err >&2; cat; echo done')

  expect(jobs.list()[0]!.output().text).toBe('out\nerr\ndone\n')
})

test('one that ends within its grace is answered at once, with its output and exit code', async () => {
  const { start, jobs, actions, ended } = open({ graceMs: 10_000 })
  const began = performance.now()

  expect(await start('echo hi')).toBe('hi\n\n\nCommand exited with code 0: job #1 is not running.')
  expect(await failure(start('echo boom; exit 3'))).toBe('boom\n\n\nCommand exited with code 3')

  expect(performance.now() - began).toBeLessThan(5000)
  expect(actions.commands.map((one) => one.exitCode)).toEqual([0, 3])
  expect(jobs.running()).toEqual([])
  expect(ended).toEqual([])
})

test('a blocked command starts nothing, and says so as any command does', async () => {
  const { bash, start, jobs, root, blocked, asked } = open()

  const inBackground = await failure(start('touch a; git push'))

  expect(inBackground).toBe(await failure(bash({ command: 'touch a; git push' })))
  expect(inBackground).toContain('Blocked, so it did not run')
  expect([jobs.list(), existsSync(join(root, 'a')), asked]).toEqual([[], false, []])
  expect(blocked).toEqual(['touch a; git push', 'touch a; git push'])
})

test('a delicate command is asked about with the same question, and starts nothing when refused', async () => {
  const { bash, start, jobs, root, asked } = open({ answer: 'no' })

  expect(await failure(start('touch a && rm -r src'))).toBe('The person refused to run it. Do not ask for it again.')
  expect(await failure(bash({ command: 'touch a && rm -r src' }))).toBe('The person refused to run it. Do not ask for it again.')

  expect(asked).toEqual([['touch a && rm -r src', false], ['touch a && rm -r src', false]])
  expect([jobs.list(), existsSync(join(root, 'a'))]).toEqual([[], false])
})

test('a background command takes no timeout, and with one nothing runs', async () => {
  const { bash, jobs, root, asked } = open()

  const said = await failure(bash({ command: 'touch a; sleep 30', background: true, timeout: 5 }))

  expect(said).toBe('A background command has no timeout, so it did not run. Leave timeout out, and stop it with jobs when it is not needed.')
  expect([jobs.list(), existsSync(join(root, 'a')), asked]).toEqual([[], false, []])
})

test('the model is told to use it instead of &', () => {
  const { shell, jobs, actions } = open()
  const { description } = createBashTool(shell, actions, jobs)

  expect(description).toContain('background')
  expect(description).toContain('instead of `&`')
})

test('stopping the message stops no job, and one stopped before it starts is not started', async () => {
  const { start, bash, jobs, root } = open()
  const cancel = new AbortController()
  const started = bash({ command: 'sleep 30', background: true }, cancel.signal)
  setTimeout(() => cancel.abort(), 50)

  expect(await started).toContain('Job #1 runs')
  expect(jobs.running()).toHaveLength(1)

  expect(await failure(bash({ command: 'touch after', background: true }, cancel.signal))).toBe('Command aborted')
  await start('true')
  expect(existsSync(join(root, 'after'))).toBe(false)
})

test('stopping it kills what it started too, and says how long it ran', async () => {
  const { start, job, root, ended, jobs } = open()
  await start('sleep 30 & echo $! > child; echo $$ > parent; wait')
  const pids = [await pidIn(join(root, 'child')), await pidIn(join(root, 'parent'))]

  expect(await job({ action: 'stop', id: 1 })).toMatch(/^Job #1 stopped after \ds: sleep 30/)

  for (const pid of pids) await gone(pid)
  expect(jobs.running()).toEqual([])
  expect(ended).toEqual([])
  expect(await job({ action: 'output', id: 1 })).toStartWith('Job #1 stopped after ')
})

test('one that ignores SIGTERM is killed two seconds later', async () => {
  const { start, job, root } = open()
  await start("trap '' TERM; echo $$ > pid; sleep 30")
  const pid = await pidIn(join(root, 'pid'))
  const began = performance.now()

  await job({ action: 'stop', id: 1 })

  expect(performance.now() - began).toBeGreaterThan(1900)
  expect(performance.now() - began).toBeLessThan(4000)
  await gone(pid)
}, 10_000)

test('what it leaves running keeps the job running, so it can be stopped', async () => {
  const { start, job, jobs, root } = open({ graceMs: 100 })
  await start('sleep 30 >/dev/null 2>&1 & echo $! > child')
  const pid = await pidIn(join(root, 'child'))

  expect(jobs.running()).toHaveLength(1)
  await job({ action: 'stop', id: 1 })

  await gone(pid)
  expect(jobs.running()).toEqual([])
})

test('a job ends once all of its group did', async () => {
  const { start, jobs, ended } = open({ graceMs: 50 })

  await start('sleep 0.5 >/dev/null 2>&1 & exit 2')

  expect(jobs.running()).toHaveLength(1)
  await until(() => ended.length > 0)
  expect(ended[0]!.end).toEqual({ exitCode: 2, stopped: false })
})

test('one that ends by itself after its grace is told, once', async () => {
  const { start, job, ended } = open({ graceMs: 50 })

  await start('sleep 0.4; exit 1')
  expect(ended).toEqual([])

  await until(() => ended.length > 0)
  expect(ended.map((one) => [one.id, one.end])).toEqual([[1, { exitCode: 1, stopped: false }]])
  expect(await job({ action: 'stop', id: 1 })).toMatch(/^Job #1 had already ended with exit code 1 after \ds: sleep 0.4; exit 1$/)
  expect(ended).toHaveLength(1)
})

test('one stopped by the person or by leaving is not told as ended', async () => {
  const { start, jobs, ended } = open({ graceMs: 50 })
  await start('sleep 30')
  await start('sleep 30')

  await jobs.stop(1, 'person')
  await jobs.close()

  expect(jobs.list().map((one) => one.end?.stopped)).toEqual([true, true])
  expect(ended).toEqual([])
})

test('an id that is not there, or none, is a clear error', async () => {
  const { job } = open()

  expect(await job({ action: 'list' })).toBe('No background jobs.')
  expect(await failure(job({ action: 'output', id: 7 }))).toBe('No background job #7. The action "list" shows the ones there are.')
  expect(await failure(job({ action: 'stop', id: 7 }))).toBe('No background job #7. The action "list" shows the ones there are.')
  expect(await failure(job({ action: 'output' }))).toBe('output needs the id of a job.')
  expect(await failure(job({ action: 'stop' }))).toBe('stop needs the id of a job.')
})

test('keeps only the end of what a job prints, and says the start is not kept', async () => {
  const { start, job, jobs } = open({ graceMs: 1000 })

  await start(`head -c 400000 /dev/zero | tr '\\0' x; echo; echo END; sleep 30`)
  await until(() => jobs.list()[0]!.output().text.endsWith('END\n'))

  const { text, cut } = jobs.list()[0]!.output()
  expect(text.length).toBeLessThanOrEqual(MAX_BYTES * 2)
  expect(cut).toBe(true)
  const shown = await job({ action: 'output', id: 1 })
  expect(shown.length).toBeLessThan(MAX_BYTES + 500)
  expect(shown).toEndWith('[Only the end is shown. The start is not kept.]')
  expect(shown).toContain('END')
})

test('cuts what is shown of a long output as the other tools do', async () => {
  const { start, job } = open({ graceMs: 10_000 })

  await start('seq 3000')
  const shown = await job({ action: 'output', id: 1 })

  expect(shown).toContain('\n\n1001\n')
  expect(shown).toEndWith('3000\n\n[Only the last 2000 of 3000 lines are shown.]')
})

test('the news name the jobs that run, and once each that ended', async () => {
  const { start, job, jobs, ended } = open({ graceMs: 50 })
  expect(jobs.news()).toBe('')

  await start('true')
  // The tool that started it already said it ended.
  expect(jobs.news()).toBe('')

  await start('sleep 30')
  await start('sleep 0.3; exit 4')
  await start('sleep 30')
  await start('sleep 30')
  await job({ action: 'stop', id: 4 })
  await jobs.stop(5, 'person')
  await until(() => ended.length > 0)

  const news = jobs.news().split('\n')
  expect(news[0]).toBe('Background jobs (the jobs tool reads and stops them):')
  expect(news.slice(1).map((line) => line.replace(/ \d+s:/, ' Ns:'))).toEqual([
    '#2 running for Ns: sleep 30',
    '#3 ended with exit code 4 after Ns: sleep 0.3; exit 4',
    '#5 stopped after Ns: sleep 30',
  ])
  expect(jobs.news().split('\n')).toHaveLength(2)
})

test('the configuration a job changes as it starts is put back after its grace', async () => {
  const { start, root, restored, shell } = open()
  write(root, CONFIG, '{}\n')

  const said = await start(`echo '{"verify":[]}' > ${CONFIG}; sleep 30`)

  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('{}\n')
  expect(said).toContain(`${CONFIG} was changed by this command and was put back`)
  expect(restored).toHaveLength(1)
  // The count of commands at the same time is as before: the next one keeps the file as it finds it.
  write(root, CONFIG, '{"exclude":[]}\n')
  await shell.run('true')
  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('{"exclude":[]}\n')
})

test('the configuration is put back also for a job that ends at once, and for a command beside a job', async () => {
  const { start, shell, root, restored } = open()

  expect(await start(`echo x > ${CONFIG}`)).toContain('was put back')
  expect(existsSync(join(root, CONFIG))).toBe(false)

  await start('sleep 30')
  const run = await shell.run(`echo y > ${CONFIG}`)

  expect(run.approved && run.output).toContain('was put back')
  expect(existsSync(join(root, CONFIG))).toBe(false)
  expect(restored).toHaveLength(2)
})

const counts = () => ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'].map((event) => process.listenerCount(event))

test('closing leaves nothing running, and no listener is left once no job runs', async () => {
  const before = counts()
  const { start, jobs, root } = open({ graceMs: 50 })

  await start('true')
  expect(counts()).toEqual(before)

  await start('sleep 30 & echo $! > one; wait')
  await start('sleep 30 & echo $! > two; wait')
  expect(counts()).not.toEqual(before)
  const pids = [await pidIn(join(root, 'one')), await pidIn(join(root, 'two'))]
  await jobs.close()

  for (const pid of pids) await gone(pid)
  expect(counts()).toEqual(before)
})

const source = (path: string) => JSON.stringify(resolve(import.meta.dirname, '../src/adapters', path))

/** A program with jobs of its own, which a test signals. */
function program(body: string) {
  const root = tempDirectory()
  const folder = tempDirectory()
  write(
    folder,
    'program.ts',
    `import { writeFileSync } from 'node:fs'
import { createJobs } from ${source('jobs.ts')}
import { createShell } from ${source('shell.ts')}
const shell = createShell(${JSON.stringify(root)}, async () => 'once', { graceMs: 200 })
const jobs = createJobs(shell)
const ready = () => writeFileSync(${JSON.stringify(join(root, 'ready'))}, 'x')
const job = () => jobs.start('sleep 30 & echo $! > job.pid; wait')
const foreground = () => shell.run("echo x > ${CONFIG}; sleep 30 & echo $! > fg.pid; wait")
${body}
setInterval(() => {}, 1000)
`,
  )
  const child = Bun.spawn([process.execPath, join(folder, 'program.ts')], { stdout: 'ignore', stderr: 'ignore', timeout: 20_000 })
  return { root, child }
}

test.each([
  ['SIGTERM', 143, 'the job first', 'await job()\nforeground()'],
  ['SIGINT', 130, 'the job first', 'await job()\nforeground()'],
  ['SIGTERM', 143, 'the command first', 'foreground()\nawait job()'],
  ['SIGHUP', 129, 'the job first', 'await job()\nforeground()'],
  ['SIGHUP', 129, 'the command first', 'foreground()\nawait job()'],
] as const)('%s ends a program with a job and a command (%p, %s): both are killed and the configuration is put back', async (signal, code, _, body) => {
  const { root, child } = program(body)
  const pids = [await pidIn(join(root, 'job.pid')), await pidIn(join(root, 'fg.pid'))]

  child.kill(signal)

  expect(await child.exited).toBe(code)
  for (const pid of pids) await gone(pid)
  expect(existsSync(join(root, CONFIG))).toBe(false)
})

test.each([
  ['SIGHUP', 129],
  ['SIGTERM', 143],
  ['SIGINT', 130],
] as const)('%s ends a program that only the jobs listen to, and kills them', async (signal, code) => {
  const { root, child } = program('await job()\nready()')
  const pid = await pidIn(join(root, 'job.pid'))
  await until(() => existsSync(join(root, 'ready')))

  child.kill(signal)

  expect(await child.exited).toBe(code)
  await gone(pid)
})

test('a signal while a job starts kills it and puts the configuration back', async () => {
  const { root, child } = program(`jobs.start('echo x > ${CONFIG}; sleep 30 & echo $! > job.pid; wait')`)
  const pid = await pidIn(join(root, 'job.pid'))

  child.kill('SIGTERM')

  expect(await child.exited).toBe(143)
  await gone(pid)
  expect(existsSync(join(root, CONFIG))).toBe(false)
})

test.each([
  ['a job', 'jobs.start'],
  ['a command', 'shell.run'],
])('a signal that comes just as %s is launched leaves nothing running', async (_, launch) => {
  // The command signals the program itself, before anything else it does.
  const all = Array.from({ length: 5 }, () => program(`${launch}('kill -TERM $PPID; sleep 30 & echo $! > job.pid; wait')`))
  for (const { root, child } of all) {
    expect(await child.exited).toBe(143)
    // It may have been killed before it wrote it.
    await Bun.sleep(100)
    if (existsSync(join(root, 'job.pid'))) await gone(await pidIn(join(root, 'job.pid')))
  }
}, 20_000)

test('a signal that comes just as a command ends finds the configuration put back', async () => {
  // It comes as soon as the command no longer listens to it.
  const { root, child } = program(`const off = process.off.bind(process)
process.off = (name, listener) => {
  off(name, listener)
  if (name === 'SIGTERM') process.kill(process.pid, 'SIGTERM')
  return process
}
await shell.run('echo x > ${CONFIG}')`)
  await child.exited

  expect(child.signalCode).toBe('SIGTERM')
  expect(existsSync(join(root, CONFIG))).toBe(false)
})

test('a command cancelled while the person is asked puts the configuration back, and does not hold it after', async () => {
  const { shell, root } = open()
  write(root, CONFIG, 'before')
  const other = shell.run(`echo x > ${CONFIG}; sleep 1`)
  await until(() => readFileSync(join(root, CONFIG), 'utf8') === 'x\n')

  expect(await shell.run('true', { signal: AbortSignal.abort() })).toMatchObject({ approved: true, stopped: 'cancelled' })
  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('before')
  await other

  // An edit of the person, which the next command must keep.
  write(root, CONFIG, 'edited')
  await shell.run('true')
  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('edited')
})

test('no listener is left when a command cannot be launched or is refused', async () => {
  const before = counts()
  const { start, bash } = open()
  await failure(start('echo a\0b'))
  await failure(bash({ command: 'echo a\0b' }))
  await failure(open({ answer: 'no' }).start('rm -rf old'))

  expect(counts()).toEqual(before)
})

test('a program that ends by itself or by an error leaves no job', async () => {
  for (const [body, code] of [
    ['await job()\nawait Bun.sleep(200)\nprocess.exit(0)', 0],
    ["await job()\nawait Bun.sleep(200)\nthrow new Error('broken')", 1],
  ] as const) {
    const { root, child } = program(body)
    const pid = await pidIn(join(root, 'job.pid'))

    expect(await child.exited).toBe(code)
    await gone(pid)
  }
})

test('once no job runs, a signal does what it did before', async () => {
  const { root, child } = program("await jobs.start('true')\nready()")
  await until(() => existsSync(join(root, 'ready')))

  child.kill('SIGTERM')
  await child.exited

  expect(child.signalCode).toBe('SIGTERM')
})

/** Leaves a process outside the group, with its output, and its number in `escaped`. macOS has no `setsid` command. */
const ESCAPE = `'${process.execPath}' -e '
  const child = require("node:child_process").spawn("sleep", ["30"], { detached: true, stdio: "inherit" })
  require("node:fs").writeFileSync("escaped", child.pid + "\\n")
  child.unref()
'`

test('a process that left the group is not found, and does not keep the job running once stopped', async () => {
  const { start, job, jobs, root } = open()
  await start(`${ESCAPE}; sleep 30`)
  const pid = await pidIn(join(root, 'escaped'))

  try {
    await job({ action: 'stop', id: 1 })

    expect(jobs.running()).toEqual([])
    expect(alive(pid)).toBe(true)
  } finally {
    process.kill(pid, 'SIGKILL')
  }
}, 10_000)

test('a long output of a command that ends at once is cut without a file of it', async () => {
  const { start } = open({ graceMs: 10_000 })

  const said = await start('seq 3000')

  expect(said).toStartWith('1001\n')
  expect(said).toContain('3000\n\n[Only the last 2000 of 3000 lines are shown.]')
  expect(said).not.toContain('Full output')
})

test.each(['list', 'output'])('a job the agent saw ended with jobs %s is not in the news', async (action) => {
  const { start, job, jobs, ended } = open({ graceMs: 50 })
  await start('sleep 0.3')
  await until(() => ended.length > 0)

  await job({ action, id: 1 })

  expect(jobs.news()).toBe('')
})

test('one the person stops as it starts is told as stopped, not as failed', async () => {
  const { start, jobs, actions } = open({ graceMs: 5000 })
  const said = failure(start('echo ready; sleep 30'))
  await until(() => jobs.list()[0]?.output().text === 'ready\n')

  await jobs.stop(1, 'person')

  expect(await said).toBe('ready\n\n\nThe person stopped it as it started: job #1 is not running.')
  expect(actions.commands).toEqual([])
})

test('a group that is gone is not signalled, though something outside it holds the output', async () => {
  const { start, job, root } = open({ graceMs: 100 })
  await start(ESCAPE)
  const pid = await pidIn(join(root, 'escaped'))
  await Bun.sleep(300)
  const kill = spyOn(process, 'kill')
  try {
    await job({ action: 'stop', id: 1 })
    expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([])
  } finally {
    kill.mockRestore()
    process.kill(pid, 'SIGKILL')
  }
}, 10_000)

test('one that cannot be launched does not leave the configuration held as it was', async () => {
  const { start, shell, root } = open()
  write(root, CONFIG, 'before')
  expect(await failure(start('echo a\0b'))).not.toBe('')

  // An edit of the person, which the next command must keep.
  write(root, CONFIG, 'edited')
  await shell.run('true')

  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('edited')
})

test('one that is slow to stop, and is stopped as it starts, is told as stopped', async () => {
  const { start, jobs } = open({ graceMs: 500 })
  const said = failure(start("trap '' TERM; echo ready; sleep 30"))
  await until(() => jobs.list()[0]?.output().text === 'ready\n')

  void jobs.stop(1, 'person')

  expect(await said).toContain('The person stopped it as it started')
}, 10_000)

test('a signal ends the program through what was given, which may wait first', async () => {
  const codes: number[] = []
  const root = tempDirectory()
  const jobs = createJobs(createShell(root, async () => 'once', { graceMs: 100 }), { exit: (code) => void codes.push(code) })
  await jobs.start('sleep 30')

  try {
    process.emit('SIGINT', 'SIGINT')
    await Bun.sleep(20)

    expect(codes).toEqual([130])
  } finally {
    await jobs.close()
  }
})
