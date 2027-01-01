import { expect, test } from 'bun:test'
import { parseCommand, parseInput } from '../src/adapters/arguments.ts'
import { holdsKey } from '../src/adapters/bedrock-auth.ts'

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
  ['/agents', { name: 'agents' }],
  ['/commands', { name: 'commands' }],
  ['/judge', { name: 'judge' }],
  ['/judge HEAD~2', { name: 'judge', from: 'HEAD~2' }],
  ['/compact', { name: 'compact' }],
  ['/compact  the names of the tests ', { name: 'compact', focus: 'the names of the tests' }],
  ['/autocompact', { name: 'autocompact' }],
  ['/continue', { name: 'continue' }],
  ['/autosave', { name: 'autosave' }],
  ['/autosave  off ', { name: 'autosave', to: 'off' }],
  ['/autocompact  150k ', { name: 'autocompact', at: '150k' }],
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
test.each(['/', '/resum', '/exit now', '/agents now', '/commands now', '/jobs now', '/continue now', '/resume a b', '/judge a b'])('does not take %p as a command', (text) => {
  expect(parseInput(text)).toEqual({ name: 'unknown', input: text })
})

test.each(['exit', 'help', 'model', 'hola', '/tmp/a.txt'])('does not send the single word %p', (text) => {
  expect(parseInput(text)).toEqual({ name: 'short', input: text })
})

test.each([
  [['add', 'npm:demo'], { name: 'add', source: 'npm:demo' }],
  [['packages'], { name: 'packages' }],
  [['remove', '@me/demo'], { name: 'remove', source: '@me/demo' }],
  [['update'], { name: 'update' }],
  [['update', '@me/demo'], { name: 'update', source: '@me/demo' }],
  [['update the docs'], { name: 'request', request: 'update the docs' }],
  [['add a screen to remove packages'], { name: 'request', request: 'add a screen to remove packages' }],
])('reads the commands about packages: %p', (positionals, command) => {
  expect(parseCommand(positionals)).toEqual(command as never)
})

test.each([[['add']], [['remove']], [['add', 'npm:a', 'npm:b']], [['packages', 'demo']], [['update', 'a', 'b']]])('does not take %p', (positionals) => {
  expect(parseCommand(positionals).name).toBe('unknown')
})

test.each([
  [['login'], { name: 'login' }],
  [['login', 'bedrock'], { name: 'login', to: 'bedrock' }],
  [['logout'], { name: 'logout' }],
  [['logout', 'bedrock'], { name: 'logout' }],
  // No argument takes a key, and what was given is not kept to be echoed.
  [['login', 'made-up-key'], { name: 'login', extra: true }],
  [['login', 'bedrock', 'made-up-key'], { name: 'login', extra: true }],
  [['login=made-up'], { name: 'login', extra: true }],
  [['loginmade-up'], { name: 'login', extra: true }],
  [['LOGIN', 'made-up'], { name: 'login', extra: true }],
  [['login made-up', 'more'], { name: 'login', extra: true }],
  [['logout=made-up'], { name: 'logout', extra: true }],
  [['logout', 'made-up'], { name: 'logout', extra: true }],
  // A request in quotes may start with the word.
  [['login is broken on mobile'], { name: 'request', request: 'login is broken on mobile' }],
  [['logout does not clear the session'], { name: 'request', request: 'logout does not clear the session' }],
])('reads the command %p', (positionals, command) => {
  expect(parseCommand(positionals)).toEqual(command as never)
})

test.each([
  ['/login', { name: 'login' }],
  ['/login bedrock', { name: 'login', to: 'bedrock' }],
  ['  /LOGIN Bedrock ', { name: 'login', to: 'bedrock' }],
  ['/logout', { name: 'logout' }],
  ['/logout bedrock', { name: 'logout' }],
  ['/login made-up-key', { name: 'login', extra: true }],
  ['/login bedrock made-up-key', { name: 'login', extra: true }],
  ['/login\nmade-up-key', { name: 'login', extra: true }],
  ['/logout everything', { name: 'logout', extra: true }],
  ['/login=made-up', { name: 'login', extra: true }],
  ['/login:made-up', { name: 'login', extra: true }],
  ['/loginmade-up', { name: 'login', extra: true }],
  ['/LOGIN=made-up', { name: 'login', extra: true }],
  ['/login/made-up', { name: 'login', extra: true }],
  ['/logout=made-up', { name: 'logout', extra: true }],
  ['/logout made-up', { name: 'logout', extra: true }],
  ['/logoutmade-up', { name: 'logout', extra: true }],
])('reads the message %p', (text, input) => {
  expect(parseInput(text)).toEqual(input as never)
})

// Made up, in the shapes of the keys of Amazon Bedrock.
const LONG = 'ABSKQmVkcm9ja0FQSUtleS1tYWRlLXVw'
const SHORT = 'bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29tLz9BY3Rpb24='

test.each([
  LONG,
  SHORT,
  `use ${LONG} for this`,
  `/model ${SHORT}`,
  `/login=${LONG}`,
  'AWS_BEARER_TOKEN_BEDROCK=MadeUpValue0123456789',
  'export AWS_BEARER_TOKEN_BEDROCK="MadeUpValue0123456789"',
  "AWS_BEARER_TOKEN_BEDROCK = 'MadeUpValue0123456789'",
])('%p holds a key', (text) => {
  expect(holdsKey(text)).toBe(true)
})

test.each([
  'what is ABSK?',
  'ABSKshort',
  'rename the branch bedrock-api-key-rotation-and-expiry-handling',
  'bedrock-api-key-<key>',
  'AWS_BEARER_TOKEN_BEDROCK wins over the profile of the configuration',
  'set AWS_BEARER_TOKEN_BEDROCK=<your-bedrock-api-key-goes-here>',
  'set AWS_BEARER_TOKEN_BEDROCK=$KEY',
  'set AWS_BEARER_TOKEN_BEDROCK=your-bedrock-api-key-here',
  'const key = AWS_BEARER_TOKEN_BEDROCK=process.env.BEDROCK_KEY',
  'AWS_BEARER_TOKEN_BEDROCK="${BEDROCK_KEY_OF_THE_TEAM_VAULT}"',
  'AWS_BEARER_TOKEN_BEDROCK=short',
])('%p holds no key', (text) => {
  expect(holdsKey(text)).toBe(false)
})
