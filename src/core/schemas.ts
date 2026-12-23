// The data that passes between phases. Every model answer is validated against one of these.
import { z } from 'zod'

export const Classification = z.object({
  area: z.enum(['frontend', 'backend', 'both']).describe('Which side of the application the request changes'),
  focuses: z
    .array(z.string().min(1))
    .min(1)
    .max(3)
    .describe('What to review in the existing code before proposing. One reviewer per focus'),
})

export type Classification = z.infer<typeof Classification>

export const Finding = z.object({
  summary: z.string().describe('What the existing code does, for this focus'),
  files: z
    .array(z.object({ path: z.string().describe('Path from the project root'), reason: z.string() }))
    .describe('Files that matter. Only files you listed, searched or read'),
  conventions: z.array(z.string()).describe('Patterns the change must respect'),
  questions: z.array(z.string()).describe('What only the person can decide'),
})

export type Finding = z.infer<typeof Finding>
