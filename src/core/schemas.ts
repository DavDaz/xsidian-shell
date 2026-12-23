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
