import { expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tempDirectory, write } from './temp-repo.ts'

test('the temporary folders of every test file are removed, not only of the first that imports the helper', () => {
  const files = tempDirectory()
  const temporary = tempDirectory()
  const helper = JSON.stringify(resolve(import.meta.dirname, 'temp-repo.ts'))
  const names = ['one.test.ts', 'two.test.ts']
  for (const name of names) {
    write(files, name, `import { test } from 'bun:test'\nimport { tempDirectory } from ${helper}\ntest('${name}', () => void tempDirectory())\n`)
  }

  const run = Bun.spawnSync([process.execPath, 'test', ...names.map((name) => join(files, name))], {
    cwd: resolve(import.meta.dirname, '..'),
    env: { ...process.env, TMPDIR: temporary },
  })

  expect(run.stderr.toString()).toContain('2 pass')
  expect(readdirSync(temporary).filter((name) => name.startsWith('xsidian'))).toEqual([])
})
