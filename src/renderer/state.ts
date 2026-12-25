import { isSuperseded } from '../shared/api.ts'
import type { FileNode, ReleaseRow, SearchMode, SearchParams, SearchResult, SemanticStatus } from '../shared/types.ts'

export type Query = Omit<SearchParams, 'offset' | 'limit'>
export type Sort = Query['sort']

export const PAGE = 100

export const defaultDir = (sort: Sort): Query['dir'] => (sort === 'name' ? 'asc' : 'desc')
/** Without text there is nothing to be relevant to. */
export const validSort = (sort: Sort, text: string): Sort => (sort === 'relevance' && !text.trim() ? 'date' : sort)

export type Order = Pick<Query, 'sort' | 'dir'>

/** Whether the model is there and has something to search. */
export const canSearchByMeaning = (s: SemanticStatus | null): boolean => s !== null && s.indexed > 0 && s.downloadedBytes >= s.downloadBytes

/** The kind of search and its order. Without text all releases are listed, which has nothing to do with meaning. */
export function pickSearch(text: string, byMeaning: boolean, words: Order, meaning: Order): Order & { mode: SearchMode } {
  if (byMeaning && text.trim()) return { mode: 'meaning', ...meaning }
  return { mode: 'words', sort: validSort(words.sort, text), dir: words.dir }
}

export type ResultsSnapshot = {
  /** The kind of search the rows come from. */
  mode: SearchMode
  /** Changes when the rows of another query arrive, not on a refresh. */
  queryId: number
  /** False until the first response. */
  loaded: boolean
  status: 'loading' | 'ready' | 'error'
  total: number
  /** Undefined while its page is not loaded. */
  row(index: number): ReleaseRow | undefined
  /** Among the loaded rows; -1 if absent. */
  indexOf(id: number): number
}

type Pages = { mode: SearchMode; queryId: number; total: number; rows: Map<number, ReleaseRow[]> }

/**
 * Pages of the current query. Old rows stay until the new ones for the same place on screen have
 * arrived: the top for a new query, the visible rows for a refresh. One page is requested at a time,
 * because the API drops waiting requests for newer ones.
 */
export class Results {
  private search: (p: SearchParams) => Promise<SearchResult>
  private listeners = new Set<() => void>()
  private query: Query | undefined
  /** Grows with every new query and refresh. Responses to older ones are ignored. */
  private generation = 0
  private requested = 0
  private shown: Pages = { mode: 'words', queryId: 0, total: 0, rows: new Map() }
  /** Replaces `shown` once it has the visible rows. */
  private next: Pages | null = null
  /** Whether the first page of this generation has arrived. */
  private fresh = false
  private status: ResultsSnapshot['status'] = 'loading'
  private busy = false
  private visible = [0, 0]
  private current = this.makeSnapshot()

