// The large route: plan the request into a feature document, get it approved, then do one task and one commit at a time.
// A feature with a risk is reviewed whole when the last task is done.
import { addTokens, type AgentResponse, type AgentRunner, type Tokens } from './agent-runner.ts'
import { documentedTests, projectContext, sequenceLists } from './context.ts'
import { AgentError, XsidianError } from './errors.ts'
import { baseline, settle, type Check, type NewCommand } from './phases/checks.ts'
import type { Step } from './flow.ts'
import { plan, planBrief, planChange, revisionBrief } from './phases/plan.ts'
import type { Exploration } from './phases/explore.ts'
import type { Answer } from './phases/triage.ts'
import { reviewFeature, type FinalReview } from './phases/final.ts'
import { featureBrief, featureAsked, taskBrief, taskReview, work, type Leftovers, type Outcome, type WorkDependencies } from './phases/work.ts'
import type { Documents, History, Project } from './project.ts'
import type { Triage } from './schemas.ts'
import { STOPPED, stoppableRunner, stoppableShell, stoppableVerifier } from './stoppable.ts'
import {
  amendDocument,
  closeReview,
  code,
  completeTask,
  CONVENTIONAL,
  featureRequirements,
  featureRisk,
  nextTask,
  parseDocument,
  renderDocument,
  replaceCheck,
  reviseDocument,
  risksOf,
  slug,
  withoutTaskEntries,
  type Amendment,
  type Task,
  type TaskDocument,
} from './task-document.ts'

export type Decision = { kind: 'approve' } | { kind: 'change'; comment: string } | { kind: 'stop' }

/** How to go on with a feature. `change` says what is now wanted. */
export type Next = { kind: 'continue' } | { kind: 'change'; comment: string } | { kind: 'stop' }

/** `start`: what the task waited for is settled. `skip`: leave it blocked and go on. */
export type BlockedChoice = 'start' | 'skip' | 'stop'

export interface LargeDependencies extends Pick<WorkDependencies, 'worker' | 'workspace' | 'shell' | 'verify' | 'format' | 'retry' | 'verifier' | 'correct'> {
  project: Project
  planner: AgentRunner
  history: History
  documents: Documents
  limits: { planTurns: number; workTurns: number }
  /** Whether the person can be asked anything. */
  interactive: boolean
  /** The date written in the log. */
  today: string
  /** Shows the document and takes the decision on it. `canChange` is false once a task is done. */
  review(document: { path: string; text: string; canChange: boolean }): Promise<Decision>
  /** Asked between tasks and when resuming. Without a task, the feature is finished. */
  next(feature: string, task?: Task): Promise<Next>
  /** Shows what a change rewrote in the plan. */
  onChange(lines: string[]): void
  /** False when the person cancels. */
  confirm(question: string, defaultYes: boolean): Promise<boolean>
  /**
   * What to do with uncommitted changes found by resume, if they belong to this task.
   * `reviewed`: checking them reviews them. `checked`: there are commands to check them with.
   */
  leftovers(task: Task, files: string[], reviewed: boolean, checked: boolean): Promise<Leftovers | 'stop'>
  /** What to do with a task marked blocked. `next` is the one that would be done instead. */
  blocked(task: Task, next?: Task): Promise<BlockedChoice>
  /** Asked for each check that fails before anything is changed. */
  newCommand: NewCommand
  /** Shows what the commands did before anything was changed. */
  onBaseline(checks: Check[]): void
  onStep(step: Step): void
  onTask(task: Task, outcome: Outcome): void
  /** What the review of the whole feature found, and did. */
  onFinal(review: FinalReview): void
  /** When the person stops it: what is running ends, and nothing more is asked, written or committed. */
  signal?: AbortSignal
}

export interface LargeInput {
  request: string
  context: string
  answers: Answer[]
  explorations: Exploration[]
  /** What was seen of the change before planning it. */
  triage: Pick<Triage, 'summary' | 'openQuestions' | 'risks'>
}

