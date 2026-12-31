import { describe, expect, test } from 'bun:test'
import { createAskTool, type Ask, type Asked } from '../src/adapters/strands/coding-tools/ask.ts'
import { createTodoList, SavedTodo } from '../src/adapters/strands/coding-tools/todo.ts'

function todo() {
  const list = createTodoList()
  const call = async (input: object) => (await list.tool.invoke(input as never)) as string
  return { list, call }
}

describe('todo', () => {
  test('writes, adds, updates, lists and clears the list', async () => {
    const { list, call } = todo()

    expect(await call({ action: 'write', tasks: [{ title: 'Read' }, { title: 'Write', status: 'in_progress', note: 'tests' }] })).toBe(
      'Todo list written: 2 tasks · 0 done · 1 in progress',
    )
    expect(await call({ action: 'add', title: 'Ship' })).toBe('Added #3 Ship (pending)')
    expect(await call({ action: 'update', id: 1, status: 'completed' })).toBe('#1 Read → done')
    expect(await call({ action: 'update', id: 3, title: 'Ship it' })).toBe('#3 Ship it updated')
    expect(await call({ action: 'list' })).toBe('[done] #1 Read\n[in_progress] #2 Write — tests\n[pending] #3 Ship it')
    expect(list.tasks()).toHaveLength(3)
    expect(await call({ action: 'clear' })).toBe('Cleared 3 tasks')
    expect(await call({ action: 'list' })).toBe('No tasks.')
  })

  test('keeps the ids of tasks written again, and never gives one twice', async () => {
    const { list, call } = todo()
    await call({ action: 'write', tasks: [{ title: 'a' }, { title: 'b' }] })

    await call({ action: 'write', tasks: [{ id: 2, title: 'b' }, { title: 'c' }, { id: 2, title: 'd' }] })

    expect(list.tasks().map((task) => [task.id, task.title])).toEqual([
      [2, 'b'],
      [3, 'c'],
      [4, 'd'],
    ])
  })

  test.each([
    [{ action: 'add' }, 'title is required'],
    [{ action: 'add', title: 'a', status: 'soon' }, 'unknown status "soon"'],
    [{ action: 'add', title: 'a', status: 'blocked' }, 'blocked needs a note'],
    [{ action: 'update', id: 9, status: 'done' }, 'no task #9'],
    [{ action: 'update', id: 1 }, 'nothing to update'],
    [{ action: 'write', tasks: [{ title: 'ok' }, { title: ' ' }] }, 'title is required'],
  ])('refuses %j and keeps the list', async (input, message) => {
    const { list, call } = todo()
    await call({ action: 'add', title: 'kept' })

    await expect(call(input)).rejects.toThrow(message)
    expect(list.tasks()).toEqual([{ id: 1, title: 'kept', status: 'pending' }])
  })

  test('removes what would draw on the screen', async () => {
    const { list, call } = todo()

    await call({ action: 'add', title: 'a\u001b[2J\nb' })

    expect(list.tasks()[0]!.title).toBe('a[2J b')
  })
})

test('a saved list comes back with its ids and the next one, and is not said as a change', async () => {
  const { list, call } = todo()
  await call({ action: 'write', tasks: [{ title: 'a', status: 'done' }, { title: 'b', status: 'blocked', note: 'a key' }, { title: 'c' }] })
  await call({ action: 'write', tasks: [{ id: 1, title: 'a', status: 'done' }, { id: 2, title: 'b', status: 'blocked', note: 'a key' }] })
  const saved = SavedTodo.parse(JSON.parse(JSON.stringify(list.save())))

  const shown: string[] = []
  const next = createTodoList((text) => shown.push(text))
  next.restore(saved)

  expect(shown).toEqual([])
  expect(next.tasks()).toEqual(list.tasks())
  expect(await next.tool.invoke({ action: 'add', title: 'd' } as never)).toBe('Added #4 d (pending)')
  expect(saved.tasks).toHaveLength(2)
})

