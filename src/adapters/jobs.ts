// The commands left running in the background: their state and the end of what they print, kept in memory only. None is
// left running when the program ends.
import { constants } from 'node:os'
import { jobLine } from './report.ts'
import type { Background } from './shell.ts'
import { MAX_BYTES } from './strands/coding-tools/truncate.ts'

/** A server may print for hours, so only the last of it is kept: at most twice what is shown. */
const KEPT = MAX_BYTES * 2
/** What is left when it goes over, so it is not cut again with each thing printed. */
const TRIMMED = MAX_BYTES * 1.5
/** How long a job that was asked to stop has to do it. */
const KILL_MS = 2000
/** What ends a program, and so its jobs: the terminal stops it, or closes. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

export interface Job {
  /** From 1, in the order they started. */
  readonly id: number
  readonly command: string
  /** Undefined while it runs. */
  readonly end: { exitCode: number; stopped: boolean } | undefined
  /** How long it has run, or ran. */
  elapsed(): number
  /** `cut`: the start of it is not kept. */
  output(): { text: string; cut: boolean }
}

export type JobStart = { approved: false; blocked?: string } | { approved: true; job?: Job }

export function createJobs(
  shell: Background,
  {
    /** A job ended by itself after it was answered as running. */
    onEnd = (_job: Job) => {},
    /** Ends the program on a signal, which may have something to wait for first. */
    exit = (code: number): void => void process.exit(code),
  } = {},
) {
  interface Held {
    job: Job
    /** The agent knows how it ended. */
    told: boolean
    stop(): Promise<void>
    kill(): void
  }
  const held: Held[] = []
  let listening = false
  /** The ones being started. */
  let starting = 0

  const running = () => held.filter((one) => !one.job.end)
  const killAll = () => running().forEach((one) => one.kill())
  // Later, so who else listens to the signal runs first: a command in course puts the configuration back.
  const interrupted = (signal: NodeJS.Signals) => void setImmediate(() => exit(128 + constants.signals[signal]))

  /**
   * Only while a job runs or starts: a signal does nothing by itself once it is listened to. From before it is launched, as
   * a signal that came just after would end the program and leave it.
   */
  function listen(): void {
    const on = starting > 0 || running().length > 0
    if (on === listening) return
    listening = on
    const change = on ? 'on' : 'off'
    process[change]('exit', killAll)
    for (const signal of SIGNALS) process[change](signal, interrupted)
  }

  function find(id: number): Held {
    const found = held[id - 1]
    if (!found) throw new Error(`No background job #${id}. The action "list" shows the ones there are.`)
    return found
  }

  return {
    list: (): Job[] => held.map((one) => one.job),
    running: (): Job[] => running().map((one) => one.job),
    get: (id: number): Job => find(id).job,
    /** The agent was told how it ended. */
    seen(job: Job): void {
      if (job.end) find(job.id).told = true
    },

    /** Gives the job once it ended or its grace passed. */
    async start(command: string, signal?: AbortSignal): Promise<JobStart> {
      let kept = ''
      let cut = false
      const add = (text: string) => {
        kept += text
        if (kept.length <= KEPT) return
        kept = kept.slice(-TRIMMED)
        cut = true
      }
      starting++
      listen()
      const launched = () => {
        starting--
        listen()
      }
      const started = await shell.start(command, { onOutput: add, signal }).catch((error: unknown) => {
        launched()
        throw error
      })
      if (!started.approved || !started.process) {
        launched()
        return started
      }

      const spawned = started.process
      const since = performance.now()
      let until: number | undefined
      let end: Job['end']
      let stopping: Promise<void> | undefined
      const job: Job = {
        id: held.length + 1,
        command,
        get end() {
          return end
        },
        elapsed: () => (until ?? performance.now()) - since,
        output: () => ({ text: kept, cut }),
      }
      const done = spawned.ended.then((exitCode) => {
        until = performance.now()
        end = { exitCode, stopped: stopping !== undefined }
        listen()
      })
      const one: Held = {
        job,
        told: false,
        kill: () => spawned.kill('SIGKILL'),
        stop() {
          if (end) return done
          stopping ??= (async () => {
            spawned.kill('SIGTERM')
            const late = setTimeout(() => spawned.kill('SIGKILL'), KILL_MS)
            await done
            clearTimeout(late)
          })()
          return stopping
        },
      }
      held.push(one)
      launched()

      // One that ended by now, or is being stopped, is answered with the call, which tells the agent.
      const exitCode = await spawned.settled
      if (exitCode !== undefined || stopping) {
        await done
        one.told = true
      } else void done.then(() => end!.stopped || onEnd(job))
      return { approved: true, job }
    },

    /** `by`: the agent knows what it stops, and has to be told what the person did. Stopping an ended one does nothing. */
    async stop(id: number, by: 'agent' | 'person'): Promise<Job> {
      const one = find(id)
      await one.stop()
      if (by === 'agent') one.told = true
      return one.job
    },

    /** What the agent is told with a message: the jobs that run, and those that ended since it was last told. */
    news(): string {
      const lines = held.filter((one) => !one.job.end || !one.told).map((one) => {
        if (one.job.end) one.told = true
        return jobLine(one.job)
      })
      return lines.length > 0 ? ['Background jobs (the jobs tool reads and stops them):', ...lines].join('\n') : ''
    },

    /** Stops every job, for the program to end. */
    async close(): Promise<void> {
      await Promise.all(running().map((one) => one.stop()))
    },
  }
}

export type Jobs = ReturnType<typeof createJobs>