export interface LargeResult {
  status: 'finished' | 'paused' | 'failed' | 'blocked'
  /** Why it did not finish. */
  reason?: string
  feature?: string
  path?: string
  risk?: string
  /** The tasks of the document, as it was left. */
  tasks: Task[]
  /** What the checks of this run last did, when it was not passing. */
  unpassed: Check[]
  skippedHooks: string[]
  tokens: Tokens
}

const NO_TERMINAL = 'There is no terminal to approve the plan and the commands, so xsidian-shell changes nothing.'

type End = Pick<LargeResult, 'status' | 'reason'>

/** A command put in place of another. `unstartable`: the first one never ran. */
type Replacement = { from: string; to: string; unstartable: boolean }

const waits = ({ note }: Task) => (note ? ` (${note})` : '')

type Chosen = { task: Task; end?: undefined } | { task?: undefined; end: End }

/** Thrown where a stopped run has to go no further. */
class Halt extends Error {}

/** Whether a feature with every task closed still has to be reviewed whole. */
function awaitsReview(document: TaskDocument): boolean {
  const done = document.tasks.some((task) => task.status === 'done')
  return !nextTask(document) && done && !document.reviewed && featureRisk(document) !== undefined
}

/** One run over a large change: what it spent and how it ends. */
class Run {
  private readonly spent: Tokens[] = []
  private feature?: string
  private document?: TaskDocument
  /** What each command last did: what a task leaves is where the next one starts. */
  private readonly checked = new Map<string, Check>()
  /** Configured commands replaced before the change, and what runs in their place until the program ends. */
  private readonly replaced = new Map<string, string>()
  /** Blocked tasks the person said to start, and those left for another run. */
  private readonly unblocked = new Set<string>()
  private readonly aside = new Set<string>()

  private readonly dependencies: LargeDependencies

  constructor(dependencies: LargeDependencies) {
    const { signal, planner, shell, verifier, correct, newCommand } = dependencies
    this.dependencies = signal
      ? {
          ...dependencies,
          planner: stoppableRunner(planner, signal),
          shell: stoppableShell(shell, signal),
          verifier: stoppableVerifier(verifier, signal),
          // A command or a review that was stopped says nothing to ask about.
          correct: async (verdict) => !signal.aborted && correct(verdict),
          newCommand: async (check) => (signal.aborted ? undefined : newCommand(check)),
        }
      : dependencies
  }

  private halt(): void {
    if (this.dependencies.signal?.aborted) throw new Halt()
  }

  /** A run the person stops is left paused, whatever stopping it made fail. What it spent is kept. */
  private async stoppably(run: () => Promise<LargeResult>): Promise<LargeResult> {
    try {
      return await run()
    } catch (error) {
      if (!this.dependencies.signal?.aborted) throw error
      if (error instanceof AgentError) this.spent.push(error.tokens)
      return this.end({ status: 'paused', reason: STOPPED })
    }
  }

  async end({ status, reason }: End): Promise<LargeResult> {
    return {
      status,
      reason,
      feature: this.feature,
      path: this.feature && this.dependencies.documents.path(this.feature),
      risk: this.document?.risk,
      tasks: this.document?.tasks ?? [],
      unpassed: [...this.checked.values()].filter((check) => check.status !== 'passed'),
      skippedHooks: this.feature ? await this.dependencies.history.skippedHooks() : [],
      tokens: addTokens(...this.spent),
    }
  }

  /** Counts and shows what a run of the planner spent. */
  private async planned<T>(run: Promise<AgentResponse<T>>): Promise<T> {
    const { data, tokens, turns, tools, ms } = await run
    this.spent.push(tokens)
    this.dependencies.onStep({ name: 'plan', tokens, turns: [turns], tools, ms })
    return data
  }

  /** The files of the project, and what the planner is told about them. */
  private async surroundings() {
    const { project } = this.dependencies
    const { files } = await project.list()
    return { files, sequences: await sequenceLists(project, files), documented: await documentedTests(project, files) }
  }

