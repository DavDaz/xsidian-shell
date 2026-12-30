import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsConversation, createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { TaskDocuments } from '../src/adapters/task-documents.ts'
import { createChat } from '../src/core/chat.ts'
import { resumeLarge, startLarge, type LargeDependencies, type Next } from '../src/core/large.ts'
import { renderDocument } from '../src/core/task-document.ts'
import { ScriptedModel } from './scripted-model.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'
import { triageData } from './triage-data.ts'

const show = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

test('one run does the first task, resume does the rest: a commit each, nothing pushed, no hook run', async () => {
  const remote = tempDirectory()
  git(remote, 'init', '--bare')
  const root = tempRepo({ 'a.ts': 'a\n', '.gitignore': '.xsidian-shell/\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  git(root, 'remote', 'add', 'origin', remote)
  git(root, 'push', '--quiet', 'origin', 'main')
  for (const name of ['pre-commit', 'post-commit', 'post-checkout']) {
    write(root, `.git/hooks/${name}`, '#!/bin/sh\ntouch HOOK-RAN\n')
    chmodSync(`${root}/.git/hooks/${name}`, 0o755)
  }
  const remoteBefore = show(remote, 'show-ref')
  const mainBefore = show(root, 'rev-parse', 'main')

  const planned = {
    feature: 'two files',
    title: 'Two files',
    objective: 'Add two files.',
    specs: ['Both files exist'],
    // Its program is not there, as with a virtual environment nobody made.
    checks: ['.venv/bin/check a.ts'],
    tasks: ['one', 'two'].map((name) => ({ title: `Add ${name}`, specs: [1], files: [`${name}.ts`], commit: `feat: add ${name}` })),
  }
  const planner = new ScriptedModel(() => ({ name: 'strands_structured_output', input: planned }))
  // Each worker takes two turns: it creates its file, then reports.
  const worker = new ScriptedModel((self) => {
    const name = self.turns <= 2 ? 'one' : 'two'
    return self.turns % 2 === 1
      ? { name: 'create_file', input: { path: `${name}.ts`, content: `${name}\n` } }
      : { name: 'strands_structured_output', input: { done: true, summary: `Added ${name}`, checks: [`test -f ${name}.ts`] } }
  })

  const verifier = new ScriptedModel(() => {
    throw new Error('No task carries a risk')
  })

  async function dependencies(goOn: boolean): Promise<LargeDependencies> {
    const load = async () => []
    const project = await GitProject.open(root, load)
    const workspace = new GitWorkspace(project.root, load)
    const shell = createShell(project.root, async () => 'once')
    return {
      project,
      planner: createStrandsRunner({ model: 'unused' }, project, planner),
      worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
      workspace,
      shell,
      history: new GitHistory(project.root),
      documents: new TaskDocuments(project.root),
      verify: [],
      limits: { planTurns: 4, workTurns: 6 },
      interactive: true,
      today: '2026-12-23',
      review: async () => ({ kind: 'approve' }),
      confirm: async () => goOn,
      next: async () => ({ kind: goOn ? 'continue' : 'stop' }),
      onChange: () => {},
      retry: async () => true,
      leftovers: async () => 'stop',
      blocked: async () => 'stop',
      newCommand: async () => 'test -f a.ts',
      verifier: { runner: createStrandsRunner({ model: 'unused' }, project, verifier), maxTurns: 6 },
      correct: async () => false,
      onStep: () => {},
      onTask: () => {},
      onBaseline: () => {},
      onFinal: () => {},
    }
  }

  const first = await startLarge(await dependencies(false), {
    request: 'add two files',
    context: '',
    answers: [],
    explorations: [],
    triage: triageData({ resumable: false }),
  })
  expect(first).toMatchObject({ status: 'paused', feature: 'two-files', skippedHooks: ['pre-commit', 'post-commit'] })

  const second = await resumeLarge(await dependencies(true))

  expect(second.status).toBe('finished')
  expect(show(root, 'log', '--reverse', '--format=%s', 'main..HEAD').split('\n')).toEqual([
    'docs(odd): plan two-files',
    'docs(odd): change the checks of two-files',
    'feat: add one',
    'feat: add two',
  ])
  expect(show(root, 'show', '--name-only', '--format=', 'HEAD~1').split('\n')).toEqual(['odd/tasks/two-files.md', 'one.ts'])
  expect([show(root, 'branch', '--show-current'), show(root, 'status', '--porcelain')]).toEqual(['feat/two-files', ''])
  expect(show(root, 'show', 'HEAD:odd/tasks/two-files.md')).toContain('verified with `test -f a.ts`')
  expect([show(root, 'rev-parse', 'main'), show(remote, 'show-ref')]).toEqual([mainBefore, remoteBefore])
  expect(existsSync(`${root}/HOOK-RAN`)).toBe(false)
})

test('resume reviews what was left in a risky task, and commits only what is approved', async () => {
  const guard = 'export function read(user) {\n  if (!user.admin) throw new Error("no")\n  return "data"\n}\n'
  const planned = { plan: { feature: 'reads', title: 'Reads', objective: 'Rename the read.', specs: ['Only admins can read'], checks: [], tasks: [{ title: 'Rename', specs: [1], files: ['a.ts'], commit: 'refactor: rename', risks: [2] }] }, branch: 'feat/reads', request: 'rename the read', tests: [], risks: [{ item: 2, reason: 'permissions' }], decisions: [], date: '2026-12-23' }
  const root = tempRepo({ 'a.ts': guard, 'odd/tasks/reads.md': renderDocument(planned) })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/feat/reads')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  write(root, 'a.ts', guard.replace('  if (!user.admin) throw new Error("no")\n', ''))
  const head = show(root, 'rev-parse', 'HEAD')

  const worker = new ScriptedModel(() => {
    throw new Error('The worker is not needed')
  })
  async function run(severity: 'blocker' | 'advisory') {
    const verifier = new ScriptedModel((self) =>
      self.turns % 2 === 1
        ? { name: 'read_file', input: { path: 'a.ts' } }
        : {
            name: 'strands_structured_output',
            input: {
              requirements: [{ id: 'S1', verdict: 'met', reason: 'seen' }],
              findings: [{ file: 'a.ts', problem: 'The admin check was removed', failingCase: 'Anyone reads', severity }],
            },
          },
    )
    const load = async () => []
    const project = await GitProject.open(root, load)
    const workspace = new GitWorkspace(project.root, load)
    const shell = createShell(project.root, async () => 'once')
    const result = await resumeLarge({
      project,
      planner: createStrandsRunner({ model: 'unused' }, project, worker),
      worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
      verifier: { runner: createStrandsRunner({ model: 'unused' }, project, verifier), maxTurns: 6 },
      workspace,
      shell,
      history: new GitHistory(project.root),
      documents: new TaskDocuments(project.root),
      verify: ['true'],
      limits: { planTurns: 4, workTurns: 6 },
      interactive: true,
      today: '2026-12-23',
      review: async () => ({ kind: 'approve' }),
      confirm: async () => false,
      next: async () => ({ kind: 'stop' }),
      onChange: () => {},
      retry: async () => false,
      correct: async () => false,
      leftovers: async () => 'check',
      blocked: async () => 'stop',
      newCommand: async () => undefined,
      onStep: () => {},
      onTask: () => {},
      onBaseline: () => {},
      onFinal: () => {},
    })
    return { result, seen: verifier.results }
  }

  const refused = await run('blocker')
  expect(refused.result.status).toBe('failed')
  expect(refused.seen[0]).toContain('return "data"')
  expect(show(root, 'rev-parse', 'HEAD')).toBe(head)

  const accepted = await run('advisory')
  expect(accepted.result.status).toBe('finished')
  expect(show(root, 'log', '-2', '--format=%s')).toBe('docs(odd): review reads\nrefactor: rename')
})

test('resume finishes a document marked by gentle-shell, leaving alone what is dropped or blocked', async () => {
  const document = `# Notes
Objective: Add notes.
Branch \`feat/notes\`. Delivery: one commit per task, never pushed. Tests: \`test -f a.ts\`.
Risk: none.

## Specs
- S1. The files exist

## Tasks
- T1 (S1) Add one. Commit: \`feat: add one\`. Route: inline. Status: done.
- T2 (S1) Add two. Commit: \`feat: add two\`. Route: inline. Status: dropped (L2).
- T3 (S1) Add three. Files: \`three.ts\`. Commit: \`feat: add three\`. Route: inline. Status: blocked: waits for the key.
- T4 (S1) Add four. Files: \`four.ts\`. Commit: \`feat: add four\`. Route: inline. Status: in_progress.

## Log
- L1 (2026-12-23, original request): "add notes"
- L2 (2026-12-23, change): "drop two"
`
  const root = tempRepo({ 'a.ts': 'a\n', 'odd/tasks/notes.md': document })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/feat/notes')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')

  const unused = new ScriptedModel(() => {
    throw new Error('Neither a plan nor a review is needed')
  })
  // Each task takes two turns: the worker creates its file, then reports.
  const worker = new ScriptedModel((self) => {
    const name = self.turns <= 2 ? 'four' : 'three'
    return self.turns % 2 === 1
      ? { name: 'create_file', input: { path: `${name}.ts`, content: `${name}\n` } }
      : { name: 'strands_structured_output', input: { done: true, summary: `Added ${name}`, checks: [] } }
  })

  async function run(choice: 'start' | 'skip') {
    const load = async () => []
    const project = await GitProject.open(root, load)
    const workspace = new GitWorkspace(project.root, load)
    const shell = createShell(project.root, async () => 'once')
    return resumeLarge({
      project,
      planner: createStrandsRunner({ model: 'unused' }, project, unused),
      worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
      verifier: { runner: createStrandsRunner({ model: 'unused' }, project, unused), maxTurns: 6 },
      workspace,
      shell,
      history: new GitHistory(project.root),
      documents: new TaskDocuments(project.root),
      verify: [],
      limits: { planTurns: 4, workTurns: 6 },
      interactive: true,
      today: '2026-12-24',
      review: async () => ({ kind: 'approve' }),
      confirm: async () => true,
      next: async () => ({ kind: 'continue' }),
      onChange: () => {},
      retry: async () => false,
      correct: async () => false,
      leftovers: async () => 'stop',
      blocked: async () => choice,
      newCommand: async () => undefined,
      onStep: () => {},
      onTask: () => {},
      onBaseline: () => {},
      onFinal: () => {},
    })
  }

  const first = await run('skip')
  expect([first.status, first.reason]).toEqual(['paused', 'Still blocked: T3 (waits for the key).'])

  expect((await run('start')).status).toBe('finished')

  expect(show(root, 'log', '--reverse', '--format=%s').split('\n')).toEqual(['init', 'feat: add four', 'feat: add three'])
  expect(existsSync(`${root}/two.ts`)).toBe(false)
  const left = show(root, 'show', 'HEAD:odd/tasks/notes.md')
  expect(left).toContain('Status: dropped (L2).')
  expect(left).toContain('Commit: `feat: add three`. Route: inline. Status: done.')
  expect(left).toContain('It was blocked: waits for the key.')
  expect(show(root, 'status', '--porcelain')).toBe('')
})

test('the final review sees what every task committed, not the document', async () => {
  const task = (name: string) => ({ title: `Add ${name}`, specs: [1], files: [`${name}.ts`], commit: `feat: add ${name}`, risks: [2] })
  const planned = { feature: 'pair', title: 'Pair', objective: 'Add two.', specs: ['Both exist'], checks: [], tasks: [task('one'), task('two')] }
  const root = tempRepo({ 'a.ts': 'a\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')

  const planner = new ScriptedModel(() => ({ name: 'strands_structured_output', input: planned }))
  const worker = new ScriptedModel((self) => {
    const name = self.turns <= 2 ? 'one' : 'two'
    return self.turns % 2 === 1
      ? { name: 'create_file', input: { path: `${name}.ts`, content: `export const ${name} = 1\n` } }
      : { name: 'strands_structured_output', input: { done: true, summary: `Added ${name}`, checks: [] } }
  })
  const prompts: string[] = []
  const verifier = new ScriptedModel(() => ({
    name: 'strands_structured_output',
    input: { requirements: [{ id: 'S1', verdict: 'met', reason: 'seen' }], findings: [] },
  }))

  const load = async () => []
  const project = await GitProject.open(root, load)
  const workspace = new GitWorkspace(project.root, load)
  const shell = createShell(project.root, async () => 'once')
  const reviewer = createStrandsRunner({ model: 'unused' }, project, verifier)
  const result = await startLarge(
    {
      project,
      planner: createStrandsRunner({ model: 'unused' }, project, planner),
      worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
      verifier: {
        runner: { run: (request) => (prompts.push(request.prompt), reviewer.run(request)) },
        maxTurns: 6,
      },
      workspace,
      shell,
      history: new GitHistory(project.root),
      documents: new TaskDocuments(project.root),
      verify: ['test -f a.ts'],
      limits: { planTurns: 4, workTurns: 6 },
      interactive: true,
      today: '2026-12-27',
      review: async () => ({ kind: 'approve' }),
      next: async () => ({ kind: 'continue' }),
      onChange: () => {},
      confirm: async () => true,
      retry: async () => false,
      correct: async () => false,
      leftovers: async () => 'stop',
      blocked: async () => 'stop',
      newCommand: async () => undefined,
      onStep: () => {},
      onTask: () => {},
      onBaseline: () => {},
      onFinal: () => {},
    },
    { request: 'add two files', context: '', answers: [], explorations: [], triage: triageData({ resumable: false }) },
  )

  expect(result.status).toBe('finished')
  const last = prompts.at(-1)!
  expect(last).toContain('Files changed:\none.ts\ntwo.ts\n')
  for (const part of ['+export const one = 1', '+export const two = 1']) expect(last).toContain(part)
  expect(last).not.toContain('+++ b/odd/tasks/pair.md')
  expect(show(root, 'log', '-1', '--format=%s')).toBe('docs(odd): review pair')
  expect(show(root, 'status', '--porcelain')).toBe('')
})

test('a change asked in the middle, and another once finished, redo only the task it affects', async () => {
  const root = tempRepo({ 'a.ts': 'a\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')

  const task = (name: string) => ({ title: `Add ${name}`, specs: [name === 'one' ? 1 : 2], files: [`${name}.ts`], commit: `feat: add ${name}` })
  const planned = { feature: 'pair', title: 'Pair', objective: 'Add two.', specs: ['one.ts says one', 'two.ts says two'], checks: [], tasks: [task('one'), task('two')] }
  const rewrite = (word: string) => ({
    specs: [{ id: 'S1', text: `one.ts says ${word}` }],
    tasks: [{ id: 'T1', title: `Say ${word}`, specs: [1], files: ['one.ts'], commit: `feat: say ${word}` }],
    drop: [],
  })
  const answers = [planned, rewrite('uno'), rewrite('ein')]
  const planner = new ScriptedModel((self) => ({ name: 'strands_structured_output', input: answers[self.turns - 1]! }))

  const report = { name: 'strands_structured_output', input: { done: true, summary: 'Done', checks: [] } }
  const create = (name: string) => ({ name: 'create_file', input: { path: `${name}.ts`, content: `${name}\n` } })
  const say = (from: string, to: string) => ({ name: 'edit_files', input: { edits: [{ path: 'one.ts', old_text: from, new_text: to }] } })
  // T1, then T1 again after the first change, T2, and T1 once more after the second.
  const calls = [create('one'), report, say('one', 'uno'), report, create('two'), report, say('uno', 'ein'), report]
  const worker = new ScriptedModel((self) => calls[self.turns - 1]!)
  const unused = new ScriptedModel(() => {
    throw new Error('No task carries a risk')
  })

  const shown: string[][] = []
  async function dependencies(...nexts: Next[]): Promise<LargeDependencies> {
    const load = async () => []
    const project = await GitProject.open(root, load)
    const workspace = new GitWorkspace(project.root, load)
    const shell = createShell(project.root, async () => 'once')
    return {
      project,
      planner: createStrandsRunner({ model: 'unused' }, project, planner),
      worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
      verifier: { runner: createStrandsRunner({ model: 'unused' }, project, unused), maxTurns: 6 },
      workspace,
      shell,
      history: new GitHistory(project.root),
      documents: new TaskDocuments(project.root),
      verify: [],
      limits: { planTurns: 4, workTurns: 6 },
      interactive: true,
      today: '2026-12-28',
      review: async () => ({ kind: 'approve' }),
      confirm: async () => true,
      next: async () => nexts.shift()!,
      onChange: (lines) => shown.push(lines),
      retry: async () => false,
      correct: async () => false,
      leftovers: async () => 'stop',
      blocked: async () => 'stop',
      newCommand: async () => undefined,
      onStep: () => {},
      onTask: () => {},
      onBaseline: () => {},
      onFinal: () => {},
    }
  }

  const first = await startLarge(await dependencies({ kind: 'change', comment: 'say uno' }, { kind: 'continue' }), {
    request: 'add two files',
    context: '',
    answers: [],
    explorations: [],
    triage: triageData({ resumable: false }),
  })
  expect(first.status).toBe('finished')

  const second = await resumeLarge(await dependencies({ kind: 'change', comment: 'say ein' }), 'pair')

  expect(second.status).toBe('finished')
  expect(show(root, 'log', '--reverse', '--format=%s', 'main..HEAD').split('\n')).toEqual([
    'docs(odd): plan pair',
    'feat: add one',
    'docs(odd): change the plan of pair',
    'feat: say uno',
    'feat: add two',
    'docs(odd): change the plan of pair',
    'feat: say ein',
  ])
  expect([readFileSync(`${root}/one.ts`, 'utf8'), show(root, 'status', '--porcelain')]).toEqual(['ein\n', ''])
  const document = show(root, 'show', 'HEAD:odd/tasks/pair.md')
  expect(document).toContain('- S1. one.ts says ein')
  expect(document).toContain('change requested): "say uno"')
  expect(document).toContain('plan changed): S1 rewritten; T1 reopened')
  expect(shown).toHaveLength(2)
})

test('a conversation turns a large task into a plan, does it and goes on knowing what happened', async () => {
  const root = tempRepo({ 'a.ts': 'a\n', '.gitignore': '.xsidian-shell/\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')

  const planned = {
    feature: 'two files',
    title: 'Two files',
    objective: 'Add two files.',
    specs: ['Both files exist'],
    checks: ['test -f a.ts'],
    tasks: ['one', 'two'].map((name) => ({ title: `Add ${name}`, specs: [1], files: [`${name}.ts`], commit: `feat: add ${name}` })),
  }
  const planner = new ScriptedModel(() => ({ name: 'strands_structured_output', input: planned }))
  const worker = new ScriptedModel((self) => {
    const name = self.turns <= 2 ? 'one' : 'two'
    return self.turns % 2 === 1
      ? { name: 'create_file', input: { path: `${name}.ts`, content: `${name}\n` } }
      : { name: 'strands_structured_output', input: { done: true, summary: `Added ${name}`, checks: [] } }
  })
  const answered = (summary: string, extra: object = {}) => ({ done: true, summary, checks: [], commit: '', risks: [], ...extra })
  const talker = new ScriptedModel((self) => ({
    name: 'strands_structured_output',
    input: self.turns === 1 ? answered('It takes days.', { large: { summary: 'Add two files.', risks: [] } }) : answered('Both are there.'),
  }))

  const load = async () => []
  const project = await GitProject.open(root, load)
  const workspace = new GitWorkspace(project.root, load)
  const shell = createShell(project.root, async () => 'once')
  const history = new GitHistory(project.root)
  const verifier = { runner: createStrandsRunner({ model: 'unused' }, project, planner), maxTurns: 6 }
  const large: LargeDependencies = {
    project,
    planner: createStrandsRunner({ model: 'unused' }, project, planner),
    worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
    workspace,
    shell,
    history,
    documents: new TaskDocuments(project.root),
    verify: [],
    limits: { planTurns: 4, workTurns: 6 },
    interactive: true,
    today: '2026-12-28',
    review: async () => ({ kind: 'approve' }),
    confirm: async () => true,
    next: async () => ({ kind: 'continue' }),
    onChange: () => {},
    retry: async () => true,
    leftovers: async () => 'stop',
    blocked: async () => 'stop',
    newCommand: async () => undefined,
    verifier,
    correct: async () => false,
    onStep: () => {},
    onTask: () => {},
    onBaseline: () => {},
    onFinal: () => {},
  }
  const conversation = createStrandsConversation({ model: 'unused' }, () => [], talker)
  const chat = createChat({ conversation, project, workspace, history, tasks: () => '' })
  const run = {
    shell,
    verify: [],
    maxTurns: 6,
    retry: async () => true,
    newCommand: async () => undefined,
    onBaseline: () => {},
    onStep: () => {},
    verifier,
    correct: async () => false,
    offerPlan: async () => 'plan' as const,
    large: (input: Parameters<typeof startLarge>[1], signal: AbortSignal) => startLarge({ ...large, signal }, input),
  }

  const first = await chat.say('add two files', run)

  expect(first.large).toMatchObject({ status: 'finished', feature: 'two-files' })
  expect(show(root, 'log', '--reverse', '--format=%s', 'main..HEAD').split('\n')).toEqual(['docs(odd): plan two-files', 'feat: add one', 'feat: add two'])
  expect(show(root, 'show', 'HEAD:odd/tasks/two-files.md')).toContain('"add two files"')

  const second = await chat.say('did it work?', run)

  expect(second).toMatchObject({ status: 'unchanged', summary: 'Both are there.' })
  expect(JSON.stringify(talker.sent.at(-1))).toContain('odd/tasks/two-files.md')
})
