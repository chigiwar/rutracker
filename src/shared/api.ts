import type { CategoryNode, DbInfo, ImportOutcome, ImportProgress, ReleaseDetails, SearchParams, SearchResult, SemanticStatus } from './types.ts'

export type SaveTorrentResult = 'saved' | 'cancelled' | 'timeout' | 'error'

/** `window.api`. A rejected promise carries an Error whose message is one of `ApiErrorCode`. */
export type Api = {
  /** One search runs and one waits. A newer one replaces the waiting one, which rejects with `superseded`. */
  search(p: SearchParams): Promise<SearchResult>
  details(id: number): Promise<ReleaseDetails | null>
  categories(includeDeleted: boolean): Promise<CategoryNode[]>
  info(): Promise<DbInfo>
  pickDump(): Promise<string | null>
  /**
   * Takes only paths that `pickDump` or `pathForFile` returned since the app started; others reject with
   * `forbidden`. Also rejects with `busy` while an import runs and with `not-a-file` if it is not a regular
   * file. The `detail` of an error outcome can be empty.
   */
  startImport(path: string, allowOlder: boolean): Promise<ImportOutcome>
  /** Resolves once the import has stopped. */
  cancelImport(): Promise<void>
  /** Returns a function that removes the listener. */
  onImportProgress(cb: (p: ImportProgress) => void): () => void
  /** The search by meaning goes on by itself if it was on when the app was closed. Rejects while there is no database. */
  semanticStatus(): Promise<SemanticStatus>
  /** Turns the search by meaning on, goes on after a pause, or tries again after a failure. */
  semanticStart(): Promise<void>
  /** Resolves once indexing has stopped. */
  semanticPause(): Promise<void>
  /** Returns a function that removes the listener. */
  onSemanticStatus(cb: (s: SemanticStatus) => void): () => void
  copyMagnet(id: number): Promise<void>
  /** Three releases are fetched at a time, further ones wait. Rejects with `busy` while the same one is being saved. */
  saveTorrent(id: number): Promise<SaveTorrentResult>
  /** Resolves once the save has ended. */
  cancelTorrent(id: number): Promise<void>
  openTopic(id: number): Promise<void>
  /** Path of a dropped file; empty if the File is not from disk. */
  pathForFile(file: File): string
}

export type ApiErrorCode = 'bad-argument' | 'busy' | 'not-a-file' | 'not-found' | 'forbidden' | 'superseded' | 'failed'

/** Whether a search was dropped for a newer one. */
export const isSuperseded = (e: unknown) => e instanceof Error && e.message === ('superseded' satisfies ApiErrorCode)

/** The methods that main handles, each on the channel `api:<name>`. */
export const API_METHODS = [
  'search', 'details', 'categories', 'info', 'pickDump', 'startImport', 'cancelImport', 'copyMagnet', 'saveTorrent', 'cancelTorrent', 'openTopic',
  'semanticStatus', 'semanticStart', 'semanticPause'
] as const satisfies (keyof Api)[]
export type ApiMethod = (typeof API_METHODS)[number]
export type ApiReply = { value: unknown } | { error: ApiErrorCode }

export const channel = (method: ApiMethod) => `api:${method}`
export const PROGRESS_CHANNEL = 'api:import-progress'
export const SEMANTIC_CHANNEL = 'api:semantic-status'
/** From the preload only: the user dropped the file at this path. Not on `window.api`. */
export const DROPPED_CHANNEL = 'preload:dropped'

declare global {
  interface Window {
    api: Api
  }
}