  /** A name no document or branch has: nothing is ever overwritten. */
  private async freeName(wanted: string): Promise<string> {
    const { documents, history } = this.dependencies
    for (let number = 1; ; number++) {
      const name = number === 1 ? wanted : `${wanted}-${number}`
      if (!(await documents.exists(name)) && !(await history.hasBranch(`feat/${name}`))) return name
    }
  }

  /** The task to do now, or how the run ends. A blocked one is asked about once. */
  private async choose(document: TaskDocument): Promise<Chosen> {
    for (;;) {
      const task = nextTask(document, this.aside)
      if (!task) {
        const left = document.tasks.filter(({ id }) => this.aside.has(id)).map((one) => `${one.id}${waits(one)}`)
        return { end: left.length > 0 ? { status: 'paused', reason: `Still blocked: ${left.join(', ')}.` } : { status: 'finished' } }
      }
      if (task.status !== 'blocked' || this.unblocked.has(task.id)) return { task }

      const other = nextTask(document, new Set([...this.aside, task.id]))
      const choice = await this.dependencies.blocked(task, other)
      if (choice === 'stop') return { end: { status: 'paused', reason: `${task.id} is blocked${task.note ? `: ${task.note}` : ''}.` } }
      const chosen = choice === 'start' ? this.unblocked : this.aside
      chosen.add(task.id)
    }
  }

  start(input: LargeInput): Promise<LargeResult> {
    return this.stoppably(() => this.started(input))
  }

  resume(wanted?: string): Promise<LargeResult> {
    return this.stoppably(() => this.resumed(wanted))
  }

  private async started({ request, context, answers, explorations, triage }: LargeInput): Promise<LargeResult> {
    const { history, documents, verify, interactive, today, planner, limits } = this.dependencies
    if (!interactive) return this.end({ status: 'blocked', reason: NO_TERMINAL })
    const blocker = await history.blocker()
    if (blocker) return this.end({ status: 'blocked', reason: blocker })

    const brief = planBrief({ request, context, answers, explorations, triage, ...(await this.surroundings()) })
    const planned = await this.planned(plan(planner, brief, limits.planTurns))
    this.halt()

    const name = await this.freeName(slug(planned.feature))
    const current = await history.branch()
    let branch = current
    if (!branch || (await history.isDefault(branch))) {
      branch = `feat/${name}`
      await history.startBranch(branch)
    }
    const text = renderDocument({ plan: planned, branch, request, tests: verify, risks: triage.risks, decisions: answers, date: today })
    await documents.write(name, text)

    return this.run(name, context)
  }

  private async resumed(wanted?: string): Promise<LargeResult> {
    const { project, history, documents, workspace, interactive, leftovers } = this.dependencies
    const blocked = (reason: string) => this.end({ status: 'blocked', reason })

    if (!interactive) return blocked(NO_TERMINAL)
    const blocker = await history.blocker()
    if (blocker) return blocked(blocker)
    const current = await history.branch()
    if (!current) return blocked('No branch is checked out. Switch to the branch of the feature and run xsidian-shell again.')

    const names = await documents.list()
    if (wanted && !names.includes(wanted)) return blocked(`There is no ${documents.path(wanted)}.`)
    const picked = wanted ? { name: wanted } : await this.pick(names, current)
    if (picked.name === undefined) return blocked(picked.reason)

    const { name } = picked
    const document = parseDocument(await documents.read(name))
    this.feature = name
    this.document = document
    if (!nextTask(document) && !awaitsReview(document)) return this.finished(name, current, wanted !== undefined)
    if (document.branch && document.branch !== current) return blocked(`Run \`git switch ${document.branch}\` first.`)
    if (!document.branch && (await history.isDefault(current))) {
      return blocked('The document names no branch. Switch to the branch of the feature and run xsidian-shell again.')
    }

    // With no task left, only the review is, which looks at the tree itself.
    if (!nextTask(document)) return this.end(await this.close(name, await projectContext(project)))

    await workspace.checkpoint()
    const others = (await workspace.changes()).filter((file) => file !== documents.path(name))
    if (others.length === 0) {
      const context = await projectContext(project)
      const upcoming = nextTask(document)!
      // A blocked task has its own question, and a document not approved yet is shown first.
      const asked = upcoming.status !== 'blocked' && (await history.isCommitted(documents.path(name)))
      const stopped = asked ? await this.proceed(name, context, upcoming) : undefined
      return stopped ? this.end(stopped) : this.run(name, context)
    }

    const { task, end } = await this.choose(document)
    if (end) return this.end(end)
    const checks = this.commands(document).length > 0
    const found = await leftovers(task, others, risksOf(document, task) !== undefined, checks)
    if (found === 'stop') return blocked(`There are uncommitted changes: ${others.join(', ')}. Commit or discard them first.`)

    return this.run(name, await projectContext(project), found)
  }

