import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync } from 'node:fs'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { TaskDocuments } from '../src/adapters/task-documents.ts'
import { resumeLarge, startLarge, type LargeDependencies } from '../src/core/large.ts'
import { ScriptedModel } from './scripted-model.ts'
import { git, tempDirectory, tempRepo, write } from './temp-repo.ts'
import { triageData } from './triage-data.ts'

const show = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

test('one run does the first task, resume does the rest: a commit each, nothing pushed, no hook run', async () => {
  const remote = tempDirectory()
  git(remote, 'init', '--bare')
  const root = tempRepo({ 'a.ts': 'a\n', '.gitignore': '.xsidian/\n' })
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

  async function dependencies(goOn: boolean): Promise<LargeDependencies> {
    const load = async () => []
    const project = await GitProject.open(root, load)
    const workspace = new GitWorkspace(project.root, load)
    const shell = createShell(project.root, async () => true)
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
      retry: async () => true,
      leftovers: async () => 'stop',
      onStep: () => {},
      onTask: () => {},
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
  expect(show(root, 'log', '--reverse', '--format=%s', 'main..HEAD').split('\n')).toEqual(['docs(odd): plan two-files', 'feat: add one', 'feat: add two'])
  expect(show(root, 'show', '--name-only', '--format=', 'HEAD~1').split('\n')).toEqual(['odd/tasks/two-files.md', 'one.ts'])
  expect([show(root, 'branch', '--show-current'), show(root, 'status', '--porcelain')]).toEqual(['feat/two-files', ''])
  expect([show(root, 'rev-parse', 'main'), show(remote, 'show-ref')]).toEqual([mainBefore, remoteBefore])
  expect(existsSync(`${root}/HOOK-RAN`)).toBe(false)
})
