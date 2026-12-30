// The commit of a small change. It is made only when the person asks for it, and never pushed.
import { XsidianError } from './errors.ts'
import type { Outcome } from './phases/work.ts'
import type { History } from './project.ts'
import { CONVENTIONAL, line, slug } from './task-document.ts'

export type Choice = { kind: 'branch' | 'here' | 'leave' } | { kind: 'message'; message: string }

export interface Offer {
  message: string
  /** The branch checked out. Undefined when none is, so it cannot be committed on. */
  current?: string
  /** The new branch that can be made, on the default one or when none is checked out. */
  branch?: string
  /** The choice the question starts on. */
  initial: 'branch' | 'here' | 'leave'
  /** Why it starts on leaving it. */
  doubt?: string
}

export interface CommitDependencies {
  history: History
  offer(offer: Offer): Promise<Choice>
  /** False when the person cancels. */
  confirm(question: string, defaultYes: boolean): Promise<boolean>
}

export type Committed =
  | {
      status: 'committed'
      message: string
      branch: string
      /** The branch left, when a new one was made. */
      previous?: string
      /** Changed files that are not in the commit. */
      left: string[]
      skippedHooks: string[]
    }
  | { status: 'left' }
  | { status: 'unavailable'; reason: string }
  /** `branch`: the one made before the commit failed. */
  | { status: 'failed'; reason: string; branch?: string }

const NO_IDENTITY = 'Not committed, as Git does not know who you are. Set user.name and user.email, then commit it yourself.'

/** The type of a conventional message, then what it says, as a branch no one has. */
async function freeBranch(history: History, message: string): Promise<string> {
  const type = CONVENTIONAL.exec(message.toLowerCase())?.[1]
  const said = type ? message.slice(message.indexOf(':') + 1) : message
  const wanted = `${type ?? 'feat'}/${slug(said)}`

  for (let number = 1; ; number++) {
    const name = number === 1 ? wanted : `${wanted}-${number}`
    if (!(await history.hasBranch(name))) return name
  }
}

function doubtAbout({ status, review }: Outcome): string | undefined {
  if (status === 'unverified') return 'It was not verified.'
  if (review?.status === 'inconclusive') return 'The review could not tell everything.'
}

/** For a change whose agent gave no message: what is known of it. */
function plainMessage([first = '', ...others]: string[]): string {
  const more = others.length > 0 ? ` and ${others.length} more file${others.length === 1 ? '' : 's'}` : ''
  return line(`chore: change ${first.slice(first.lastIndexOf('/') + 1)}${more}`)
}

/** Offers to commit a small change that ended well. Undefined when there is nothing to offer. */
export async function commitSmall(dependencies: CommitDependencies, outcome: Outcome): Promise<Committed | undefined> {
  const { history, offer, confirm } = dependencies
  const { status, files } = outcome
  if ((status !== 'verified' && status !== 'unverified') || files.length === 0) return
  if (await history.blocker()) return { status: 'unavailable', reason: NO_IDENTITY }

  const current = await history.branch()
  const needsBranch = !current || (await history.isDefault(current))
  const doubt = doubtAbout(outcome)
  let message = line(outcome.commit ?? '') || plainMessage(files)
  let choice: Choice
  let branch: string | undefined

  for (;;) {
    branch = needsBranch ? await freeBranch(history, message) : undefined
    choice = await offer({
      message,
      ...(current ? { current } : {}),
      ...(branch ? { branch } : {}),
      initial: doubt ? 'leave' : branch ? 'branch' : 'here',
      ...(doubt ? { doubt } : {}),
    })
    if (choice.kind !== 'message') break
    message = line(choice.message) || message
  }
  if (choice.kind === 'leave') return { status: 'left' }

  const created = (outcome.checkFiles ?? []).filter((file) => files.includes(file))
  const left =
    created.length > 0 && !(await confirm(`The checks also changed these files: ${created.join(', ')}. Commit them too?`, false)) ? created : []
  const paths = files.filter((file) => !left.includes(file))
  if (paths.length === 0) return { status: 'left' }

  let started: string | undefined
  try {
    if (choice.kind === 'branch') {
      await history.startBranch(branch!)
      started = branch
    }
    await history.commit(paths, message, '')
  } catch (error) {
    if (!(error instanceof XsidianError)) throw error
    return { status: 'failed', reason: error.message, ...(started ? { branch: started } : {}) }
  }

  return {
    status: 'committed',
    message,
    branch: started ?? current!,
    ...(started && current ? { previous: current } : {}),
    left,
    skippedHooks: await history.skippedHooks(),
  }
}