  /** A finished feature can still be changed: when the person names it, on its branch and with nothing uncommitted. */
  private async finished(name: string, current: string, named: boolean): Promise<LargeResult> {
    const { project, history, documents, workspace, next } = this.dependencies
    const done = () => this.end({ status: 'finished' })
    const branch = this.document!.branch
    if (!named || (branch ? branch !== current : await history.isDefault(current))) return done()
    if (!(await history.isCommitted(documents.path(name)))) return done()
    await workspace.checkpoint()
    if ((await workspace.changes()).length > 0) return done()

    const answer = await next(name)
    if (answer.kind !== 'change') return done()
    const context = await projectContext(project)
    const failed = await this.change(name, context, answer.comment)
    return failed ? this.end(failed) : this.run(name, context)
  }

  /** Asks how to go on to `task`, changing the plan first if asked to. Returns how the run ends, if it does. */
  private async proceed(name: string, context: string, task: Task): Promise<End | undefined> {
    const answer = await this.dependencies.next(name, task)
    if (answer.kind === 'stop') return { status: 'paused' }
    if (answer.kind === 'change') return this.change(name, context, answer.comment)
  }

  /** Rewrites the plan as the person now wants it, in a commit of its own. Returns how the run ends, if it fails. */
  private async change(name: string, context: string, comment: string): Promise<End | undefined> {
    const { documents, history, planner, limits, today, onChange } = this.dependencies
    const path = documents.path(name)
    const text = await documents.read(name)
    const left = (reason: string): End => ({ status: 'failed', reason: `The plan is not changed. ${reason}` })

    let amended: Amendment
    try {
      const brief = revisionBrief({ context, document: text, comment, ...(await this.surroundings()) })
      const rewritten = await this.planned(planChange(planner, brief, limits.planTurns))
      this.halt()
      amended = amendDocument(text, rewritten, comment, today)
    } catch (error) {
      if (!(error instanceof XsidianError)) throw error
      if (error instanceof AgentError) this.spent.push(error.tokens)
      this.halt()
      return left(error.message)
    }

    await documents.write(name, amended.text)
    try {
      await history.commit([path], `docs(odd): change the plan of ${name}`, '')
    } catch (error) {
      if (!(error instanceof XsidianError)) throw error
      await documents.write(name, text)
      return left(error.message)
    }

    this.document = parseDocument(amended.text)
    for (const id of amended.tasks) this.aside.delete(id)
    onChange(amended.lines)
  }

