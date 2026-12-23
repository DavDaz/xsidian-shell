import { expect, test } from 'bun:test'
import { parseCommand } from '../src/adapters/arguments.ts'

test.each([
  [[], { name: 'help' }],
  [['doctor'], { name: 'doctor' }],
  [['resume'], { name: 'resume' }],
  [['resume', 'budgets'], { name: 'resume', feature: 'budgets' }],
  [['resume the upload'], { name: 'request', request: 'resume the upload' }],
  [['add a budgets screen'], { name: 'request', request: 'add a budgets screen' }],
  [['  add a screen  '], { name: 'request', request: 'add a screen' }],
])('reads %p', (positionals, command) => {
  expect(parseCommand(positionals)).toEqual(command as never)
})

// A typo or a forgotten quote must not spend tokens.
test.each([[['doctr']], [['ping']], [['add', 'a', 'screen']], [['doctor', 'now']], [['resume', 'a', 'b']], [['   ']]])('does not take %p as a request', (positionals) => {
  expect(parseCommand(positionals).name).toBe('unknown')
})
