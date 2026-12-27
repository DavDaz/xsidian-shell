// The feature document: odd/tasks/<feature>.md, in the order the ODD workflow of gentle-shell reads it.
// It is the only state of a large change, so a person or another tool may edit it.
import { XsidianError } from './errors.ts'
import type { Plan, Triage } from './schemas.ts'

/** The statuses of gentle-shell. `blocked` waits on something outside the list, `dropped` will not be done. */
export type TaskStatus = 'pending' | 'in progress' | 'blocked' | 'done' | 'dropped'

export interface Task {
  id: string
  specs: string[]
  title: string
  files: string[]
  commit: string
  status: TaskStatus
  /** What a blocked or dropped task says after its status. */
  note?: string
  /** Numbers in the high-risk list. Absent when the task marks none. */
  risks?: number[]
}

export interface TaskDocument {
  /** Undefined when the header names none. */
  branch?: string
  risk?: string
  /** The commands of the header, which check every task. Empty when it names none in this form. */
  tests: string[]
  specs: { id: string; text: string }[]
  tasks: Task[]
  /** The log has a final review of the whole feature after the last task done. */
  reviewed: boolean
}

export interface DocumentInput {
  plan: Plan
  branch: string
  request: string
  /** Commands of the configuration. Without them, the checks of the plan are written. */
  tests: string[]
  risks: Triage['risks']
  decisions: { question: string; answer: string }[]
  date: string
}

export const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^()]+\))?!?: \S/

/** Model text on one line, so it cannot add lines or sections to the document. */
export function line(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '').trim()
}

/** For text inside backticks: a command of the header, as it is written and run. */
export function code(text: string): string {
  return line(text).replaceAll('`', '')
}

/** A file and branch name: lower case letters, digits and dashes. */
export function slug(text: string): string {
  const words = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return words.join('-').slice(0, 40).replace(/-$/, '') || 'feature'
}

function sentence(text: string): string {
  const one = line(text)
  return /[.!?]$/.test(one) ? one : `${one}.`
}

const HEADER = /^(Branch `[^`]+`\. Delivery: one commit per task, never pushed\. Tests: )(none configured|`[^`]+`(?:, `[^`]+`)*)\.$/

/** The commands of the header. A check of the plan that it would change is left out. */
function testRunner(configured: string[], planned: string[]): string {
  const commands = configured.length > 0 ? configured.map(code) : planned.filter((command) => command === code(command))
  return commands.length > 0 ? commands.map((command) => `\`${command}\``).join(', ') : 'none configured'
}

const asItems = (risks: number[]) => [...new Set(risks)].sort().map((item) => `item ${item}`).join(', ')

/** The risk numbers a text names. */
const itemsIn = (text: string) => [...text.matchAll(/\bitem ([1-6])\b/g)].map((match) => Number(match[1]))

function taskLine({ title, specs, files, commit, risks = [] }: Plan['tasks'][number], index: number, total: number): string {
  const known = [...new Set(specs)].filter((spec) => spec <= total)
  const linked = (known.length > 0 ? known : Array.from({ length: total }, (_, i) => i + 1)).map((spec) => `S${spec}`)
  const message = CONVENTIONAL.test(code(commit)) ? code(commit) : `feat: ${code(title)}`

  return [
    `- T${index + 1} (${linked.join(', ')}) ${sentence(title)}`,
    ...(files.length > 0 ? [`Files: ${files.map((file) => `\`${code(file)}\``).join(', ')}.`] : []),
    `Commit: \`${message}\`.`,
    ...(risks.length > 0 ? [`Risk: ${asItems(risks)}.`] : []),
    'Route: inline. Status: pending.',
  ].join(' ')
}

function specsAndTasks({ specs, tasks }: Plan): string {
  return [
    '## Specs',
    ...specs.map((spec, index) => `- S${index + 1}. ${line(spec)}`),
    '',
    '## Tasks',
    ...tasks.map((task, index) => taskLine(task, index, specs.length)),
  ].join('\n')
}

