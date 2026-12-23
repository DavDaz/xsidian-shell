import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const CORE = join(import.meta.dir, '../src/core')

// core/ may import its own files and zod. Everything else arrives as a parameter.
const ALLOWED_IMPORT = /^(\.\/.*|zod)$/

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

    return [...specifiers.filter((path) => !ALLOWED_IMPORT.test(path)), ...globals].map((use) => `${file}: ${use}`)
  })

  expect(violations).toEqual([])
})
