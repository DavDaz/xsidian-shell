// The explorers left working apart from any message: which run, and the report of each one, handed over once. Promises
// and state only: what they run and what is said of them belong to others.
import { XsidianError } from './errors.ts'

export const MAX_BACKGROUND = 3

export interface BackgroundWork {
  label: string
  /** The working tree when it started, to say what changed since. */
  since: Map<string, string>
  /** `stop` is what the person stops it with, which `signal` then says. */
  run(signal: AbortSignal, stop: () => void): Promise<string>
}

export interface Report {
  /** From 1, in the order they started, and never used again. */
  readonly id: number
  readonly label: string
  /** Empty when the person stopped it. */
  readonly text: string
  readonly since: Map<string, string>
  readonly stopped: boolean
}

interface Running {
  label: string
  controller: AbortController
  stopped: boolean
  ended: Promise<void>
}

export function createBackground({
  /** A report is waiting. */
  onEnd = () => {},
} = {}) {
  const running = new Map<number, Running>()
  /** `wakes`: no turn was to hand it over yet, so it may start one. */
  let waiting: { report: Report; wakes: boolean }[] = []
  let last = 0

  function stop(id: number): void {
    const one = running.get(id)
    if (!one) return
    one.stopped = true
    one.controller.abort()
  }

  function launch({ label, since, run }: BackgroundWork): number {
    const id = ++last
    const one: Running = { label, controller: new AbortController(), stopped: false, ended: Promise.resolve() }
    running.set(id, one)
    const end = (text: string) => {
      // Dropped by reset.
      if (running.get(id) !== one) return
      running.delete(id)
      const { stopped } = one
      waiting.push({ report: { id, label, text: stopped ? '' : text, since, stopped }, wakes: !stopped })
      onEnd()
    }
    one.ended = run(one.controller.signal, () => stop(id)).then(end, (error: unknown) =>
      end(`## explorer: ${label}\nFAILED: ${error instanceof Error ? error.message : String(error)}`),
    )
    return id
  }

  return {
    /** All of them or none. Gives their numbers. */
    start(works: BackgroundWork[]): number[] {
      if (running.size + works.length > MAX_BACKGROUND) {
        const busy = [...running].map(([id, { label }]) => `#${id} ${label}`).join(', ')
        throw new XsidianError(
          `Nothing was started: at most ${MAX_BACKGROUND} explorers work in the background at once, and ${running.size} are at work${busy ? ` (${busy})` : ''}. Their reports arrive by themselves.`,
        )
      }
      return works.map(launch)
    },
    running: () => [...running].map(([id, { label }]) => ({ id, label })),
    stop,
    waiting: (): Report[] => waiting.map((one) => one.report),
    /** Whether a report waits that may start a turn. */
    due: () => waiting.some((one) => one.wakes),
    /** Those of `reports` still waiting, which are not given again. */
    take(reports: readonly Report[]): Report[] {
      const taken = waiting.filter((one) => reports.includes(one.report))
      waiting = waiting.filter((one) => !taken.includes(one))
      return taken.map((one) => one.report)
    },
    /** A turn was to hand these over: what it did not take starts no other turn. */
    hold(reports: readonly Report[]): void {
      for (const one of waiting) if (reports.includes(one.report)) one.wakes = false
    },
    /** Stops all of them and drops every report. Resolves once they ended. */
    async reset(): Promise<void> {
      const ending = [...running.values()]
      running.clear()
      waiting = []
      for (const one of ending) one.controller.abort()
      await Promise.all(ending.map((one) => one.ended))
    },
  }
}

export type Background = ReturnType<typeof createBackground>
