// The review of a whole feature, once its tasks are committed: everything it changed, against every
// requirement, with a correction of what blocks, and another if it persists. It commits nothing and leaves the document alone.
import { addTokens, type Tokens } from '../agent-runner.ts'
import type { Project } from '../project.ts'
import type { Check } from './checks.ts'
import { blocks, correctsAgain, proving, reviewChange, type Reviewed, type Verdict, type VerifyInput } from './verify.ts'
import { addTests, again, present, problems, provingTests, work, type Outcome, type ReviewRequest, type WorkDependencies } from './work.ts'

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
  /** What the corrections did, as one, left uncommitted. */
  correction?: Outcome
  /** A second correction was made. */
  twice?: boolean
  /** What adding the tests of an approving review did, left uncommitted. */
  tests?: Outcome
  tokens: Tokens
}

/** Those of the files that are still there, one per line. */
async function existing(project: Project, files: string[]): Promise<string> {
  const found = await Promise.all(files.map((file) => project.exists(file)))
  return files.filter((_, index) => found[index]).join('\n')
}

/** What two corrections did, as one: the later one saw everything the earlier one left. */
function joined(earlier: Outcome | undefined, later: Outcome): Outcome {
  if (!earlier) return later
  const checkFiles = [...new Set([...(earlier.checkFiles ?? []), ...(later.checkFiles ?? [])])].sort()

  return {
    ...later,
    summary: [earlier.summary.replace(/\.*$/, '.'), later.summary].join(' '),
    ...(checkFiles.length > 0 ? { checkFiles } : {}),
    // The first message says what the correction is for, and the first test seen to fail stays seen.
    commit: earlier.commit ?? later.commit,
    testFirst: earlier.testFirst?.command ? earlier.testFirst : later.testFirst,
  }
}

export async function reviewFeature(dependencies: WorkDependencies, { review, brief, from, except, checks }: FinalInput): Promise<FinalReview> {
  const { project, workspace, correct, onReview } = dependencies
  // Its risky tasks had the lenses and the refuter, so the whole of it has neither.
  const verifier = { ...dependencies.verifier, lenses: undefined, refuter: undefined }
  const spent: Tokens[] = []

  /** What the feature changed, its correction included. Later changes are compared with the current commit again. */
  async function changed(): Promise<Pick<VerifyInput, 'files' | 'diff'>> {
    await workspace.checkpoint(from)
    const files = (await workspace.changes()).filter((file) => !except.includes(file))
    const diff = await workspace.diff(except)
    await workspace.checkpoint()
    return { files, diff }
  }

  const reviewed = (result: Reviewed): Verdict => {
    spent.push(result.tokens)
    for (const { name, tokens, turns, tools, ms } of result.runs) onReview(tokens, turns, tools, ms, name)
    return result.verdict
  }

  const input = { ...review, checks, maxDiff: MAX_DIFF, ...(await changed()) }
  const first = reviewed(await reviewChange(verifier, project, workspace, input, { from }))
  let twice = false
  const end = (verdict: Verdict, correction?: Outcome): FinalReview => ({
    verdict,
    correction,
    ...(twice ? { twice } : {}),
    tokens: addTokens(...spent),
  })

  /** After an approval, the tests of the reviewer that are not in the project yet. */
  const tested = async (verdict: Verdict, ran: Check[], correction?: Outcome): Promise<FinalReview> => {
    const added = await addTests(dependencies, brief, verdict, ran)
    if (!added) return end(verdict, correction)
    spent.push(added.tokens)
    return { ...end(added.verdict, correction), tests: added.outcome }
  }

  if (first.status !== 'rejected') return tested(first, checks)

  let verdict = first
  let correction: Outcome | undefined

  for (let made = 0; ; made++) {
    // Only the first one is asked about, so stopping has to be looked at before the next.
    const another = made === 0 ? await correct(verdict) : !dependencies.signal?.aborted && correctsAgain(verdict, made)
    if (!another) break

    twice = made > 0
    const proofs = proving(verdict.tests)
    const uncommitted = made > 0 && (await workspace.changes()).filter((file) => !except.includes(file))
    const { tokens, ...done } = await work(
      dependencies,
      [
        brief,
        `The feature is already committed. It changed these files, which you may read:\n${await existing(project, input.files)}`,
        uncommitted && `A previous correction changed these files and they are not committed. Read them:\n${await existing(project, uncommitted)}`,
        `A reviewer checked the whole feature and it cannot be accepted like this.${again(made)} Fix only these problems:\n${problems(verdict)}${provingTests(verdict)}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      { expected: verdict.findings.filter(blocks).map((finding) => finding.file), before: checks, proofs, about: 'correction' },
    )
    spent.push(tokens)
    correction = joined(correction, done)
    // The review stands unless there is a finished change to look at.
    if (done.status !== 'verified' && done.status !== 'unverified') break

    const after = { ...input, checks: done.checks, ...(await changed()) }
    const next = reviewed(await reviewChange(verifier, project, workspace, after, { from, first: verdict }))
    const proven = await present(project, proofs)
    verdict = proven.length > 0 ? { ...next, added: proven.map((test) => test.path) } : next
    if (verdict.status !== 'rejected') return tested(verdict, done.checks, correction)
  }

  return end(verdict, correction)
}
