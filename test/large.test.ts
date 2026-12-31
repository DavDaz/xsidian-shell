import { expect, test } from 'bun:test'
import { resumeLarge, startLarge, type Decision, type LargeDependencies, type LargeInput, type Next } from '../src/core/large.ts'
import { AgentError, XsidianError } from '../src/core/errors.ts'
import type { AgentRunner } from '../src/core/agent-runner.ts'
import type { CommandResult } from '../src/core/project.ts'
import { parseDocument, renderDocument } from '../src/core/task-document.ts'
import { fakeProject } from './fake-project.ts'
import { FAKE_TOKENS, fakeRunner } from './fake-runner.ts'
import { triageData } from './triage-data.ts'

const plan = {
  feature: 'Budgets',
  title: 'Budgets',
  objective: 'Add budgets.',
  specs: ['It lists budgets'],
  checks: [],
  tasks: [
    { title: 'Add the table', specs: [1], files: ['a.sql'], commit: 'feat: add table' },
    { title: 'Add the screen', specs: [1], files: ['b.ts'], commit: 'feat: add screen' },
  ],
}
const done = { done: true, summary: 'Added it', checks: ['bun test'] }
const PATH = 'odd/tasks/budgets.md'
const approval = { requirements: [{ id: 'S1', verdict: 'met', reason: 'seen' }], findings: [] }
const blocker = { file: 'a.sql', problem: 'No owner column', failingCase: 'Anyone reads them', severity: 'blocker' }
const refusal = { ...approval, findings: [blocker] }
const unsure = { requirements: [{ id: 'S1', verdict: 'not_checked', reason: 'cannot tell' }], findings: [] }
const risky = [{ item: 2, reason: 'permissions' }]

const PROBE = { path: 'test/owner.test.ts', command: 'bun test test/owner.test.ts', requirements: ['S1'] }

function setup({
  decisions = [{ kind: 'approve' }] as Decision[],
  /** What the person answers, in order, when asked how to go on. */
  nexts = [{ kind: 'continue' }] as Next[],
  /** What the planner answers after the first plan. */
  changes = [{ ...plan, tasks: [plan.tasks[0]] }] as unknown[],
  confirms = [true] as boolean[],
  replies = [done] as unknown[],
  result = { approved: true, exitCode: 0, output: '' } as CommandResult,
  files = ['a.sql'],
  /** The files changed after that many runs of the worker, when they differ from one run to the next. */
  changing = undefined as ((runs: number) => string[]) | undefined,
  branch = 'main' as string | null,
  documents = {} as Record<string, string>,
  worker = undefined as AgentRunner | undefined,
  leftovers = 'stop' as 'check' | 'continue' | 'stop',
  /** What the person answers, in order, about blocked tasks. */
  choices = [] as ('start' | 'skip' | 'stop')[],
  reviews = [approval] as unknown[],
  corrects = true,
  risks = [] as LargeInput['triage']['risks'],
  verify = [] as string[],
  planned = [] as string[],
  /** Commands that exit with 1 whenever they run. */
  broken = [] as string[],
  /** Commands that exit with 127: they cannot start. */
  missing = [] as string[],
  /** What the person gives, in order, when asked for another command. */
  instead = [] as string[],
  /** What the whole feature changed, as seen from where it started. */
  feature = ['a.sql', 'b.ts', PATH],
  /** Set when the reviewer works in a copy, where this is how its test ended. */
  probed = undefined as number | undefined,
} = {}) {
  const verifier = fakeRunner(...reviews)
  const planner = fakeRunner({ ...plan, checks: planned }, ...changes)
  const fake = fakeRunner(...replies)
  const state = {
    branch: branch ?? undefined,
    branches: ['main'] as string[],
    documents: new Map(Object.entries(documents).map(([name, text]) => [name, text])),
    committed: new Map<string, string>(),
    commits: [] as { paths: string[]; message: string; body: string }[],
    dirty: [] as string[],
    blocker: undefined as string | undefined,
    interactive: true,
    failCommit: false,
    /** A commit whose message has this fails. */
    failing: undefined as string | undefined,
    /** Every time the person was asked how to go on, with the task that would be done. */
    next: [] as (string | undefined)[],
    /** The lines shown of each change to the plan. */
    changed: [] as string[][],
    asked: [] as { question: string; defaultYes: boolean }[],
    reviewed: [] as { text: string; canChange: boolean }[],
    tasks: [] as string[],
    steps: [] as string[],
    checkpoints: 0,
    found: [] as { task: string; files: string[]; reviewed: boolean; checked: boolean }[],
    blocked: [] as { task: string; next?: string }[],
    commands: [] as string[],
    baselines: [] as string[][],
    /** The commands another one was asked for. */
    replacing: [] as string[],
    finals: [] as string[],
    /** Where the changes are compared from, when it is not the current commit. */
    from: undefined as string | undefined,
  }
  /** Worker runs at the last checkpoint: only later ones leave changes in the tree. */
  let before = 0
  const name = (path: string) => path.replace(/^odd\/tasks\/|\.md$/g, '')

  const dependencies: LargeDependencies = {
    project: fakeProject(['src/a.ts']),
    planner: planner.runner,
    worker: worker ?? fake.runner,
    workspace: {
      changes: async () => {
        if (state.from) return feature
        if (changing) return changing(fake.requests.length)
        return fake.requests.length > before ? files : state.dirty
      },
      create: async () => {},
      edit: async () => {},
      replace: async () => {},
      write: async () => {},
      diff: async () => (state.from ? 'THE WHOLE DIFF' : 'THE DIFF'),
      checkpoint: async (from) => {
        state.from = from
        state.checkpoints++
        before = fake.requests.length
      },
    },
    shell: {
      run: async (command) => {
        state.commands.push(command)
        if (missing.includes(command)) return { approved: true, exitCode: 127, output: 'not found' }
        return broken.includes(command) ? { approved: true, exitCode: 1, output: 'BOOM' } : result
      },
    },
    history: {
      branch: async () => state.branch,
      isDefault: async (other) => other === 'main',
      hasBranch: async (other) => state.branches.includes(other),
      startBranch: async (other) => {
        state.branches.push(other)
        state.branch = other
      },
      blocker: async () => state.blocker,
      startOf: async () => 'abc1234def',
      forkOf: async () => undefined,
      isCommitted: async (path) => state.committed.get(path) === state.documents.get(name(path)),
      commit: async (paths, message, body) => {
        if ((state.failCommit && body) || (state.failing && message.includes(state.failing))) throw new XsidianError('git commit failed')
        state.commits.push({ paths, message, body })
        if (body) state.dirty = []
        for (const path of paths) {
          const text = state.documents.get(name(path))
          if (path.startsWith('odd/') && text !== undefined) state.committed.set(path, text)
        }
      },
      skippedHooks: async () => ['pre-commit'],
    },
    documents: {
      path: (feature) => `odd/tasks/${feature}.md`,
      list: async () => [...state.documents.keys()],
      exists: async (feature) => state.documents.has(feature),
      read: async (feature) => state.documents.get(feature)!,
      write: async (feature, text) => void state.documents.set(feature, text),
    },
    verify,
    onBaseline: (checks) => state.baselines.push(checks.map((check) => `${check.status} ${check.command}`)),
    limits: { planTurns: 8, workTurns: 20 },
    interactive: true,
    today: '2026-12-23',
    review: async ({ text, canChange }) => {
      state.reviewed.push({ text, canChange })
      return decisions[Math.min(state.reviewed.length, decisions.length) - 1]!
    },
    next: async (_, task) => {
      state.next.push(task?.id)
      return nexts[Math.min(state.next.length, nexts.length) - 1]!
    },
    onChange: (lines) => state.changed.push(lines),
    confirm: async (question, defaultYes) => {
      state.asked.push({ question, defaultYes })
      return confirms[Math.min(state.asked.length, confirms.length) - 1]!
    },
    retry: async () => true,
    newCommand: async ({ command }) => {
      state.replacing.push(command)
      return instead[state.replacing.length - 1]
    },
    verifier: {
      runner: verifier.runner,
      maxTurns: 12,
      probeTurns: 20,
      ...(probed === undefined
        ? {}
        : {
            probing: async () => ({
              runner: verifier.runner,
              folder: '/tmp/p',
              work: '/tmp/p/work',
              baseline: '/tmp/p/baseline',
              read: async () => 'TEST',
              run: async () => probed,
              close: async () => {},
            }),
          }),
    },
    correct: async () => corrects,
    leftovers: async (task, files, reviewed, checked) => {
      state.found.push({ task: task.id, files, reviewed, checked })
      return leftovers
    },
    blocked: async (task, next) => {
      state.blocked.push({ task: task.id, next: next?.id })
      return choices[state.blocked.length - 1] ?? 'stop'
    },
    onStep: (step) => state.steps.push(step.name),
    onTask: (task, outcome) => state.tasks.push(`${task.id} ${outcome.status}`),
    onFinal: ({ verdict, correction }) => state.finals.push(correction ? `${verdict.status} after ${correction.status}` : verdict.status),
  }
  const input: LargeInput = {
    request: 'add a budgets screen',
    context: 'NOTES',
    answers: [],
    explorations: [],
    triage: triageData({ resumable: false, risks }),
  }
  const statuses = () => parseDocument(state.documents.get('budgets')!).tasks.map((task) => task.status)

  return {
    dependencies,
    state,
    planner,
    worker: fake,
    verifier,
    statuses,
    start: () => startLarge(dependencies, input),
    resume: (feature?: string) => resumeLarge(dependencies, feature),
  }
}

