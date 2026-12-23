import { expect, test } from 'bun:test'
import { createAsk, type Prompts } from '../src/adapters/terminal.ts'

const cancelled = Symbol('cancelled')

function fakePrompts(reply: string | symbol) {
  const shown: { kind: 'select' | 'text'; options: any }[] = []
  const prompts = {
    select: async (options: object) => (shown.push({ kind: 'select', options }), reply),
    text: async (options: object) => (shown.push({ kind: 'text', options }), reply),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as Prompts

  return { prompts, shown }
}

test('offers a list when there are options, starting on the recommended one', async () => {
  const { prompts, shown } = fakePrompts('XLSX')

  const answer = await createAsk(true, prompts)({ question: 'Format?', options: ['CSV', 'XLSX'], recommended: 2 })

  expect(answer).toBe('XLSX')
  expect(shown[0]?.kind).toBe('select')
  expect(shown[0]?.options.initialValue).toBe('XLSX')
  expect(shown[0]?.options.options).toEqual([
    { value: 'CSV', label: 'CSV' },
    { value: 'XLSX', label: 'XLSX', hint: 'recommended' },
  ])
})

test('asks for free text without options', async () => {
  const { prompts, shown } = fakePrompts('budgets')

  expect(await createAsk(true, prompts)({ question: 'Which screen?', options: [] })).toBe('budgets')
  expect(shown[0]?.kind).toBe('text')
})

test('gives no answer when the person cancels', async () => {
  expect(await createAsk(true, fakePrompts(cancelled).prompts)({ question: 'q', options: [] })).toBeUndefined()
})

test('does not ask when there is no terminal', async () => {
  const { prompts, shown } = fakePrompts('x')

  expect(await createAsk(false, prompts)({ question: 'q', options: [] })).toBeUndefined()
  expect(shown).toEqual([])
})

test('removes control characters from what it shows', async () => {
  const { prompts, shown } = fakePrompts('a')

  await createAsk(true, prompts)({ question: 'q\u001b[2J', options: ['a\u0007'] })

  expect(shown[0]?.options.message).toBe('q[2J')
  expect(shown[0]?.options.options[0]).toEqual({ value: 'a\u0007', label: 'a' })
})
