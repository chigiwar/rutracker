import type { DatabaseSync } from 'node:sqlite'
import { zstdDecompressSync } from 'node:zlib'
import type { CategoryNode, DbInfo, FileNode, ReleaseDetails, ReleaseRow, Scope, SearchParams, SearchResult } from '../shared/types.ts'
import { buildTree } from './categories.ts'
import { buildMagnet } from './magnet.ts'
import { releasesRevision } from './schema.ts'
import { stemWord, tokenize } from './text.ts'

const CACHE_KB = 65_536
// Up to this many releases in the chosen categories are read and sorted for each page. With more,
// walking the sort index finds a page sooner.
const SORT_LIMIT = 50_000

// Shorter prefixes match most releases and take seconds on the full database.
const MIN_PREFIX = 3

// A quoted phrase, or the text up to the next one. A phrase without a closing quote runs to the end.
const SEGMENT = /"([^"]*)"?|«([^»]*)»?|“([^”]*)”?|„([^“”]*)[“”]?|[^"«“„]+/g
const ENDS_WORD = /[\s"«»“”„]$/
const COLUMN = { title: 't', content: 'c', both: null }

const SORTS = {
  date: { column: 'unixts', index: 'release_date' },
  size: { column: 'size', index: 'release_size' },
  name: { column: 'name_key', index: 'release_name' }
}

const quote = (words: string[]) => `"${words.join(' ')}"`

/**
 * FTS5 expression for what the user typed, or null if it has no letters or digits. Only words from
 * `tokenize` get into it, always quoted, so the text cannot contain FTS5 syntax.
 */
export function buildMatch(text: string, scope: Scope): string | null {
  const parts: string[] = []
  for (const m of text.matchAll(SEGMENT)) {
    const words = tokenize(m[0])
    if (words.length === 0) continue
    const stems = words.map(stemWord)
    if (m.slice(1).some((phrase) => phrase !== undefined)) {
      parts.push(quote(stems))
      continue
    }
    const loose = stems.map((stem) => quote([stem]))
    const last = words.at(-1)!
    const atEnd = m.index + m[0].length === text.length
    // The last word may still be being typed.
    if (atEnd && !ENDS_WORD.test(text) && [...last].length >= MIN_PREFIX) loose.push(`(${loose.pop()} OR ${quote([last])}*)`)
    parts.push(...loose)
  }
  if (parts.length === 0) return null
  const all = parts.join(' AND ')
  const column = COLUMN[scope]
  return column ? `${column} : (${all})` : all
}

type Filter = Pick<SearchParams, 'forumIds' | 'includeDeleted'>

/** Conditions on `release r`, each starting with AND. */
function filterSql({ forumIds, includeDeleted }: Filter): { sql: string; args: string[] } {
  const deleted = includeDeleted ? '' : ' AND r.deleted = 0'
  if (forumIds.length === 0) return { sql: deleted, args: [] }
  return { sql: `${deleted} AND r.forum_id IN (SELECT value FROM json_each(?))`, args: [JSON.stringify(forumIds)] }
}

export const ROW = 'r.id, r.title, r.unixts, r.size, r.forum_id AS forumId, r.deleted'
export type DbRow = Omit<ReleaseRow, 'deleted'> & { deleted: number }
export const toRow = (r: DbRow): ReleaseRow => ({ ...r, deleted: r.deleted === 1 })

/**
 * Queries for the UI, on a read-only connection of its own. Every statement runs to its end within
 * the call: an open read transaction would keep a running import from reusing its WAL.
 */
export class Searcher {
  private db: DatabaseSync
  private dataVersion: number | undefined
  private revision: string | undefined
  /** The text query whose results are in `temp.hits`. */
  private hits: { key: string; total: number } | undefined
  /** Release counts by filter. */
  private totals = new Map<string, number>()

  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -${CACHE_KB};
      CREATE TEMP TABLE hits(pos INTEGER PRIMARY KEY, id INTEGER NOT NULL);
    `)
  }

  search(p: SearchParams): SearchResult {
    // Later pages keep the results of the first one, so a running import does not shift or repeat them.
    if (p.offset === 0) this.dropStale()
    const match = buildMatch(p.text, p.scope)
    return match === null ? this.browse(p) : this.searchText(match, p)
  }

  details(id: number): ReleaseDetails | null {
    const found = this.db
      .prepare(`SELECT ${ROW}, f.name AS forumName, hex(r.hash) AS hash, r.tracker_id AS trackerId, b.data
        FROM release r JOIN forum f ON f.id = r.forum_id JOIN body b ON b.id = r.id WHERE r.id = ?`)
      .get(id) as (DbRow & { forumName: string; hash: string; trackerId: number; data: Uint8Array }) | undefined
    if (!found) return null
    const { forumName, hash, trackerId, data, ...row } = found
    const { content, files } = JSON.parse(zstdDecompressSync(data).toString()) as { content: string; files: FileNode[] }
    return { ...toRow(row), content, files, forumName, magnet: buildMagnet({ hash, title: row.title, trackerId }) }
  }

  categories(includeDeleted: boolean): CategoryNode[] {
    const forums = this.db
      .prepare(`SELECT f.id, f.name, coalesce(n.count, 0) AS count FROM forum f LEFT JOIN (
          SELECT r.forum_id, count(*) AS count FROM release r INDEXED BY release_forum
          WHERE true ${filterSql({ forumIds: [], includeDeleted }).sql} GROUP BY r.forum_id
        ) n ON n.forum_id = f.id ORDER BY f.id`)
      .all() as { id: number; name: string; count: number }[]
    return buildTree(forums)
  }

  info(): DbInfo {
    const rows = this.db.prepare("SELECT key, value FROM meta WHERE key IN ('dump_date', 'updated_at', 'pending_dump_date')").all() as { key: string; value: string }[]
    const meta = new Map(rows.map((r) => [r.key, r.value]))
    const updatedAt = meta.get('updated_at')
    return {
      releases: this.count({ forumIds: [], includeDeleted: true }),
      dumpDate: meta.get('dump_date') ?? null,
      pendingDumpDate: meta.get('pending_dump_date') ?? null,
      updatedAt: updatedAt === undefined ? null : Number(updatedAt)
    }
  }

  /** Forgets cached results if another connection has changed releases. */
  private dropStale(): void {
    const { data_version } = this.db.prepare('PRAGMA data_version').get() as { data_version: number }
    if (data_version === this.dataVersion) return
    this.dataVersion = data_version
    // Indexing for the search by meaning writes all the time, but changes no release.
    const revision = releasesRevision(this.db)
    if (revision !== undefined && revision === this.revision) return
    this.revision = revision
    this.hits = undefined
    this.totals.clear()
  }

  private count(filter: Filter): number {
    const { sql, args } = filterSql(filter)
    return (this.db.prepare(`SELECT count(*) AS n FROM release r WHERE true ${sql}`).get(...args) as { n: number }).n
  }

  private total({ forumIds, includeDeleted }: Filter): number {
    const key = JSON.stringify([forumIds, includeDeleted])
    let total = this.totals.get(key)
    if (total === undefined) {
      total = this.count({ forumIds, includeDeleted })
      this.totals.set(key, total)
    }
    return total
  }

  private browse(p: SearchParams): SearchResult {
    const total = this.total(p)
    const { column, index } = SORTS[p.sort === 'relevance' ? 'date' : p.sort]
    const dir = p.sort === 'relevance' || p.dir === 'desc' ? 'DESC' : 'ASC'
    const { sql, args } = filterSql(p)
    const sortsFew = p.forumIds.length > 0 && total <= SORT_LIMIT
    // The inner query needs only an index, so rows skipped by the offset are cheap.
    const rows = this.db
      .prepare(`SELECT ${ROW} FROM (
          SELECT r.id FROM release r INDEXED BY ${sortsFew ? 'release_forum' : index}
          WHERE true ${sql} ORDER BY r.${column} ${dir}, r.id ${dir} LIMIT ? OFFSET ?
        ) page JOIN release r ON r.id = page.id ORDER BY r.${column} ${dir}, r.id ${dir}`)
      .all(...args, p.limit, p.offset) as DbRow[]
    return { total, rows: rows.map(toRow) }
  }

  private searchText(match: string, p: SearchParams): SearchResult {
    const dir = p.dir === 'desc' ? 'DESC' : 'ASC'
    const order = p.sort === 'relevance' ? 'bm25(fts, 10.0, 1.0), r.id DESC' : `r.${SORTS[p.sort].column} ${dir}, r.id ${dir}`
    const { sql, args } = filterSql(p)
    const key = JSON.stringify([match, order, sql, args])
    if (this.hits?.key !== key) {
      this.hits = undefined
      this.db.exec('DELETE FROM temp.hits')
      // release_hit has every column needed here and is far smaller than the table.
      const { changes } = this.db
        .prepare(`INSERT INTO temp.hits(id) SELECT r.id FROM fts CROSS JOIN release r INDEXED BY release_hit ON r.id = fts.rowid
          WHERE fts MATCH ? ${sql} ORDER BY ${order}`)
        .run(match, ...args)
      this.hits = { key, total: Number(changes) }
    }
    const rows = this.db
      .prepare(`SELECT ${ROW} FROM temp.hits h CROSS JOIN release r ON r.id = h.id WHERE h.pos > ? AND h.pos <= ? ORDER BY h.pos`)
      .all(p.offset, p.offset + p.limit) as DbRow[]
    return { total: this.hits.total, rows: rows.map(toRow) }
  }
}