  /**
   * The one document with pending tasks on this branch, or else the one that waits for its review and
   * names it. Documents of another format are left alone.
   */
  private async pick(names: string[], current: string): Promise<{ name: string } | { name?: undefined; reason: string }> {
    const { documents, history } = this.dependencies
    const onDefault = await history.isDefault(current)
    const pending: { name: string; branch?: string }[] = []
    const unreviewed: string[] = []
    let unreadable = 0

    for (const name of names) {
      try {
        const document = parseDocument(await documents.read(name))
        if (nextTask(document)) pending.push({ name, branch: document.branch })
        else if (document.branch === current && awaitsReview(document)) unreviewed.push(name)
      } catch (error) {
        if (!(error instanceof XsidianError)) throw error
        unreadable++
      }
    }

    const withTasks = pending.filter(({ branch }) => (branch ? branch === current : !onDefault)).map(({ name }) => name)
    const here = withTasks.length > 0 ? withTasks : unreviewed
    if (here.length === 1) return { name: here[0]! }
    if (here.length > 1) {
      const waiting = withTasks.length > 0 ? 'has pending tasks' : 'waits for its final review'
      return { reason: `More than one feature ${waiting} here: ${here.join(', ')}. Name one: xsidian-shell resume <feature>` }
    }
    const elsewhere = pending.flatMap(({ name, branch }) => (branch ? [`${name} (git switch ${branch})`] : []))
    const reason = elsewhere.length > 0 ? `No pending feature belongs to this branch. Elsewhere: ${elsewhere.join(', ')}` : 'There is nothing to resume.'
    if (unreadable === 0) return { reason }
    const count = unreadable === 1 ? '1 document' : `${unreadable} documents`
    return { reason: `${reason}\n${count} in odd/tasks could not be read: \`xsidian-shell resume <feature>\` shows the line it does not understand.` }
  }

  /** The configured commands, or else the ones approved with the document. */
  private commands(document: TaskDocument): string[] {
    const { verify } = this.dependencies
    return verify.length > 0 ? verify.map((command) => this.replaced.get(command) ?? command) : document.tests
  }

  /**
   * The approved document takes the new commands in a commit of its own, so that it is not taken for the
   * work of the task. Configured commands are not in it.
   */
  private async keep(name: string, changes: Replacement[]): Promise<End | undefined> {
    const { documents, history, workspace, verify, today } = this.dependencies
    if (verify.length > 0) {
      for (const { from, to } of changes) {
        // The command replaced may itself be the replacement of a configured one.
        this.replaced.set(verify.find((command) => (this.replaced.get(command) ?? command) === from) ?? from, to)
      }
      return
    }

    const path = documents.path(name)
    const text = await documents.read(name)
    const changed = changes.reduce((document, { from, to, unstartable }) => replaceCheck(document, from, to, unstartable, today), text)
    await documents.write(name, changed)
    try {
      await history.commit([path], `docs(odd): change the checks of ${name}`, '')
    } catch (error) {
      if (!(error instanceof XsidianError)) throw error
      await documents.write(name, text)
      return { status: 'failed', reason: error.message }
    }
    await workspace.checkpoint()
  }

  /** Runs what has no result yet, so an old failure is known before anything is spent on the task. */
  private async before(name: string, task: Task, commands: string[]): Promise<End | undefined> {
    const { documents, shell, workspace, confirm, newCommand, onBaseline } = this.dependencies
    const path = documents.path(name)
    const unknown = commands.filter((command) => !this.checked.has(command))
    if (unknown.length === 0) return

    const checks: Check[] = []
    const changes: Replacement[] = []
    for (const first of await baseline(shell, unknown)) {
      // Cleaned as it will be written in the document.
      const check = await settle(shell, first, async (failed) => code((await newCommand(failed)) ?? ''))
      if (check.command !== first.command) {
        const unstartable = first.status === 'failed' && Boolean(first.unstartable)
        changes.push({ from: first.command, to: check.command, unstartable })
      }
      checks.push(check)
    }
    this.halt()
    for (const check of checks) this.checked.set(check.command, check)
    onBaseline(checks)

    const unkept = changes.length > 0 ? await this.keep(name, changes) : undefined
    if (unkept) return unkept

    // They would go into the commit of the task.
    const left = (await workspace.changes()).filter((file) => file !== path)
    if (left.length > 0) {
      return { status: 'blocked', reason: `The checks changed these files: ${left.join(', ')}. Remove or ignore them, then resume.` }
    }

    const failing = checks.filter((check) => check.status === 'failed').map((check) => check.command)
    if (failing.length > 0 && !(await confirm(`These checks already fail, before any change: ${failing.join(', ')}. Start ${task.id} anyway?`, false))) {
      return { status: 'paused', reason: `${task.id} is not started. Fix what fails, then resume.` }
    }
  }

