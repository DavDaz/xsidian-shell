// What `core/chat.ts` keeps of a conversation between two runs of the program, as plain data.
import { z } from 'zod'
import type { Outcome } from './phases/work.ts'
import { Triage } from './schemas.ts'

const files = z.array(z.string())

/** Where the project was, to know later what moved. */
const position = {
  head: z.string().optional(),
  branch: z.string().optional(),
  /** Of the diff of each uncommitted file, which is never saved. */
  hashes: z.array(z.strictObject({ file: z.string(), hash: z.string() })),
}

/** The half of one conversation: what was said in it, and the project as its agent last knew it. */
const SavedWords = z.strictObject({
  said: z.array(z.string()),
  lastMessage: z.string(),
  wanted: z.array(z.string()),
  decided: z.array(z.strictObject({ question: z.string(), answer: z.string() })),
  note: z.string().optional(),
  ...position,
})

/** The half of the project, which every conversation holds whole: what `/commit` goes by. */
const SavedChanges = z.strictObject({
  /** Names this state. */
  stamp: z.string(),
  /** Those it came from: whoever has one of them knows all that state held. */
  seen: z.array(z.string()),
  pending: files,
  theirs: files,
  byChecks: files,
  unjudged: Triage.shape.risks,
  unreviewed: files,
  /** Some files are to be checked only because they moved while closed. */
  moved: z.boolean(),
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
  ...position,
})

export const SavedChat = z.strictObject({ words: SavedWords, changes: SavedChanges })

export type SavedChat = z.infer<typeof SavedChat>
export type SavedChanges = SavedChat['changes']

export function keptOf({ status, commit, review }: Outcome): NonNullable<SavedChanges['last']> {
  return { status, ...(commit ? { commit } : {}), ...(review ? { review: review.status } : {}) }
}

/** The change as `/commit` reads it: the rest of it is gone with the run that made it. */
export function outcomeOf({ status, commit, review }: NonNullable<SavedChanges['last']>): Outcome {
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

export const byFile = (hashes: SavedChanges['hashes']) => new Map(hashes.map(({ file, hash }) => [file, hash]))
