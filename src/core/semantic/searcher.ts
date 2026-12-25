import type { DatabaseSync } from 'node:sqlite'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { zstdDecompressSync } from 'node:zlib'
import type { ReleaseRow, SearchParams, SearchResult } from '../../shared/types.ts'
import { releasesRevision } from '../schema.ts'
import { type DbRow, ROW, toRow } from '../search.ts'
import { cosine, scanBits, toBits } from './codes.ts'
import type { Embedder } from './embedder.ts'
import { excerpt } from './passage.ts'
import type { IndexModel, SemanticStore } from './store.ts'

export const MAX_RESULTS = 200
/** Releases that are the closest by their bits and get compared exactly. 40 times the results, because bits are rough. */
const CANDIDATES = 8000
// While an import runs, categories are not read again more often than this many times the time it takes.
const RELOAD_PAUSE = 10
const BLOCKS_AT_ONCE = 200
const TURN_MS = 20

type Found = DbRow & { nameKey: string }

/** Search by meaning. Keeps the bits of all vectors in memory, about 60 bytes for a release. */
export class SemanticSearcher {
  private db: DatabaseSync
  private store: SemanticStore
  private model: IndexModel
  private words: number

  private count = 0
  private lastBlock = 0
  private ids = new Int32Array(0)
  private ns = new Uint32Array(0)
  private bits = new Uint32Array(0)

  // By release id
  private forums = new Int32Array(0)
  private deleted = new Uint8Array(0)
  private revision: string | undefined
  private loadedAt = -Infinity
  private loadTook = 0

  private loading = Promise.resolve()
  private closed = false

  private hits: { key: string; rows: Found[] } | undefined

  constructor(db: DatabaseSync, store: SemanticStore, model: IndexModel) {
    this.db = db
    this.store = store
    this.model = model
    this.words = Math.ceil(model.dims / 32)
  }

  /** `scope` does not matter: a release has one vector for its title and description. */
  async search(p: SearchParams, embedder: Embedder): Promise<SearchResult> {
    const text = p.text.trim()
    const key = JSON.stringify([text, p.forumIds, p.includeDeleted])
    // Later pages keep the results of the first one.
    if (p.offset === 0 || this.hits?.key !== key) {
      const [query] = await embedder.embed([text])
      await this.refresh()
      this.hits = { key, rows: this.find(query, p) }
    }
    const { rows } = this.hits!
    const page = sorted(rows, p).slice(p.offset, p.offset + p.limit)
    return { total: rows.length, rows: page.map((row) => this.withSnippet(row)) }
  }

  /** Closest first. */
  private find(query: Float32Array, { forumIds, includeDeleted }: SearchParams): Found[] {
    const { ids, forums, deleted } = this
    const chosen = forumIds.length ? new Set(forumIds) : null
    const keep = (pos: number) => {
      const id = ids[pos]
      return (includeDeleted || deleted[id] === 0) && (!chosen || chosen.has(forums[id]))
    }
    const positions = scanBits(this.bits.subarray(0, this.count * this.words), toBits(query, this.model.mean), CANDIDATES, keep)
    const scored: { id: number; score: number }[] = []
    for (const pos of positions) {
      const vector = this.store.vector(this.ns[pos])
      if (vector) scored.push({ id: vector.id, score: cosine(query, vector.v) })
    }
    scored.sort((a, b) => b.score - a.score || b.id - a.id)
    // A release that has changed since is not found by its old text.
    const get = this.db.prepare(`SELECT ${ROW}, r.name_key AS nameKey FROM release r
      JOIN semantic_release s ON s.id = r.id AND s.fingerprint = r.fingerprint WHERE r.id = ?`)
    const found: Found[] = []
    for (const { id } of scored) {
      const row = get.get(id) as Found | undefined
      if (row) found.push(row)
      if (found.length === MAX_RESULTS) break
    }
    return found
  }

  private withSnippet({ nameKey, ...row }: Found): ReleaseRow {
    const body = this.db.prepare('SELECT data FROM body WHERE id = ?').get(row.id) as { data: Uint8Array } | undefined
    let snippet = ''
    try {
      if (body) snippet = excerpt((JSON.parse(zstdDecompressSync(body.data).toString()) as { content: string }).content)
    } catch {
      // a damaged description; the release can still be shown
    }
    return snippet ? { ...toRow(row), snippet } : toRow(row)
  }

  /** Reads the index ahead of the first search. For all releases that takes seconds. */
  prepare(): Promise<void> {
    return this.refresh()
  }

  /** The next search takes in all changes. */
  importEnded(): void {
    this.loadedAt = -Infinity
  }

  /** Resolves once nothing uses the database. */
  async close(): Promise<void> {
    this.closed = true
    await this.loading.catch(() => {})
  }

  /** Takes in what has been indexed or imported since. */
  private refresh(): Promise<void> {
    return (this.loading = this.loading.catch(() => {}).then(() => this.load()))
  }

  /** Lets the process do other things meanwhile. */
  private async load(): Promise<void> {
    let blocks
    while (!this.closed && (blocks = this.store.blocksAfter(this.lastBlock, BLOCKS_AT_ONCE)).length) {
      for (const { no, ids, ns, bits } of blocks) {
        const count = this.count + ids.length
        if (count > this.ids.length) this.grow(count)
        this.ids.set(ids, this.count)
        this.ns.set(ns, this.count)
        this.bits.set(bits, this.count * this.words)
        this.count = count
        this.lastBlock = no
      }
      await nextTurn()
    }
    if (this.closed) return
    const revision = releasesRevision(this.db)
    const started = performance.now()
    if (revision === this.revision) return
    if (started - this.loadedAt < this.loadTook * RELOAD_PAUSE) return
    const { last } = this.db.prepare('SELECT coalesce(max(id), 0) AS last FROM release').get() as { last: number }
    const forums = new Int32Array(last + 1)
    const deleted = new Uint8Array(last + 1).fill(1) // also those that do not exist
    // This index has all that is needed and is far smaller than the table.
    const rows = this.db.prepare('SELECT id, deleted FROM release INDEXED BY release_forum WHERE forum_id = ? AND id <= ?')
    rows.setReturnArrays(true)
    let turn = started
    for (const forum of this.db.prepare('SELECT id FROM forum').all() as { id: number }[]) {
      for (const row of rows.iterate(forum.id, last) as unknown as Iterable<[number, number]>) {
        forums[row[0]] = forum.id
        deleted[row[0]] = row[1]
      }
      if (performance.now() - turn < TURN_MS) continue
      await nextTurn()
      if (this.closed) return
      turn = performance.now()
    }
    this.forums = forums
    this.deleted = deleted
    this.revision = revision
    this.loadedAt = performance.now()
    this.loadTook = this.loadedAt - started
  }

  private grow(count: number): void {
    const size = Math.ceil(count * 1.25)
    const { ids, ns, bits } = this
    this.ids = new Int32Array(size)
    this.ns = new Uint32Array(size)
    this.bits = new Uint32Array(size * this.words)
    this.ids.set(ids)
    this.ns.set(ns)
    this.bits.set(bits)
  }
}

function sorted(rows: Found[], { sort, dir }: SearchParams): Found[] {
  if (sort === 'relevance') return rows
  const value = { date: (r: Found) => r.unixts, size: (r: Found) => r.size, name: (r: Found) => r.nameKey }[sort]
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)]
    return sign * (x < y ? -1 : x > y ? 1 : a.id - b.id)
  })
}
