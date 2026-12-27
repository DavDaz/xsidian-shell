// A review that runs: the real copy, agent loop, shell and Git, with scripted models.
import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { openProbe } from '../src/adapters/probe.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { work } from '../src/core/phases/work.ts'
import { ScriptedModel, type Call } from './scripted-model.ts'
import { git, tempRepo } from './temp-repo.ts'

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
    run(`cat > limit.test.sh <<'END'\n${TEST}END\n${probe.command}`),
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
