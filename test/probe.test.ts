// A review that runs: the real copy, agent loop, shell and Git, with scripted models.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitHistory } from '../src/adapters/git-history.ts'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { openProbe } from '../src/adapters/probe.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { TaskDocuments } from '../src/adapters/task-documents.ts'
import { resumeLarge } from '../src/core/large.ts'
import { work } from '../src/core/phases/work.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'
import { git, tempRepo, write } from './temp-repo.ts'

const answer = (input: object) => ({ name: 'strands_structured_output', input })
const run = (command: string) => ({ name: 'run_command', input: { command } })
const edit = (old_text: string, new_text: string) => ({ name: 'edit_files', input: { edits: [{ path: 'limit.sh', old_text, new_text }] } })
const scripted = (calls: Call[]) => new ScriptedModel((self) => calls[self.turns - 1]!)

const TEST = 'sh ./limit.sh 3\n'
const probe = { path: 'limit.test.sh', command: 'sh limit.test.sh', requirements: ['R1'] }

test('a fault the checks miss is caught by running it, and its test ends up in the project', async () => {
  const root = tempRepo({ 'limit.sh': '[ "$1" -le 5 ]\n' })
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init')
  const load = async () => []
  const project = await GitProject.open(root, load)
  const workspace = new GitWorkspace(project.root, load)
  const shell = createShell(project.root, async () => 'no')

  const fault = [edit('-le 5', '-lt 3'), answer({ done: true, summary: 'Limited', checks: [] })]
  const fix = [
    { name: 'create_file', input: { path: probe.path, content: TEST } },
    edit('-lt 3', '-le 3'),
    answer({ done: true, summary: 'Fixed', checks: [] }),
  ]
  const worker = scripted([...fault, ...fix])

  const review = scripted([
    // Written and run in one call, as a real model does.
    // Refused if it were asked about, and then there would be no test.
    run(`d=$(mktemp -d) && rm -rf "$d" && cat > limit.test.sh <<'END'\n${TEST}END\n${probe.command}`),
    run(`cat ${project.root}/limit.sh`),
    answer({ requirements: [{ id: 'R1', verdict: 'unmet', reason: 'ran: 3 is refused' }], findings: [], tests: [probe] }),
    answer({ requirements: [{ id: 'R1', verdict: 'met', reason: 'ran' }], findings: [] }),
  ])
  const folders: string[] = []
  /** Whether the project had the test while it was reviewed. */
  const leaked: boolean[] = []

  const outcome = await work(
    {
      project,
      worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
      workspace,
      shell,
      verify: ['test -f limit.sh'],
      maxTurns: 10,
      retry: async () => false,
      verifier: {
        runner: createStrandsRunner({ model: 'unused' }, project, review),
        maxTurns: 8,
        probeTurns: 8,
        probing: async (from) => {
          const copy = await openProbe(project.root, {
            from,
            loadExclusions: load,
            approve: () => async () => 'no',
            runner: (copied, copiedShell) => createStrandsRunner({ model: 'unused' }, copied, review, { shell: copiedShell }),
          })
          folders.push(copy.folder)
          return { ...copy, close: async () => (leaked.push(existsSync(join(root, probe.path))), copy.close()) }
        },
      },
      correct: async () => true,
      onReview: () => {},
      onAttempt: () => {},
    },
    'Allow at most 3.',
    { review: { context: '', asked: 'Request:\nallow at most 3', requirements: [{ id: 'R1', text: 'allow at most 3' }], risks: 'item 6' } },
  )

  expect(outcome).toMatchObject({ status: 'verified', review: { status: 'approved', added: [probe.path] } })
  expect(outcome.files).toEqual([probe.path, 'limit.sh'].sort())
  expect(outcome.checks.map((check) => `${check.status} ${check.command}`)).toEqual(['passed test -f limit.sh', `passed ${probe.command}`])
  expect(readFileSync(join(root, 'limit.sh'), 'utf8')).toBe('[ "$1" -le 3 ]\n')
  expect(review.results.join('\n')).toContain('names the real project')
  expect(leaked[0]).toBe(false)
  expect(folders).toHaveLength(2)
  expect(folders.filter((folder) => existsSync(folder))).toEqual([])
})

