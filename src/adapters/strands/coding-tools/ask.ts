// `ask_user_question`, with the parameters and checks of the tool of gentle-shell (gentle-pi, MIT). Who shows the
// questions is given: the screen.
import { tool, type InvokableTool } from '@strands-agents/sdk'
import { z } from 'zod'

const MAX_HEADER = 16
const MAX_LABEL = 60
/** The screen offers a typed answer under this kind of name. */
const RESERVED = new Set(['Other', 'Type something.'])

const Option = z.object({
  label: z.string().max(MAX_LABEL).describe('Short user-facing option label'),
  description: z.string().describe('One-line explanation shown under the label'),
})

const Asked = z.object({
  question: z.string().describe('The full question text'),
  header: z.string().max(MAX_HEADER).describe(`Short progress header, at most ${MAX_HEADER} characters`),
  options: z.array(Option).min(2).max(4).describe('Two to four ordered options'),
  multiSelect: z.boolean().optional().describe('Allow selecting more than one option for this question'),
})

export type Asked = z.infer<typeof Asked>

export interface Answer {
  /** The labels chosen. */
  selected: string[]
  /** What the person typed instead of, or besides, choosing. */
  typed?: string
}

/** One answer for each question, or undefined when the person gives none. */
export type Ask = (questions: Asked[]) => Promise<Answer[] | undefined>

const DESCRIPTION = [
  "Ask one to four structured questions in a single call, each with two to four ordered options, and read the user's answers back in one result.",
  'Use ask_user_question only when a genuine human decision remains; when none does, execute the authorized work without asking, and a technical decision you own never becomes a call.',
  'When a genuine human decision can be asked this way, use it instead of asking in text.',
  'Batch independent ordinary decisions as separate questions in one call, never one call per decision.',
  'Set multiSelect when the choices are not mutually exclusive.',
  'A free-text answer is always offered to the user, so do not add an option for it.',
].join(' ')

function invalid(questions: Asked[]): string | undefined {
  if (new Set(questions.map((one) => one.question)).size < questions.length) return 'A question is repeated.'
  for (const [index, { options }] of questions.entries()) {
    const labels = options.map((option) => option.label)
    if (new Set(labels).size < labels.length) return `Question ${index + 1} repeats an option label.`
    const reserved = labels.find((label) => RESERVED.has(label))
    if (reserved) return `Question ${index + 1} uses the reserved label "${reserved}".`
  }
  return undefined
}

const answered = ({ selected, typed }: Answer, multiSelect = false): string => {
  if (typed !== undefined) return `(custom) ${typed}${selected.length > 0 ? ` — selected: ${selected.join(', ')}` : ''}`
  return multiSelect ? `selected: ${selected.join(', ')}` : (selected[0] ?? '')
}

export function createAskTool(ask: Ask): InvokableTool<never, string> {
  return tool({
    name: 'ask_user_question',
    description: DESCRIPTION,
    inputSchema: z.object({ questions: z.array(Asked).min(1).max(4).describe('One to four questions rendered as a single questionnaire') }),
    callback: async ({ questions }) => {
      const why = invalid(questions)
      if (why) throw new Error(`Invalid questionnaire: ${why}`)

      const answers = await ask(questions)
      if (!answers) return 'User cancelled the questionnaire'
      return questions.map(({ question, multiSelect }, index) => `${index + 1}. ${question} — ${answered(answers[index]!, multiSelect)}`).join('\n')
    },
  }) as InvokableTool<never, string>
}
