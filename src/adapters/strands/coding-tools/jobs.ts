// `jobs`: what the agent of the screen reads and stops of the commands it left running in the background.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Job, Jobs } from '../../jobs.ts'
import { jobLine } from '../../report.ts'
import { truncateTail } from './truncate.ts'

const DESCRIPTION =
  'The commands left running with bash and background. list: each one and its state. output: the end of what one printed, and its state. stop: stops one, with all it started.'

/** The end of what a job printed, saying when it is not all. Empty when it printed nothing. */
export function printed(job: Job): string {
  const { text, cut } = job.output()
  const shown = truncateTail(text)
  const why = cut
    ? '[Only the end is shown. The start is not kept.]'
    : shown.truncatedBy
      ? `[Only the last ${shown.outputLines} of ${shown.totalLines} lines are shown.]`
      : ''
  return [shown.content, why].filter(Boolean).join('\n\n')
}

export function createJobsTool(jobs: Jobs): InvokableTool<never, string> {
  return tool({
    name: 'jobs',
    description: DESCRIPTION,
    inputSchema: z.object({
      action: z.enum(['list', 'output', 'stop']),
      id: z.number().int().optional().describe('The number of the job, for output and stop.'),
    }),
    callback: async ({ action, id }) => {
      if (action === 'list') {
        const all = jobs.list()
        all.forEach((job) => jobs.seen(job))
        return all.map(jobLine).join('\n') || 'No background jobs.'
      }
      if (id === undefined) throw new Error(`${action} needs the id of a job.`)

      const job = jobs.get(id)
      if (action === 'output') {
        jobs.seen(job)
        return `Job ${jobLine(job)}\n\n${printed(job) || '(no output)'}`
      }
      const had = job.end !== undefined
      await jobs.stop(id, 'agent')
      return `Job #${id} ${had ? 'had already ' : ''}${jobLine(job).slice(`#${id} `.length)}`
    },
  }) as InvokableTool<never, string>
}