  private async run(name: string, context: string, leftovers?: Leftovers): Promise<LargeResult> {
    const { documents, history } = this.dependencies
    this.feature = name

    if (!(await history.isCommitted(documents.path(name)))) {
      const refused = await this.approval(name, context)
      if (refused) return this.end(refused)
    }

    for (;;) {
      const stopped = await this.task(name, context, leftovers)
      if (stopped) return this.end(stopped.status === 'finished' ? await this.close(name, context) : stopped)
      leftovers = undefined
    }
  }

  /** The approved document is committed, which is how a later run knows it was approved. */
  private async approval(name: string, context: string): Promise<End | undefined> {
    const { documents, history, review, today, planner, limits } = this.dependencies
    const path = documents.path(name)
    let text = await documents.read(name)

    for (;;) {
      this.document = parseDocument(text)
      const canChange = this.document.tasks.every((task) => task.status === 'pending')
      const decision = await review({ path, text, canChange })

      if (decision.kind === 'stop') return { status: 'paused', reason: 'The document is not approved yet.' }
      if (decision.kind === 'approve') break

      const brief = revisionBrief({ context, document: text, comment: decision.comment, ...(await this.surroundings()) })
      const planned = await this.planned(plan(planner, brief, limits.planTurns))
      this.halt()
      text = reviseDocument(text, planned, decision.comment, today, this.dependencies.verify)
      await documents.write(name, text)
    }

    // The person may have edited the file before approving.
    this.document = parseDocument(await documents.read(name))
    await history.commit([path], `docs(odd): plan ${name}`, '')
  }

  /** What the worker writes with, and what checks and reviews what it wrote. */
  private writing(commands: string[]): WorkDependencies {
    const { project, worker, workspace, shell, format, retry, verifier, correct, limits, onStep, signal } = this.dependencies
    return {
      project,
      worker,
      workspace,
      shell,
      verify: commands,
      format,
      maxTurns: limits.workTurns,
      retry,
      onAttempt: (tokens, turns, tools, ms) => onStep({ name: 'work', tokens, turns: [turns], tools, ms }),
      verifier,
      correct,
      onReview: (tokens, turns, tools, ms) => onStep({ name: 'verify', tokens, turns: [turns], tools, ms }),
      signal,
    }
  }

  /**
   * What is asked before a change is committed. `subject` is the task or the correction, and `missing` what
   * could not be said of it. Returns how the run ends, on a no.
   */
  private async held(subject: string, missing: string[], files: string[], checkFiles: string[] = []): Promise<End | undefined> {
    const { confirm } = this.dependencies
    // In the middle of a sentence.
    const named = subject.replace(/^The /, 'the ')

    if (missing.length > 0 && !(await confirm(`${subject} was not ${missing.join(' or ')}. Commit it anyway?`, false))) {
      return { status: 'paused', reason: `${subject} is not committed. Its changes are left in the tree.` }
    }
    const created = checkFiles.filter((file) => files.includes(file))
    if (created.length > 0 && !(await confirm(`The checks also changed these files: ${created.join(', ')}. Commit them with ${named}?`, false))) {
      return { status: 'paused', reason: `${subject} is not committed. Remove or ignore what the checks left, then resume: ${created.join(', ')}` }
    }
  }

