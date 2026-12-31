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

/** The option to take when nobody is asked. */
export function recommended({ options, recommended = 1 }: Question): string | undefined {
  return options[recommended - 1] ?? options[0]
}

/** A change with one of these is checked by a separate agent. The list is gentle-shell's. The numbers are used in documents. */
export const HIGH_RISKS = `1. Data or irreversible effects that cannot be rebuilt: migrations, rewriting or deleting stored data, format changes, writing data without validation. Not saving new records, nor a development or test database that a seed or backup rebuilds.
2. Security: authentication, permissions, credentials, secrets, guards, sandbox.
3. Changing or removing a contract others already use: public API, CLI flags, configuration formats, exports, mirrored prompts. Not adding a flag, command or optional field, nor a change that was requested. Changing shared code that unrequested behavior also uses does count.
4. Concurrency.
5. Delivery or environment: installers, releases, CI, deployment, dependencies.
6. No test would catch a regression in what changes.`

/** The focused readings of a risky change. The names are gentle-shell's. */
export const LENSES = ['risk', 'resilience', 'readability', 'reliability'] as const
export type Lens = (typeof LENSES)[number]

/** The agents of a review besides the verifier, each with a model of its own. */
export const REVIEW_PHASES = ['review-risk', 'review-resilience', 'review-readability', 'review-reliability', 'review-refuter', 'review-validator'] as const
export type ReviewPhase = (typeof REVIEW_PHASES)[number]

/** The agents of /judge, each with a model of its own: two that judge and one that corrects. */
export const JUDGE_PHASES = ['judge-a', 'judge-b', 'judge-fix'] as const
export type JudgePhase = (typeof JUDGE_PHASES)[number]

/** For the agents that mark the risks. */
export const DOUBTFUL_RISK = 'Count a doubtful case only when a short look cannot tell whether one of 1 to 5 applies.'

/** For what the person reads. What is written into the project is not covered by it. */
export const REPLY_LANGUAGE =
  'Write to the person in the language of their request, even when these instructions, the project notes or the files are in another. Names, paths, commands and quotes stay as they are.'

const riskItem = z.number().int().min(1).max(6)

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
  layers: z
    .array(z.string().min(1))
    .describe('Separately built parts the change has to touch, such as database, API or interface. Empty when nothing changes'),
  risks: z
    .array(z.object({ item: riskItem.describe('Number in the high-risk list'), reason: z.string() }))
    .describe('High-risk items that apply to the change'),
  summary: z.string().describe('What will be done, or the answer to a question'),
})

export type Triage = z.infer<typeof Triage>

export const Work = z.object({
  done: z.boolean().describe('false: you could not finish the change'),
  summary: z.string().describe('What you changed, or why you could not'),
  checks: z.array(z.string().min(1)).describe('Commands that would show the change works, at most 3'),
  commit: z.string().optional().describe('Conventional commit message for the whole change, such as "fix: keep the totals"'),
  red: z.string().optional().describe('The command that ran only your new tests and failed before you made the change, exactly as you ran it'),
  noRed: z.string().optional().describe('Why no test was seen to fail first, when that is so'),
})

export type Work = z.infer<typeof Work>

/** What the agent of the screen says of each message. */
export const ChatTurn = Work.extend({
  done: z.boolean().describe('false: you could not finish what the person asked'),
  summary: z.string().describe('Your answer to the person'),
  // Required: left out, the commit had no message to go by.
  commit: z
    .string()
    .describe('Conventional commit message, in English, for everything you changed that is not committed yet, in earlier messages too, such as "fix: keep the totals". Empty when there is nothing'),
  risks: Triage.shape.risks.describe('High-risk items that apply to what you changed for this message'),
  large: z
    .object({
      summary: z.string().min(1).describe('What will be done, the files that matter and the conventions to keep'),
      risks: Triage.shape.risks.describe('High-risk items that apply to the whole task'),
    })
    .optional()
    .describe('Only for a large task, of which you changed nothing: the program then offers to plan it in tasks'),
})

export type ChatTurn = z.infer<typeof ChatTurn>

/** What the agent of the screen delegates in one call. */
export const Delegation = z.object({
  tasks: z
    .array(
      z.object({
        agent: z.enum(['explorer', 'worker']),
        label: z.string().min(1).describe('Three to six words that say what it is for'),
        task: z.string().min(1).describe('The whole task, to stand alone: who gets it does not see this conversation'),
      }),
    )
    .min(1)
    .max(3)
    .describe('Up to 3 explorers, or one worker alone'),
  background: z
    .boolean()
    .optional()
    .describe('Only for explorers: answer at once, and their reports arrive later by themselves. Without it you wait for them'),
})

export type Delegation = z.infer<typeof Delegation>

/** What a delegated explorer answers. */
export const ExplorerReport = z.object({
  report: z.string().describe('What you found, with path:line for each claim, and what you could not confirm'),
})

