import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { GitProject } from '../src/adapters/git-project.ts'
import { GitWorkspace } from '../src/adapters/git-workspace.ts'
import { createShell } from '../src/adapters/shell.ts'
import { createStrandsRunner } from '../src/adapters/strands/agent.ts'
import { smallBrief, work } from '../src/core/phases/work.ts'
import { ScriptedModel } from './scripted-model.ts'
import { git, tempRepo } from './temp-repo.ts'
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
  expect(asked).toEqual(['test -f b.ts'])
  expect(head()).toBe(before)
})