test('plans, branches, asks for approval, then commits each task on its own', async () => {
  const { start, state, worker, statuses } = setup()

  const result = await start()

  expect(result.status).toBe('finished')
  expect([result.feature, result.path, state.branch]).toEqual(['budgets', PATH, 'feat/budgets'])
  expect(state.commits).toEqual([
    { paths: [PATH], message: 'docs(odd): plan budgets', body: '' },
    { paths: ['a.sql', PATH], message: 'feat: add table', body: `Task: T1 of ${PATH}` },
    { paths: ['a.sql', PATH], message: 'feat: add screen', body: `Task: T2 of ${PATH}` },
  ])
  expect(statuses()).toEqual(['done', 'done'])
  expect(state.documents.get('budgets')).toContain('- L2 (2026-12-23, T1): verified with `bun test`. Added it')
  expect(worker.requests.map((request) => request.prompt.match(/Your task: (T\d)/)?.[1])).toEqual(['T1', 'T2'])
  expect([state.asked, state.next]).toEqual([[], ['T2']])
  expect(state.steps).toEqual(['plan', 'work', 'work'])
  expect(state.checkpoints).toBe(2)
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 3)
  expect(result.skippedHooks).toEqual(['pre-commit'])
  expect(result.tasks.map((task) => task.status)).toEqual(['done', 'done'])
})

test('the planner is given the files that list numbered ones, also when the plan is revised', async () => {
  const { dependencies, start, planner } = setup({ decisions: [{ kind: 'change', comment: 'one task' }, { kind: 'stop' }] })
  dependencies.project = fakeProject(['db/001_a.sql', 'db/002_b.sql', 'test/setup.ts'], { 'test/setup.ts': '001_a 002_b' })

  await start()

  expect(planner.requests).toHaveLength(2)
  for (const request of planner.requests) expect(request.prompt).toContain('(last: 002_b.sql): test/setup.ts')
})

test('the planner is given the commands the notes run test files with, also when the plan is revised', async () => {
  const { dependencies, start, planner } = setup({ decisions: [{ kind: 'change', comment: 'one task' }, { kind: 'stop' }] })
  dependencies.project = fakeProject(['db/README.md', 'db/tests/verify.py'], { 'db/README.md': '```bash\npython3 db/tests/verify.py\n```' })

  await start()

  expect(planner.requests).toHaveLength(2)
  for (const request of planner.requests) expect(request.prompt).toContain('- python3 db/tests/verify.py')
})

test('the plan step says which tools it used', async () => {
  const { dependencies, start } = setup({ decisions: [{ kind: 'stop' }] })
  const { planner } = dependencies
  dependencies.planner = { run: async (request) => ({ ...(await planner.run(request)), tools: { read_file: 2 } }) }
  const used: unknown[] = []
  dependencies.onStep = (step) => used.push(step.tools)

  await start()

  expect(used).toEqual([{ read_file: 2 }])
})

test('stays on a branch that is not the default one', async () => {
  const { start, state } = setup({ branch: 'feat/mine' })

  await start()

  expect(state.branch).toBe('feat/mine')
  expect(state.documents.get('budgets')).toContain('Branch `feat/mine`')
})

test.each([
  ['the document', { documents: { budgets: 'kept' } }],
  ['the branch', {}],
])('never reuses a name taken by %s', async (_, options) => {
  const { start, state } = setup({ ...options, confirms: [false] })
  if (!('documents' in options)) state.branches.push('feat/budgets')

  const result = await start()

  expect([result.feature, state.branch]).toEqual(['budgets-2', 'feat/budgets-2'])
  if ('documents' in options) expect(state.documents.get('budgets')).toBe('kept')
})

test('without approval the document stays, uncommitted, and nothing is built', async () => {
  const { start, state, worker } = setup({ decisions: [{ kind: 'stop' }] })

  const result = await start()

  expect(result.status).toBe('paused')
  expect(result.reason).toContain('not approved')
  expect([state.commits.length, worker.requests.length, state.documents.size]).toEqual([0, 0, 1])
})

test('a requested change plans again, and the new plan is what gets approved', async () => {
  const { start, state, planner } = setup({ decisions: [{ kind: 'change', comment: 'one task' }, { kind: 'approve' }] })

  const result = await start()

  expect(planner.requests[1]?.prompt).toContain('one task')
  expect(planner.requests[1]?.prompt).toContain('Add the screen')
  expect(state.reviewed[1]?.text).not.toContain('Add the screen')
  expect(result.tasks).toHaveLength(1)
  expect(state.commits).toHaveLength(2)
})

test('approves what is in the file at that moment, not what was shown', async () => {
  const { start, state, dependencies } = setup()
  dependencies.review = async ({ text }) => {
    state.documents.set('budgets', text.replace('Add the table.', 'Add the view.'))
    return { kind: 'approve' }
  }

  const result = await start()

  expect(result.tasks[0]?.title).toBe('Add the view')
})

test.each([
  ['no terminal', { interactive: false }, 'terminal'],
  ['no Git identity', { blocker: 'Git does not know who you are.' }, 'who you are'],
])('with %s it stops before planning', async (_, change, message) => {
  const { start, state, planner, dependencies } = setup()
  if ('interactive' in change) dependencies.interactive = false
  else state.blocker = change.blocker

  const result = await start()

  expect(result.status).toBe('blocked')
  expect(result.reason).toContain(message)
  expect(planner.requests).toHaveLength(0)
})