/** What a delegated worker answers. */
export const DelegatedWork = Work.omit({ commit: true }).extend({
  summary: z.string().describe('What you did and what you could not do'),
  risks: Triage.shape.risks.describe('High-risk items that apply to what you changed'),
})

export type DelegatedWork = z.infer<typeof DelegatedWork>

/** What the planner says of one task. */
const PlannedTask = z.object({
  title: z.string().min(1).describe('What this task does'),
  specs: z.array(z.number().int().min(1)).min(1).describe('Positions in specs, starting at 1'),
  files: z.array(z.string().min(1)).max(12).describe('Files to change or create, each one a file and never a folder'),
  commit: z.string().min(1).describe('Conventional commit message, such as "feat: add budgets table"'),
  risks: z.array(riskItem).optional().describe('Numbers in the high-risk list that apply to this task. Empty when none does'),
})

export const Plan = z.object({
  feature: z.string().min(1).describe('Short name of the feature, 2 to 4 words, used for the file and the branch'),
  title: z.string().min(1),
  objective: z.string().min(1).describe('One sentence'),
  specs: z
    .array(z.string().min(1))
    .min(1)
    .max(20)
    .describe('Requirements the result must meet. Quote the exact strings and examples of the person. Add none they did not ask for'),
  checks: z
    .array(z.string().min(1))
    .max(8)
    .describe('Commands of the project that show the whole change works, run from its root. Empty when it has none'),
  tasks: z
    .array(PlannedTask)
    .min(1)
    .max(10)
    .describe('In the order to do them. Each one is a commit that leaves the project working'),
})

export type Plan = z.infer<typeof Plan>

const taskId = z.string().regex(/^T\d+$/)

/** What a change asked for during a large change rewrites in its plan. What it leaves out stays as it is. */
export const PlanChange = z.object({
  specs: z
    .array(
      z.object({
        id: z.string().regex(/^S\d+$/).describe('The requirement to rewrite, such as "S2", or the next free id for a new one'),
        text: z.string().min(1).describe('The whole requirement as it now reads. Quote the exact strings and examples of the person'),
      }),
    )
    .max(20)
    .describe('Only the requirements that change or are new'),
  tasks: z
    .array(PlannedTask.extend({ id: taskId.describe('The task to rewrite, such as "T1", or the next free id for a new one') }))
    .max(10)
    .describe('Only the tasks that change or are new'),
  drop: z
    .array(z.object({ id: taskId.describe('A task not done yet that is no longer wanted'), reason: z.string().min(1) }))
    .max(10),
})

export type PlanChange = z.infer<typeof PlanChange>

export const Review = z.object({
  requirements: z.array(
    z.object({
      id: z.string().describe('The id of the requirement, as given'),
      verdict: z.enum(['met', 'unmet', 'not_checked']).describe('not_checked: you could not tell'),
      reason: z.string().describe('What shows it, in one sentence'),
    }),
  ),
  findings: z.array(
    z.object({
      file: z.string().describe('Path from the project root'),
      line: z.number().int().optional(),
      problem: z.string(),
      failingCase: z.string().describe('What someone does, and what goes wrong'),
      severity: z.enum(['blocker', 'advisory']).describe('blocker: the change must not be accepted like this'),
    }),
  ),
  tests: z
    .array(
      z.object({
        path: z.string().min(1).describe('The test file you wrote, from the project root'),
        command: z.string().min(1).describe('The command that runs only that file, from the project root'),
        requirements: z.array(z.string()).describe('The ids of the requirements it covers'),
        failure: z.enum(['blocker', 'advisory']).optional().describe('When it fails: the severity of the finding it shows'),
      }),
    )
    .optional()
    .describe('Only when you ran commands in a copy: your probes worth keeping as tests of the project'),
  /** Loose, so that a name nobody knows does not lose the review. */
  lenses: z.array(z.string()).optional().describe(`Only when you are asked to choose lenses: the ones pertinent to this change, of ${LENSES.join(', ')}`),
  lensesReason: z.string().optional().describe('Only with lenses: what was touched and how, in one sentence'),
})

export type Review = z.infer<typeof Review>

/** What a lens answers. */
export const LensReport = z.object({ findings: Review.shape.findings })

export type LensReport = z.infer<typeof LensReport>

/** What a judge answers after a correction, about the blockers it is given. */
export const SecondLook = z.object({
  outcomes: z.array(
    z.object({
      id: z.string().describe('The id of the problem, as given'),
      outcome: z.enum(['verified', 'corroborated', 'regression']),
      reason: z.string().describe('What shows it, in one sentence'),
    }),
  ),
})

/** What the refuter answers about the blockers it is given. */
export const Refutation = z.object({
  outcomes: z.array(
    z.object({
      id: z.string().describe('The id of the problem, as given'),
      outcome: z.enum(['corroborated', 'refuted', 'inconclusive']),
      reason: z.string().describe('What shows it, in one sentence'),
    }),
  ),
})
