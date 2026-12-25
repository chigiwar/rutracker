import type { DatabaseSync } from 'node:sqlite'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { zstdDecompressSync } from 'node:zlib'
import { releasesRevision } from '../schema.ts'
import type { Embedder } from './embedder.ts'
import { passage } from './passage.ts'
import type { Entry, SemanticStore } from './store.ts'

const BATCH = 256
// Texts given to the model at a time. A search that comes meanwhile waits for them, and so does a pause.
const PORTION = 32
// Ids looked through by one statement. A longer one would keep an import from reusing its WAL.
const ID_STEP = 20_000

export type IndexerOptions = {
  db: DatabaseSync
  store: SemanticStore
  embedder: Embedder
  signal: AbortSignal
  /** Releases written at a time. This much work is lost at most. */
  batch?: number
  onProgress(p: { indexed: number; total: number }): void
}

type Row = { id: number; title: string; forum: string; fingerprint: Uint8Array; data: Uint8Array }

/** The start of a description is enough to index it, so a damaged one counts as empty. */
function contentOf(data: Uint8Array): string {
  try {
    return (JSON.parse(zstdDecompressSync(data).toString()) as { content: string }).content
  } catch {
    return ''
  }
}

/** Gives a vector to every release that has none or has changed, the newest first. Returns when that is done, or on abort. */
export async function runIndexer({ db, store, embedder, signal, batch = BATCH, onProgress }: IndexerOptions): Promise<void> {
  const missing = db.prepare(`SELECT r.id, r.title, f.name AS forum, r.fingerprint, b.data
    FROM release r LEFT JOIN semantic_release s ON s.id = r.id AND s.fingerprint = r.fingerprint
      JOIN forum f ON f.id = r.forum_id JOIN body b ON b.id = r.id
    WHERE r.id < ? AND r.id >= ? AND s.id IS NULL ORDER BY r.id DESC LIMIT ?`)
  const total = () => (db.prepare('SELECT count(*) AS n FROM release').get() as { n: number }).n

  let revision: string | undefined
  do {
    revision = releasesRevision(db)
    const all = total()
    let rows: Row[] = []
    const write = async () => {
      const entries: Entry[] = []
      for (let i = 0; i < rows.length; i += PORTION) {
        const portion = rows.slice(i, i + PORTION)
        const vectors = await embedder.embed(portion.map((r) => passage(r.title, r.forum, contentOf(r.data))))
        if (signal.aborted) return
        portion.forEach((r, j) => entries.push({ id: r.id, fingerprint: r.fingerprint, vector: vectors[j] }))
      }
      store.put(entries)
      rows = []
      onProgress({ indexed: store.count(), total: all })
    }

    const { last } = db.prepare('SELECT coalesce(max(id), 0) AS last FROM release').get() as { last: number }
    let before = last + 1
    while (before > 0) {
      if (signal.aborted) return
      const from = Math.max(0, before - ID_STEP)
      const limit = batch - rows.length
      const found = missing.all(before, from, limit) as Row[]
      rows.push(...found)
      before = found.length === limit ? found.at(-1)!.id : from
      if (rows.length >= batch) await write()
      else await nextTurn()
    }
    if (rows.length && !signal.aborted) await write()
    // An import may have changed releases that were already passed.
  } while (!signal.aborted && releasesRevision(db) !== revision)
}
