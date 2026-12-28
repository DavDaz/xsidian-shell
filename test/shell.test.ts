import { expect, test } from 'bun:test'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createShell, outsidePaths } from '../src/adapters/shell.ts'
import { tempDirectory, write } from './temp-repo.ts'

const yes = async () => 'once' as const

/** Asked about, and harmless in a temporary folder. */
const DELICATE = 'rm -rf scratch'

test('an ordinary command runs without asking', async () => {
  const asked: string[] = []
  const shell = createShell(tempDirectory(), async (command) => (asked.push(command), 'no'))

  expect(await shell.run('echo hi')).toEqual({ approved: true, exitCode: 0, output: 'hi\n' })
  expect(asked).toEqual([])
})

test('a delicate command is asked about with all of it, and runs nothing when refused', async () => {
  const root = tempDirectory()
  const asked: string[] = []
  const shell = createShell(root, async (command) => (asked.push(command), 'no'))

  expect(await shell.run(`touch a && ${DELICATE}`)).toEqual({ approved: false })
  expect(asked).toEqual([`touch a && ${DELICATE}`])
  expect(existsSync(join(root, 'a'))).toBe(false)
})

test('a blocked command is not asked about and does not run', async () => {
  const root = tempDirectory()
  const asked: string[] = []
  const blocked: [string, string][] = []
  const shell = createShell(root, async (command) => (asked.push(command), 'run'), {
    onBlocked: (command, reason) => blocked.push([command, reason]),
  })

  const result = await shell.run('touch a && git push', { remember: 'x' })

  expect(result).toEqual({ approved: false, blocked: expect.stringContaining('Git') })
  expect([asked, existsSync(join(root, 'a'))]).toEqual([[], false])
  expect(blocked).toEqual([['touch a && git push', expect.stringContaining('Git')]])
})

test('runs a command in the project and gives its exit code and output', async () => {
  const root = tempDirectory()

  const result = await createShell(root, yes).run('pwd; echo oops >&2; exit 3')

  expect(result).toEqual({ approved: true, exitCode: 3, output: `${root}\noops\n` })
})

