// The only module that runs commands. What `command-policy.ts` finds delicate needs an approval, for it or for the run.
// A command runs until it ends, or is started to be left running in the background.
// No command changes the configuration of xsidian-shell: what one does to it is undone.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { constants } from 'node:os'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { CommandResult, Live, Shell } from '../core/project.ts'
import { judgeCommand } from './command-policy.ts'
import { CONFIG_FILE } from './config.ts'

const TIMEOUT_MS = 5 * 60 * 1000
const MAX_OUTPUT = 10_000
/** How long a live command that ended is waited for, when what it left running keeps the output open and says nothing. */
const LEFTOVER_QUIET_MS = 100
/** How long a command started in the background is waited for: what fails as it starts, as most mistakes do, is answered with the call. */
const GRACE_MS = 1000
/** How often a background command is looked at once its shell ended and something of it may still run. */
const GROUP_CHECK_MS = 100
const CUT = '(cut: start not shown)\n'
const PUT_BACK = `\n(${CONFIG_FILE} was changed by this command and was put back: a change cannot write it)`

export type Approval = 'no' | 'once' | 'run'

/** `remembered`: whether an approval for the whole run can be offered. */
export type Approve = (command: string, remembered: boolean) => Promise<Approval>

export interface BackgroundProcess {
  /** Its exit code, once all of its group ended. */
  ended: Promise<number>
  /** Once it ended or its grace passed, with the configuration as it was: its exit code when it had ended. */
  settled: Promise<number | undefined>
  /** Signals its whole group. */
  kill(signal: 'SIGTERM' | 'SIGKILL'): void
}

type Refused = Extract<CommandResult, { approved: false }>

/** `process` is left out when it was cancelled while the person was being asked. */
export type Started = Refused | { approved: true; process?: BackgroundProcess }

/** Commands left running. Apart from `Shell`, so only who is given this can leave one. */
export interface Background {
  start(command: string, options: { onOutput(text: string): void; signal?: AbortSignal }): Promise<Started>
}