test.each([
  ['its checks still fail', { result: { approved: true, exitCode: 1, output: 'BOOM' } as CommandResult }, 'T1 failed'],
  ['the worker does not finish', { replies: [{ ...done, done: false }] }, 'T1 incomplete'],
])('when %s, nothing is committed and the document is untouched', async (_, options, reported) => {
  const { start, state, statuses } = setup(options)

  const result = await start()

  expect(result.status).toBe('failed')
  expect(state.tasks).toEqual([reported])
  expect(state.commits).toHaveLength(1)
  expect(statuses()).toEqual(['pending', 'pending'])
})

test.each([
  ['changed files', ['a.sql'], 'Its changes are left in the tree'],
  ['changed nothing', [], 'It changed nothing'],
])('an unfinished task that %s says so', async (_, files, message) => {
  const { start } = setup({ replies: [{ ...done, done: false }], files })

  expect((await start()).reason).toContain(message)
})

test.each([
  ['an unverified task', { result: { approved: false } as CommandResult }, 'not verified', 'committed without verification'],
  ['a task that changed nothing', { files: [] }, 'changed nothing', 'nothing to change'],
])('asks before recording %s, with no as the default', async (_, options, question, logged) => {
  const refused = setup({ ...options, confirms: [false] })
  expect((await refused.start()).status).toBe('paused')
  expect(refused.state.asked[0]).toMatchObject({ defaultYes: false })
  expect(refused.state.asked[0]?.question).toContain(question)
  expect(refused.statuses()).toEqual(['pending', 'pending'])
  expect(refused.state.commits).toHaveLength(1)

  const accepted = setup(options)
  expect((await accepted.start()).status).toBe('finished')
  expect(accepted.state.documents.get('budgets')).toContain(logged)
})

test('a commit that fails leaves the task pending', async () => {
  const { start, state, statuses } = setup()
  state.failCommit = true

  const result = await start()

  expect(result.status).toBe('failed')
  expect(result.reason).toContain('git commit failed')
  expect(statuses()).toEqual(['pending', 'pending'])
})

test('a failed planner throws with its tokens, and writes nothing', async () => {
  const { start, state, dependencies } = setup()
  dependencies.planner = {
    run: async () => {
      throw new AgentError('limitTurns', FAKE_TOKENS)
    },
  }

  await expect(start()).rejects.toThrow('limitTurns')
  expect([state.documents.size, state.branch]).toEqual([0, 'main'])
})

test('stops between tasks, and resume finishes without asking approval again', async () => {
  const { start, resume, state, statuses } = setup({ nexts: [{ kind: 'stop' }, { kind: 'continue' }] })
  expect((await start()).status).toBe('paused')
  expect(statuses()).toEqual(['done', 'pending'])

  const result = await resume()

  expect(result.status).toBe('finished')
  expect(state.reviewed).toHaveLength(1)
  expect(statuses()).toEqual(['done', 'done'])
})

test('resume asks approval again for a document that is not committed as it is', async () => {
  const { start, resume, state } = setup({ nexts: [{ kind: 'stop' }], decisions: [{ kind: 'approve' }, { kind: 'stop' }] })
  await start()
  state.documents.set('budgets', `${state.documents.get('budgets')}by hand\n`)

  const result = await resume('budgets')

  expect(result.status).toBe('paused')
  // A task is already done, so the plan cannot be replaced.
  expect(state.reviewed[1]?.canChange).toBe(false)
})

const written = (branch: string, title = 'Budgets') =>
  renderDocument({ plan: { ...plan, title }, branch, request: 'r', tests: [], risks: [], decisions: [], date: '2026-12-23' })

test.each([
  ['there is no document', {}, undefined, 'nothing to resume'],
  ['the name is unknown', {}, 'nope', 'odd/tasks/nope.md'],
  ['it belongs to another branch', { documents: { budgets: written('feat/budgets') } }, undefined, 'git switch feat/budgets'],
  ['it is named but on another branch', { documents: { budgets: written('feat/budgets') } }, 'budgets', 'git switch feat/budgets'],
  ['two fit', { branch: 'feat/x', documents: { a: written('feat/x'), b: written('feat/x') } }, undefined, 'a, b'],
  ['no branch is checked out', { branch: null, documents: { a: written('feat/x') } }, 'a', 'branch'],
])('resume is blocked when %s', async (_, options, feature, message) => {
  const { resume, worker } = setup(options)

  const result = await resume(feature)

  expect(result.status).toBe('blocked')
  expect(result.reason).toContain(message)
  expect(worker.requests).toHaveLength(0)
})

test('resume takes the document of this branch and skips the ones it cannot read', async () => {
  const { resume } = setup({
    branch: 'feat/budgets',
    documents: { old: '# Old\n## Tasks\n- [x] done\n', budgets: written('feat/budgets') },
    files: ['a.sql'],
  })

  const result = await resume()

  expect([result.status, result.feature]).toEqual(['finished', 'budgets'])
})

test('resume refuses other uncommitted changes, not the document itself', async () => {
  const blocked = setup({ branch: 'feat/x', documents: { budgets: written('feat/x') } })
  blocked.state.dirty = [PATH, 'src/a.ts']
  expect((await blocked.resume()).reason).toContain('src/a.ts')
  expect(blocked.worker.requests).toHaveLength(0)

  const fine = setup({ branch: 'feat/x', documents: { budgets: written('feat/x') } })
  fine.state.dirty = [PATH]
  expect((await fine.resume()).status).toBe('finished')
})

const unfinished = (leftovers: 'check' | 'continue' | 'stop', confirms = [true], nexts: Next[] = [{ kind: 'stop' }]) => {
  const all = setup({ branch: 'feat/x', documents: { budgets: written('feat/x') }, leftovers, confirms, nexts })
  all.state.dirty = [PATH, 'src/a.ts']
  return all
}

test('resume can check and commit what was left in the tree, without the model', async () => {
  const { resume, state, worker, statuses } = unfinished('check')

  const result = await resume()

  expect(result.status).toBe('paused')
  expect(state.found).toEqual([{ task: 'T1', files: ['src/a.ts'], reviewed: false, checked: false }])
  expect(worker.requests).toHaveLength(0)
  expect(state.commits.at(-1)).toMatchObject({ paths: [PATH, 'src/a.ts', PATH].filter((path, index, all) => all.indexOf(path) === index) })
  expect(state.asked[0]?.question).toContain('not verified')
  expect(statuses()).toEqual(['done', 'pending'])
})

test('resume can hand what was left to the worker, only for the first task', async () => {
  const { resume, worker } = unfinished('continue', [true], [{ kind: 'continue' }])

  await resume()

  expect(worker.requests[0]?.prompt).toContain('not committed')
  expect(worker.requests[1]?.prompt).not.toContain('not committed')
})

test('resume asks nothing about a clean tree', async () => {
  const { resume, state } = setup({ branch: 'feat/x', documents: { budgets: written('feat/x') } })

  await resume()

  expect(state.found).toEqual([])
})

test('hands each task the files it names', async () => {
  const { start, worker, dependencies } = setup({ nexts: [{ kind: 'stop' }] })
  dependencies.project = fakeProject(['a.sql'], { 'a.sql': 'CREATE TABLE a;' })

  await start()

  expect(worker.requests[0]?.prompt).toContain('--- a.sql ---\nCREATE TABLE a;')
})

test('asks about changes that appeared between tasks, and a no commits none of them', async () => {
  const { start, state, dependencies, statuses } = setup()
  dependencies.next = async () => {
    state.dirty = ['notes.txt']
    return { kind: 'continue' }
  }

  const result = await start()

  expect(result.status).toBe('blocked')
  expect(result.reason).toContain('notes.txt')
  expect(state.found).toEqual([{ task: 'T2', files: ['notes.txt'], reviewed: false, checked: false }])
  expect(statuses()).toEqual(['done', 'pending'])
  expect(state.commits.flatMap((commit) => commit.paths)).not.toContain('notes.txt')
})

