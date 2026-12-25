export type FileNode = { name: string; size: number; children?: FileNode[] }
export type ParsedRelease = { id: number; title: string; unixts: number; size: number; hash: string
  trackerId: number; forumId: number; forumName: string; deleted: boolean; content: string; files: FileNode[] }
export type Scope = 'title' | 'content' | 'both'
export type SearchMode = 'words' | 'meaning'
export type SearchParams = { mode: SearchMode; text: string; scope: Scope; forumIds: number[]; includeDeleted: boolean
  sort: 'date' | 'size' | 'name' | 'relevance'; dir: 'asc' | 'desc'; offset: number; limit: number }
export type ReleaseRow = { id: number; title: string; unixts: number; size: number; forumId: number; deleted: boolean
  /** What the search by meaning went by. Untrusted plain text. */
  snippet?: string }
export type SearchResult = { total: number; rows: ReleaseRow[] }
export type ReleaseDetails = ReleaseRow & { content: string; files: FileNode[]; forumName: string; magnet: string }
export type CategoryNode = { key: string; name: string; forumIds: number[]
  /** Those of `forumIds` that have releases, deleted ones included only if asked for. */
  filledIds: number[]; count: number; children: CategoryNode[] }
export type ImportStats = { processed: number; added: number; updated: number; unchanged: number; failed: number }
export type ImportProgress = ImportStats & { bytesRead: number; bytesTotal: number }
export type ImportError = 'older-dump' | 'bad-archive' | 'not-a-dump' | 'disk-full' | 'unknown'
export type ImportOutcome = { status: 'done' | 'cancelled'; stats: ImportStats } | { status: 'error'; code: ImportError; detail: string }
export type DbInfo = { releases: number; dumpDate: string | null; updatedAt: number | null
  /** Date of the dump whose import has begun to change the database but has not completed. */
  pendingDumpDate: string | null }
export type SemanticError = 'network' | 'bad-file' | 'disk-full' | 'model' | 'unknown'
export type SemanticStatus = {
  /** `waiting`: an import runs. `paused` only while the index is incomplete. */
  phase: 'off' | 'downloading' | 'indexing' | 'paused' | 'waiting' | 'ready' | 'failed'
  /** Releases that can be found, and all of them. */
  indexed: number; total: number; secondsLeft: number | null
  downloadedBytes: number; downloadBytes: number
  /** Size of a complete index, about. */
  indexBytes: number; error: SemanticError | null }
