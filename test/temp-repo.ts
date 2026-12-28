import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach } from 'bun:test'

const created: string[] = []

afterEach(() => {
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true })
})

export function tempDirectory(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'xsidian-shell-')))
  created.push(directory)
  return directory
}

export function write(root: string, path: string, content: string | Uint8Array): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

export function git(root: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' })
}

/** A repository with the given files, all staged. */
export function tempRepo(files: Record<string, string> = {}): string {
  const root = tempDirectory()
  git(root, 'init')
  for (const [path, content] of Object.entries(files)) write(root, path, content)
  git(root, 'add', '--all', '--force')
  return root
}
