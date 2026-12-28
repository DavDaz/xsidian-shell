import { expect, test } from 'bun:test'
import { parseCommand, parseInput } from '../src/adapters/arguments.ts'

test.each([
  [[], { name: 'screen' }],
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

test.each([
  ['', { name: 'empty' }],
  ['  \n ', { name: 'empty' }],
  ['/help', { name: 'help' }],
  ['/doctor', { name: 'doctor' }],
  ['  /exit  ', { name: 'exit' }],
  ['/resume', { name: 'resume' }],
  ['/resume budgets', { name: 'resume', feature: 'budgets' }],
  ['/new', { name: 'new' }],
  ['/commit', { name: 'commit' }],
  ['/compact', { name: 'compact' }],
  ['/compact  the names of the tests ', { name: 'compact', focus: 'the names of the tests' }],
  ['/model', { name: 'model' }],
  ['/model  claude sonnet ', { name: 'model', query: 'claude sonnet' }],
  ['add a budgets screen', { name: 'request', request: 'add a budgets screen' }],
  ['  fix this:\nthe total is wrong ', { name: 'request', request: 'fix this:\nthe total is wrong' }],
  // A path is not a command.
  ['/api/users fails with 500', { name: 'request', request: '/api/users fails with 500' }],
])('reads the message %p', (text, input) => {
  expect(parseInput(text)).toEqual(input as never)
})

// Nothing of this may spend tokens.
test.each(['/', '/resum', '/exit now', '/resume a b'])('does not take %p as a command', (text) => {
  expect(parseInput(text)).toEqual({ name: 'unknown', input: text })
})

test.each(['exit', 'help', 'model', 'hola', '/tmp/a.txt'])('does not send the single word %p', (text) => {
  expect(parseInput(text)).toEqual({ name: 'short', input: text })
})

test.each([
  [['add', 'npm:demo'], { name: 'add', source: 'npm:demo' }],
  [['packages'], { name: 'packages' }],
  [['remove', '@me/demo'], { name: 'remove', source: '@me/demo' }],
  [['add a screen to remove packages'], { name: 'request', request: 'add a screen to remove packages' }],
])('reads the commands about packages: %p', (positionals, command) => {
  expect(parseCommand(positionals)).toEqual(command as never)
})

test.each([[['add']], [['remove']], [['add', 'npm:a', 'npm:b']], [['packages', 'demo']]])('does not take %p', (positionals) => {
  expect(parseCommand(positionals).name).toBe('unknown')
})

test.each([
  ['/gentle:status', 'gentle:status', ''],
  ['/my-cmd2  a  "b c" ', 'my-cmd2', 'a  "b c"'],
  ['/deploy\nto staging', 'deploy', 'to staging'],
])('%p runs a command of an extension', (text, command, args) => {
  expect(parseInput(text, ['gentle:status', 'my-cmd2', 'deploy'])).toEqual({ name: 'extension', command, args })
})

test('a command of the screen wins over one of an extension with its name', () => {
  expect(parseInput('/doctor', ['doctor', 'help'])).toEqual({ name: 'doctor' })
  expect(parseInput('/help me', ['help'])).toEqual({ name: 'unknown', input: '/help me' })
})

test('a path is still part of a request, whatever the extensions add', () => {
  expect(parseInput('/api/users fails', ['api'])).toEqual({ name: 'request', request: '/api/users fails' })
  expect(parseInput('/deployed', ['deploy'])).toEqual({ name: 'unknown', input: '/deployed' })
})