test('asks about changes made while the plan was being approved', async () => {
  const { start, state, worker, dependencies } = setup()
  dependencies.review = async () => {
    state.dirty = ['notes.txt']
    return { kind: 'approve' }
  }

  const result = await start()

  expect(result.status).toBe('blocked')
  expect(state.found).toEqual([{ task: 'T1', files: ['notes.txt'], reviewed: false, checked: false }])
  expect(worker.requests).toHaveLength(0)
})

/** The checks leave a file of their own in the tree. */
function withCheckFiles(confirms: boolean[]) {
  const all = setup({ confirms })
  let ran = false
  const { changes, checkpoint } = all.dependencies.workspace
  all.dependencies.shell = {
    run: async () => {
      ran = true
      return { approved: true, exitCode: 0, output: '' }
    },
  }
  all.dependencies.workspace = {
    ...all.dependencies.workspace,
    changes: async () => [...(await changes()), ...(ran ? ['coverage/all.json'] : [])],
    checkpoint: async () => {
      ran = false
      await checkpoint()
    },
  }
  return all
}

test('asks before committing files the checks created, and a no commits nothing', async () => {
  const { start, state, statuses } = withCheckFiles([false])

  const result = await start()

  expect(result.status).toBe('paused')
  expect(result.reason).toContain('coverage/all.json')
  expect(state.asked[0]).toMatchObject({ defaultYes: false })
  expect(state.asked[0]?.question).toContain('coverage/all.json')
  expect(state.commits).toHaveLength(1)
  expect(statuses()).toEqual(['pending', 'pending'])
})

test('commits the files the checks created when told to', async () => {
  const { start, state } = withCheckFiles([true])

  await start()

  expect(state.commits[1]?.paths).toContain('coverage/all.json')
})

test('a feature without risk is not reviewed', async () => {
  const { start, verifier } = setup()

  await start()

  expect(verifier.requests).toHaveLength(0)
})

