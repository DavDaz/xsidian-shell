import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

const CORE = join(import.meta.dir, '../src/core')

// core/ may import its own files and zod. Everything else arrives as a parameter.
function isAllowed(specifier: string, file: string): boolean {
  if (specifier === 'zod') return true
  return specifier.startsWith('.') && resolve(CORE, dirname(file), specifier).startsWith(CORE + sep)
}

test.each([
  ['./errors.ts', 'flow.ts', true],
  ['../schemas.ts', 'phases/classify.ts', true],
  ['zod', 'schemas.ts', true],
  ['../adapters/config.ts', 'flow.ts', false],
  ['../../adapters/config.ts', 'phases/classify.ts', false],
  ['../core-other/x.ts', 'flow.ts', false],
  ['node:fs', 'flow.ts', false],
])('import %s from %s is allowed: %p', (specifier, file, allowed) => {
  expect(isAllowed(specifier, file)).toBe(allowed)
})

const ROOT = join(import.meta.dir, '..')

// The engine of Pi was taken out, as it was too much to depend on (PLAN.md, "One engine").
test('of Pi, only the library of the screen is used', async () => {
  const files = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))
  // Every mention in quotes, so an import made while it runs counts too.
  const used = files.flatMap((file) => [...readFileSync(join(ROOT, 'src', file), 'utf8').matchAll(/['"](@earendil-works\/[^'"]+)['"]/g)].map((found) => found[1]!))
  const { dependencies } = await Bun.file(join(ROOT, 'package.json')).json()

  expect([...new Set(used)]).toEqual(['@earendil-works/pi-tui'])
  expect(Object.keys(dependencies).filter((name) => name.startsWith('@earendil-works/'))).toEqual(['@earendil-works/pi-tui'])
})

test('core does not depend on adapters, Strands, disk or terminal', () => {
  const transpiler = new Bun.Transpiler({ loader: 'ts' })
  const files = readdirSync(CORE, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))
  expect(files.length).toBeGreaterThan(0)

  const violations = files.flatMap((file) => {
    const source = readFileSync(join(CORE, file), 'utf8')
    // The transpiler skips type-only imports, so match the specifiers in the source too.
    const specifiers = [
      ...transpiler.scanImports(source).map((found) => found.path),
      ...[...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((found) => found[1]!),
    ]
    const globals = [...source.matchAll(/\b(process|Bun|console)\./g)].map((found) => found[1]!)

    return [...specifiers.filter((path) => !isAllowed(path, file)), ...globals].map((use) => `${file}: ${use}`)
  })

  expect(violations).toEqual([])
})

test('only one module imports code by a path, which is how the code of a package is run', () => {
  const files = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))
  const importing = files.filter((file) => /\bawait import\(/.test(readFileSync(join(ROOT, 'src', file), 'utf8')))

  expect(importing).toEqual([join('adapters', 'extensions.ts')])
})

test('only one module reads or writes the file of the saved keys', () => {
  const files = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))
  const naming = files.filter((file) => /['"`]credentials\.json|\/credentials\.json['"`]/.test(readFileSync(join(ROOT, 'src', file), 'utf8')))

  expect(naming).toEqual([join('adapters', 'credentials.ts')])
})
