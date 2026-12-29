// The jobs as the view of /jobs lists them.
import { truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { Job, Jobs } from '../jobs.ts'
import { jobState, oneLine, unstyled, visible } from '../report.ts'
import { dim } from './paint.ts'
import { GLYPHS, type ShownRun } from './steps.ts'

export interface ShownJobs {
  /** Oldest first. */
  runs(): readonly ShownRun[]
  stop(run: ShownRun): Promise<unknown>
}

/** A terminal shows of a line that was drawn over, as a progress bar is, only the last of it. */
const lastDrawn = (line: string) => line.replace(/\r+$/, '').split('\r').at(-1)!

function whole(job: Job, width: number): string[] {
  const { text, cut } = job.output()
  const printed = unstyled(text.split('\n').map(lastDrawn).join('\n')).trimEnd()
  const lines = [
    `$ ${visible(job.command).replace(/\t/g, '  ')}`,
    '',
    ...(cut ? [dim('(the start is not kept)')] : []),
    printed || dim(job.end ? '(no output)' : '(no output yet)'),
  ]
  return lines.flatMap((line) => wrapTextWithAnsi(line, width)).map((line) => truncateToWidth(line, width, ''))
}

function shown(job: Job): ShownRun {
  return {
    name: `#${job.id} ${oneLine(job.command)}`,
    title: `Job #${job.id}`,
    // As the view draws an agent at work.
    glyph: () => (job.end ? GLYPHS[job.end.stopped ? 'left' : job.end.exitCode === 0 ? 'ok' : 'failed'] : '◐'),
    ended: () => job.end !== undefined,
    spent: () => jobState(job),
    whole: (width) => whole(job, width),
  }
}

export function shownJobs(jobs: Jobs): ShownJobs {
  /** The view knows the one pointed at by being the same. */
  const made = new Map<Job, ShownRun>()
  const run = (job: Job) => made.get(job) ?? made.set(job, shown(job)).get(job)!

  return {
    runs: () => jobs.list().map(run),
    stop: async (pointed) => {
      const job = jobs.list().find((one) => made.get(one) === pointed)
      if (job) await jobs.stop(job.id, 'person')
    },
  }
}
