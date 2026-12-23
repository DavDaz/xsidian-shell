import { expect, test } from 'bun:test'
import { createApprove, createAsk, type ApprovePrompts, type Prompts } from '../src/adapters/terminal.ts'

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
  expect(shown[0]?.options.options[0]).toEqual({ value: 'a\u0007', label: 'a', hint: 'recommended' })
})

function fakeConfirm(reply: boolean | symbol) {
  const shown: any[] = []
  const prompts = {
    confirm: async (options: object) => (shown.push(options), reply),
    isCancel: (value: unknown) => value === cancelled,
  } as unknown as ApprovePrompts

  return { prompts, shown }
}

test('approves a command only on an explicit yes, with no as the default', async () => {
  const { prompts, shown } = fakeConfirm(true)

  expect(await createApprove(true, prompts)('npm test')).toBe(true)
  expect(shown[0].initialValue).toBe(false)
  expect(shown[0].message).toContain('npm test')
  expect(await createApprove(true, fakeConfirm(false).prompts)('npm test')).toBe(false)
  expect(await createApprove(true, fakeConfirm(cancelled).prompts)('npm test')).toBe(false)
})

test('does not approve without a terminal', async () => {
  const { prompts, shown } = fakeConfirm(true)

  expect(await createApprove(false, prompts)('rm x')).toBe(false)
  expect(shown).toEqual([])
})

test('shows hidden characters escaped instead of removing them', async () => {
  const { prompts, shown } = fakeConfirm(true)

  await createApprove(true, prompts)('echo a\r\u001b[2K\u202e\ncat\tx')

  expect(shown[0].message).toContain('echo a\\u{d}\\u{1b}[2K\\u{202e}\ncat\tx')
})

test('recommends the first option when none is given, so there is always a default', async () => {
  const { prompts, shown } = fakePrompts('a')

  await createAsk(true, prompts)({ question: 'q', options: ['a', 'b'] })

  expect(shown[0]?.options.options).toEqual([
    { value: 'a', label: 'a', hint: 'recommended' },
    { value: 'b', label: 'b' },
  ])
})
