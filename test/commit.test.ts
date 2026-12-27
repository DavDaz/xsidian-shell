import { expect, test } from 'bun:test'
import { commitSmall, type Choice, type Offer } from '../src/core/commit.ts'
import { XsidianError } from '../src/core/errors.ts'
import type { Outcome } from '../src/core/phases/work.ts'
import type { History } from '../src/core/project.ts'

const outcome: Outcome = { status: 'verified', summary: 'Done', checks: [], files: ['a.ts'], diff: 'D', commit: 'fix(copy): say it renews' }

function setup({
  branch = 'main' as string | null,
  branches = ['main'],
  choices = [{ kind: 'here' }] as Choice[],
  confirms = true,
  blocked = undefined as string | undefined,
  fails = false,
} = {}) {
  const offers: Offer[] = []
  const asked: { question: string; defaultYes: boolean }[] = []
  const state = { branch: branch ?? undefined, started: [] as string[], commits: [] as { paths: string[]; message: string; body: string }[] }
  const history: History = {
    branch: async () => state.branch,
    isDefault: async (other) => other === 'main',
    hasBranch: async (other) => branches.includes(other),
    startBranch: async (name) => {
      state.started.push(name)
      state.branch = name
    },
    blocker: async () => blocked,
    isCommitted: async () => false,
    startOf: async () => undefined,
    commit: async (paths, message, body) => {
      if (fails) throw new XsidianError('git commit failed')
      state.commits.push({ paths, message, body })
    },
    skippedHooks: async () => ['pre-commit'],
  }
  const dependencies = {
    history,
    offer: async (offer: Offer) => {
      offers.push(offer)
      return choices[Math.min(offers.length, choices.length) - 1]!
    },
    confirm: async (question: string, defaultYes: boolean) => (asked.push({ question, defaultYes }), confirms),
  }
  const run = (changes: Partial<Outcome> = {}, request = 'Change the copy') => commitSmall(dependencies, { ...outcome, ...changes }, request)

  return { run, offers, asked, state }
}

test('on the default branch a new one is offered first, and the commit goes there', async () => {
  const { run, offers, state } = setup({ choices: [{ kind: 'branch' }] })

  const result = await run()

  expect(offers).toEqual([{ message: 'fix(copy): say it renews', current: 'main', branch: 'fix/say-it-renews', initial: 'branch' }])
  expect(state.started).toEqual(['fix/say-it-renews'])
  expect(state.commits).toEqual([{ paths: ['a.ts'], message: 'fix(copy): say it renews', body: '' }])
  expect(result).toEqual({
    status: 'committed',
    message: 'fix(copy): say it renews',
    branch: 'fix/say-it-renews',
    previous: 'main',
    left: [],
    skippedHooks: ['pre-commit'],
  })
})

test('the default branch can be committed on', async () => {
  const { run, state } = setup()

  const result = await run()

  expect(state.started).toEqual([])
  expect(result).toMatchObject({ status: 'committed', branch: 'main' })
  expect(result).not.toHaveProperty('previous')
})

test('on another branch no new one is offered', async () => {
  const { run, offers } = setup({ branch: 'feat/x' })

  await run()

  expect(offers[0]).toEqual({ message: 'fix(copy): say it renews', current: 'feat/x', initial: 'here' })
})

test('without a branch only a new one is offered', async () => {
  const { run, offers, state } = setup({ branch: null, choices: [{ kind: 'branch' }] })

  const result = await run()

  expect(offers[0]).toEqual({ message: 'fix(copy): say it renews', branch: 'fix/say-it-renews', initial: 'branch' })
  expect(state.started).toEqual(['fix/say-it-renews'])
  expect(result).not.toHaveProperty('previous')
})

test('a branch name that exists is not reused', async () => {
  const { run, offers } = setup({ branches: ['main', 'fix/say-it-renews', 'fix/say-it-renews-2'] })

  await run()

  expect(offers[0]?.branch).toBe('fix/say-it-renews-3')
})

test.each([
  [undefined, 'Change the copy', 'chore: Change the copy', 'chore/change-the-copy'],
  ['  \n ', 'Change\nthe copy', 'chore: Change the copy', 'chore/change-the-copy'],
  ['Update the copy', 'x y', 'Update the copy', 'feat/update-the-copy'],
  ['Fix!: drop it', 'x y', 'Fix!: drop it', 'fix/drop-it'],
])('the message %p of the request %p is %p, on %p', async (commit, request, message, branch) => {
  const { run, offers } = setup()

  await run({ commit }, request)

  expect(offers[0]).toMatchObject({ message, branch })
})

test('a long request makes a short message', async () => {
  const { run, offers } = setup()

  await run({ commit: undefined }, 'word '.repeat(60))

  expect(offers[0]!.message.length).toBeLessThanOrEqual(72)
})

test('a changed message is offered again, with its branch', async () => {
  const { run, offers, state } = setup({ choices: [{ kind: 'message', message: ' docs: explain\nit ' }, { kind: 'branch' }] })

  await run()

  expect(offers[1]).toMatchObject({ message: 'docs: explain it', branch: 'docs/explain-it' })
  expect(state.commits[0]?.message).toBe('docs: explain it')
})

test('leaving it commits nothing and makes no branch', async () => {
  const { run, state } = setup({ choices: [{ kind: 'leave' }] })

  expect(await run()).toEqual({ status: 'left' })
  expect([state.started, state.commits]).toEqual([[], []])
})

test.each(['failed', 'incomplete', 'rejected', 'unchanged'] as const)('a change that ended %s is not offered', async (status) => {
  const { run, offers } = setup()

  expect(await run({ status })).toBeUndefined()
  expect(offers).toEqual([])
})

test('a change that was not verified is left unless the person says otherwise', async () => {
  const { run, offers } = setup()

  await run({ status: 'unverified' })

  expect(offers[0]).toMatchObject({ initial: 'leave', doubt: 'It was not verified.' })
})

test('so is one the review could not tell about', async () => {
  const { run, offers } = setup()

  await run({ review: { status: 'inconclusive', requirements: [], findings: [], cut: false } })

  expect(offers[0]).toMatchObject({ initial: 'leave', doubt: 'The review could not tell everything.' })
})

test.each([
  [false, ['a.ts'], ['report.xml']],
  [true, ['a.ts', 'report.xml'], []],
])('files the checks created are asked about, and %p commits %p', async (confirms, committed, left) => {
  const { run, asked, state } = setup({ confirms })

  const result = await run({ files: ['a.ts', 'report.xml'], checkFiles: ['report.xml'] })

  expect(asked).toEqual([{ question: 'The checks also changed these files: report.xml. Commit them too?', defaultYes: false }])
  expect(state.commits[0]?.paths).toEqual(committed)
  expect(result).toMatchObject({ left })
})

test('when only the checks changed files, refusing them leaves nothing to commit', async () => {
  const { run, state } = setup({ confirms: false, choices: [{ kind: 'branch' }] })

  expect(await run({ files: ['report.xml'], checkFiles: ['report.xml'] })).toEqual({ status: 'left' })
  expect([state.started, state.commits]).toEqual([[], []])
})

test('nothing is offered when Git cannot say who commits', async () => {
  const { run, offers } = setup({ blocked: 'no identity' })

  const result = await run()

  expect(result).toMatchObject({ status: 'unavailable' })
  expect(offers).toEqual([])
})

test('a commit that fails says why, and on which branch the changes are', async () => {
  const { run } = setup({ fails: true, choices: [{ kind: 'branch' }] })

  expect(await run()).toEqual({ status: 'failed', reason: 'git commit failed', branch: 'fix/say-it-renews' })
})
