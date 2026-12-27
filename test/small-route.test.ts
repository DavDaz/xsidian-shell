import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync } from 'node:fs'
import { GitHistory } from '../src/adapters/git-history.ts'
import { commitSmall } from '../src/core/commit.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { smallBrief, work } from '../src/core/phases/work.ts'
import { ScriptedModel } from './scripted-model.ts'
import { git, tempRepo, write } from './temp-repo.ts'
import { triageData } from './triage-data.ts'

test('a scripted worker writes a real file, an approved command checks it, and nothing is committed', async () => {
  const root = tempRepo({ 'a.ts': 'a\n' })
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init')
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
  const before = head()

  const load = async () => []
  const project = await GitProject.open(root, load)
  const workspace = new GitWorkspace(project.root, load)
  const asked: string[] = []
  const shell = createShell(project.root, async (command) => (asked.push(command), 'once'))
  const create = { name: 'create_file', input: { path: 'b.ts', content: 'fresh\n' } }
  const report = { name: 'strands_structured_output', input: { done: true, summary: 'Added b', checks: ['test -f b.ts'] } }
  const model = new ScriptedModel((self) => (self.results.length > 0 ? report : create))

  const outcome = await work(
    {
      project,
      worker: createStrandsRunner({ model: 'unused' }, project, model, { workspace, shell }),
      workspace,
      shell,
      verify: [],
      maxTurns: 6,
      retry: async () => true,
      verifier: { runner: createStrandsRunner({ model: 'unused' }, project, model), maxTurns: 6 },
      correct: async () => false,
      onReview: () => {},
      onAttempt: () => {},
    },
    smallBrief({ request: 'add b', context: '', answers: [], explorations: [], triage: triageData() }),
  )

  expect(outcome).toMatchObject({ status: 'verified', files: ['b.ts'] })
  expect(outcome.diff).toContain('+fresh')
  expect(asked).toEqual([])
  expect(head()).toBe(before)
})

test('the worker sees its test fail, and the program runs it again after the change', async () => {
  const root = tempRepo({ 'a.txt': 'old\n' })
  const load = async () => []
  const project = await GitProject.open(root, load)
  const workspace = new GitWorkspace(project.root, load)
  const ran: string[] = []
  const shell = createShell(project.root, async () => 'no', { onRun: (command) => ran.push(command) })
  const red = 'grep -q new a.txt'
  const calls = [
    { name: 'create_file', input: { path: 'a.test.sh', content: `${red}\n` } },
    { name: 'run_command', input: { command: red } },
    { name: 'edit_files', input: { edits: [{ path: 'a.txt', old_text: 'old', new_text: 'new' }] } },
    { name: 'strands_structured_output', input: { done: true, summary: 'Changed a', checks: [], red } },
  ]
  const model = new ScriptedModel((self) => calls[self.results.length] ?? calls.at(-1)!)

  const outcome = await work(
    {
      project,
      worker: createStrandsRunner({ model: 'unused' }, project, model, { workspace, shell }),
      workspace,
      shell,
      verify: [],
      maxTurns: 10,
      retry: async () => false,
      verifier: { runner: createStrandsRunner({ model: 'unused' }, project, model), maxTurns: 6 },
      correct: async () => false,
      onReview: () => {},
      onAttempt: () => {},
    },
    smallBrief({ request: 'say new', context: '', answers: [], explorations: [], triage: triageData() }),
  )

  expect(outcome).toMatchObject({ status: 'verified', testFirst: { command: red }, checks: [{ command: red, status: 'passed' }] })
  // Once for the program, which is told: the worker's own run is shown as its tool call.
  expect(ran).toEqual([red])
})

test('a committed change goes to a new branch with only its files, and runs no hook', async () => {
  const root = tempRepo({ 'a.ts': 'a\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  write(root, '.git/hooks/pre-commit', '#!/bin/sh\ntouch HOOK-RAN\n')
  chmodSync(`${root}/.git/hooks/pre-commit`, 0o755)
  const show = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const main = show('rev-parse', 'main')

  const load = async () => []
  const project = await GitProject.open(root, load)
  const workspace = new GitWorkspace(project.root, load)
  await workspace.create('b.ts', 'fresh\n')
  const outcome = { status: 'verified' as const, summary: '', checks: [], files: await workspace.changes(), diff: '', commit: 'feat: add b' }

  const result = await commitSmall(
    { history: new GitHistory(project.root), offer: async () => ({ kind: 'branch' }), confirm: async () => false },
    outcome,
    'add b',
  )

  expect(result).toMatchObject({ status: 'committed', branch: 'feat/add-b', previous: 'main', skippedHooks: ['pre-commit'] })
  expect([show('branch', '--show-current'), show('status', '--porcelain')]).toEqual(['feat/add-b', ''])
  expect(show('show', '--name-status', '--format=%s', 'HEAD')).toBe('feat: add b\n\nA\tb.ts')
  expect(show('rev-parse', 'main')).toBe(main)
  expect(existsSync(`${root}/HOOK-RAN`)).toBe(false)
})
