// The data that passes between phases. Every model answer is validated against one of these.
import { z } from 'zod'

export const Finding = z.object({
  summary: z.string().describe('What the existing code does, for this focus'),
  files: z
    .array(z.object({ path: z.string().describe('Path from the project root'), reason: z.string() }))
    .describe('Files that matter. Only files you listed, searched or read'),
  conventions: z.array(z.string()).describe('Patterns the change must respect'),
  questions: z.array(z.string()).describe('What only the person can decide'),
})

export type Finding = z.infer<typeof Finding>

export const Question = z.object({
  question: z.string().min(1),
  options: z.array(z.string().min(1)).max(4).describe('Choices to offer. Empty when the person answers in their own words'),
  recommended: z.number().int().min(1).optional().describe('Position of the option you recommend, starting at 1'),
})

export type Question = z.infer<typeof Question>

export const Triage = z.object({
  intent: z.enum(['change', 'question', 'unclear']).describe('unclear: you cannot tell what is being asked'),
  evidence: z
    .enum(['enough', 'needs_exploration'])
    .describe('needs_exploration: what you could read is not enough to size the request or to answer it'),
  focuses: z.array(z.string().min(1)).max(3).describe('What to explore in the code, one explorer each'),
  openQuestions: z.array(Question).describe('Decisions only the person can make. When unclear, the one clarification'),
  resumable: z
    .boolean()
    .describe('Someone could finish the work from the original request and `git diff` alone'),
  risks: z
    .array(z.object({ item: z.number().int().min(1).max(6).describe('Number in the high-risk list'), reason: z.string() }))
    .describe('High-risk items that apply to the change'),
  summary: z.string().describe('What will be done, or the answer to a question'),
})

export type Triage = z.infer<typeof Triage>

export const Work = z.object({
  done: z.boolean().describe('false: you could not finish the change'),
  summary: z.string().describe('What you changed, or why you could not'),
  checks: z.array(z.string().min(1)).describe('Commands that would show the change works, at most 3'),
})

export type Work = z.infer<typeof Work>
