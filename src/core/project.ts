/** Read-only view of the project xsidian works on. Writing will be a separate interface. */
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
