// A stand-in for registry.npmjs.org: it answers for one package, built from the files given.
import { createHash } from 'node:crypto'
import type { Fetch } from '../src/adapters/packages.ts'

export interface Published {
  name?: string
  version?: string
  /** What the registry says the tarball hashes to. */
  integrity?: string
  /** Where the registry says the tarball is. */
  tarball?: string
  /** The folder the tarball holds everything in. */
  top?: string
}

export async function fakeRegistry(files: Record<string, string>, published: Published = {}) {
  const { name = 'demo', version = '1.0.0', top = 'package' } = published
  const entries = Object.fromEntries(Object.entries(files).map(([path, content]) => [`${top}/${path}`, content]))
  const bytes = await new Bun.Archive(entries, { compress: 'gzip' }).bytes()
  const integrity = published.integrity ?? `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  const tarball = published.tarball ?? `https://registry.npmjs.org/${name}/-/${version}.tgz`
  const asked: string[] = []

  const fetch: Fetch = async (url) => {
    asked.push(url)
    return url === tarball ? new Response(bytes) : Response.json({ name, version, dist: { tarball, integrity } })
  }

  return { fetch, asked }
}

export const skill = (name: string, description = `Does ${name}.`, body = `# ${name}\n`) => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`
