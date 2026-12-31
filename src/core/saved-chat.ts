// What `core/chat.ts` keeps of a conversation between two runs of the program, as plain data.
import { z } from 'zod'
import type { Outcome } from './phases/work.ts'
import { Triage } from './schemas.ts'

const files = z.array(z.string())

export const SavedChat = z.strictObject({
  said: z.array(z.string()),
  lastMessage: z.string(),
  wanted: z.array(z.string()),
  decided: z.array(z.strictObject({ question: z.string(), answer: z.string() })),
  note: z.string().optional(),
  pending: files,
  theirs: files,
  byChecks: files,
  unjudged: Triage.shape.risks,
  unreviewed: files,
  broken: z.boolean(),
  blocked: z.strictObject({ files, problems: z.string() }).optional(),
  /** Of the last change, only what `/commit` reads. */
  last: z
    .strictObject({
      status: z.enum(['verified', 'unverified', 'unchanged', 'failed', 'incomplete', 'rejected']),
      commit: z.string().optional(),
      review: z.enum(['approved', 'inconclusive', 'rejected']).optional(),
    })
    .optional(),
  head: z.string().optional(),
  branch: z.string().optional(),
  /** Of the diff of each uncommitted file, which is never saved. */
  hashes: z.array(z.strictObject({ file: z.string(), hash: z.string() })),
})

export type SavedChat = z.infer<typeof SavedChat>

export function keptOf({ status, commit, review }: Outcome): NonNullable<SavedChat['last']> {
  return { status, ...(commit ? { commit } : {}), ...(review ? { review: review.status } : {}) }
}

/** The change as `/commit` reads it: the rest of it is gone with the run that made it. */
export function outcomeOf({ status, commit, review }: NonNullable<SavedChat['last']>): Outcome {
  return {
    status,
    summary: '',
    checks: [],
    files: [],
    diff: '',
    ...(commit ? { commit } : {}),
    ...(review ? { review: { status: review, requirements: [], findings: [] } } : {}),
  }
}

export const byFile = (hashes: SavedChat['hashes']) => new Map(hashes.map(({ file, hash }) => [file, hash]))