test('asks again for every run', async () => {
  let asked = 0
  const shell = createShell(tempDirectory(), async () => (asked++, 'once'))

  await shell.run(DELICATE)
  await shell.run(DELICATE)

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

test('a command of the program that runs without a question is told, one of the worker is not', async () => {
  const said: string[] = []
  const shell = createShell(tempDirectory(), yes, { onRun: (command) => said.push(command) })

  await shell.run('echo a', { remember: 'echo a' })
  await shell.run('echo b')

  expect(said).toEqual(['echo a'])
})

test('a command approved for the run is not asked about again, and is told', async () => {
  const asked: [string, boolean][] = []
  const said: string[] = []
  const shell = createShell(tempDirectory(), async (command, remembered) => (asked.push([command, remembered]), 'run'), {
    onRun: (command) => said.push(command),
  })

  await shell.run(DELICATE, { remember: DELICATE })
  expect(said).toEqual([])
  expect(await shell.run(DELICATE, { remember: DELICATE })).toMatchObject({ approved: true, exitCode: 0 })

  expect(asked).toEqual([[DELICATE, true]])
  expect(said).toEqual([DELICATE])
})

test('one approval covers the commands remembered under the same text, and no other', async () => {
  const asked: string[] = []
  const shell = createShell(tempDirectory(), async (command) => (asked.push(command), 'run'))

  await shell.run('rm -rf a', { remember: 'rm' })
  await shell.run('rm -rf b', { remember: 'rm' })
  await shell.run('rm -rf c', { remember: 'other' })

  expect(asked).toEqual(['rm -rf a', 'rm -rf c'])
})

test('a command with nothing to remember it by is asked about, whatever was approved', async () => {
  const asked: [string, boolean][] = []
  const shell = createShell(tempDirectory(), async (command, remembered) => (asked.push([command, remembered]), 'run'))

  await shell.run(DELICATE, { remember: DELICATE })
  await shell.run(DELICATE)
  await shell.run(DELICATE)

  expect(asked).toEqual([[DELICATE, true], [DELICATE, false], [DELICATE, false]])
})

test('an approval for once is not remembered', async () => {
  let asked = 0
  const shell = createShell(tempDirectory(), async () => (asked++, 'once'))

  await shell.run(DELICATE, { remember: DELICATE })
  await shell.run(DELICATE, { remember: DELICATE })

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

test('a given environment is all the command sees', async () => {
  process.env.XSIDIAN_SHELL_SECRET = 'leak'
  const shell = createShell(tempDirectory(), yes, { env: { PATH: process.env.PATH, ONLY: 'this' } })

  expect(await shell.run('echo "[$XSIDIAN_SHELL_SECRET] $ONLY"')).toMatchObject({ output: '[] this\n' })
  delete process.env.XSIDIAN_SHELL_SECRET
})

test('a command that names the forbidden folder is blocked', async () => {
  const project = tempDirectory()
  const copy = tempDirectory()
  const blocked: string[] = []
  const shell = createShell(copy, yes, { forbidden: project, onBlocked: (command) => blocked.push(command) })

  for (const command of [`cat ${project}/a`, `cd ${project} && touch a`, 'ls ../' + project.split('/').pop()]) {
    expect(await shell.run(command)).toEqual({ approved: false, blocked: expect.stringContaining('project') })
  }
  expect(await shell.run('echo hi')).toMatchObject({ exitCode: 0 })
  expect(blocked).toHaveLength(3)
})

test('what a command leaves running is stopped when asked for', async () => {
  const root = tempDirectory()
  const shell = createShell(root, yes, { stopLeftovers: true, timeoutMs: 5_000 })

  const started = performance.now()
  const result = await shell.run('(sleep 1; touch late) & echo done')

  expect(result).toMatchObject({ exitCode: 0, output: 'done\n' })
  await Bun.sleep(1_500)
  expect(existsSync(join(root, 'late'))).toBe(false)
  expect(performance.now() - started).toBeLessThan(4_000)
})

test('a command of the program can be stopped', async () => {
  const stop = new AbortController()
  const shell = createShell(tempDirectory(), yes)
  setTimeout(() => stop.abort(), 100)

  const result = await shell.run('sleep 5', { signal: stop.signal })

  expect(result).toMatchObject({ approved: true, exitCode: 130, stopped: 'cancelled' })
})

test('with downloads asked about, a program the project has runs without a question', async () => {
  const root = tempDirectory()
  write(root, 'node_modules/.bin/vitest', '')
  write(root, 'node_modules/@angular/cli/package.json', '{}')
  write(root, 'web/node_modules/.bin/vite', '')
  const asked: string[] = []
  const shell = createShell(root, async (command) => (asked.push(command), 'no'), { askDownloads: true })

  // `true ||` judges the command without running npx.
  await shell.run('true || npx vitest')
  await shell.run('true || npx @angular/cli build')
  await shell.run('true || (cd web && npx vite build)')
  expect(asked).toEqual([])

  await shell.run('true || npx vite')
  await shell.run('true || npx ../../vitest')
  expect(asked).toEqual(['true || npx vite', 'true || npx ../../vitest'])
})

test('without asking about downloads, npx runs as before', async () => {
  const asked: string[] = []
  const shell = createShell(tempDirectory(), async (command) => (asked.push(command), 'no'))

  expect(await shell.run('true || npx -y cowsay')).toMatchObject({ approved: true })
  expect(asked).toEqual([])
})

test('where it is allowed, removing a temporary folder the command made is not asked about', async () => {
  const asked: string[] = []
  const shell = createShell(tempDirectory(), async (command) => (asked.push(command), 'no'), { ownTemporaries: true })

  const result = await shell.run('d=$(mktemp -d); touch "$d/a"; rm -rf "$d"; test ! -e "$d" && echo gone')

  expect(result).toEqual({ approved: true, exitCode: 0, output: 'gone\n' })
  expect(asked).toEqual([])
})

const CONFIG = 'xsidian-shell.config.json'
const configured = () => {
  const root = tempDirectory()
  write(root, CONFIG, '{"verify":["bun test"]}')
  return root
}

test.each([
  ['rewrites', `echo '{}' > ${CONFIG}`],
  ['removes', `rm ${CONFIG}`],
  ['moves', `mv ${CONFIG} old.json`],
  ['replaces with a link', `echo '{}' > other.json && ln -sf other.json ${CONFIG}`],
])('a command that %s the configuration has it put back, and it is said', async (_, command) => {
  const root = configured()
  const restored: string[] = []
  const shell = createShell(root, yes, { onRestored: (ran) => restored.push(ran) })

  const result = await shell.run(command)

  expect(result).toMatchObject({ approved: true, exitCode: 0, output: expect.stringContaining(`${CONFIG} was changed`) })
  expect(lstatSync(join(root, CONFIG)).isSymbolicLink()).toBe(false)
  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('{"verify":["bun test"]}')
  expect(restored).toEqual([command])
})

test('a configuration a command creates where there was none is removed', async () => {
  const root = tempDirectory()

  const result = await createShell(root, yes).run(`echo '{"format":"true"}' > ${CONFIG}`)

  expect(result).toMatchObject({ output: expect.stringContaining('put back') })
  expect(existsSync(join(root, CONFIG))).toBe(false)
})

test('what the person changes in it between commands is kept', async () => {
  const root = configured()
  const shell = createShell(root, yes)
  await shell.run('true')
  write(root, CONFIG, '{}')

  expect(await shell.run('true')).toEqual({ approved: true, exitCode: 0, output: '' })
  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('{}')
})

test('commands that run at the same time leave it as it was before the first', async () => {
  const root = configured()
  const shell = createShell(root, yes)

  // The second starts after the first changed it, and ends after the first put it back.
  await Promise.all([shell.run(`echo '{}' > ${CONFIG}; sleep 0.3`), shell.run(`sleep 0.1; cat ${CONFIG}; sleep 0.5`)])

  expect(readFileSync(join(root, CONFIG), 'utf8')).toBe('{"verify":["bun test"]}')
})

test('who reads the output as it comes is told too', async () => {
  let heard = ''
  const shell = createShell(configured(), yes)

  await shell.run(`rm ${CONFIG}`, { live: { onOutput: (chunk) => (heard += chunk) } })

  expect(heard).toContain('put back')
})
