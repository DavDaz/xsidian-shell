// The review of a whole feature, once its tasks are committed: everything it changed, against every
// requirement, with one correction of what blocks. It commits nothing and leaves the document alone.
import { addTokens, type Tokens } from '../agent-runner.ts'
import type { Check } from './checks.ts'
import { blocks, proving, reviewChange, type Verdict, type Verification, type VerifyInput } from './verify.ts'
import { addTests, present, problems, provingTests, work, type Outcome, type ReviewRequest, type WorkDependencies } from './work.ts'

/**
 * A feature is larger than a task: the real ones, without their document, gave diffs of 55,000 to 89,000
 * characters, and a cut diff is never approved.
 */
const MAX_DIFF = 150_000

export interface FinalInput {
  review: ReviewRequest
  /** What the worker is told the correction is part of. */
  brief: string
  /** The commit the feature started from. */
  from: string
  /** Files of the feature that are not its change, such as its document. */
  except: string[]
  /** What the commands last did. */
  checks: Check[]
}

export interface FinalReview {
  verdict: Verdict
  /** The one correction, left uncommitted. */
  correction?: Outcome
  /** What adding the tests of an approving review did, left uncommitted. */
  tests?: Outcome
  tokens: Tokens
}

export async function reviewFeature(dependencies: WorkDependencies, { review, brief, from, except, checks }: FinalInput): Promise<FinalReview> {
  const { project, workspace, verifier, correct, onReview } = dependencies
  const spent: Tokens[] = []

  /** What the feature changed, its correction included. Later changes are compared with the current commit again. */
  async function changed(): Promise<Pick<VerifyInput, 'files' | 'diff'>> {
    await workspace.checkpoint(from)
    const files = (await workspace.changes()).filter((file) => !except.includes(file))
    const diff = await workspace.diff(except)
    await workspace.checkpoint()
    return { files, diff }
  }

  const reviewed = (result: Verification): Verdict => {
    spent.push(result.tokens)
    onReview(result.tokens, result.turns, result.tools, result.ms)
    return result.verdict
  }

  const input = { ...review, checks, maxDiff: MAX_DIFF, ...(await changed()) }
  const first = reviewed(await reviewChange(verifier, project, workspace, input, { from }))
  const end = (verdict: Verdict, correction?: Outcome): FinalReview => ({ verdict, correction, tokens: addTokens(...spent) })

  /** After an approval, the tests of the reviewer that are not in the project yet. */
  const tested = async (verdict: Verdict, ran: Check[], correction?: Outcome): Promise<FinalReview> => {
    const added = await addTests(dependencies, brief, verdict, ran)
    if (!added) return end(verdict, correction)
    spent.push(added.tokens)
    return { ...end(added.verdict, correction), tests: added.outcome }
  }

  if (first.status !== 'rejected') return tested(first, checks)
  if (!(await correct(first))) return end(first)
  const proofs = proving(first.tests)

  const files = await Promise.all(input.files.map(async (file) => ((await project.exists(file)) ? file : undefined)))
  const { tokens, ...correction } = await work(
    dependencies,
    `${brief}\n\nThe feature is already committed. It changed these files, which you may read:\n${files.filter(Boolean).join('\n')}\n\nA reviewer checked the whole feature and it cannot be accepted like this. Fix only these problems:\n${problems(first)}${provingTests(proofs)}`,
    { expected: first.findings.filter(blocks).map((finding) => finding.file), before: checks, proofs },
  )
  spent.push(tokens)
  // The review stands unless there is a finished change to look at.
  if (correction.status !== 'verified' && correction.status !== 'unverified') return end(first, correction)

  const after = { ...input, checks: correction.checks, ...(await changed()) }
  const second = reviewed(await reviewChange(verifier, project, workspace, after, { from, first }))
  const proven = await present(project, proofs)
  return tested(proven.length > 0 ? { ...second, added: proven.map((test) => test.path) } : second, correction.checks, correction)
}
