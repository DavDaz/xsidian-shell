// A workspace that leaves out what was already changed, so a step is judged by what it changed itself.
import type { Workspace } from './project.ts'

/** A workspace that sees only what differs from `tree`, the files already changed before. */
export function since(workspace: Workspace, tree: Map<string, string>): Workspace {
  /** The files that were changed before and are as they were. */
  async function untouched(all: string[]): Promise<string[]> {
    const still = all.filter((file) => tree.has(file))
    const same = await Promise.all(still.map(async (file) => (await workspace.diff(all.filter((other) => other !== file))) === tree.get(file)))
    return still.filter((_, index) => same[index])
  }

  return {
    create: (path, content) => workspace.create(path, content),
    edit: (path, from, to) => workspace.edit(path, from, to),
    replace: (path, edits) => workspace.replace(path, edits),
    write: (path, content) => workspace.write(path, content),
    checkpoint: (from) => workspace.checkpoint(from),
    async changes() {
      const all = await workspace.changes()
      const old = new Set(await untouched(all))
      // One that was changed and no longer is, was changed back.
      const reverted = [...tree.keys()].filter((file) => !all.includes(file))
      return [...all.filter((file) => !old.has(file)), ...reverted].sort()
    },
    async diff(except = []) {
      return workspace.diff([...except, ...(await untouched(await workspace.changes()))])
    },
  }
}