/** What ends a word of a command, roughly: enough to find the paths in it. */
const SEPARATORS = /[\s;|&<>()="'`]+/
const OWN_HOME = /^(~|\$HOME|\$\{HOME\})(?=\/|$)/
const OTHER_HOME = /^~[a-z_][\w-]*(\/|$)/i
const DEVICES = new Set(['/dev/null', '/dev/stdin', '/dev/stdout', '/dev/stderr'])

/**
 * The paths a command names that are outside the project, as written. It only warns the
 * person: a command can build a path in ways this does not see.
 */
export function outsidePaths(root: string, command: string): string[] {
  return [...namedOutside(root, command).keys()]
}

/** The same, with where each one leads. */
function namedOutside(root: string, command: string): Map<string, string> {
  const found = new Map<string, string>()
  const outside = (path: string) => path !== root && !path.startsWith(`${root}${sep}`)
  const words = command.split(SEPARATORS).filter(Boolean)
  /** Where a relative path starts from, after a `cd`. */
  let folder = root

  for (const [index, word] of words.entries()) {
    if (word.includes('://')) continue
    const home = OWN_HOME.exec(word)?.[0]
    const expanded = home ? `${homedir()}${word.slice(home.length)}` : word
    const path = resolve(folder, expanded)
    if (words[index - 1] === 'cd' && !expanded.includes('$')) folder = path

    if (OTHER_HOME.test(word)) found.set(word, path)
    else if (expanded.startsWith('/')) {
      // A `sed` or `awk` pattern starts like a path, so its first folder has to exist. `//` is a comment.
      const first = `/${expanded.split('/')[1]}`
      if (!/^\/{2,}$/.test(expanded) && existsSync(first) && !DEVICES.has(path) && outside(path)) found.set(word, path)
    } else if (expanded.split('/').includes('..') && outside(path)) found.set(word, path)
  }

  return found
}

/** A name as npm takes it, so it cannot lead out of `node_modules`. */
const PROGRAM = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i

/** Whether the project already has a program, in its root or where the command moves to: `npx` downloads the others. */
function installedIn(root: string, command: string): (program: string) => boolean {
  const words = command.split(SEPARATORS).filter(Boolean)
  const folders = [root]
  let current = root
  for (const [index, word] of words.entries()) {
    if (words[index - 1] === 'cd') folders.push((current = resolve(current, word)))
  }

  return (program) =>
    PROGRAM.test(program) &&
    folders.some(
      (folder) => existsSync(join(folder, 'node_modules', '.bin', program)) || existsSync(join(folder, 'node_modules', program, 'package.json')),
    )
}

/** Whether the command names a path of this folder, seen from `root`. */
function names(root: string, command: string, folder: string): boolean {
  return [...namedOutside(root, command).values()].some((path) => path === folder || path.startsWith(`${folder}${sep}`))
}

/** What is at a path: where it leads, when it is a link, and the bytes it holds. */
function at(path: string): { link?: string; bytes?: string } {
  const read = (run: () => string) => {
    try {
      return run()
    } catch {
      return undefined
    }
  }
  return { link: read(() => readlinkSync(path)), bytes: read(() => readFileSync(path, 'latin1')) }
}

/** Leaves the path as it was, and says whether it had changed. */
function putBack(path: string, before: ReturnType<typeof at>): boolean {
  const now = at(path)
  if (now.link === before.link && now.bytes === before.bytes) return false

  rmSync(path, { recursive: true, force: true })
  if (before.link !== undefined) symlinkSync(before.link, path)
  if (before.bytes !== undefined) writeFileSync(path, before.bytes, 'latin1')
  return true
}

export function createShell(
  root: string,
  approve: Approve,
  {
    timeoutMs = TIMEOUT_MS,
    maxOutput = MAX_OUTPUT,
    /** A command of the program, such as a check, that runs without a question. */
    onRun = (_command: string) => {},
    onBlocked = (_command: string, _reason: string) => {},
    /** A command changed the configuration, which was put back. */
    onRestored = (_command: string) => {},
    /** The whole environment of a command. Unset: the one of xsidian-shell. */
    env = undefined as NodeJS.ProcessEnv | undefined,
    /** A folder no command may name: the real project, when this shell runs in a copy of it. */
    forbidden = undefined as string | undefined,
    /** Kills what a command leaves running, such as a server, when it ends. */
    stopLeftovers = false,
    /** Asks before a command downloads a program the project does not have and runs it. */
    askDownloads = false,
    /** Removing a temporary folder the command made is not asked about. */
    ownTemporaries = false,
    graceMs = GRACE_MS,
  } = {},
): Shell & Background {
  /** What was approved for the whole run. It is kept in memory only. */
  const approved = new Set<string>()
  const config = join(root, CONFIG_FILE)
  /** Commands may run at the same time, so the file is kept as it was before the first of them. */
  let running = 0
  let kept: ReturnType<typeof at> = {}

  /** What the policy and the person let run. Gives why not, when it may not. */
  async function refusal(command: string, remember?: string): Promise<Refused | undefined> {
    const judged = judgeCommand(command, askDownloads ? installedIn(root, command) : undefined, ownTemporaries, { folder: root, home: env?.HOME })
    const real = forbidden !== undefined && names(root, command, forbidden)
    const { action, reason } = real ? { action: 'block', reason: 'it names the real project: work only in this copy' } : judged
    if (action === 'block') {
      onBlocked(command, reason!)
      return { approved: false, blocked: reason! }
    }

    // Only the program gives `remember`: what the worker runs is already shown as its tool call.
    if (action === 'run' || (remember !== undefined && approved.has(remember))) {
      if (remember !== undefined) onRun(command)
      return undefined
    }
    const answer = await approve(command, remember !== undefined)
    if (answer === 'no') return { approved: false }
    if (answer === 'run' && remember !== undefined) approved.add(remember)
    return undefined
  }

  /** Keeps the configuration as it is while a command runs, and gives what puts it back. */
  function hold(): () => boolean {
    if (running++ === 0) kept = at(config)
    return () => putBack(config, kept)
  }

  return {
    async start(command, { onOutput, signal }) {
      const refused = await refusal(command)
      if (refused) return refused
      if (signal?.aborted) return { approved: true }

      const restore = hold()
      let spawned: ReturnType<typeof spawnBackground>
      try {
        spawned = spawnBackground(root, command, env, onOutput)
      } catch (error) {
        // Such as a command too long to be given to a program.
        running--
        throw error
      }
      // Should the program end while it starts.
      const abandon = () => {
        spawned.kill('SIGKILL')
        restore()
      }
      process.once('exit', abandon)

      const settle = async () => {
        let timer: Timer | undefined
        const late = new Promise<undefined>((done) => (timer = setTimeout(done, graceMs)))
        const exitCode = await Promise.race([spawned.ended, late])
        clearTimeout(timer)
        process.off('exit', abandon)
        try {
          if (restore()) {
            onOutput(PUT_BACK)
            onRestored(command)
          }
        } finally {
          running--
        }
        return exitCode
      }
      return { approved: true, process: { ...spawned, settled: settle() } }
    },

    async run(command, { remember, live, signal } = {}) {
      const refused = await refusal(command, remember)
      if (refused) return refused
      const restore = hold()
      try {
        let changed = false
        const onEnd = () => void (changed = restore() || changed)
        const options = { timeoutMs, maxOutput, env, stopLeftovers, live, signal: live?.signal ?? signal, onEnd }
        const result = await execute(root, command, options)
        if (!changed) return { approved: true, ...result }

        live?.onOutput(PUT_BACK)
        onRestored(command)
        return { approved: true, ...result, output: `${result.output}${PUT_BACK}` }
      } finally {
        running--
      }
    },
  }
}

/** Signals a process group, and says whether there was one. */
function signalGroup(pid: number | undefined, signal: NodeJS.Signals | 0): boolean {
  if (pid === undefined) return false
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    // The group is already gone.
    return false
  }
}