export function renderDocument({ plan, branch, request, tests, risks, decisions, date }: DocumentInput): string {
  const runner = testRunner(tests, plan.checks)
  const risk = risks.map(({ item, reason }) => `item ${item} (${line(reason)})`).join(', ') || 'none'
  const decided = decisions.map(({ question, answer }) => `${line(question)} ${line(answer)}`).join('; ')

  return `${[
    `# ${line(plan.title)}`,
    `Objective: ${sentence(plan.objective)}`,
    `Branch \`${code(branch)}\`. Delivery: one commit per task, never pushed. Tests: ${runner}.`,
    `Risk: ${risk}.`,
    '',
    specsAndTasks(plan),
    '',
    '## Log',
    // The request stays word for word. Indented, none of its lines can start a section.
    `- L1 (${date}, original request): "${request.replace(/\r?\n/g, '\n  ')}"`,
    ...(decided ? [`- L2 (${date}, decisions): ${decided}`] : []),
  ].join('\n')}\n`
}

/** Where the first section starts. */
function headerEnd(lines: string[]): number {
  const found = lines.findIndex((text) => text.startsWith('## '))
  return found === -1 ? lines.length : found
}

/** The lines of one `## ` section: where it starts, and where the next one does. */
function section(lines: string[], name: string): { start: number; end: number } | undefined {
  const start = lines.findIndex((text) => text.trim() === `## ${name}`)
  if (start === -1) return undefined
  const next = lines.findIndex((text, index) => index > start && text.startsWith('## '))
  return { start, end: next === -1 ? lines.length : next }
}

const STATUS = /Status: (pending|in progress|in_progress|blocked|done|dropped)\b/g
/** What follows a status, up to the next field of the line. */
const TAIL = /^.*?(?= (?:Files|Commit|Risk|Route|Status): |\r?$)/

/** The status of a task line: the last one, so a title that names one does not count. */
function statusOf(text: string) {
  const found = [...text.matchAll(STATUS)].at(-1)
  if (!found) return undefined

  const status = found[1]!.replace('_', ' ') as TaskStatus
  const end = found.index + found[0].length
  const tail = status === 'blocked' || status === 'dropped' ? TAIL.exec(text.slice(end))![0] : ''
  const note = tail
    .trim()
    .replace(/\.$/, '')
    .replace(/^:\s*/, '')
    .replace(/^\((.*)\)$/, '$1')
    .replace(/\.$/, '')
  return { status, note, tail, start: found.index, end }
}