  /** Reviews the whole feature, if it still has to be, and records it. Returns how the run ends. */
  private async close(name: string, context: string): Promise<End> {
    const { documents, history, shell, workspace, confirm, today, onFinal } = this.dependencies
    const path = documents.path(name)
    const text = await documents.read(name)
    const document = (this.document = parseDocument(text))
    if (!awaitsReview(document)) return { status: 'finished' }

    /** The review is of what was committed, so nothing else may be in the tree. */
    const uncommitted = async (cause: string): Promise<End | undefined> => {
      await workspace.checkpoint()
      const files = await workspace.changes()
      if (files.length === 0) return
      return { status: 'blocked', reason: `${cause}: ${files.join(', ')}. The final review needs a clean tree: commit or discard them, then resume.` }
    }

    const dirty = await uncommitted('There are uncommitted changes')
    if (dirty) return dirty
    const from = await history.startOf(path)
    if (!from) return { status: 'blocked', reason: `${path} is not committed, so where the feature starts is not known.` }

    const commands = this.commands(document)
    for (const check of await baseline(shell, commands.filter((command) => !this.checked.has(command)))) {
      this.checked.set(check.command, check)
    }
    this.halt()
    const left = await uncommitted('The checks changed these files')
    if (left) return left

    const checks = commands.flatMap((command) => this.checked.get(command) ?? [])
    const logged = withoutTaskEntries(text)
    const result = await reviewFeature(this.writing(commands), {
      review: {
        context,
        asked: featureAsked(path, logged),
        requirements: featureRequirements(document),
        risks: featureRisk(document)!,
      },
      brief: featureBrief(context, path, logged),
      from,
      except: [path],
      checks,
    })
    const { verdict, correction, tests } = result
    // Tests are added after a correction, on the same tree, so what they leave covers it.
    const made = tests ?? correction
    const unverified = [correction, tests].some((one) => one?.status === 'unverified')
    const what = correction ? 'The correction' : 'What was added'
    this.spent.push(result.tokens)
    for (const check of made?.checks ?? []) this.checked.set(check.command, check)
    onFinal(result)
    this.halt()

    const changed = made?.files ?? []
    const kept = changed.length > 0 ? ` ${what} is left in the tree` : ''
    if (verdict.status === 'rejected') {
      return { status: 'failed', reason: `The final review blocks the feature.${kept && `${kept} and the document is untouched.`}` }
    }
    if (tests && (tests.status === 'failed' || tests.status === 'incomplete')) {
      return { status: 'failed', reason: `The tests of the final review could not be added or do not pass.${kept && `${kept} and the document is untouched.`}` }
    }

    if (verdict.status === 'inconclusive' && !(await confirm('The final review was inconclusive. Close the feature anyway?', false))) {
      return { status: 'paused', reason: `The feature is not closed.${kept && `${kept}.`}` }
    }
    if (made) {
      const checkFiles = [...new Set([...(correction?.checkFiles ?? []), ...(tests?.checkFiles ?? [])])]
      const held = await this.held(what, unverified ? ['verified'] : [], changed, checkFiles)
      if (held) return held
    }

    const ran = made?.checks.map((check) => `\`${check.command}\``).join(', ')
    const how = correction && !unverified ? `verified with ${ran}` : 'committed without verification'
    const entry = [
      `${verdict.status === 'approved' ? 'approved' : 'inconclusive, closed anyway'}, of the changes since ${from.slice(0, 7)}`,
      correction ? `, after ${result.twice ? 'two corrections' : 'one correction'}, ${how}. ${correction.summary}` : tests ? `, with tests added: ${verdict.added?.join(', ')}.` : '.',
    ].join('')
    const done = closeReview(text, entry, today)
    await documents.write(name, done)

    const message = (correction ?? tests)?.commit
    const proposed = message && CONVENTIONAL.test(message) ? message : undefined
    const usual = correction ? `fix: correct ${name} after its review` : `test: cover ${name}`
    try {
      if (made) await history.commit([...new Set([...changed, path])], proposed ?? usual, `Final review of ${path}`)
      else await history.commit([path], `docs(odd): review ${name}`, '')
    } catch (error) {
      if (!(error instanceof XsidianError)) throw error
      await documents.write(name, text)
      return { status: 'failed', reason: error.message }
    }

    this.document = parseDocument(done)
    return { status: 'finished' }
  }

