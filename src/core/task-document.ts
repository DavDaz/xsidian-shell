// The feature document: odd/tasks/<feature>.md, in the order the ODD workflow of gentle-shell reads it.
// It is the only state of a large change, so a person or another tool may edit it.
import { XsidianError } from './errors.ts'
import type { Plan, Triage } from './schemas.ts'

export type TaskStatus = 'pending' | 'in progress' | 'done'

export interface Task {
  id: string
  specs: string[]
  title: string
  files: string[]
  commit: string
  status: TaskStatus
  /** Numbers in the high-risk list. Absent when the task marks none. */
  risks?: number[]
}

export interface TaskDocument {
  /** Undefined when the header names none. */
  branch?: string
  risk?: string
  specs: { id: string; text: string }[]
  tasks: Task[]
}

export interface DocumentInput {
  plan: Plan
  branch: string
  request: string
  /** Commands of the configuration. */
  tests: string[]
  risks: Triage['risks']
  decisions: { question: string; answer: string }[]
  date: string
}

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^()]+\))?!?: \S/

/** Model text on one line, so it cannot add lines or sections to the document. */
function line(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '').trim()
}

/** For text inside backticks. */
function code(text: string): string {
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
  const runner = tests.length > 0 ? tests.map((command) => `\`${code(command)}\``).join(', ') : 'none configured'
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

/** The lines of one `## ` section: where it starts, and where the next one does. */
function section(lines: string[], name: string): { start: number; end: number } | undefined {
  const start = lines.findIndex((text) => text.trim() === `## ${name}`)
  if (start === -1) return undefined
  const next = lines.findIndex((text, index) => index > start && text.startsWith('## '))
  return { start, end: next === -1 ? lines.length : next }
}

function parseTask(text: string): Task {
  const [, id, specs, rest] = /^- (T\d+) \(([^)]*)\) (.*)$/.exec(text) ?? []
  const status = [...(rest ?? '').matchAll(/Status: (pending|in progress|done)\b/g)].at(-1)?.[1]
  if (!id || rest === undefined || !status) throw new XsidianError(`Cannot read this task line of the document:\n${text}`)

  const files = /Files: ((?:`[^`]*`(?:, )?)+)/.exec(rest)?.[1] ?? ''
  const marks = [...rest.matchAll(/ Risk: ((?:item [1-6](?:, )?)+)\./g)].flatMap((match) => itemsIn(match[1]!))
  return {
    ...(marks.length > 0 ? { risks: [...new Set(marks)] } : {}),
    id,
    specs: specs!.split(',').map((spec) => spec.trim()).filter(Boolean),
    title: rest.split(/ (?:Files|Commit|Risk|Route|Status): /)[0]!.replace(/\.$/, ''),
    files: [...files.matchAll(/`([^`]*)`/g)].map((match) => match[1]!),
    commit: /Commit: `([^`]+)`/.exec(rest)?.[1] ?? '',
    status: status as TaskStatus,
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

  return {
    specs,
    branch: /^Branch `([^`]+)`/m.exec(text)?.[1],
    risk: /^Risk: (.*)$/m.exec(text)?.[1],
    tasks,
  }
}

export function nextTask({ tasks }: TaskDocument): Task | undefined {
  return tasks.find((task) => task.status !== 'done')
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
  const marked = text
    .split('\n')
    .map((one) => (one.startsWith(`- ${id} `) ? one.replace(/Status: (pending|in progress)\b/, 'Status: done') : one))
    .join('\n')
  return appendLog(marked, id, entry, date)
}

/** Puts a new plan in place of the specs and tasks, and records what asked for it. */
export function reviseDocument(text: string, plan: Plan, comment: string, date: string): string {
  const lines = text.split('\n')
  const specs = section(lines, 'Specs')
  const tasks = section(lines, 'Tasks')
  if (!specs || !tasks || tasks.start < specs.start) throw new XsidianError('The document needs ## Specs before ## Tasks to be changed.')

  const revised = [...lines.slice(0, specs.start), ...specsAndTasks(plan).split('\n'), '', ...lines.slice(tasks.end)]
  return appendLog(revised.join('\n'), 'change requested', comment, date)
}
