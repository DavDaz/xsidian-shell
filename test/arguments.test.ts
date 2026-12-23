import { expect, test } from 'bun:test'
import { parseCommand } from '../src/adapters/arguments.ts'

test.each([
  [[], { name: 'help' }],
  [['doctor'], { name: 'doctor' }],
  [['ping'], { name: 'ping' }],
  [['add a budgets screen'], { name: 'request', request: 'add a budgets screen' }],
  [['  add a screen  '], { name: 'request', request: 'add a screen' }],
])('reads %p', (positionals, command) => {
  expect(parseCommand(positionals)).toEqual(command as never)
})

// A typo or a forgotten quote must not spend tokens.
test.each([[['doctr']], [['add', 'a', 'screen']], [['doctor', 'now']], [['   ']]])('does not take %p as a request', (positionals) => {
  expect(parseCommand(positionals).name).toBe('unknown')
})
