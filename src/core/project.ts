/** Read-only view of the project xsidian works on. Writing is `Workspace`, so a reader cannot edit. */
export interface Project {
  readonly root: string
  list(): Promise<FileListing>
  search(text: string): Promise<SearchResult>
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

/** The changes xsidian makes to a project. Only the worker gets one. */
export interface Workspace {
  /** Files that differ from the commit found on the first call, new files included. */
  changes(): Promise<string[]>
  /** Fails if the file exists. */
  create(path: string, content: string): Promise<void>
  /** Replaces a text that appears exactly once. */
  edit(path: string, from: string, to: string): Promise<void>
  /** What `changes` lists, as a patch. */
  diff(): Promise<string>
}

export type CommandResult = { approved: false } | { approved: true; exitCode: number; output: string }

/** Runs shell commands in the project. Each one is shown to the person and needs their approval. */
export interface Shell {
  run(command: string): Promise<CommandResult>
}