  /** Does the next task and commits it. Returns how the run ends, if it does. */
  private async task(name: string, context: string, leftovers?: Leftovers): Promise<End | undefined> {
    const { workspace, documents, history, today, confirm, onTask } = this.dependencies
    const { leftovers: askLeftovers } = this.dependencies
    // Stopped while the one before was committed.
    this.halt()
    const path = documents.path(name)
    let text = await documents.read(name)
    this.document = parseDocument(text)
    const { task, end } = await this.choose(this.document)
    if (end) return end
    const risks = risksOf(this.document, task)
    let commands = this.commands(this.document)

    await workspace.checkpoint()
    // Whatever is in the tree now is not the work of this run, and would go into its commit.
    if (!leftovers) {
      const others = (await workspace.changes()).filter((file) => file !== path)
      if (others.length > 0) {
        const found = await askLeftovers(task, others, risks !== undefined, commands.length > 0)
        if (found === 'stop') {
          return { status: 'blocked', reason: `There are uncommitted changes: ${others.join(', ')}. Commit or discard them first.` }
        }
        leftovers = found
      }
    }
    // With changes already in the tree there is nothing to compare with.
    const stopped = leftovers ? undefined : await this.before(name, task, commands)
    if (stopped) return stopped
    // A check that was replaced changed the document.
    text = await documents.read(name)
    this.document = parseDocument(text)
    commands = this.commands(this.document)
    const review = risks ? taskReview({ context, path, document: text, specs: this.document.specs, task, risks }) : undefined

    const { tokens, ...outcome } = await work(
      this.writing(commands),
      taskBrief({ context, path, document: text, task }),
      {
        leftovers,
        expected: task.files,
        review,
        before: leftovers ? undefined : commands.flatMap((command) => this.checked.get(command) ?? []),
        about: `${task.id} ${task.title}`,
      },
    )
    for (const check of outcome.checks) this.checked.set(check.command, check)
    this.spent.push(tokens)
    onTask(task, outcome)
    this.halt()

    const { status } = outcome
    if (status === 'failed' || status === 'incomplete' || status === 'rejected') {
      const how = { failed: 'still fails its checks', incomplete: 'was not finished', rejected: 'was rejected by the review' }[status]
      const left = outcome.files.length > 0 ? 'Its changes are left in the tree' : 'It changed nothing'
      return { status: 'failed', reason: `${task.id} ${how}. ${left} and the document is untouched.` }
    }
    const unsure = outcome.review?.status === 'inconclusive'
    const missing = [...(status === 'unverified' ? ['verified'] : []), ...(unsure ? ['fully reviewed'] : [])]
    // A task that changed nothing is asked about on its own.
    const held = await this.held(task.id, status === 'unchanged' ? [] : missing, outcome.files, outcome.checkFiles?.filter((file) => file !== path))
    if (held) return held
    if (status === 'unchanged' && !(await confirm(`${task.id} changed nothing. Mark it done?`, false))) {
      return { status: 'paused', reason: `${task.id} is still pending.` }
    }

    const ran = outcome.checks.map((check) => `\`${check.command}\``).join(', ')
    const entry = {
      verified: `verified with ${ran}`,
      unverified: 'committed without verification',
      unchanged: 'nothing to change',
    }[status]
    const checked = outcome.review && (unsure ? ', review inconclusive, committed anyway' : ', review approved')
    const done = completeTask(text, task.id, `${entry}${checked ?? ''}. ${outcome.summary}`, today)
    await documents.write(name, done)

    try {
      const files = [...new Set([...outcome.files, path])]
      await history.commit(files, task.commit || `chore: complete ${task.id} of ${name}`, `Task: ${task.id} of ${path}`)
    } catch (error) {
      if (!(error instanceof XsidianError)) throw error
      await documents.write(name, text)
      return { status: 'failed', reason: error.message }
    }

    this.document = parseDocument(done)
    const next = nextTask(this.document, this.aside)
    // With nothing left, or a blocked task ahead, choosing the next one says so or asks.
    if (!next || next.status === 'blocked') return
    this.halt()
    return this.proceed(name, context, next)
  }
}

export function startLarge(dependencies: LargeDependencies, input: LargeInput): Promise<LargeResult> {
  return new Run(dependencies).start(input)
}

/** Continues the feature named, or the one with pending tasks on this branch. */
export function resumeLarge(dependencies: LargeDependencies, feature?: string): Promise<LargeResult> {
  return new Run(dependencies).resume(feature)
}
