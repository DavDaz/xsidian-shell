import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createShell, outsidePaths } from '../src/adapters/shell.ts'
import { tempDirectory } from './temp-repo.ts'

const yes = async () => 'once' as const

test('asks with the whole command and runs nothing when refused', async () => {
  const root = tempDirectory()
  const asked: string[] = []
  const shell = createShell(root, async (command) => (asked.push(command), 'no'))

  expect(await shell.run('touch a && touch b')).toEqual({ approved: false })
  expect(asked).toEqual(['touch a && touch b'])
  expect(existsSync(join(root, 'a'))).toBe(false)
})

test('runs an approved command in the project and gives its exit code and output', async () => {
  const root = tempDirectory()

  const result = await createShell(root, yes).run('pwd; echo oops >&2; exit 3')

  expect(result).toEqual({ approved: true, exitCode: 3, output: `${root}\noops\n` })
})

test('asks again for every run', async () => {
  let asked = 0
  const shell = createShell(tempDirectory(), async () => (asked++, 'once'))

  await shell.run('true')
  await shell.run('true')

  expect(asked).toBe(2)
})

test('gives no input, so a command cannot wait for the person', async () => {
  expect(await createShell(tempDirectory(), yes).run('cat')).toEqual({ approved: true, exitCode: 0, output: '' })
})

test('keeps only the end of a long output', async () => {
  const result = await createShell(tempDirectory(), yes, { maxOutput: 20 }).run('seq 1000')

  const all = Array.from({ length: 1000 }, (_, index) => `${index + 1}\n`).join('')
  expect(result.approved && result.output).toBe(`(cut: start not shown)\n${all.slice(-20)}`)
})

test('kills the whole group when the time runs out, and says so', async () => {
  const root = tempDirectory()

  const result = await createShell(root, yes, { timeoutMs: 200 }).run('(sleep 1; touch late) & sleep 5')

  expect(result.approved && result.exitCode).not.toBe(0)
  expect(result.approved && result.output).toContain('timed out')
  await Bun.sleep(1200)
  expect(existsSync(join(root, 'late'))).toBe(false)
})

test('a command approved for the run is not asked about again, and is said to run', async () => {
  const asked: [string, boolean][] = []
  const said: string[] = []
  const shell = createShell(tempDirectory(), async (command, remembered) => (asked.push([command, remembered]), 'run'), {
    onRemembered: (command) => said.push(command),
  })

  await shell.run('true', { remember: 'true' })
  expect(said).toEqual([])
  expect(await shell.run('true', { remember: 'true' })).toMatchObject({ approved: true, exitCode: 0 })

  expect(asked).toEqual([['true', true]])
  expect(said).toEqual(['true'])
})

test('one approval covers the commands remembered under the same text, and no other', async () => {
  const asked: string[] = []
  const shell = createShell(tempDirectory(), async (command) => (asked.push(command), 'run'))

  await shell.run('echo a', { remember: 'echo' })
  await shell.run('echo b', { remember: 'echo' })
  await shell.run('echo c', { remember: 'other' })

  expect(asked).toEqual(['echo a', 'echo c'])
})

test('a command with nothing to remember it by is asked about, whatever was approved', async () => {
  const asked: [string, boolean][] = []
  const shell = createShell(tempDirectory(), async (command, remembered) => (asked.push([command, remembered]), 'run'))

  await shell.run('true', { remember: 'true' })
  await shell.run('true')
  await shell.run('true')

  expect(asked).toEqual([['true', true], ['true', false], ['true', false]])
})

test('an approval for once is not remembered', async () => {
  let asked = 0
  const shell = createShell(tempDirectory(), async () => (asked++, 'once'))

  await shell.run('true', { remember: 'true' })
  await shell.run('true', { remember: 'true' })

  expect(asked).toBe(2)
})

const ROOT = '/home/someone/project'

test.each([
  ['find / -name "psycopg*" -maxdepth 6 2>/dev/null', ['/']],
  ['ls -la /home/ec2-user/eval; find /home/ec2-user/compare', ['/home/ec2-user/eval', '/home/ec2-user/compare']],
  ['cd /home/ec2-user/other 2>/dev/null', ['/home/ec2-user/other']],
  ['pnpm test > /tmp/out.txt', ['/tmp/out.txt']],
  ['cp --target-directory=/tmp a', ['/tmp']],
  ['cat ../secret', ['../secret']],
  ['cd api && cat ../../x', ['../../x']],
  ['cat ~/notes "$HOME/a" ${HOME}/b', ['~/notes', '$HOME/a', '${HOME}/b']],
  ['ls ~root', ['~root']],
  ['cat /tmp/a /tmp/a', ['/tmp/a']],
])('warns about %p', (command, paths) => {
  expect(outsidePaths(ROOT, command)).toEqual(paths)
})

test.each([
  'cd api && pnpm test --runInBand',
  'DATABASE_URL=postgresql://user:pass@host/database python3 database/tests/verify.py',
  'curl http://localhost:3000/api',
  `cat ${ROOT}/a src/b ./c .`,
  'cd api && cat ../README.md',
  'sed -n "/pattern/p" a',
  'git log main..feature/x HEAD~3..HEAD',
  'echo hi 2>/dev/null >/dev/stderr',
  "node -e '// a comment'",
])('says nothing about %p', (command) => {
  expect(outsidePaths(ROOT, command)).toEqual([])
})

test('a path under the home folder is fine when the project holds it', () => {
  expect(outsidePaths(join(homedir(), 'work'), 'cat ~/work/a $HOME/work/b')).toEqual([])
})