function parseTask(text: string): Task {
  const [, id, specs, rest] = /^- (T\d+) \(([^)]*)\) (.*)$/.exec(text) ?? []
  const found = statusOf(rest ?? '')
  if (!id || rest === undefined || !found) throw new XsidianError(`Cannot read this task line of the document:\n${text}`)

  const files = /Files: ((?:`[^`]*`(?:, )?)+)/.exec(rest)?.[1] ?? ''
  const marks = [...rest.matchAll(/ Risk: ((?:item [1-6](?:, )?)+)\./g)].flatMap((match) => itemsIn(match[1]!))
  return {
    ...(marks.length > 0 ? { risks: [...new Set(marks)] } : {}),
    id,
    specs: specs!.split(',').map((spec) => spec.trim()).filter(Boolean),
    title: rest.split(/ (?:Files|Commit|Risk|Route|Status): /)[0]!.replace(/\.$/, ''),
    files: [...files.matchAll(/`([^`]*)`/g)].map((match) => match[1]!),
    commit: /Commit: `([^`]+)`/.exec(rest)?.[1] ?? '',
    status: found.status,
    ...(found.note ? { note: found.note } : {}),
  }
}

export function parseDocument(text: string): TaskDocument {
  const lines = text.split(/\r?\n/)
  const found = section(lines, 'Tasks')
  const tasks = (found ? lines.slice(found.start + 1, found.end) : [])
    // Indented lines are notes under a task.
    .filter((entry) => entry.trim() && !/^\s/.test(entry))
    .map(parseTask)

  if (tasks.length === 0) throw new XsidianError('The document has no tasks under ## Tasks.')
  const repeated = tasks.find((task, index) => tasks.findIndex((other) => other.id === task.id) !== index)
  if (repeated) throw new XsidianError(`The document has ${repeated.id} twice.`)

  const listed = section(lines, 'Specs')
  const specs = (listed ? lines.slice(listed.start + 1, listed.end) : []).flatMap((entry) => {
    const [, id, spec] = /^- (S\d+)[.:]?\s+(.*)$/.exec(entry) ?? []
    return id ? [{ id, text: spec! }] : []
  })

  const header = lines.slice(0, headerEnd(lines))
  const runner = header.flatMap((entry) => HEADER.exec(entry)?.[2] ?? [])[0] ?? ''

  return {
    tests: [...runner.matchAll(/`([^`]+)`/g)].map((match) => match[1]!),
    specs,
    branch: /^Branch `([^`]+)`/m.exec(text)?.[1],
    risk: /^Risk: (.*)$/m.exec(text)?.[1],
    tasks,
    reviewed: logEntries(lines).findLast((entry) => entry.label)?.label === FINAL_REVIEW,
  }
}

const FINAL_REVIEW = 'final review'
/** The entries a task or the final review leave. The others are written by the person or about the plan. */
const LOG_LABEL = /^(?:- )?L\d+ \([^)]*, (T\d+|final review)\)/

/** The lines of the log, each with the task or review that wrote it. Indented lines go with the entry above. */
function logEntries(lines: string[]): { at: number; label?: string }[] {
  const found = section(lines, 'Log')
  if (!found) return []

  let label: string | undefined
  return lines.slice(found.start + 1, found.end).map((text, index) => {
    if (!/^\s/.test(text)) label = LOG_LABEL.exec(text)?.[1]
    return { at: found.start + 1 + index, label }
  })
}

/** The document without what its tasks logged, which is what their workers said of their own work. */
export function withoutTaskEntries(text: string): string {
  const lines = text.split(/\r?\n/)
  const dropped = new Set(logEntries(lines).flatMap(({ at, label }) => (label && label !== FINAL_REVIEW ? [at] : [])))
  return lines.filter((_, index) => !dropped.has(index)).join('\n')
}

/** The first task still open. `aside` names those left for another run. */
export function nextTask({ tasks }: TaskDocument, aside?: ReadonlySet<string>): Task | undefined {
  return tasks.find((task) => task.status !== 'done' && task.status !== 'dropped' && !aside?.has(task.id))
}

/**
 * The risks a task has to be checked for, or undefined when it needs no check. A risk of
 * the header that no task marks, or one written by hand, applies to every task.
 */
export function risksOf({ risk, tasks }: TaskDocument, task: Task): string | undefined {
  const header = risk && !/^none\b/i.test(risk) ? risk : undefined
  const marked = new Set(tasks.flatMap((other) => other.risks ?? []))
  const named = itemsIn(header ?? '')
  if (header && (named.length === 0 || named.some((item) => !marked.has(item)))) return header

  if (!task.risks) return undefined
  return header ? `${asItems(task.risks)} of: ${header}` : asItems(task.risks)
}

/** The risks of the whole feature, or undefined when it has none. */
export function featureRisk({ risk, tasks }: TaskDocument): string | undefined {
  const header = risk && !/^none\b/i.test(risk) ? risk : undefined
  const named = new Set(itemsIn(header ?? ''))
  const marked = tasks.flatMap((task) => (task.status === 'dropped' ? [] : (task.risks ?? []))).filter((item) => !named.has(item))
  return [header, marked.length > 0 && asItems(marked)].filter(Boolean).join(', ') || undefined
}

/** What the whole feature has to meet: its specs, without those only dropped tasks cover. */
export function featureRequirements({ specs, tasks }: TaskDocument): { id: string; text: string }[] {
  const covering = (id: string) => tasks.filter((task) => task.specs.includes(id))
  const wanted = specs.filter(({ id }) => {
    const covered = covering(id)
    return covered.length === 0 || covered.some((task) => task.status !== 'dropped')
  })
  if (wanted.length > 0) return wanted
  return tasks.filter((task) => task.status !== 'dropped').map(({ id, title }) => ({ id, text: title }))
}

/** Records the final review in the log, which is how a later run knows it was made. */
export function closeReview(text: string, entry: string, date: string): string {
  return appendLog(text, FINAL_REVIEW, entry, date)
}

function appendLog(text: string, label: string, entry: string, date: string): string {
  const lines = text.replace(/\n+$/, '').split('\n')
  if (!section(lines, 'Log')) lines.push('', '## Log')
  const { start, end } = section(lines, 'Log')!
  const numbers = lines.slice(start, end).map((one) => Number(/^(?:- )?L(\d+)\b/.exec(one)?.[1] ?? 0))

  let at = end
  while (at > start + 1 && !lines[at - 1]!.trim()) at--
  lines.splice(at, 0, `- L${Math.max(0, ...numbers) + 1} (${date}, ${label}): ${line(entry)}`)
  return `${lines.join('\n')}\n`
}

/** Marks the task done and says why in the log. Everything else stays as it was. */
export function completeTask(text: string, id: string, entry: string, date: string): string {
  let waited = ''
  const marked = text
    .split('\n')
    .map((one) => {
      const found = one.startsWith(`- ${id} `) ? statusOf(one) : undefined
      if (!found || found.status === 'done' || found.status === 'dropped') return one

      // What a blocked task waited for belongs to the log once it is done.
      if (found.note) waited = ` It was blocked: ${found.note}.`
      const after = one.slice(found.end + found.tail.length)
      return `${one.slice(0, found.start)}Status: done${found.tail.endsWith('.') ? '.' : ''}${after}`
    })
    .join('\n')
  return appendLog(marked, id, `${entry}${waited}`, date)
}

/** Puts a new plan in place of the specs, tasks and checks, and records what asked for it. */
export function reviseDocument(text: string, plan: Plan, comment: string, date: string, configured: string[] = []): string {
  const runner = testRunner(configured, plan.checks)
  const lines = text.split('\n')
  const header = headerEnd(lines)
  for (let index = 0; index < header; index++) lines[index] = lines[index]!.replace(HEADER, (_, before) => `${before}${runner}.`)
  const specs = section(lines, 'Specs')
  const tasks = section(lines, 'Tasks')
  if (!specs || !tasks || tasks.start < specs.start) throw new XsidianError('The document needs ## Specs before ## Tasks to be changed.')

  const revised = [...lines.slice(0, specs.start), ...specsAndTasks(plan).split('\n'), '', ...lines.slice(tasks.end)]
  return appendLog(revised.join('\n'), 'change requested', comment, date)
}

/** Puts another command in place of one of the header that fails before any change. */
export function replaceCheck(text: string, from: string, to: string, unstartable: boolean, date: string): string {
  const lines = text.split(/\r?\n/)
  const header = headerEnd(lines)
  for (let index = 0; index < header; index++) {
    lines[index] = lines[index]!.replace(HEADER, (_, before: string, runner: string) => {
      const commands = [...runner.matchAll(/`([^`]+)`/g)].map((match) => (match[1] === from ? to : match[1]!))
      return `${before}${commands.map((command) => `\`${command}\``).join(', ')}.`
    })
  }
  const cause = unstartable ? 'could not start' : 'already failed before the change'
  return appendLog(lines.join('\n'), 'check changed', `\`${from}\` ${cause}, \`${to}\` runs instead.`, date)
}