const show = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

const FEATURE = `# Limit
Objective: Allow at most 3.
Branch \`feat/limit\`. Delivery: one commit per task, never pushed. Tests: \`test -f limit.sh\`.
Risk: item 6 (limits).

## Specs
- S1. It allows at most 3

## Tasks
- T1 (S1) Limit. Commit: \`feat: limit\`. Route: inline. Status: done.

## Log
- L1 (2026-12-27, original request): "allow at most 3"
`

test('the final review commits its correction with the tests of both its checks', async () => {
  const root = tempRepo({ 'limit.sh': '[ "$1" -le 5 ]\n' })
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/feat/limit')
  git(root, 'config', 'user.name', 't')
  git(root, 'config', 'user.email', 't@t')
  git(root, 'commit', '--quiet', '-m', 'init')
  write(root, 'odd/tasks/limit.md', FEATURE)
  write(root, 'limit.sh', '[ "$1" -lt 3 ]\n')
  git(root, 'add', '--all')
  git(root, 'commit', '--quiet', '-m', 'feat: limit')

  const load = async () => []
  const project = await GitProject.open(root, load)
  const workspace = new GitWorkspace(project.root, load)
  const shell = createShell(project.root, async () => 'no')
  const zero = { path: 'zero.test.sh', command: 'sh zero.test.sh', requirements: ['S1'] }
  const ZERO = 'sh ./limit.sh 0\n'

  const worker = scripted([
    { name: 'create_file', input: { path: probe.path, content: TEST } },
    edit('-lt 3', '-le 3'),
    answer({ done: true, summary: 'Allowed 3', checks: [], commit: 'fix: allow 3' }),
    { name: 'create_file', input: { path: zero.path, content: ZERO } },
    answer({ done: true, summary: 'Added the test', checks: [], commit: 'test: add zero' }),
  ])
  const review = scripted([
    run(`cat > ${probe.path} <<'END'\n${TEST}END\n${probe.command}`),
    answer({ requirements: [{ id: 'S1', verdict: 'unmet', reason: 'ran: 3 is refused' }], findings: [], tests: [probe] }),
    run(`cat > ${zero.path} <<'END'\n${ZERO}END\n${zero.command}`),
    answer({ requirements: [{ id: 'S1', verdict: 'met', reason: 'ran' }], findings: [], tests: [zero] }),
  ])

  const result = await resumeLarge({
    project,
    planner: createStrandsRunner({ model: 'unused' }, project, worker),
    worker: createStrandsRunner({ model: 'unused' }, project, worker, { workspace, shell }),
    verifier: {
      runner: createStrandsRunner({ model: 'unused' }, project, review),
      maxTurns: 8,
      probing: (from) =>
        openProbe(project.root, {
          from,
          loadExclusions: load,
          approve: () => async () => 'no',
          runner: (copied, copiedShell) => createStrandsRunner({ model: 'unused' }, copied, review, { shell: copiedShell }),
        }),
    },
    workspace,
    shell,
    history: new GitHistory(project.root),
    documents: new TaskDocuments(project.root),
    verify: [],
    limits: { planTurns: 4, workTurns: 8 },
    interactive: true,
    today: '2026-12-27',
    review: async () => ({ kind: 'approve' }),
    confirm: async () => false,
    next: async () => ({ kind: 'stop' }),
    onChange: () => {},
    retry: async () => false,
    correct: async () => true,
    leftovers: async () => 'stop',
    blocked: async () => 'stop',
    newCommand: async () => undefined,
    onStep: () => {},
    onTask: () => {},
    onBaseline: () => {},
    onFinal: () => {},
  })

  expect(result.status).toBe('finished')
  expect(show(root, 'log', '-1', '--format=%s')).toBe('fix: allow 3')
  expect(show(root, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(['limit.sh', probe.path, 'odd/tasks/limit.md', zero.path])
  expect(show(root, 'status', '--porcelain')).toBe('')
  expect(readFileSync(join(root, 'odd/tasks/limit.md'), 'utf8')).toContain(
    `after one correction, verified with \`test -f limit.sh\`, \`${probe.command}\`, \`${zero.command}\``,
  )
})