test('a restored list draws nothing on the screen and gives no id twice', async () => {
  const { list, call } = todo()

  list.restore({ tasks: [{ id: 5, title: 'a\u001b[2J\nb', status: 'pending' }], next: 1 })

  expect(list.tasks()).toEqual([{ id: 5, title: 'a[2J b', status: 'pending' }])
  expect(await call({ action: 'add', title: 'c' })).toBe('Added #6 c (pending)')
})

test('a list that cannot be restored leaves the one in use', async () => {
  const { list, call } = todo()
  await call({ action: 'add', title: 'kept' })

  expect(() => list.restore({ tasks: [{ id: 1, title: 'a', status: 'pending' }, { id: 2, title: ' ', status: 'pending' }], next: 3 })).toThrow('title is required')
  expect(list.tasks()).toEqual([{ id: 1, title: 'kept', status: 'pending' }])
})

const one = { id: 1, title: 'a', status: 'pending' }

test.each([
  ['an unknown field', { tasks: [], next: 1, extra: 1 }],
  ['an unknown field of a task', { tasks: [{ ...one, extra: 1 }], next: 2 }],
  ['an unknown status', { tasks: [{ ...one, status: 'soon' }], next: 2 }],
  ['an id twice', { tasks: [one, one], next: 2 }],
  ['no next id', { tasks: [] }],
])('a saved list with %s is not accepted', (_, saved) => {
  expect(SavedTodo.safeParse(saved).success).toBe(false)
})

const option = (label: string) => ({ label, description: `about ${label}` })
const question = (text: string, more: Partial<Asked> = {}) => ({
  question: text,
  header: 'Pick',
  options: [option('A'), option('B')],
  ...more,
})

function asking(reply: Awaited<ReturnType<Ask>>) {
  const asked: Asked[][] = []
  const tool = createAskTool(async (questions) => (asked.push(questions), reply))
  return { asked, ask: async (input: object) => (await tool.invoke(input as never)) as string }
}

describe('ask_user_question', () => {
  test('gives back what the person chose or typed', async () => {
    const { ask, asked } = asking([{ selected: ['A'] }, { selected: ['A', 'B'] }, { selected: [], typed: 'neither' }])

    const result = await ask({ questions: [question('One?'), question('Two?', { multiSelect: true }), question('Three?')] })

    expect(result).toBe('1. One? — A\n2. Two? — selected: A, B\n3. Three? — (custom) neither')
    expect(asked[0]!.map((one) => one.multiSelect ?? false)).toEqual([false, true, false])
  })

  test('says when the person did not answer', async () => {
    const { ask } = asking(undefined)

    expect(await ask({ questions: [question('One?')] })).toBe('User cancelled the questionnaire')
  })

  test.each([
    ['no question', []],
    ['too many', [1, 2, 3, 4, 5].map((n) => question(`${n}?`))],
    ['one option', [question('One?', { options: [option('A')] })]],
    ['a long header', [question('One?', { header: 'x'.repeat(17) })]],
    ['a long label', [question('One?', { options: [option('x'.repeat(61)), option('B')] })]],
    ['a repeated question', [question('One?'), question('One?')]],
    ['a repeated label', [question('One?', { options: [option('A'), option('A')] })]],
    ['the label of the typed answer', [question('One?', { options: [option('Other'), option('B')] })]],
  ])('refuses %s without asking', async (_, questions) => {
    const { ask, asked } = asking([])

    await expect(ask({ questions })).rejects.toThrow()
    expect(asked).toEqual([])
  })
})

test('says when the list changes, and which tasks are still open', async () => {
  const shown: string[] = []
  const list = createTodoList((text) => shown.push(text))
  const call = async (input: object) => (await list.tool.invoke(input as never)) as string

  await call({ action: 'write', tasks: [{ title: 'Read', status: 'done' }, { title: 'Write' }] })
  await call({ action: 'list' })

  expect(shown).toEqual(['[done] #1 Read\n[pending] #2 Write'])
  expect(list.open()).toBe('[pending] #2 Write')
  await call({ action: 'clear' })
  expect(shown.at(-1)).toBe('No tasks.')
  expect(list.open()).toBe('')
})
