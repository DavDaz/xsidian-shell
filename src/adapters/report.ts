import type { ContextUse, Tokens, ToolCall } from '../core/agent-runner.ts'
import type { Committed } from '../core/commit.ts'
import type { Notes } from '../core/context.ts'
import { AgentError, XsidianError } from '../core/errors.ts'
import type { FlowResult, Step } from '../core/flow.ts'
import type { LargeResult } from '../core/large.ts'
import type { FinalReview } from '../core/phases/final.ts'
import type { Exploration } from '../core/phases/explore.ts'
import type { JudgedFinding, Judgment } from '../core/phases/judgment.ts'
import type { CheckedFinding, CheckedRequirement, Verdict } from '../core/phases/verify.ts'
import type { Check } from '../core/phases/checks.ts'
import type { Outcome } from '../core/phases/work.ts'
import { recommended, type Question, type Triage } from '../core/schemas.ts'
import type { Task } from '../core/task-document.ts'
import { CONFIG_FILE, type CompactChoice } from './config.ts'
import type { Job } from './jobs.ts'
import type { Installation, InstalledPackage, NewVersion, Update } from './packages.ts'
import { catalog, offered, type Skill } from './skills.ts'

/** Model text on one line, without control characters that could rewrite the terminal. */
export function clean(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '')
}

// Control sequences, the strings that set links, titles or the clipboard, and any other escape.
const ESCAPES = /(\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]_P^X][^\x07\x1b]*(?:\x07|\x1b\\)|[\s\S])?)/
/** Colors and links. */
const HARMLESS = /^\x1b(\[[0-9;:]*m|\]8;[^\x07\x1b]*(\x07|\x1b\\))$/

const unpainted = (text: string, keep: (sequence: string) => boolean) =>
  text
    .split(new RegExp(ESCAPES, 'g'))
    // Every other part is an escape.
    .map((part, index) => (index % 2 ? (keep(part) ? part : '') : part.replace(/\t/g, '  ').replace(/[^\P{Cc}\n]/gu, '')))
    .join('')

/** Takes out of a text everything a terminal would obey, colors included. */
export const unstyled = (text: string) => unpainted(text, () => false)

/** Keeps the colors and links of a drawn text, and nothing else that a terminal would obey. */
export const colorsOnly = (text: string) => unpainted(text, (sequence) => HARMLESS.test(sequence))