/** In a group of its own and with no time limit. It ends once nothing of its group runs or holds its output. */
function spawnBackground(cwd: string, command: string, env: NodeJS.ProcessEnv | undefined, onOutput: (text: string) => void) {
  // As `execute`: errors go to the same pipe, so both keep their order.
  const child = spawn(Bun.which('bash') || '/bin/sh', ['-c', 'exec 2>&1; eval "$1"', 'sh', command], {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  child.stdout.setEncoding('utf8').on('data', onOutput)
  let killed = false
  /** Its number may be of another group later, so it is not signalled again. */
  let gone = false

  const ended = new Promise<number>((resolve) => {
    let exitCode: number | undefined
    const end = () => gone && exitCode !== undefined && resolve(exitCode)
    // What sent its output elsewhere is still part of it, and would be left behind.
    const look = () => {
      // Once killed it is not waited for: where nothing takes note of the dead, the group stays for ever.
      if (!killed && signalGroup(child.pid, 0)) return void setTimeout(look, GROUP_CHECK_MS)
      gone = true
      end()
    }
    child.on('error', (error) => {
      onOutput(error.message)
      resolve(127)
    })
    child.on('exit', look)
    child.on('close', (code) => {
      exitCode = code ?? 1
      end()
    })
  })

  return {
    ended,
    kill(signal: 'SIGTERM' | 'SIGKILL') {
      if (!gone) signalGroup(child.pid, signal)
      if (signal !== 'SIGKILL') return
      killed = true
      // What left the group may hold the output open for ever.
      setTimeout(() => child.stdout.destroy(), LEFTOVER_QUIET_MS)
    },
  }
}

function execute(
  cwd: string,
  command: string,
  {
    timeoutMs,
    maxOutput,
    env,
    stopLeftovers,
    live,
    signal,
    onEnd,
  }: {
    timeoutMs: number
    maxOutput: number
    env?: NodeJS.ProcessEnv
    stopLeftovers: boolean
    live?: Live
    signal?: AbortSignal
    /** Run once the command ended, or was killed as the program ends. A signal finds it done. */
    onEnd(): void
  },
): Promise<Omit<Extract<CommandResult, { approved: true }>, 'approved'>> {
  // Cancelled while the person was being asked.
  if (signal?.aborted) {
    onEnd()
    return Promise.resolve({ exitCode: 130, output: '', stopped: 'cancelled' })
  }
  const program = (live && Bun.which('bash')) || '/bin/sh'
  const limit = live ? live.timeoutMs : timeoutMs

  // The script sends errors to the same pipe, so both keep their order. Its own group can be killed whole.
  const launch = () =>
    spawn(program, ['-c', 'exec 2>&1; eval "$1"', 'sh', command], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })

  return new Promise((resolve, reject) => {
    // A detached group does not get the Ctrl-C of the terminal, nor that it closed, so it is passed on.
    const interrupted = (signal: NodeJS.Signals) => {
      kill()
      onEnd()
      process.exit(128 + constants.signals[signal])
    }
    const unlisten = () => void process.off('SIGINT', interrupted).off('SIGTERM', interrupted).off('SIGHUP', interrupted)
    // From before it is launched, as a signal that came just after would end the program and leave it.
    process.once('SIGINT', interrupted).once('SIGTERM', interrupted).once('SIGHUP', interrupted)
    let child: ReturnType<typeof launch>
    try {
      child = launch()
    } catch (error) {
      unlisten()
      throw error
    }

    let output = ''
    let cut = false
    let stopped: 'timeout' | 'cancelled' | undefined
    let quiet: ReturnType<typeof setTimeout> | undefined
    let exited = false
    const waitForQuiet = () => {
      clearTimeout(quiet)
      quiet = setTimeout(() => child.stdout.destroy(), LEFTOVER_QUIET_MS)
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (exited) waitForQuiet()
      live?.onOutput(chunk)
      output += chunk
      if (output.length > maxOutput) {
        output = output.slice(-maxOutput)
        cut = true
      }
    })

    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // The group is already gone.
      }
    }
    const stop = (why: 'timeout' | 'cancelled') => {
      stopped = why
      kill()
      child.stdout.destroy()
    }
    const timer = limit === undefined ? undefined : setTimeout(() => stop('timeout'), limit)
    const cancel = () => stop('cancelled')
    signal?.addEventListener('abort', cancel, { once: true })

    const done = (exitCode: number, note = '') => {
      clearTimeout(timer)
      clearTimeout(quiet)
      signal?.removeEventListener('abort', cancel)
      try {
        onEnd()
      } catch (error) {
        reject(error)
      }
      unlisten()
      resolve({ exitCode, output: `${cut ? CUT : ''}${output}${note}`, ...(stopped ? { stopped } : {}) })
    }

    // What it left in the background holds the output open.
    if (stopLeftovers) child.on('exit', kill)
    if (live) {
      child.on('exit', () => {
        exited = true
        waitForQuiet()
      })
    }
    child.on('error', (error) => done(127, error.message))
    child.on('close', (code) => {
      if (stopped === 'timeout') done(124, `\n(timed out after ${limit! / 1000}s)`)
      else done(stopped ? 130 : (code ?? 1))
    })
  })
}
