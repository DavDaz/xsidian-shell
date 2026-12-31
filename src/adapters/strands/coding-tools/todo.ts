// `todo`, with the actions, rules and texts of the tool of gentle-shell (gentle-pi, MIT). The list is kept in memory.
import { tool } from '@strands-agents/sdk'
import { z } from 'zod'
import { clean } from '../../report.ts'

const STATUSES = ['pending', 'in_progress', 'blocked', 'done', 'dropped'] as const
export type TodoStatus = (typeof STATUSES)[number]

export interface TodoTask {
  id: number
  title: string
  status: TodoStatus
  note?: string
}

/** What models write for a status. */
const ALIASES: Record<string, TodoStatus> = {
  completed: 'done',
  complete: 'done',
  doing: 'in_progress',
  todo: 'pending',
  cancelled: 'dropped',
  canceled: 'dropped',
  abandoned: 'dropped',
}

const input = z.object({ id: z.number().int().optional(), title: z.string(), status: z.string().optional(), note: z.string().optional() })

/** The list as data, for it to outlive the program. */
export const SavedTodo = z.strictObject({
  tasks: z
    .array(z.strictObject({ id: z.number().int(), title: z.string(), status: z.enum(STATUSES), note: z.string().optional() }))
    .refine((tasks) => new Set(tasks.map((task) => task.id)).size === tasks.length, 'an id is repeated'),
  next: z.number().int().positive(),
})
export type SavedTodo = z.infer<typeof SavedTodo>

const tidy = (text: string | undefined) => clean(text ?? '').trim()

function build({ title, status, note }: { title?: string; status?: string; note?: string }, id: number): TodoTask {
  const named = tidy(title)
  if (!named) throw new Error('title is required')

  const written = tidy(status).toLowerCase().replace(/[ -]+/g, '_') || 'pending'
  const known = STATUSES.find((one) => one === written) ?? ALIASES[written]
  if (!known) throw new Error(`unknown status "${status}" (use pending, in_progress, blocked, done, or dropped)`)

  const noted = tidy(note)
  if (known === 'blocked' && !noted) throw new Error('blocked needs a note naming what it waits for')
  return { id, title: named, status: known, ...(noted ? { note: noted } : {}) }
}

const count = (tasks: TodoTask[], status: TodoStatus) => tasks.filter((task) => task.status === status).length
const plural = (amount: number) => `${amount} ${amount === 1 ? 'task' : 'tasks'}`

function summary(tasks: TodoTask[]): string {
  const blocked = count(tasks, 'blocked')
  const dropped = count(tasks, 'dropped')
  return `${plural(tasks.length)} · ${count(tasks, 'done')} done · ${count(tasks, 'in_progress')} in progress${blocked ? ` · ${blocked} blocked` : ''}${dropped ? ` · ${dropped} dropped` : ''}`
}

const line = ({ status, id, title, note }: TodoTask) => `[${status}] #${id} ${title}${note ? ` — ${note}` : ''}`

const DESCRIPTION = [
  'Plan and track multi-step work. Use write to set the whole list, update to move one task, add for a new one, clear to reset, list to read it back.',
  'Use todo only for large tracked work or when the user asks for one; small tasks need none.',
  'Mark a task in_progress before starting it and done right after finishing it; keep exactly one task in_progress.',
  'Prefer write with the complete list whenever the plan changes; keep ids of tasks that already exist.',
  'Never mark a task done while tests fail or the work is partial; add a task for the blocker instead.',
  'Mark a task blocked with a note naming what it waits for only when that is outside the list (a person, another team, an authorization); a prerequisite in the list is ordering, so keep the task pending. Return it to pending once the condition holds.',
  'When the plan changes, mark tasks it made obsolete dropped, never done; dropped tasks no longer count as open.',
].join(' ')

const listed = (tasks: TodoTask[]) => (tasks.length === 0 ? 'No tasks.' : tasks.map(line).join('\n'))

/** `onChange`: given the whole list as text each time it changes. */
export function createTodoList(onChange: (list: string) => void = () => {}) {
  let tasks: TodoTask[] = []
  let next = 1

  const written = (inputs: z.infer<typeof input>[]) => {
    const list: TodoTask[] = []
    // Nothing is changed until every task is accepted.
    let id = next
    for (const one of inputs) {
      const kept = one.id !== undefined && one.id > 0 && !list.some((task) => task.id === one.id) ? one.id : id
      list.push(build(one, kept))
      id = Math.max(id, kept + 1)
    }
    tasks = list
    next = id
    return `Todo list written: ${summary(tasks)}`
  }

  return {
    tasks: (): readonly TodoTask[] => tasks,
    save: (): SavedTodo => ({ tasks: tasks.map((task) => ({ ...task })), next }),
    /** Not told as a change: the list is the one that was left. */
    restore: (saved: SavedTodo): void => {
      // Built again, so one from a file keeps the rules of a task, and all of them before any is taken.
      const list = saved.tasks.map((task) => build(task, task.id))
      tasks = list
      next = Math.max(saved.next, ...list.map((task) => task.id + 1))
    },
    /** What is left to do, as text. Empty when nothing is. */
    open: (): string => tasks.filter((task) => task.status !== 'done' && task.status !== 'dropped').map(line).join('\n'),

    tool: tool({
      name: 'todo',
      description: DESCRIPTION,
      inputSchema: z.object({
        action: z
          .enum(['write', 'add', 'update', 'clear', 'list'])
          .describe('write replaces the whole list; add appends one task; update changes one task by id; clear empties the list; list reports it.'),
        tasks: z
          .array(input)
          .optional()
          .describe('For write: the complete ordered list. Keep the id of tasks that already exist so their history survives; omit it for new ones.'),
        id: z.number().int().optional().describe('Task id for update.'),
        title: z.string().optional().describe('Title for add, or a new title for update.'),
        status: z.string().optional().describe('Status for add or update: pending, in_progress, blocked, done or dropped.'),
        note: z.string().optional().describe('Note for add or update; required for blocked.'),
      }),
      callback: ({ action, tasks: inputs = [], id, title, status, note }) => {
        const changed = (said: string) => {
          onChange(listed(tasks))
          return said
        }
        if (action === 'write') return changed(written(inputs))
        if (action === 'add') {
          const task = build({ title, status, note }, next)
          tasks = [...tasks, task]
          next++
          return changed(`Added #${task.id} ${task.title} (${task.status})`)
        }
        if (action === 'update') {
          const old = tasks.find((task) => task.id === id)
          if (!old) throw new Error(`no task #${id}`)
          if (title === undefined && status === undefined && note === undefined) throw new Error('nothing to update: pass status, title, or note')
          const task = build({ title: title ?? old.title, status: status ?? old.status, note: note ?? old.note }, old.id)
          tasks = tasks.map((one) => (one === old ? task : one))
          return changed(`#${task.id} ${task.title} ${old.status === task.status ? 'updated' : `→ ${task.status}`}`)
        }
        if (action === 'clear') {
          const cleared = tasks.length
          tasks = []
          next = 1
          return changed(`Cleared ${plural(cleared)}`)
        }
        return listed(tasks)
      },
    }),
  }
}

export type TodoList = ReturnType<typeof createTodoList>