test('each task of a risky feature is reviewed against the document, and the log says so', async () => {
  const { start, state, verifier } = setup({ risks: risky })

  const result = await start()

  expect(result.status).toBe('finished')
  expect(verifier.requests).toHaveLength(3)
  for (const part of ['add a budgets screen', 'S1. It lists budgets', 'T1 (S1): Add the table', 'item 2 (permissions)', 'THE DIFF']) {
    expect(verifier.requests[0]?.prompt).toContain(part)
  }
  expect(state.documents.get('budgets')).toContain('verified with `bun test`, review approved. Added it')
  expect(state.steps).toEqual(['plan', 'work', 'verify', 'work', 'verify', 'verify'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 6)
})

test('a rejected task is not committed and the document stays', async () => {
  const { start, state, statuses } = setup({ risks: risky, reviews: [refusal], corrects: false })

  const result = await start()

  expect(result.status).toBe('failed')
  expect(result.reason).toContain('rejected')
  expect(state.tasks).toEqual(['T1 rejected'])
  expect(state.commits).toHaveLength(1)
  expect(statuses()).toEqual(['pending', 'pending'])
})

test('what the review could not tell is asked about before committing, with no as the default', async () => {
  const refused = setup({ risks: risky, reviews: [unsure], confirms: [false] })
  expect((await refused.start()).status).toBe('paused')
  expect(refused.state.asked[0]).toEqual({ question: 'T1 was not fully reviewed. Commit it anyway?', defaultYes: false })
  expect(refused.state.commits).toHaveLength(1)

  const accepted = setup({ risks: risky, reviews: [unsure] })
  expect((await accepted.start()).status).toBe('finished')
  expect(accepted.state.documents.get('budgets')).toContain('review inconclusive, committed anyway')
})

test('not verified and not reviewed make one question', async () => {
  const { start, state } = setup({ risks: risky, reviews: [unsure], confirms: [false], result: { approved: false } })

  await start()

  expect(state.asked.map((one) => one.question)).toEqual(['T1 was not verified or fully reviewed. Commit it anyway?'])
})

test('resume says that checking the leftovers of a risky task reviews them', async () => {
  const written_ = renderDocument({ plan, branch: 'feat/x', request: 'r', tests: [], risks: risky, decisions: [], date: '2026-12-23' })
  const { resume, state, verifier } = setup({ branch: 'feat/x', documents: { budgets: written_ }, leftovers: 'check', nexts: [{ kind: 'stop' }] })
  state.dirty = [PATH, 'src/a.ts']

  await resume()

  expect(state.found[0]?.reviewed).toBe(true)
  expect(verifier.requests).toHaveLength(1)
})

test('the checks run before the first task, and each result serves the next one', async () => {
  const { start, state } = setup({ verify: ['bun test'] })

  await start()

  // Before T1, after T1 and after T2.
  expect(state.commands).toEqual(['bun test', 'bun test', 'bun test'])
  expect(state.baselines).toEqual([['passed bun test']])
})

test('without configured commands the checks of the plan are used, not the ones the worker proposes', async () => {
  const { start, state } = setup({ planned: ['make check'] })

  await start()

  expect(state.commands).toEqual(['make check', 'make check', 'make check'])
  expect(state.documents.get('budgets')).toContain('verified with `make check`')
})

test('a check that already fails is shown, and a no leaves the worker uncalled', async () => {
  const { start, state, worker, statuses } = setup({ verify: ['a', 'b'], broken: ['a'], confirms: [false] })

  const result = await start()

  expect(result.status).toBe('paused')
  expect(result.reason).toContain('T1 is not started')
  expect(state.asked).toEqual([{ question: 'These checks already fail, before any change: a. Start T1 anyway?', defaultYes: false }])
  expect(state.baselines).toEqual([['failed a', 'passed b']])
  expect([worker.requests.length, state.commits.length]).toEqual([0, 1])
  expect(statuses()).toEqual(['pending', 'pending'])
})

test('starting anyway leaves the task unverified, and does not ask about the same failure again', async () => {
  const { start, state, worker } = setup({ verify: ['a'], broken: ['a'] })

  const result = await start()

  expect(result.status).toBe('finished')
  expect(worker.requests).toHaveLength(2)
  expect(worker.requests[1]?.prompt).toContain('already failed before your change:\na')
  expect(state.asked.map((one) => one.question)).toEqual([
    'These checks already fail, before any change: a. Start T1 anyway?',
    'T1 was not verified. Commit it anyway?',
    'T2 was not verified. Commit it anyway?',
  ])
})

test('stops when the checks leave files, before the worker writes anything', async () => {
  const { start, state, worker, dependencies } = setup({ verify: ['bun test'] })
  dependencies.shell = {
    run: async () => {
      state.dirty = ['coverage/all.json']
      return { approved: true, exitCode: 0, output: '' }
    },
  }

  const result = await start()

  expect(result.status).toBe('blocked')
  expect(result.reason).toContain('coverage/all.json')
  expect(worker.requests).toHaveLength(0)
})

test('with changes left in the tree there is nothing to compare with, so no check runs before', async () => {
  const { resume, state } = unfinished('check', [false])
  state.documents.set('budgets', state.documents.get('budgets')!.replace('Tests: none configured.', 'Tests: `make check`.'))
  state.committed.set(PATH, state.documents.get('budgets')!)

  await resume()

  expect(state.found[0]?.checked).toBe(true)
  expect(state.commands).toEqual(['make check'])
  expect(state.baselines).toEqual([])
})

test('the files of a task are formatted with the configured command', async () => {
  const { start, state, dependencies } = setup({ verify: ['bun test'], files: ['src/a.ts'] })
  dependencies.format = 'fmt'

  await start()

  expect(state.commands).toContain("fmt './src/a.ts'")
})

test('a check that cannot start is replaced before the first task, and the document keeps the new one', async () => {
  const { start, state } = setup({ planned: ['venv check', 'make test'], missing: ['venv check'], instead: ['python3 check'] })

  const result = await start()

  expect(result.status).toBe('finished')
  expect(state.replacing).toEqual(['venv check'])
  expect(state.baselines).toEqual([['passed python3 check', 'passed make test']])
  expect([state.asked, state.next]).toEqual([[], ['T2']])
  expect(state.commands.filter((command) => command === 'venv check')).toHaveLength(1)
  expect(state.commits[1]).toEqual({ paths: [PATH], message: 'docs(odd): change the checks of budgets', body: '' })
  const document = state.documents.get('budgets')!
  expect(document).toContain('Tests: `python3 check`, `make test`.')
  expect(document).toContain('`venv check` could not start, `python3 check` runs instead.')
  expect(document).toContain('verified with `python3 check`, `make test`')
})

test('with no other command, a check that cannot start is one that already fails', async () => {
  const { start, state } = setup({ planned: ['venv check'], missing: ['venv check'], confirms: [false] })

  const result = await start()

  expect(result.status).toBe('paused')
  expect(state.asked.map((one) => one.question)).toEqual(['These checks already fail, before any change: venv check. Start T1 anyway?'])
  expect(state.commits).toHaveLength(1)
})

test('asks again while the command given cannot start either', async () => {
  const { start, state } = setup({ planned: ['a'], missing: ['a', 'b'], instead: ['b', 'c'] })

  await start()

  expect(state.replacing).toEqual(['a', 'b'])
  expect(state.documents.get('budgets')).toContain('`a` could not start, `c` runs instead.')
})

test('a configured command is replaced for the run only', async () => {
  const { start, state } = setup({ verify: ['venv check'], missing: ['venv check'], instead: ['python3 check'] })

  await start()

  // Before T1, after T1 and after T2.
  expect(state.commands).toEqual(['venv check', 'python3 check', 'python3 check', 'python3 check'])
  expect(state.documents.get('budgets')).not.toContain('could not start')
  expect(state.commits.map((commit) => commit.message)).not.toContain('docs(odd): change the checks of budgets')
})

test('a replacement the person does not approve leaves the check as it was', async () => {
  const { start, state, dependencies } = setup({ planned: ['a'], instead: ['b'], confirms: [false] })
  dependencies.shell = { run: async (command) => (command === 'a' ? { approved: true, exitCode: 127, output: 'no' } : { approved: false }) }

  const result = await start()

  expect(result.status).toBe('paused')
  expect(state.replacing).toEqual(['a'])
  expect(state.documents.get('budgets')).toContain('Tests: `a`.')
})

test('a check that fails before any change can be replaced, and the log says it was failing', async () => {
  const { start, state } = setup({ planned: ['make e2e'], broken: ['make e2e'], instead: ['make e2e-local'] })

  const result = await start()

  expect(result.status).toBe('finished')
  expect(state.replacing).toEqual(['make e2e'])
  expect(state.baselines).toEqual([['passed make e2e-local']])
  expect([state.asked, state.next]).toEqual([[], ['T2']])
  expect(state.commits[1]?.message).toBe('docs(odd): change the checks of budgets')
  const document = state.documents.get('budgets')!
  expect(document).toContain('Tests: `make e2e-local`.')
  expect(document).toContain('`make e2e` already failed before the change, `make e2e-local` runs instead.')
})

test('the same command given again runs again, and one that now passes changes nothing', async () => {
  const { start, state, dependencies } = setup({ planned: ['a'], instead: ['a'] })
  let runs = 0
  dependencies.shell = { run: async () => ({ approved: true, exitCode: runs++ === 0 ? 1 : 0, output: 'no database' }) }

  const result = await start()

  expect(result.status).toBe('finished')
  expect(state.replacing).toEqual(['a'])
  expect(state.baselines).toEqual([['passed a']])
  expect(state.documents.get('budgets')).not.toContain('runs instead')
  expect(state.commits.map((commit) => commit.message)).not.toContain('docs(odd): change the checks of budgets')
})

test('asks again while the replacement fails too, and keeps the last one', async () => {
  const { start, state } = setup({ planned: ['a'], broken: ['a', 'b'], instead: ['b'], confirms: [false] })

  const result = await start()

  expect(result.status).toBe('paused')
  expect(state.replacing).toEqual(['a', 'b'])
  expect(state.asked.map((one) => one.question)).toEqual(['These checks already fail, before any change: b. Start T1 anyway?'])
})

test('a configured command that fails before the change is replaced for the run only', async () => {
  const { start, state } = setup({ verify: ['a'], broken: ['a'], instead: ['b'] })

  await start()

  expect(state.commands).toEqual(['a', 'b', 'b', 'b'])
  expect(state.documents.get('budgets')).not.toContain('runs instead')
})

/** A committed-looking document of another tool, with one task per status. */
function marked(...statuses: string[]): string {
  const tasks = statuses.map((_, index) => ({ title: `Task ${index + 1}`, specs: [1], files: [], commit: `feat: task ${index + 1}` }))
  const text = renderDocument({ plan: { ...plan, tasks }, branch: 'feat/x', request: 'r', tests: [], risks: [], decisions: [], date: '2026-12-23' })
  let at = 0
  return text.replace(/Status: pending\./g, () => `Status: ${statuses[at++]}.`)
}

const resumed = (statuses: string[], options: Parameters<typeof setup>[0] = {}) =>
  setup({ branch: 'feat/x', documents: { budgets: marked(...statuses) }, ...options })

test('a dropped task is never done', async () => {
  const { resume, worker, statuses } = resumed(['dropped (L3)', 'pending'])

  expect((await resume()).status).toBe('finished')
  expect(worker.requests).toHaveLength(1)
  expect(worker.requests[0]?.prompt).toContain('Your task: T2')
  expect(statuses()).toEqual(['dropped', 'done'])
})

test('a blocked task the person says is settled is done, and the worker is told', async () => {
  const { resume, worker, state, statuses } = resumed(['blocked: waits for the admin'], { choices: ['start'] })

  expect((await resume()).status).toBe('finished')
  expect(state.blocked).toEqual([{ task: 'T1', next: undefined }])
  expect(worker.requests[0]?.prompt).toContain('was blocked (waits for the admin)')
  expect(statuses()).toEqual(['done'])
  expect(state.documents.get('budgets')).toContain('It was blocked: waits for the admin.')
})

test('a blocked task left aside is asked about once, and the run goes on without another question', async () => {
  const { resume, worker, state, statuses } = resumed(['blocked: waits for the admin', 'pending', 'pending'], { choices: ['skip'] })

  const result = await resume()

  expect(result.status).toBe('paused')
  expect(result.reason).toContain('T1 (waits for the admin)')
  expect(state.blocked).toEqual([{ task: 'T1', next: 'T2' }])
  expect(worker.requests.map((request) => /Your task: (T\d)/.exec(request.prompt)?.[1])).toEqual(['T2', 'T3'])
  expect(statuses()).toEqual(['blocked', 'done', 'done'])
  expect([state.asked, state.next]).toEqual([[], ['T3']])
})

test('stopping at a blocked task touches nothing', async () => {
  const { resume, worker, state, statuses } = resumed(['blocked', 'pending'], { choices: ['stop'] })

  const result = await resume()

  expect([result.status, result.reason]).toEqual(['paused', 'T1 is blocked.'])
  expect(worker.requests).toHaveLength(0)
  expect(statuses()).toEqual(['blocked', 'pending'])
})

test('a blocked task found after another is asked about instead of the usual question', async () => {
  const { resume, state } = resumed(['pending', 'blocked: no key'], { choices: ['stop'] })

  const result = await resume()

  expect([result.status, result.reason]).toEqual(['paused', 'T2 is blocked: no key.'])
  expect([state.asked, state.next]).toEqual([[], []])
})

test('changes left in the tree are asked about for the task that will be done', async () => {
  const { resume, state, statuses } = resumed(['blocked', 'pending'], { choices: ['skip'], leftovers: 'check' })
  state.dirty = [PATH, 'src/a.ts']

  await resume()

  expect(state.found.map((found) => found.task)).toEqual(['T2'])
  expect(state.blocked).toHaveLength(1)
  expect(statuses()).toEqual(['blocked', 'done'])
})

test.each([
  [1, '1 document in odd/tasks could not be read'],
  [2, '2 documents in odd/tasks could not be read'],
])('with nothing to resume it says how many documents it cannot read: %p', async (count, message) => {
  const documents = Object.fromEntries(Array.from({ length: count }, (_, index) => [`old-${index}`, '# Old\n## Tasks\n- [x] done\n']))
  const { resume } = setup({ branch: 'feat/x', documents })

  const result = await resume()

  expect(result.reason).toContain('There is nothing to resume.')
  expect(result.reason).toContain(message)
})

/** A risky feature with every task in the given status, committed as it is. */
function closed(statuses: string[], options: Parameters<typeof setup>[0] = {}, branch = 'feat/x') {
  const text = marked(...statuses).replace('Risk: none.', 'Risk: item 2 (permissions).')
  const made = setup({ branch: 'feat/x', documents: { budgets: text.replace('Branch `feat/x`', `Branch \`${branch}\``) }, verify: ['bun test'], ...options })
  made.state.committed.set(PATH, made.state.documents.get('budgets')!)
  return made
}
const fixed = { requirements: [{ id: 'B1', verdict: 'met', reason: 'fixed' }], findings: [] }
const fix = { done: true, summary: 'Added the owner', checks: [], commit: 'fix: keep the owner' }
const log = (state: { documents: Map<string, string> }) => state.documents.get('budgets')!

test('a finished feature with a risk is reviewed whole, and the log and a commit say so', async () => {
  const { resume, state, worker, verifier } = closed(['done', 'done'])

  const result = await resume()

  expect(result.status).toBe('finished')
  expect(worker.requests).toHaveLength(0)
  expect(verifier.requests).toHaveLength(1)
  for (const part of ['THE WHOLE DIFF', 'S1. It lists budgets', 'item 2 (permissions)', 'passed: bun test', 'original request']) {
    expect(verifier.requests[0]?.prompt).toContain(part)
  }
  expect(verifier.requests[0]?.prompt).toContain('Files changed:\na.sql\nb.ts\n')
  expect(log(state)).toContain('(2026-12-23, final review): approved, of the changes since abc1234.')
  expect(state.commits).toEqual([{ paths: [PATH], message: 'docs(odd): review budgets', body: '' }])
  expect(state.finals).toEqual(['approved'])
})

test('the reviewer does not get what the workers said of their own tasks', async () => {
  const { start, verifier } = setup({ risks: risky })

  await start()

  expect(verifier.requests[2]?.prompt).toContain('THE WHOLE DIFF')
  expect(verifier.requests[2]?.prompt).not.toContain('Added it')
})

test('a feature already reviewed is left alone', async () => {
  const { resume, state, verifier } = closed(['done'])
  await resume()

  const again = await resume('budgets')

  expect(again.status).toBe('finished')
  expect(verifier.requests).toHaveLength(1)
  expect(state.commits).toHaveLength(1)
})

test('a feature whose tasks were all dropped is not reviewed', async () => {
  const { resume, verifier } = closed(['dropped'])

  expect((await resume('budgets')).status).toBe('finished')
  expect(verifier.requests).toHaveLength(0)
})

test('an inconclusive final review closes the feature only if the person says so', async () => {
  const refused = closed(['done'], { reviews: [unsure], confirms: [false] })
  expect((await refused.resume()).status).toBe('paused')
  expect(refused.state.asked).toEqual([{ question: 'The final review was inconclusive. Close the feature anyway?', defaultYes: false }])
  expect(refused.state.commits).toHaveLength(0)
  expect(log(refused.state)).not.toContain('final review')

  const accepted = closed(['done'], { reviews: [unsure] })
  expect((await accepted.resume()).status).toBe('finished')
  expect(log(accepted.state)).toContain('inconclusive, closed anyway')
})

test('a blocked feature the person does not correct fails, with nothing written', async () => {
  const { resume, state } = closed(['done'], { reviews: [refusal], corrects: false })

  const result = await resume()

  expect([result.status, result.reason]).toEqual(['failed', 'The final review blocks the feature.'])
  expect(state.commits).toHaveLength(0)
  expect(log(state)).not.toContain('final review')
})

test('what blocks the feature is corrected and committed with the log', async () => {
  const { resume, state, worker } = closed(['done'], { reviews: [refusal, fixed], replies: [fix] })

  const result = await resume()

  expect(result.status).toBe('finished')
  expect(worker.requests[0]?.prompt).toContain('No owner column')
  expect(state.commits).toEqual([{ paths: ['a.sql', PATH], message: 'fix: keep the owner', body: `Final review of ${PATH}` }])
  expect(log(state)).toContain('approved, of the changes since abc1234, after one correction, verified with `bun test`. Added the owner')
  expect(state.finals).toEqual(['approved after verified'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 3)
})

test('what persists is corrected twice and committed once', async () => {
  const still = { requirements: [{ id: 'B1', verdict: 'unmet', reason: 'same' }], findings: [] }
  const { resume, state, worker } = closed(['done'], { reviews: [refusal, still, fixed], replies: [fix] })

  const result = await resume()

  expect(result.status).toBe('finished')
  expect(worker.requests).toHaveLength(2)
  expect(state.commits).toEqual([{ paths: ['a.sql', PATH], message: 'fix: keep the owner', body: `Final review of ${PATH}` }])
  expect(log(state)).toContain('after two corrections, verified with `bun test`.')
})

test('a correction without a conventional message gets one', async () => {
  const { resume, state } = closed(['done'], { reviews: [refusal, fixed], replies: [{ ...fix, commit: 'owner' }] })

  await resume()

  expect(state.commits[0]?.message).toBe('fix: correct budgets after its review')
})

test('a correction that does not fix it is left uncommitted', async () => {
  const still = { requirements: [{ id: 'B1', verdict: 'unmet', reason: 'same' }], findings: [] }
  const { resume, state } = closed(['done'], { reviews: [refusal, still], replies: [fix] })

  const result = await resume()

  expect(result.status).toBe('failed')
  expect(result.reason).toContain('The correction is left in the tree')
  expect(state.commits).toHaveLength(0)
  expect(log(state)).not.toContain('final review')
})

test('a correction that was not verified is committed only if the person says so', async () => {
  const { resume, state } = closed(['done'], { reviews: [refusal, fixed], replies: [fix], result: { approved: false }, confirms: [false] })

  const result = await resume()

  expect(result.status).toBe('paused')
  expect(state.asked).toEqual([{ question: 'The correction was not verified. Commit it anyway?', defaultYes: false }])
  expect(state.commits).toHaveLength(0)
})

test('a commit of the review that fails leaves the document as it was', async () => {
  const { resume, state } = closed(['done'], { reviews: [refusal, fixed], replies: [fix] })
  state.failCommit = true

  const result = await resume()

  expect([result.status, result.reason]).toEqual(['failed', 'git commit failed'])
  expect(log(state)).not.toContain('final review')
})

test('the final review is not made with uncommitted changes', async () => {
  const { resume, state, verifier } = closed(['done'])
  state.dirty = ['src/a.ts']

  const result = await resume()

  expect(result.status).toBe('blocked')
  expect(result.reason).toContain('src/a.ts')
  expect(verifier.requests).toHaveLength(0)
})

test('the checks that did not pass are part of the result, with or without a review', async () => {
  const { start } = setup({ verify: ['bun test'], broken: ['bun test'], confirms: [true] })

  const result = await start()

  expect(result.unpassed.map((check) => [check.command, check.status])).toEqual([['bun test', 'failed']])
  expect((await setup({ verify: ['bun test'] }).start()).unpassed).toEqual([])
})

test('a feature waiting for its review is resumed only from the branch it names', async () => {
  const elsewhere = closed(['done'], {}, 'feat/y')
  const result = await elsewhere.resume()

  expect(result.reason).toBe('There is nothing to resume.')
  expect((await elsewhere.resume('budgets')).reason).toBe('Run `git switch feat/y` first.')
  expect(elsewhere.verifier.requests).toHaveLength(0)
})

test('pending tasks come before a feature that only waits for its review', async () => {
  const { resume, state, worker } = closed(['done'])
  state.documents.set('other', written('feat/x', 'Other'))
  state.committed.set('odd/tasks/other.md', state.documents.get('other')!)

  const result = await resume()

  expect(result.feature).toBe('other')
  expect(worker.requests.length).toBeGreaterThan(0)
})

const proposing = { ...approval, tests: [PROBE] }

test('the tests of the final review are committed with the log entry that closes the feature', async () => {
  const { resume, state, worker } = closed(['done'], { reviews: [proposing], probed: 0, files: [PROBE.path] })

  const result = await resume()

  expect(result.status).toBe('finished')
  expect(worker.requests[0]?.prompt).toContain('TEST')
  expect(state.commits).toEqual([{ paths: [PROBE.path, PATH], message: 'test: cover budgets', body: `Final review of ${PATH}` }])
  expect(log(state)).toContain(`approved, of the changes since abc1234, with tests added: ${PROBE.path}.`)
})

test('tests of the final review that fail leave the feature open', async () => {
  const { resume, state } = closed(['done'], { reviews: [proposing], probed: 0, files: [PROBE.path], broken: [PROBE.command] })

  const result = await resume()

  expect(result.status).toBe('failed')
  expect(result.reason).toContain('tests')
  expect(state.commits).toHaveLength(0)
  expect(log(state)).not.toContain('final review')
})

/** The check of the correction approves and proposes a test, which another worker then adds. */
const correctedThenTested = (options: Parameters<typeof setup>[0] = {}) =>
  closed(['done'], {
    reviews: [refusal, { ...fixed, tests: [PROBE] }],
    replies: [fix, done],
    probed: 0,
    changing: (runs) => [[], ['a.sql'], ['a.sql', PROBE.path]][Math.min(runs, 2)]!,
    ...options,
  })

test('the tests added after a correction are committed with it', async () => {
  const { resume, state, worker } = correctedThenTested()

  const result = await resume()

  expect(result.status).toBe('finished')
  expect(worker.requests).toHaveLength(2)
  expect(state.commits).toEqual([{ paths: ['a.sql', PROBE.path, PATH], message: 'fix: keep the owner', body: `Final review of ${PATH}` }])
  expect(log(state)).toContain(`after one correction, verified with \`bun test\`, \`${PROBE.command}\`. Added the owner`)
})

test('the tests added after a correction that fail leave the feature open', async () => {
  const { resume, state } = correctedThenTested({ broken: [PROBE.command] })

  const result = await resume()

  expect(result.status).toBe('failed')
  expect(result.reason).toContain('The correction is left in the tree')
  expect(state.commits).toHaveLength(0)
})

const CHANGE = {
  specs: [{ id: 'S1', text: 'It lists budgets by date' }],
  tasks: [{ id: 'T1', title: 'Add the date', specs: [1], files: ['a.sql'], commit: 'feat: add date' }],
  drop: [],
}
const ask: Next = { kind: 'change', comment: 'by date' }
const go: Next = { kind: 'continue' }
const halt: Next = { kind: 'stop' }
const taskOf = (request: { prompt: string }) => request.prompt.match(/Your task: (T\d)/)?.[1]

test('a change asked between tasks rewrites the plan, commits it and redoes only its task', async () => {
  const { start, state, worker, statuses } = setup({ nexts: [ask, go], changes: [CHANGE] })

  const result = await start()

  expect(result.status).toBe('finished')
  expect(worker.requests.map(taskOf)).toEqual(['T1', 'T1', 'T2'])
  expect(worker.requests[1]?.prompt).toContain('do only what is missing')
  expect(state.commits.map((commit) => commit.message)).toEqual([
    'docs(odd): plan budgets',
    'feat: add table',
    'docs(odd): change the plan of budgets',
    'feat: add date',
    'feat: add screen',
  ])
  expect(state.commits[2]).toMatchObject({ paths: [PATH], body: '' })
  expect(state.changed).toEqual([
    ['- S1. It lists budgets by date', '- T1 (S1) Add the date. Files: `a.sql`. Commit: `feat: add date`. Route: inline. Status: pending.'],
  ])
  expect(state.next).toEqual(['T2', 'T2'])
  expect(state.steps).toEqual(['plan', 'work', 'plan', 'work', 'work'])
  expect(statuses()).toEqual(['done', 'done'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 5)
})

test('the planner gets the document and the words of the person', async () => {
  const { start, planner } = setup({ nexts: [ask, halt], changes: [CHANGE] })

  await start()

  expect(planner.requests[1]?.prompt).toContain('Status: done')
  expect(planner.requests[1]?.prompt).toContain('by date')
})

test('resume asks before it starts, and takes a change there', async () => {
  const { start, resume, state, worker } = setup({ nexts: [halt, ask, go], changes: [CHANGE] })
  expect((await start()).status).toBe('paused')

  const result = await resume()

  expect(result.status).toBe('finished')
  expect(worker.requests.map(taskOf)).toEqual(['T1', 'T1', 'T2'])
  expect(state.next).toEqual(['T2', 'T2', 'T2'])
})

test('stopping at the question of resume does nothing', async () => {
  const { start, resume, state, worker } = setup({ nexts: [halt] })
  await start()

  expect((await resume()).status).toBe('paused')

  expect(worker.requests).toHaveLength(1)
  expect(state.commits).toHaveLength(2)
})

const all = written('feat/x').replaceAll('Status: pending', 'Status: done')

function closedFeature(options: Parameters<typeof setup>[0] = {}) {
  const set = setup({ branch: 'feat/x', documents: { budgets: all }, ...options })
  // With a document already there, the first thing the planner is asked is the change.
  set.dependencies.planner = fakeRunner(CHANGE).runner
  set.state.committed.set(PATH, all)
  return set
}

test('a finished feature takes a change when it is named', async () => {
  const { resume, state, worker, statuses } = closedFeature({ nexts: [ask, go] })

  const result = await resume('budgets')

  expect(result.status).toBe('finished')
  expect(worker.requests.map(taskOf)).toEqual(['T1'])
  expect(state.next).toEqual([undefined])
  expect(statuses()).toEqual(['done', 'done'])
})

test('a finished feature left as it is changes nothing', async () => {
  const { resume, state, worker } = closedFeature({ nexts: [halt] })

  expect((await resume('budgets')).status).toBe('finished')

  expect([worker.requests.length, state.commits.length]).toEqual([0, 0])
})

test.each([
  ['on another branch', (set: ReturnType<typeof closedFeature>) => void (set.state.branch = 'feat/y')],
  ['with uncommitted changes', (set: ReturnType<typeof closedFeature>) => void (set.state.dirty = ['z.ts'])],
  ['with a document that is not committed', (set: ReturnType<typeof closedFeature>) => void set.state.committed.clear()],
])('a finished feature is not asked about %s', async (_, spoil) => {
  const set = closedFeature()
  spoil(set)

  expect((await set.resume('budgets')).status).toBe('finished')

  expect(set.state.next).toEqual([])
})

test('a planner that fails at a change leaves the document, and its tokens are counted', async () => {
  const { start, dependencies, state, statuses } = setup({ nexts: [ask] })
  const planner = dependencies.planner
  let calls = 0
  dependencies.planner = { run: (request) => (++calls > 1 ? Promise.reject(new AgentError('limitTurns', FAKE_TOKENS)) : planner.run(request)) }

  const result = await start()

  expect(result.status).toBe('failed')
  expect(result.reason).toBe('The plan is not changed. limitTurns')
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 3)
  expect([statuses(), state.commits.length]).toEqual([['done', 'pending'], 2])
})

test('a change the code refuses leaves the document', async () => {
  const { start, state, statuses } = setup({ nexts: [ask], changes: [{ specs: [], tasks: [], drop: [{ id: 'T1', reason: 'r' }] }] })

  const result = await start()

  expect(result.status).toBe('failed')
  expect(result.reason).toContain('T1 is done')
  expect([statuses(), state.commits.length, state.changed.length]).toEqual([['done', 'pending'], 2, 0])
})

test('a commit of the change that fails puts the document back', async () => {
  const { start, state } = setup({ nexts: [ask], changes: [CHANGE] })
  state.failing = 'change the plan'

  const result = await start()

  expect(result.status).toBe('failed')
  expect(state.documents.get('budgets')).not.toContain('by date')
  expect(state.changed).toEqual([])
})

test('a change that rewrites a task left aside brings it back', async () => {
  const three = { ...plan, tasks: [...plan.tasks, { title: 'Task 3', specs: [1], files: [], commit: 'feat: three' }] }
  const text = renderDocument({ plan: three, branch: 'feat/x', request: 'r', tests: [], risks: [], decisions: [], date: '2026-12-23' }).replace(
    'Status: pending',
    'Status: blocked: waits',
  )
  const { resume, state, worker, dependencies } = setup({
    branch: 'feat/x',
    documents: { budgets: text },
    choices: ['skip'],
    nexts: [ask, go],
  })
  dependencies.planner = fakeRunner({ ...CHANGE, specs: [] }).runner
  state.committed.set(PATH, text)

  const result = await resume('budgets')

  expect(result.status).toBe('finished')
  expect(worker.requests.map(taskOf)).toEqual(['T2', 'T1', 'T3'])
  // Not asked before the blocked task, which has its own question.
  expect(state.next).toEqual(['T3', 'T3'])
})

/** Stops the run while the agent is at work, as Esc does. */
const stopping = (stop: AbortController): AgentRunner => ({
  run: async () => {
    stop.abort()
    throw new AgentError('Stopped.', FAKE_TOKENS)
  },
})

function stoppable(options: Parameters<typeof setup>[0] = {}) {
  const stop = new AbortController()
  const all = setup(options)
  all.dependencies.signal = stop.signal
  return { ...all, stop }
}

test('stopped while planning, nothing is written', async () => {
  const { start, stop, state, dependencies } = stoppable()
  dependencies.planner = stopping(stop)

  const result = await start()

  expect(result).toMatchObject({ status: 'paused', reason: 'Stopped.', tokens: FAKE_TOKENS })
  expect([state.documents.size, state.branch]).toEqual([0, 'main'])
})

test('stopped during the checks before a task, nothing is asked and no worker runs', async () => {
  const { start, stop, state, dependencies, worker } = stoppable({ planned: ['bun test'] })
  dependencies.shell = {
    run: async (_, options) => {
      expect(options?.signal).toBe(stop.signal)
      stop.abort()
      return { approved: true, exitCode: 130, output: '' }
    },
  }

  expect(await start()).toMatchObject({ status: 'paused', reason: 'Stopped.' })
  expect([state.asked, state.replacing, worker.requests]).toEqual([[], [], []])
})

test('stopped during a task, it is not committed, and resume does it', async () => {
  const { start, resume, stop, state, dependencies, worker, statuses } = stoppable()
  dependencies.worker = stopping(stop)

  const result = await start()

  expect(result).toMatchObject({ status: 'paused', reason: 'Stopped.' })
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 2)
  expect(state.tasks).toEqual(['T1 incomplete'])
  expect(state.asked).toEqual([])
  expect(state.commits).toHaveLength(1)
  expect(statuses()).toEqual(['pending', 'pending'])

  dependencies.signal = undefined
  dependencies.worker = worker.runner
  expect((await resume()).status).toBe('finished')
})

test('stopped while the plan is changed, it stays as it was', async () => {
  const { start, stop, state, dependencies, planner } = stoppable({ nexts: [{ kind: 'change', comment: 'by date' }] })
  let plans = 0
  dependencies.planner = { run: (request) => (plans++ ? stopping(stop).run(request) : planner.runner.run(request)) }

  const result = await start()

  expect(result).toMatchObject({ status: 'paused', reason: 'Stopped.' })
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 3)
  expect(state.changed).toEqual([])
})

