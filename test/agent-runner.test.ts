import { expect, test } from 'bun:test'
import { writingRule } from '../src/core/agent-runner.ts'

const read = (path = 'src/a.ts') => ({ name: 'read_file', input: { path } })
const edit = { name: 'edit_files', input: {} }

test('reads as long as it likes when no turn is set to write by', () => {
  expect(writingRule({})(50, read())).toBeUndefined()
})

test('refuses reading once the turns to write by are past, until it tries to edit', () => {
  const refused = writingRule({ writeBy: 2 })

  expect(refused(2, read())).toBeUndefined()
  expect(refused(3, read())).toContain('make the change')
  expect(refused(4, edit)).toBeUndefined()
  expect(refused(5, read())).toBeUndefined()
})

test('reads what did not fit in the prompt for as many turns again', () => {
  const refused = writingRule({ writeBy: 2, unread: ['./src/big.ts'] })

  expect(refused(3, read('src/big.ts'))).toBeUndefined()
  expect(refused(3, read('src/other.ts'))).toContain('make the change')
  expect(refused(5, read('src/big.ts'))).toContain('make the change')
})