  constructor(search: (p: SearchParams) => Promise<SearchResult>) {
    this.search = search
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  snapshot = () => this.current

  setQuery(query: Query): void {
    this.query = query
    this.requested++
    this.visible = [0, 0]
    this.restart()
  }

  /** Asks for the same query again, after the database has changed. */
  refresh(): void {
    if (this.query) this.restart()
  }

  retry(): void {
    if (this.status !== 'error') return
    this.status = this.fresh && !this.next ? 'ready' : 'loading'
    this.publish()
    this.loadNext()
  }

  /** Tells which rows are on screen, so that their pages get loaded. */
  show(first: number, last: number): void {
    if (this.shown.queryId !== this.requested) return // these are still rows of the previous query
    this.visible = [first, last]
    this.loadNext()
  }

  private restart(): void {
    this.generation++
    this.busy = false
    this.fresh = false
    this.next = null
    this.status = 'loading'
    this.publish()
    this.loadNext()
  }

  private nextPage(): number | undefined {
    // The first page always comes first: only that request makes the search process look at new data.
    const target = this.next ?? (this.fresh ? this.shown : null)
    if (!target) return 0
    const last = Math.min(this.visible[1], target.total - 1)
    for (let page = Math.floor(this.visible[0] / PAGE); page * PAGE <= last; page++) {
      if (!target.rows.has(page)) return page
    }
    return undefined
  }

  private loadNext(): void {
    if (!this.query || this.busy || this.status === 'error') return
    const page = this.nextPage()
    if (page !== undefined) void this.load(this.query, page, this.generation)
  }

  private async load(query: Query, page: number, generation: number): Promise<void> {
    this.busy = true
    try {
      const { total, rows } = await this.search({ ...query, offset: page * PAGE, limit: PAGE })
      if (generation !== this.generation) return
      if (!this.fresh) {
        this.fresh = true
        this.next = { mode: query.mode, queryId: this.requested, total, rows: new Map() }
      }
      const target = this.next ?? this.shown
      target.rows.set(page, rows)
      if (this.nextPage() === undefined) {
        this.shown = target
        this.next = null
      }
      if (!this.next) this.status = 'ready'
    } catch (e) {
      if (generation !== this.generation) return
      if (!isSuperseded(e)) this.status = 'error'
    }
    this.busy = false
    this.publish()
    this.loadNext()
  }

  private makeSnapshot(): ResultsSnapshot {
    const { mode, queryId, total, rows: pages } = this.shown
    return {
      mode, queryId, total, status: this.status, loaded: queryId > 0,
      row: (index) => pages.get(Math.floor(index / PAGE))?.[index % PAGE],
      indexOf(id) {
        for (const [page, rows] of pages) {
          const i = rows.findIndex((r) => r.id === id)
          if (i >= 0) return page * PAGE + i
        }
        return -1
      }
    }
  }

  private publish(): void {
    this.current = this.makeSnapshot()
    for (const listener of this.listeners) listener()
  }
}

// A year that ends a music title, as in `Artist - Album - 2005, FLAC`. In `Автор - 1984 [PDF]` it is the work.
const YEAR = String.raw`(?:19|20)\d\d(?:\s?[-–]\s?\d{2,4})?(?=\s?(?:[,(]|$|MP3|FLAC|APE))`
const WORK = new RegExp(String.raw`\s[-–—]\s(?!${YEAR})`)
// A bracket next to a dash belongs to the name: `Artist - (2001) Album`, `Artist (Имя) - Album`.
const CUT = new RegExp(String.raw`\s\/|\/\s|\s\[|(?<![-–—])\s\((?![^()]*\)\s[-–—]\s(?!${YEAR}))|\s[-–—]\s(?=${YEAR})`, 'g')
const FILM = /\)\s\[[^[\]]*(?:rip|dvd|web|hdtv|remux|blu-?ray|telecine|telesync|screener)/i

function findCut(text: string, from: number): number {
  CUT.lastIndex = from
  return CUT.exec(text)?.index ?? text.length
}

/**
 * Titles look like `Название / Original (Режиссёр) [2005, жанр, HDTVRip]`, `(Жанр) Artist - Album - 2005, FLAC`
 * or `Author / Автор - Work / Книга [2010, PDF]`. The name, with the work if there is an author, goes on
 * the first line of a row, everything else on the second one.
 */
export function splitTitle(title: string): { name: string; rest: string } {
  let start = 0
  for (let i = 0; i < 3 && (title[start] === '(' || title[start] === '['); i++) {
    const end = title.indexOf(title[start] === '(' ? ')' : ']', start)
    if (end < 0) break
    start = end + 1
    while (title[start] === ' ') start++
  }
  const before = title.slice(0, start).trim()
  const body = title.slice(start)
  let cut = findCut(body, 0)
  if (!WORK.test(body.slice(0, cut)) && !FILM.test(body)) {
    // So far it can be only an author. Dashes inside brackets do not count.
    const bracket = body.indexOf(' [')
    const head = (bracket < 0 ? body : body.slice(0, bracket + 2)).replace(/\([^()]*\)/g, (group) => `(${'_'.repeat(group.length - 2)})`)
    const work = head.slice(cut).search(WORK)
    if (work >= 0) cut = findCut(body, cut + work + 3)
  }
  const name = body.slice(0, cut).trim()
  if (!name) return { name: title, rest: '' }
  const after = body.slice(cut).replace(/^\s?[/–—-]/, '').trim()
  return { name, rest: [before, after].filter(Boolean).join(' ') }
}

/** The two lines of a row. Deleted releases get a label, so the mark in their title is left out. */
export const rowTitle = ({ title, deleted }: ReleaseRow) => splitTitle(deleted ? title.replace(/^\[УДАЛЕНО\]\s*(?=\S)/i, '') : title)

export type FileRow = { node: FileNode; depth: number }

/** The rows of a file tree. Not recursive: directories can be nested very deeply. */
export function flattenFiles(files: FileNode[], isOpen: (dir: FileNode) => boolean): FileRow[] {
  const rows: FileRow[] = []
  const stack = files.map((node) => ({ node, depth: 0 })).reverse()
  for (let row = stack.pop(); row; row = stack.pop()) {
    rows.push(row)
    const { children } = row.node
    if (!children || !isOpen(row.node)) continue
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], depth: row.depth + 1 })
  }
  return rows
}

export type Sample = { at: number; bytes: number }
const MIN_SPAN_MS = 5000

/** Seconds left at the speed of the samples, or null if they do not tell. */
export function timeLeft(samples: Sample[], bytesTotal: number): number | null {
  const first = samples[0]
  const last = samples.at(-1)
  if (!first || !last || last.at - first.at < MIN_SPAN_MS || last.bytes <= first.bytes) return null
  return ((bytesTotal - last.bytes) * (last.at - first.at)) / (last.bytes - first.bytes) / 1000
}

/** Cmd/Ctrl+F. In a layout without Latin letters, the key in the place of F. */
export const isFindKey = (e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>) =>
  (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === 'f' || (e.code === 'KeyF' && !/^[ -~]/.test(e.key)))

/** Remembered choices. Anything unreadable counts as absent. */
export const prefs = {
  get<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
    const value = localStorage.getItem(key) as T | null
    return value !== null && allowed.includes(value) ? value : fallback
  },
  getNumber(key: string, fallback: number): number {
    const value = Number(localStorage.getItem(key) ?? NaN)
    return Number.isFinite(value) ? value : fallback
  },
  set: (key: string, value: string | number) => localStorage.setItem(key, String(value))
}