test('stopped during the final review, the feature is not closed', async () => {
  const { start, stop, state, dependencies, verifier } = stoppable({ risks: risky })
  let reviews = 0
  dependencies.verifier = {
    ...dependencies.verifier,
    runner: { run: (request) => (++reviews < 3 ? verifier.runner.run(request) : stopping(stop).run(request)) },
  }

  expect(await start()).toMatchObject({ status: 'paused', reason: 'Stopped.' })
  expect(state.asked).toEqual([])
  expect(state.documents.get('budgets')).not.toContain('final review')
})

test('the agents of each step are given the signal', async () => {
  const { start, stop, planner, worker, verifier } = stoppable({ risks: risky })

  expect((await start()).status).toBe('finished')

  const requests = [...planner.requests, ...worker.requests, ...verifier.requests]
  expect(requests.map((request) => request.signal === stop.signal)).toEqual(requests.map(() => true))
})

test('each task says which it is to whoever shows its work', async () => {
  const { start, worker } = setup()

  await start()

  expect(worker.requests.map((request) => request.about)).toEqual(['T1 Add the table', 'T2 Add the screen'])
})

test('the tasks of a risky feature have their lenses and their final review none', async () => {
  const lensed = { ...approval, lenses: ['risk'], lensesReason: 'permissions' }
  const { start, state, dependencies } = setup({ risks: risky, reviews: [lensed] })
  const lens = fakeRunner({ findings: [] })
  dependencies.verifier.lenses = { risk: lens.runner, resilience: lens.runner, readability: lens.runner, reliability: lens.runner }

  const result = await start()

  expect(result.status).toBe('finished')
  expect(state.steps).toEqual(['plan', 'work', 'verify', 'review-risk', 'work', 'verify', 'review-risk', 'verify'])
  expect(result.tokens.total).toBe(FAKE_TOKENS.total * 8)
})
