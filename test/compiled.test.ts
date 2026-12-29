// The executable has to load the code of a package from disk, with its own dependencies.
import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import pkg from '../package.json'
import { modelEntry, modelSource } from './package-source.ts'
import { tempDirectory, write } from './temp-repo.ts'

/** The flags of `bun run build`, so they cannot drift from the ones tried here. */
const FLAGS = pkg.scripts.build
  .split('&&')
  .find((command) => command.trim().startsWith('bun build'))!
  .split(/\s+/)
  .filter((part) => part.startsWith('--') && part !== '--outfile')

test('a compiled program installs the dependencies of a TypeScript package, and loads it with a model of the host', () => {
  const home = tempDirectory()
  const folder = join(home, '.xsidian-shell', 'packages', 'demo')
  write(folder, 'package.json', JSON.stringify({ name: 'demo', dependencies: { dep: 'file:./vendor/dep' } }))
  // Found only by what its package.json says.
  write(folder, 'vendor/dep/package.json', JSON.stringify({ name: 'dep', version: '1.0.0', exports: './lib/main.js' }))
  write(folder, 'vendor/dep/lib/main.js', "export const word = 'from its dependency'")
  write(folder, 'xsidian-shell.json', JSON.stringify({ name: 'demo', version: '1.0.0', skills: [], extensions: ['index.ts'] }))
  write(
    folder,
    'index.ts',
    `import { word } from 'dep'
export default (xsidian: any): void => {
  ${modelSource()}
  const said: string = word
  xsidian.provider({ id: 'demo', models: [${JSON.stringify(modelEntry('one'))}], create: () => Object.assign(new Scripted(), { said }) })
}
`,
  )

  const build = tempDirectory()
  const adapter = (name: string) => JSON.stringify(resolve(import.meta.dirname, '../src/adapters', name))
  write(
    build,
    'program.ts',
    `import { loadExtensions, modelOptions } from ${adapter('extensions.ts')}
import { installDependencies, listPackages } from ${adapter('packages.ts')}
import { openModel } from ${adapter('strands/agent.ts')}
const home = process.argv[2]!
await installDependencies(${JSON.stringify(folder)})
const loaded = await loadExtensions(home, (await listPackages(home)).packages)
const said = loaded.problems.length === 0 && (openModel(modelOptions(loaded, { model: 'demo/one' })) as unknown as { said: string }).said
console.log(JSON.stringify({ names: loaded.names, problems: loaded.problems, said }))
`,
  )

  const compiled = Bun.spawnSync([process.execPath, 'build', ...FLAGS, '--outfile', join(build, 'program'), 'program.ts'], { cwd: build })
  expect(compiled.stderr.toString()).not.toContain('error')
  expect(compiled.exitCode).toBe(0)

  const ran = Bun.spawnSync([join(build, 'program'), home], { cwd: build, env: { PATH: process.env.PATH!, HOME: home } })

  expect(ran.stderr.toString()).toBe('')
  expect(JSON.parse(ran.stdout.toString())).toEqual({ names: ['demo'], problems: [], said: 'from its dependency' })
}, 60_000)