/** Every character of a command must be seen, so control and invisible ones are escaped, not removed. */
export function visible(command: string): string {
  return command.replace(/[^\P{C}\n\t]|[\p{Zl}\p{Zp}]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`)
}

/** A text that was saved, with the controls that turn its direction in sight: they would show it other than it is. */
export const upright = (text: string) => text.replace(/\p{Bidi_Control}/gu, (char) => visible(char))

/** Like `clean`, for text whose lines and indentation matter. */
export function cleanLines(text: string): string {
  return text.replace(/\t/g, '  ').split(/\r?\n/).map((line) => line.replace(/\p{Cc}/gu, '')).join('\n')
}

export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
}

/** A command on one line, with every character of it in sight. */
export const oneLine = (command: string) => visible(command).replace(/\s+/g, ' ')

export function jobState({ end, elapsed }: Job): string {
  const time = formatElapsed(elapsed())
  if (!end) return `running for ${time}`
  return end.stopped ? `stopped after ${time}` : `ended with exit code ${end.exitCode} after ${time}`
}

export const jobLine = (job: Job) => `#${job.id} ${jobState(job)}: ${oneLine(job.command)}`

/** Said as a turn starts by itself. */
export const formatGoingOn = (labels: string[]) => `Going on with the report of: ${labels.map(clean).join(', ')}`

/** Said when a job ends by itself. */
export const formatJobEnded = (job: Job) => `Job ${jobLine(job)}`

/** Said under a message that changed files while jobs run. */
function stillRunning(jobs: readonly Job[]): string {
  const listed = jobs.map((job) => `#${job.id} ${oneLine(job.command)}`).join(', ')
  return `Still running: ${listed}. What ${jobs.length > 1 ? 'they change' : 'it changes'} from now on is not checked.`
}

const price = (cost: number | undefined) => (cost === undefined ? '' : `, ~$${cost.toFixed(3)}`)

export function formatTokens({ input, output, total, cached }: Tokens, cost?: number): string {
  return `${input} input (${cached} cached), ${output} output, ${total} total${price(cost)}`
}

function usedTools(tools: Record<string, number> | undefined): string {
  const calls = Object.entries(tools ?? {}).map(([tool, count]) => `${tool} ${count}`)
  return calls.length > 0 ? `, tools: ${calls.join(', ')}` : ''
}

const took = (ms: number | undefined) => (ms === undefined ? '' : `, ${Math.round(ms / 1000)}s`)

export function formatStep({ name, tokens, turns, tools, ms }: Step, cost?: number): string {
  // The review agents have longer names, and line up among themselves.
  return `${name.padEnd(name.startsWith('review-') ? 18 : 9)} ${formatTokens(tokens)}, turns: ${turns.join(' + ')}${usedTools(tools)}${took(ms)}${price(cost)}`
}

/** What a step that ended in an error had spent. It has no turns when it was several agents. */
export function formatSpent({ tokens, turns, tools, ms }: { tokens: Tokens; turns: number; tools?: Record<string, number>; ms?: number }): string {
  const taken = turns > 0 ? `, turns: ${turns}` : ''
  return `Spent by the failed step: ${formatTokens(tokens)}${taken}${usedTools(tools)}${took(ms)}`
}

/** An error as the person reads it: its message, and what a failed model run had spent. */
export function formatError(error: unknown): string {
  if (error instanceof AgentError) return `${error.message}\n${formatSpent(error)}`
  if (error instanceof XsidianError) return error.message
  const { name, message } = error instanceof Error ? error : new Error(String(error))
  return `Error (${name}): ${message}`
}

/** Said as the screen opens, and by /autosave. */
export const formatSaving = (on: boolean) =>
  on ? 'Conversations are saved. /continue opens one, and /autosave off stops saving.' : 'Conversations are not saved. /autosave on saves them.'

/** When a conversation was saved, in the time of the person. */
export function formatWhen(savedAt: string): string {
  const at = new Date(savedAt)
  const two = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** A saved conversation as it was left, and what changed since. */
export interface Reopened {
  title: string
  savedAt: string
  /** The last messages of the person, oldest first. */
  said: string[]
  answer: string | undefined
  /** The open tasks, a line each. */
  tasks: string
  moved: string[]
  elsewhere: boolean
  model: { saved: string; now: string } | undefined
  /** The explorers whose report nobody was handed. */
  lost: string[]
  /** Why /commit would refuse, if so. */
  held: string | undefined
}

const short = (text: string, most: number) => {
  const line = [...clean(text).trim()]
  return line.length > most ? `${line.slice(0, most - 1).join('')}…` : line.join('')
}

export function formatReopened({ title, savedAt, said, answer, tasks, moved, elsewhere, model, lost, held }: Reopened): string {
  const changed = moved.length > 0 ? ` Changed: ${moved.map(clean).join(', ')}.` : ''
  const lines = [
    `Going on with: ${clean(title)} (saved ${formatWhen(savedAt)})`,
    said.length > 0 && ['You wrote:', ...said.map((one) => `  - ${short(one, 200)}`)].join('\n'),
    answer && `Last answer: ${short(answer, 300)}`,
    tasks && ['Tasks left:', ...cleanLines(tasks).split('\n').map((line) => `  ${line}`)].join('\n'),
    (moved.length > 0 || elsewhere) &&
      `The project moved since it was saved${elsewhere ? ': it is on another commit or branch' : ''}.${changed} The agent is told with your next message.`,
    model && `It was held with ${clean(model.saved)}, and goes on with ${clean(model.now)}.`,
    lost.length > 0 && `Lost, as they were not handed over: the reports of ${lost.map(clean).join(', ')}.`,
    held && `/commit would answer: ${clean(held)}`,
  ]
  // All of it comes from a file.
  return upright(lines.filter(Boolean).join('\n'))
}

/** Said as a fresh screen opens on what an earlier one left to commit. */
export function formatWaiting(files: string[], held: boolean): string {
  const named = files.slice(0, 3).map((file) => upright(clean(file))).join(', ')
  const more = files.length > 3 ? ` and ${files.length - 3} more` : ''
  const them = files.length > 1 ? 'them' : 'it'
  return `Left to commit from before: ${named}${more}. /commit ${held ? `would refuse ${them} for now, and says why.` : `commits ${them}.`}`
}

/** A path as a person writes it. */
const fromHome = (path: string, home: string) => (path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

/** The first lines of the screen. */
export function formatHeader(version: string, root: string, home: string, models: string[]): string {
  const used = [...new Set(models)].map(clean).join(', ')
  return `xsidian-shell ${version} · ${clean(fromHome(root, home))} · ${used}\nIt remembers the conversation, and /new forgets it. /help shows the commands.`
}

/** A part of what the screen says it loaded. `paint` colors these titles. */
const section = (title: 'Context' | 'Skills' | 'Extensions' | 'Updates', lines: string[]) => [`\n[${title}]`, ...lines.map((line) => `  ${line}`)].join('\n')

/** Said as the screen opens: the file with the conventions of the project that its agents are given. */
export function formatNotes(notes: Pick<Notes, 'name' | 'cut'> | undefined, root: string, home: string): string {
  if (!notes) return section('Context', ['none, as there is no AGENTS.md, CLAUDE.md or README.md'])
  const path = clean(fromHome(`${root}/${notes.name}`, home))
  return section('Context', [`${path}${notes.cut ? ', only its start, as it is too long to send whole' : ''}`])
}

/** The files of a call that edits several places. */
function edited(edits: unknown): string {
  if (!Array.isArray(edits)) return ''
  const paths = edits.flatMap((edit) => (typeof edit?.path === 'string' ? [clean(edit.path)] : []))
  const count = edits.length > 1 ? ` (${edits.length} edits)` : ''
  return paths.length > 0 ? `${[...new Set(paths)].join(', ')}${count}` : ''
}

/** The questions of a questionnaire, by their headers. */
function headers(questions: unknown): string | undefined {
  return Array.isArray(questions) ? questions.map((question) => String(question?.header ?? '')).join(', ') : undefined
}

/** Who a call of delegate gives work to, and for what, without the tasks. */
function delegatees(tasks: unknown): string | undefined {
  if (!Array.isArray(tasks)) return undefined
  const labels = new Map<string, string[]>()
  for (const { agent, label } of tasks.filter(Boolean)) labels.set(String(agent), [...(labels.get(String(agent)) ?? []), String(label)])
  return [...labels].map(([agent, of]) => `${agent}: ${of.join(', ')}`).join('; ')
}

/** What a tool was asked for, without the text it writes. */
export function formatCall({ name, input, refused }: Pick<ToolCall, 'name' | 'input' | 'refused'>): string {
  const { skill, path, directory, text, pattern, action, questions, command, background, from, offset, edits, tasks } = (input ?? {}) as Record<string, unknown>
  // A command is shown in full, hidden characters included, as it may run without a question.
  const what =
    typeof command === 'string'
      ? visible(command).replace(/\s+/g, ' ')
      : // Only delegate: the tasks of `todo` are its list.
        clean([text, pattern, action, headers(questions), name === 'delegate' ? delegatees(tasks) : undefined].find((value) => typeof value === 'string') ?? '')
  const value = path ?? directory
  const where = [skill, value].filter((part) => typeof part === 'string').map((part) => clean(part as string)).join(' ')
  const start = from ?? offset
  const line = typeof start === 'number' ? ` from ${start}` : ''
  const target = [what, where].filter(Boolean).join(' in ') || edited(edits)
  const later = background === true && (typeof command === 'string' || name === 'delegate') ? ' (in the background)' : ''
  return `  · ${clean(name)}${target ? ` ${target}` : ''}${line}${later}${refused ? ' (refused)' : ''}`
}

const MAX_SUMMARY = 300

/** The start of a long text, on one line. */
export function gist(text: string): string {
  const line = clean(text)
  return line.length <= MAX_SUMMARY ? line : `${line.slice(0, MAX_SUMMARY - 1)}…`
}

function explored(explorations: Exploration[]): string[] {
  return explorations.map(({ focus, finding, error }, index) => {
    const lines = finding
      ? [
          gist(finding.summary),
          ...finding.files.map((file) => `- ${clean(file.path)}: ${clean(file.reason)}${file.exists ? '' : ' (NOT FOUND)'}`),
        ]
      : [`FAILED: ${clean(error)}`]

    return [`${index + 1}. ${clean(focus)}`, ...lines.map((line) => `   ${line}`)].join('\n')
  })
}

function asked({ question, options }: Question): string {
  return options.length > 0 ? `${clean(question)} (${options.map(clean).join(' / ')})` : clean(question)
}

function risk({ risks }: Pick<Triage, 'risks'>): string {
  return `Risk: ${risks.map(({ item, reason }) => `item ${item} (${clean(reason)})`).join(', ') || 'none'}`
}

const OUTPUT_LINES = 20

/** The last lines of what a failed check printed, safe to show. */
export function outputTail(output: string): string {
  return cleanLines(output.trimEnd().split('\n').slice(-OUTPUT_LINES).join('\n'))
}

function checked({ command, status, output, before, unstartable, ...rest }: Check): string {
  const tail = output && outputTail(output)
  const reason = 'reason' in rest ? rest.reason : undefined
  const did = before ? 'already failed before' : unstartable ? 'could not start' : reason ? `blocked (${reason})` : status
  return `- ${did}: ${clean(command)}${tail ? `\n${tail}` : ''}`
}

/** What the commands did before anything was changed. */
export function formatBaseline(checks: Check[]): string {
  return ['Checks before the change:', ...checks.map(checked)].join('\n')
}

function verdict({ status, checks, error }: Outcome): string {
  switch (status) {
    case 'verified':
      return 'Verified: every check passed.'
    case 'unverified':
      if (checks.some((check) => check.before)) return 'Not verified: a check already failed before the change.'
      if (checks.some((check) => check.status === 'declined' && check.reason)) return 'Not verified: a command was blocked.'
      return `Not verified: ${checks.length > 0 ? 'you refused a command.' : 'there is no command to check it.'}`
    case 'unchanged':
      return 'Nothing was changed.'
    case 'failed':
      return 'FAILED: a check still fails. The changes are left for you to review.'
    case 'rejected':
      return 'REJECTED: the review blocks it. The changes are left for you to review.'
    case 'incomplete':
      return `INCOMPLETE: the worker did not finish${error ? `: ${clean(error).replace(/\.$/, '')}` : ''}. Review any change before keeping it.`
  }
}

function requirementLine({ id, verdict, text, reason }: CheckedRequirement): string {
  return `- ${clean(id)} ${verdict.replace('_', ' ')}: ${clean(text)} (${clean(reason)})`
}

function findingLine({ severity, file, line, problem, failingCase, exists, after, lens, refuted }: CheckedFinding, id?: string, solved?: boolean): string {
  const at = line ? `:${line}` : ''
  const found = lens ? ` (${lens})` : ''
  const later = [after && `. After the correction: ${clean(after)}`, refuted !== undefined && `. Refuted: ${clean(refuted)}`].filter(Boolean).join('')
  const missing = exists ? '' : ' (NOT FOUND, so it does not block)'
  return `- ${id ? `${id} ` : ''}${severity}${solved ? ', solved' : ''}${found} ${clean(file)}${at}: ${clean(problem).replace(/\.+$/, '')}. Fails when: ${clean(failingCase)}${later}${missing}`
}

/** Which lenses read the change and why, and those that did not finish. */
function lensLines({ lenses, unrefuted }: Verdict): string[] {
  if (!lenses && unrefuted === undefined) return []
  const { ran = [], reason, failed = [] } = lenses ?? {}
  return [
    ...(ran.length > 0 ? [`Lenses: ${ran.join(', ')}.${reason ? ` ${clean(reason)}` : ''}`] : []),
    ...failed.map(({ lens, error }) => `The ${lens} lens did not finish: ${clean(error)}`),
    ...(unrefuted !== undefined ? [`The refuter failed, so what it was given still blocks: ${clean(unrefuted)}`] : []),
  ]
}

/** Only what stops the change. */
export function blockers({ requirements, findings }: Verdict): string[] {
  return [
    ...requirements.filter((one) => one.verdict === 'unmet').map(requirementLine),
    ...findings.filter((finding) => finding.severity === 'blocker' && finding.exists).map((finding) => findingLine(finding)),
  ]
}

/** The tests of the reviewer, by their path: their content is in the project or was not kept. */
function probes({ tests = [], added = [], testsLeft = [] }: Verdict): string[] {
  const proposed = tests.filter((test) => !added.includes(test.path))
  return [
    ...(added.length > 0 ? [`Tests added by the review: ${added.map(clean).join(', ')}`] : []),
    ...(proposed.length > 0
      ? ['Tests proposed, not added:', ...proposed.map(({ path, passed, advisory, command }) => `- ${clean(path)} (${passed ? 'passed' : 'failed'}${advisory ? ', advisory' : ''}): ${visible(command).replace(/\s+/g, ' ')}`)]
      : []),
    ...(testsLeft.length > 0 ? [`Tests proposed that cannot be used: ${testsLeft.map(clean).join(', ')}`] : []),
  ]
}

function reviewed(verdict: Verdict): string {
  const { status, requirements, findings, cut, error, unprobed, moved = [] } = verdict
  return [
    `Review: ${status}`,
    ...lensLines(verdict),
    ...requirements.map(requirementLine),
    ...findings.map((finding) => findingLine(finding)),
    ...(error ? [`The reviewer failed: ${clean(error)}`] : []),
    ...(cut ? ['The diff was too large to review whole.'] : []),
    ...probes(verdict),
    ...(unprobed ? [`Nothing was run, the change was only read: ${clean(unprobed)}`] : []),
    ...(moved.length > 0 ? [`Changed while it was reviewed, so it is not approved: ${moved.map(clean).join(', ')}`] : []),
  ].join('\n')
}

function testedFirst({ testFirst, status }: Outcome): string[] {
  if (!testFirst || status === 'unchanged') return []
  if (testFirst.command) return [`Test first: \`${visible(testFirst.command).replace(/\s+/g, ' ')}\` failed before the change.`]
  return [`Test first: not shown: ${clean(testFirst.missing!).trim().replace(/\.+$/, '')}.`]
}

function worked(work: Outcome, decided: string[] = []): string[] {
  return [
    ...(work.summary ? [cleanLines(work.summary)] : []),
    ...decided,
    ...(work.checks.length > 0 ? [work.checks.map(checked).join('\n')] : []),
    ...(work.format ? [`Not formatted:\n${checked(work.format)}`] : []),
    ...testedFirst(work),
    ...(work.review ? [reviewed(work.review)] : []),
    verdict(work),
    ...(work.diff ? [`Diff:\n${cleanLines(work.diff.trimEnd())}`] : []),
  ]
}

/** How what the agent of the screen changed was checked. What it answered is shown apart, with its format. */
export function formatReply(reply: Outcome & Partial<Pick<Triage, 'risks'>>, running: readonly Job[] = []): string {
  const stopped = reply.error === 'Stopped.'
  if (reply.files.length === 0) return reply.error ? clean(reply.error) : ''

  const parts = worked({ ...reply, summary: '' })
  if (stopped) {
    // The verdict, which is before the diff, speaks of a worker.
    parts.splice(parts.length - (reply.diff ? 2 : 1), 1, 'Stopped. Review any change before keeping it.')
  }
  const committable = reply.status === 'verified' || reply.status === 'unverified'
  // As a change of the command line ends, so one that nothing reviewed is seen.
  const named = reply.risks ? [risk({ risks: reply.risks })] : []
  const after = running.length > 0 ? [stillRunning(running)] : []
  return [...parts, ...named, ...(committable ? ['/commit commits it.'] : []), ...after].join('\n\n')
}

export const thousands = (tokens: number) => `${Math.floor(tokens / 1000).toLocaleString('en-US')}k`

export function formatContext({ used, window }: ContextUse): string {
  return `Context: ${thousands(used)} of ${thousands(window)} (${Math.round((used / window) * 100)}%)`
}

/** Where the conversation is summarized. What was chosen does not count when the window ends before. */
export function formatCompactAt({ summaryAt }: ContextUse, { at, from }: CompactChoice): string {
  const end = 'near the end of the window'
  const why = !at ? end : at > summaryAt ? `${end}: the ${thousands(at)} chosen do not fit in this model` : from === 'project' ? `as ${CONFIG_FILE} says` : 'chosen with /autocompact'
  return `Summarizes at ${thousands(summaryAt)} tokens, ${why}.`
}

/** Where the commit of a small change went, or why there is none. */
export function formatCommit(committed: Committed): string {
  if (committed.status === 'left') return 'Not committed. The changes stay in the tree.'
  if (committed.status === 'unavailable') return committed.reason
  if (committed.status === 'failed') {
    const where = committed.branch ? `, on ${committed.branch}` : ''
    return `Not committed: ${clean(committed.reason)}\nThe changes stay in the tree${where}.`
  }

  const { message, branch, previous, left, skippedHooks } = committed
  const back = previous ? `You are on ${clean(branch)}: \`git switch ${clean(previous)}\` goes back. ` : ''
  return [
    `Committed on ${clean(branch)}: ${clean(message)}`,
    ...(left.length > 0 ? [`Left out: ${left.map(clean).join(', ')}`] : []),
    `${back}Nothing was pushed.`,
    ...(skippedHooks.length > 0 ? [`Commit hooks not run: ${skippedHooks.join(', ')}.`] : []),
  ].join('\n')
}

/** What one task of a large change did. */
export function formatTask(task: Task, work: Outcome): string {
  return [`${task.id}: ${clean(task.title)}`, ...worked(work)].join('\n\n')
}

/** What the review of the whole feature found, after its correction when it had one. */
export function formatFinal({ verdict, correction, twice }: FinalReview): string {
  const corrected = correction ? [twice ? 'Two corrections:' : 'One correction:', ...worked(correction)] : []
  return ['Final review of the whole feature', ...corrected, reviewed(verdict)].join('\n\n')
}

/** What the judges found, each with its id: A1 is of judge A. */
export const judgedLines = (findings: JudgedFinding[]) => findings.map((finding) => findingLine(finding, finding.id, finding.solved)).join('\n')

/** What came of /judge. `refused`: why /commit would not take what was corrected. */
export function formatJudgment({ status, reason, findings, checks, unchecked, rounds, files, corrections }: Judgment, refused?: string): string {
  if (status === 'not_judged') return clean(reason!)

  const why = [reason && visible(reason).replace(/\s+/g, ' '), unchecked && 'No check was run: there is no command to check it.'].filter(Boolean)
  return [
    // A judge that failed or was stopped found nothing either, and that is no clean bill.
    ...(findings.length > 0 ? [judgedLines(findings)] : status === 'approved' ? ['The judges found nothing.'] : []),
    ...corrections.map(({ summary, diff }) => [`Correction: ${cleanLines(summary)}`, ...(diff ? [`Diff:\n${cleanLines(diff.trimEnd())}`] : [])].join('\n')),
    ...(checks.length > 0 ? [checks.map(checked).join('\n')] : []),
    ...(files.length > 0 ? [`Corrected in ${rounds} round${rounds === 1 ? '' : 's'}: ${files.map(clean).join(', ')}.${refused ? ` ${clean(refused)}` : ' /commit commits it.'}`] : []),
    [`JUDGMENT: ${status.toUpperCase()}`, ...why].join('\n'),
  ].join('\n\n')
}

/** The checks of the run that did not pass, whose output was shown when they ran. */
function notPassed(checks: Check[]): string[] {
  if (checks.length === 0) return []
  const listed = checks.map((check) => checked({ ...check, output: undefined } as Check))
  return [['Checks that did not pass:', ...listed].join('\n')]
}

/** How a large change was left. */
/** `onScreen`: how to continue is said with the command of the screen. */
export function formatLarge({ status, reason, feature, path, tasks, unpassed, skippedHooks }: LargeResult, onScreen = false): string {
  if (!feature) return clean(reason ?? '')

  const list = tasks.map((task) => `- ${task.id} ${task.status}${task.note ? ` (${clean(task.note)})` : ''}: ${clean(task.title)}`)
  const all = tasks.some((task) => task.status === 'dropped') ? 'All tasks are done or dropped.' : 'All tasks are done.'
  const resume = `\`${onScreen ? '/resume' : 'xsidian-shell resume'} ${clean(feature)}\``
  const next = status === 'finished' ? `${all} To change something, run ${resume} on this branch.` : `Run ${resume} to continue.`

  return [
    [`Feature: ${clean(path ?? feature)}`, ...list].join('\n'),
    ...notPassed(unpassed),
    [...(reason ? [clean(reason)] : []), `${next}${status === 'failed' || reason ? '' : ' Nothing was pushed.'}`].join('\n'),
    ...(skippedHooks.length > 0 ? [`Commit hooks not run: ${skippedHooks.join(', ')}.`] : []),
  ].join('\n\n')
}

/** The lines of the plan that a change left as they now read. */
export function formatChange(lines: string[]): string {
  return ['The plan changed:', ...lines.map(clean)].join('\n')
}

/** Decisions that came up after the person had answered, which the agent took by itself. */
function notAsked({ openQuestions }: Triage): string[] {
  if (openQuestions.length === 0) return []
  const lines = openQuestions.map((question) => `- ${clean(question.question)} ${clean(recommended(question) ?? '(no option given)')}`)
  return [['Not asked, so the recommended option applies:', ...lines].join('\n')]
}

/** What comes after the route and the findings, which depends on where the flow ended. */
function ending({ route, triage, answers, unanswered, work, blocked, large }: FlowResult): string[] {
  const decisions = answers.map(({ question, answer }) => `- ${clean(question)} ${clean(answer)}`)
  const decided = decisions.length > 0 ? [['Decisions:', ...decisions].join('\n')] : []

  if (unanswered) return [...decided, `No answer to: ${asked(unanswered)}\nRun xsidian-shell again with that in the request.`]
  if (route.name === 'stop') {
    const missing = triage.openQuestions.map(asked)
    return [...decided, `Missing: ${missing.join('; ') || cleanLines(triage.summary)}`]
  }

  if (work) {
    return [...worked(work, [...decided, ...notAsked(triage)]), risk(triage)]
  }

  const summary = cleanLines(triage.summary)
  if (route.name === 'large') decided.push(...notAsked(triage))
  if (blocked) return [summary, ...decided, `${risk(triage)}\n${blocked}`]

  return [summary, ...decided, ...(large ? [formatLarge(large)] : [])]
}

export function formatReport(result: FlowResult): string {
  const { route, explorations } = result
  return [`Route: ${route.name}. ${route.reason}`, ...explored(explorations), ...ending(result)].join('\n\n')
}

export const formatInstalled = (installed: Installation): string =>
  [`Installed ${clean(installed.name)} ${clean(installed.version)}`, ...broughtLines(installed)].join('\n')

function broughtLines({ skills, unused, unsaved, unread, extensions }: Installation): string[] {
  const taken = extensions ? 'the skills and the xsidian.extensions of a package' : 'the skills of a package, and runs none of its code'
  return [
    skills.length > 0 && `Skills:  ${skills.map(clean).join(', ')}`,
    extensions && 'Extensions: saved with their dependencies. A request, resume or the screen loads them from the next time',
    unused.length > 0 && `Not used: ${unused.join(', ')}. xsidian-shell takes only ${taken}`,
    unsaved > 0 && `Not saved: ${unsaved} files of the skills that are not documents. A skill that runs them will not work as written`,
    unread.length > 0 && `Not a skill xsidian-shell can read: ${unread.map(clean).join(', ')}`,
  ].filter((line) => line !== false && line !== undefined)
}

const change = ({ name, from, to }: NewVersion) => `${clean(name)} ${clean(from)} → ${clean(to)}`

/** Said on the screen, once npm answers. */
export const formatUpdatesSection = (found: NewVersion[]): string =>
  section('Updates', [...found.map(change), 'To update, run: xsidian-shell update --extensions. It counts from the next time you open the screen'])

/** What updating one package came to. */
export function formatUpdate(update: Update): string {
  const name = clean(update.name)
  if (update.status === 'current') return `${name} ${clean(update.version)} is up to date`
  if (update.status === 'failed') return `Not updated: ${name}: ${clean(update.problem)}`
  if (update.status === 'fixed') {
    return `Not updated: ${name} came from a folder, at a fixed version, or from before xsidian-shell kept where from. To follow npm: xsidian-shell add npm:${name}`
  }
  const { from, installed } = update
  return [`Updated ${change({ name, from, to: installed.version })}`, ...broughtLines(installed)].join('\n')
}

/** Said before the code of a package is saved. */
export function formatCodeWarning({ name, version }: { name: string; version: string }): string {
  return `${clean(name)} ${clean(version)} brings code (extensions) that runs with all your permissions, past the checks of xsidian-shell. It is saved with its dependencies.`
}

const UNGUARDED = 'Their code runs with all your permissions.'
const notLoaded = (problem: string) => `Not loaded: ${clean(problem)}`

/** Said as the code of packages is loaded: whose runs, and whose did not load. */
export function formatExtensions(names: string[], problems: string[]): string {
  const running = names.length > 0 ? [`Extensions: ${names.map(clean).join(', ')}. ${UNGUARDED}`] : []
  return [...running, ...problems.map(notLoaded)].join('\n')
}

/** The same, as the screen opens. */
export function formatExtensionsSection(names: string[], problems: string[]): string {
  const running = names.length > 0 ? [names.map(clean).join(', '), UNGUARDED] : []
  return section('Extensions', [...running, ...problems.map(notLoaded)])
}

/** Enough to tell what a skill is for. */
const MAX_PURPOSE = 100

export function formatPackages({ packages, broken }: { packages: InstalledPackage[]; broken: string[] }): string {
  const unreadable = broken.map((name) => `${clean(name)} cannot be read: add it again or remove it`)
  if (packages.length === 0) return [...unreadable, 'No packages installed. Add one with: xsidian-shell add npm:<package>'].join('\n')

  const { offered: chosen } = offered(packages.flatMap((one) => one.skills))
  const { left } = catalog(chosen)

  /** What is said of a skill: what it is for, or why a model is not told of it. */
  const purpose = (skill: Skill) => {
    if (skill.hidden) return 'not offered, it asks to be called by name, which xsidian-shell cannot do yet'
    const winner = chosen.find((one) => one.name === skill.name)!
    if (winner !== skill) return `not offered, ${clean(winner.package)} has one of that name`
    if (left.includes(skill)) return 'not offered, the list of skills is full'
    const text = clean(skill.description)
    return text.length <= MAX_PURPOSE ? text : `${text.slice(0, MAX_PURPOSE - 1)}…`
  }

  const listed = packages.flatMap(({ name, version, skills, extensions }) => [
    `${clean(name)} ${clean(version)}`,
    ...(extensions ? ['  extensions: code that requests and the screen run, with all your permissions'] : []),
    // One installed before, for its code of Pi alone.
    ...(skills.length === 0 && !extensions ? [`  no skills, so nothing of it is used: remove it with xsidian-shell remove ${clean(name)}`] : []),
    ...skills.map((skill) => `  ${clean(skill.name)}: ${purpose(skill)}`),
  ])
  return [...listed, ...unreadable].join('\n')
}

/** Said as a run starts: what its agents are given from packages. */
export const formatOffered = (skills: Skill[], broken: string[]) => offeredLines(skills, broken, 'Skills: ').join('\n')

/** The same, as the screen opens. */
export const formatSkillsSection = (skills: Skill[], broken: string[]) => section('Skills', offeredLines(skills, broken))

function offeredLines(skills: Skill[], broken: string[], label = ''): string[] {
  const { left } = catalog(skills)
  const names = (list: Skill[]) => list.map((skill) => clean(skill.name)).join(', ')

  return [
    skills.length > 0 && `${label}${names(skills.filter((skill) => !left.includes(skill)))}`,
    left.length > 0 && `Too many to list them all, so these are left out: ${names(left)}`,
    broken.length > 0 && `A package cannot be read: ${broken.map(clean).join(', ')}`,
  ].filter((line) => line !== false)
}
