/** Read-only view of the project xsidian-shell works on. Writing is `Workspace`, so a reader cannot edit. */
export interface Project {
  readonly root: string
  list(): Promise<FileListing>
  /** In the whole project, or only in the file or folder given. */
  search(text: string, path?: string): Promise<SearchResult>
  read(path: string): Promise<FileContent>
  /** True only for a file that list, search and read would show. */
  exists(path: string): Promise<boolean>
}

export interface FileListing {
  files: string[]
  /** Visible files, including the ones cut from `files`. */
  total: number
  /** Files withheld because they are sensitive or lead outside the visible project. */
  hidden: number
  /** Files left out by the `exclude` setting. */
  excluded: number
  truncated: boolean
}

export interface SearchResult {
  matches: { path: string; line: number; text: string }[]
  truncated: boolean
}

export interface FileContent {
  path: string
  text: string
  truncated: boolean
}

export interface Replacement {
  oldText: string
  newText: string
}

/** The changes xsidian-shell makes to a project. Only the worker gets one. */
export interface Workspace {
  /** Files that differ from the commit found on the first call, new files included. */
  changes(): Promise<string[]>
  /** Fails if the file exists. */
  create(path: string, content: string): Promise<void>
  /** Replaces a text that appears exactly once. */
  edit(path: string, from: string, to: string): Promise<void>
  /** Makes every replacement, each of a text found once in the file as it was, or none of them. */
  replace(path: string, edits: readonly Replacement[]): Promise<void>
  /** Creates the file or writes over it. */
  write(path: string, content: string): Promise<void>
  /** What `changes` lists, as a patch, without the files in `except`. */
  diff(except?: string[]): Promise<string>
  /** Starts again from the current commit, or `from`: what was changed before it no longer counts. */
  checkpoint(from?: string): Promise<void>
}

/** The feature documents, odd/tasks/<feature>.md. */
export interface Documents {
  /** Feature names, in order. */
  list(): Promise<string[]>
  /** Where the document is, from the project root. */
  path(feature: string): string
  exists(feature: string): Promise<boolean>
  read(feature: string): Promise<string>
  write(feature: string, text: string): Promise<void>
}

/** The branches and commits of a large change. It never pushes or deletes, and the worker gets none of it. */
export interface History {
  /** Undefined when no branch is checked out. */
  branch(): Promise<string | undefined>
  isDefault(branch: string): Promise<boolean>
  hasBranch(name: string): Promise<boolean>
  /** Creates the branch and switches to it. */
  startBranch(name: string): Promise<void>
  /** Why a commit cannot be made. */
  blocker(): Promise<string | undefined>
  /** True when the file is as in the last commit. */
  isCommitted(path: string): Promise<boolean>
  /** The commit a feature started from: the one before the commit that last added this file. */
  startOf(path: string): Promise<string | undefined>
  /** The last commit the current one shares with `ref`, or with the default branch. Undefined when there is none. */
  forkOf(ref?: string): Promise<string | undefined>
  /** Commits these files only. It fails on one that may hold secrets. */
  commit(paths: string[], message: string, body: string): Promise<void>
  /** Commit hooks of the project, which these commits do not run. */
  skippedHooks(): Promise<string[]>
}

/** `blocked`: why it is never run. Without it, a command that did not run was refused by the person. */
export type CommandResult =
  | { approved: false; blocked?: string }
  | { approved: true; exitCode: number; output: string; stopped?: 'timeout' | 'cancelled' }

/** A command of the screen: it runs with bash, for as long as it takes, and hands over all it prints. */
export interface Live {
  onOutput(text: string): void
  /** Without it the command has no limit. */
  timeoutMs?: number
  signal?: AbortSignal
}

/** Runs shell commands in the project. A delicate one needs the person's approval, and a destructive one never runs. */
export interface Shell {
  /**
   * `remember`: the person may approve every later run given the same text, until the program ends.
   * `signal`: stops the command. A live one gives its own.
   */
  run(command: string, options?: { remember?: string; live?: Live; signal?: AbortSignal }): Promise<CommandResult>
}
