import { hash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, type ReadStream, statSync } from 'node:fs'
import { open, stat, statfs } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream'
import { Worker } from 'node:worker_threads'
import { createUnxz } from 'node-liblzma'
import type { ImportError, ImportOutcome, ImportProgress, ImportStats } from '../shared/types.ts'
import { pack } from './pack.ts'
import type { PreparedRow, PrepareRequest, PrepareResponse } from './prepare-worker.ts'
import { openDb } from './schema.ts'
import { NotADumpError, splitRecords, TruncatedError } from './splitter.ts'

const FIRST_IMPORT_BYTES = 25e9
const BATCH_SIZE = 500
const PROGRESS_MS = 200
const READ_CHUNK = 1 << 20
// Output per decoder call. Decoding runs on another thread, but each call has to be started from
// this one, so a call should last about as long as writing a batch.
const DECODE_CHUNK = 4 << 20
const CHECKPOINT_PAGES = 16_384 // 64 MB
const WAL_LIMIT_BYTES = 256 << 20
const FTS_HASH_BYTES = 16 << 20 // holds a whole batch, so each makes one index segment
const WORKER_YOUNG_MB = 24 // the default costs about 50 MB more per worker and is no faster

/**
 * Meta key for the date of an import that has changed data but not completed. If several in a row did
 * not, it is the newest date, because rows from that dump may still be there. So a confirmed import of
 * an older dump never lowers it, and has to be confirmed again if it was interrupted. Any completed
 * import with a date removes it. A dump without a date neither sets nor removes it: nobody knows
 * whether it replaced those rows.
 */
const PENDING = 'pending_dump_date'

export type ImportOptions = {
  xzPath: string
  dbPath: string
  /** Import a dump older than the one in the database. */
  allowOlder?: boolean
  /** Stop after this many records. Such a run never counts as a completed import. */
  limit?: number
  signal: AbortSignal
  onProgress(p: ImportProgress): void
}

/** For tests and the benchmark script. */
export type ImportInternals = {
  workers?: number
  workerUrl?: URL
  batchSize?: number
  progressMs?: number
  statfs?(path: string): Promise<{ bavail: number; bsize: number }>
  onOpen?(db: DatabaseSync): void
  onFailed?(id: number, reason: string): void
}

class ImportFailure extends Error {
  readonly code: ImportError
  constructor(code: ImportError, message: string) {
    super(message)
    this.code = code
  }
}

/** `rutracker-20261128.xml.xz` gives `2026-11-28`; null when the name has no valid date. */
export function dumpDateFromName(path: string): string | null {
  const m = /(?<!\d)(\d{4})(\d\d)(\d\d)(?!\d)/.exec(basename(path))
  if (!m) return null
  const date = `${m[1]}-${m[2]}-${m[3]}`
  const time = Date.parse(`${date}T00:00:00Z`)
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date) ? date : null
}

/** Runs from source (tests, scripts) and from the bundle, where both files are in `out/main`. */
const defaultWorkerUrl = () =>
  new URL(import.meta.url.endsWith('.ts') ? 'prepare-worker.ts' : 'prepare-worker.js', import.meta.url)

/** Imports a dump into the database, or updates the database from it. Failures resolve as an outcome. */
export async function runImport(o: ImportOptions, internals: ImportInternals = {}): Promise<ImportOutcome> {
  const stats: ImportStats = { processed: 0, added: 0, updated: 0, unchanged: 0, failed: 0 }
  let db: DatabaseSync | undefined
  let file: ReadStream | undefined
  let pool: WorkerPool | undefined
  try {
    o.signal.throwIfAborted()
    const bytesTotal = (await stat(o.xzPath)).size
    const dumpDate = dumpDateFromName(o.xzPath)
    db = await openForImport(o, dumpDate, internals)
    internals.onOpen?.(db)
    file = createReadStream(o.xzPath, { highWaterMark: READ_CHUNK, signal: o.signal })
    pool = new WorkerPool(internals.workers ?? Math.max(1, availableParallelism() - 2), internals.workerUrl ?? defaultWorkerUrl(), o.signal)
    await importRecords(o, internals, { db, file, pool, stats, bytesTotal, dumpDate })
    o.signal.throwIfAborted()
    if (o.limit === undefined) writeVersion(db, dumpDate)
    return { status: 'done', stats }
  } catch (e) {
    if (o.signal.aborted) return { status: 'cancelled', stats }
    return { status: 'error', code: errorCode(e), detail: e instanceof Error ? e.message : String(e) }
  } finally {
    await pool?.close()
    if (file && !file.closed) {
      file.destroy()
      await once(file, 'close').catch(() => {})
    }
    try {
      db?.close()
    } catch {
      // the outcome is already decided
    }
  }
}

function errorCode(e: unknown): ImportError {
  if (e instanceof ImportFailure) return e.code
  if (e instanceof NotADumpError) return 'not-a-dump'
  if (e instanceof TruncatedError) return 'bad-archive'
  // node-liblzma's error classes are missing from its type declarations; all are named LZMA…Error.
  if (e instanceof Error && e.name.startsWith('LZMA')) return 'bad-archive'
  const { code, errcode } = e as { code?: unknown; errcode?: unknown }
  const SQLITE_FULL = 13
  if (code === 'ENOSPC' || (typeof errcode === 'number' && (errcode & 0xff) === SQLITE_FULL)) return 'disk-full'
  return 'unknown'
}

/** Opens the database after checking, before any write, that this dump may be imported into it. */
async function openForImport(o: ImportOptions, dumpDate: string | null, internals: ImportInternals): Promise<DatabaseSync> {
  const dbBytes = await stat(o.dbPath).then((s) => s.size, () => 0)
  let db = dbBytes > 0 ? openDb(o.dbPath, 'rw') : undefined
  try {
    // An unfinished import may have left rows from its dump.
    const current = db && [getMeta(db, 'dump_date'), getMeta(db, PENDING)].filter((date) => date !== undefined).sort().at(-1)
    if (current && dumpDate && dumpDate < current && !o.allowOlder) {
      throw new ImportFailure('older-dump', `Dump ${dumpDate} is older than the imported ${current}`)
    }
    if (!db || getMeta(db, 'updated_at') === undefined) {
      const { bavail, bsize } = await (internals.statfs ?? statfs)(dirname(resolve(o.dbPath)))
      // An interrupted first import already occupies part of the space it needs.
      if (bavail * bsize + dbBytes < FIRST_IMPORT_BYTES) {
        throw new ImportFailure('disk-full', `A first import needs 25 GB of free space, only ${(bavail * bsize / 1e9).toFixed(1)} GB available`)
      }
    }
    db ??= openDb(o.dbPath, 'rw')
    // In WAL mode NORMAL cannot corrupt the database; a power cut may only undo the last commits.
    // On macOS that also needs checkpoints to flush the drive cache, which plain fsync does not.
    db.exec(`
      PRAGMA synchronous = NORMAL;
      PRAGMA checkpoint_fullfsync = 1;
      PRAGMA wal_autocheckpoint = ${CHECKPOINT_PAGES};
      PRAGMA cache_size = -262144;
      INSERT INTO fts(fts, rank) VALUES ('hashsize', ${FTS_HASH_BYTES});
    `)
    return db
  } catch (e) {
    db?.close()
    throw e
  }
}

function getMeta(db: DatabaseSync, key: string): string | undefined {
  return (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
}

function writeVersion(db: DatabaseSync, dumpDate: string | null): void {
  transaction(db, () => {
    const set = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)')
    if (dumpDate) {
      set.run('dump_date', dumpDate)
      db.prepare('DELETE FROM meta WHERE key = ?').run(PENDING)
    }
    set.run('updated_at', String(Date.now()))
  })
}

function transaction(db: DatabaseSync, fn: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    fn()
    db.exec('COMMIT')
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // SQLite may have rolled back already; keep the original error
    }
    throw e
  }
}

type RecordKey = { id: number; fingerprint: Buffer }
type Batch = { keys: RecordKey[]; result: Promise<PrepareResponse>; ready: boolean }

async function importRecords(
  o: ImportOptions,
  internals: ImportInternals,
  { db, file, pool, stats, bytesTotal, dumpDate }: { db: DatabaseSync; file: ReadStream; pool: WorkerPool; stats: ImportStats; bytesTotal: number; dumpDate: string | null }
): Promise<void> {
  const { batchSize = BATCH_SIZE, progressMs = PROGRESS_MS } = internals
  const limit = o.limit ?? Infinity
  const writer = createWriter(db, stats, o.limit === undefined ? dumpDate : null, internals.onFailed)
  const queue: Batch[] = [] // sent to workers, oldest first; written in this order
  // Ids that are collected or queued but not written: the database is not yet the latest word on them.
  const pending = new Map<number, RecordKey>()
  let keys: RecordKey[] = []
  let raws: Buffer[] = []
  let read = 0
  let reportedAt = -Infinity

  const report = () => {
    const now = performance.now()
    if (now - reportedAt < progressMs) return
    reportedAt = now
    o.onProgress({ ...stats, bytesRead: file.bytesRead, bytesTotal })
  }
  const send = () => {
    const batch: Batch = { keys, result: pool.prepare(raws), ready: false }
    // A failure counts as ready too, so that a crashed worker stops the import at once.
    const settled = () => void (batch.ready = true)
    batch.result.then(settled, settled)
    queue.push(batch)
    keys = []
    raws = []
  }
  const writeOldest = async () => {
    const batch = queue.shift()!
    const response = await batch.result
    o.signal.throwIfAborted()
    writer.write(batch.keys, response)
    for (const key of batch.keys) if (pending.get(key.id) === key) pending.delete(key.id)
    report()
  }

  if (limit > 0) {
    for await (const raw of splitRecords(decompress(file, o.xzPath, bytesTotal))) {
      o.signal.throwIfAborted()
      const id = recordId(raw)
      if (id === null) {
        stats.processed++
        stats.failed++
        internals.onFailed?.(NaN, 'record has a bad id')
      } else {
        const key = { id, fingerprint: hash('sha1', raw, 'buffer').subarray(0, 8) }
        if (!pending.has(id) && writer.fingerprint(id)?.equals(key.fingerprint)) {
          stats.processed++
          stats.unchanged++
        } else {
          pending.set(id, key)
          keys.push(key)
          raws.push(raw)
          if (keys.length >= batchSize) {
            while (queue.length >= 2 * pool.size) await writeOldest()
            send()
          }
        }
      }
      while (queue[0]?.ready) await writeOldest()
      report()
      if (++read >= limit) break
    }
  }
  if (keys.length) send()
  while (queue.length) await writeOldest()
}

function recordId(raw: Buffer): number | null {
  const m = /^<torrent id="(\d+)"/.exec(raw.toString('latin1', 0, 40))
  const id = m ? Number(m[1]) : NaN
  return Number.isSafeInteger(id) ? id : null
}

/** Decompressed chunks of the archive. Throws if the archive is damaged or incomplete. */
async function* decompress(file: ReadStream, path: string, size: number): AsyncGenerator<Buffer> {
  const unxz = createUnxz({ chunkSize: DECODE_CHUNK })
  // Stopping early destroys the stream, never close()s it: node-liblzma's close() can free the
  // decoder while its thread is still using it. A late error from that thread is of no interest.
  unxz.on('error', () => {})
  pipeline(file, unxz, () => {})
  yield* unxz as AsyncIterable<Buffer>
  // node-liblzma ends normally when the input is cut short, so look for the xz footer ourselves.
  const handle = await open(path)
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(2), 0, 2, Math.max(0, size - 2))
    if (bytesRead < 2 || buffer.toString('latin1') !== 'YZ') throw new ImportFailure('bad-archive', 'Archive is incomplete: no xz footer')
  } finally {
    await handle.close()
  }
}

/** `pendingDate` is stored with the first change. */
function createWriter(db: DatabaseSync, stats: ImportStats, pendingDate: string | null, onFailed?: (id: number, reason: string) => void) {
  const selectFingerprint = db.prepare('SELECT fingerprint FROM release WHERE id = ?')
  const putRelease = db.prepare(`INSERT OR REPLACE INTO release
    (id, title, name_key, unixts, size, forum_id, deleted, hash, tracker_id, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const putBody = db.prepare('INSERT OR REPLACE INTO body(id, data) VALUES (?, ?)')
  const putForum = db.prepare('INSERT INTO forum(id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name')
  // The text arrives as UTF-8 bytes, which spares this thread two string conversions.
  const insertFts = db.prepare('INSERT INTO fts(rowid, t, c) VALUES (?, CAST(? AS TEXT), CAST(? AS TEXT))')
  const replaceFts = db.prepare('INSERT OR REPLACE INTO fts(rowid, t, c) VALUES (?, CAST(? AS TEXT), CAST(? AS TEXT))')
  const putPending = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = max(value, excluded.value)')
  let pendingStored = pendingDate === null
  const walPath = `${db.location()}-wal`
  const forums = new Map((db.prepare('SELECT id, name FROM forum').all() as { id: number; name: string }[]).map((f) => [f.id, f.name]))

  const fingerprint = (id: number): Buffer | undefined => {
    const row = selectFingerprint.get(id) as { fingerprint: Uint8Array } | undefined
    return row && Buffer.from(row.fingerprint.buffer, row.fingerprint.byteOffset, row.fingerprint.byteLength)
  }

  /** Writes everything but the search index. */
  const putRow = ({ id, fingerprint }: RecordKey, row: PreparedRow, hash: Uint8Array, body: Uint8Array) => {
    putRelease.run(id, row.title, row.nameKey, row.unixts, row.size, row.forumId, row.deleted ? 1 : 0, hash, row.trackerId, fingerprint)
    putBody.run(id, body)
    if (forums.get(row.forumId) !== row.forumName) {
      putForum.run(row.forumId, row.forumName)
      forums.set(row.forumId, row.forumName)
    }
  }

  const write = (keys: RecordKey[], { data, rows }: PrepareResponse) => {
    const count = { added: 0, updated: 0, unchanged: 0, failed: 0 }
    transaction(db, () => {
      const texts: { id: number; replace: boolean; title: Uint8Array; content: Uint8Array }[] = []
      let at = 0
      rows.forEach((row, i) => {
        const key = keys[i]
        if ('error' in row) {
          count.failed++
          onFailed?.(key.id, row.error)
          return
        }
        const [hash, body, title, content] = row.lengths.map((length) => data.subarray(at, (at += length)))
        const stored = fingerprint(key.id)
        if (stored?.equals(key.fingerprint)) {
          count.unchanged++
          return
        }
        putRow(key, row, hash, body)
        texts.push({ id: key.id, replace: stored !== undefined, title, content })
        count[stored ? 'updated' : 'added']++
      })
      if (texts.length > 0 && !pendingStored) {
        putPending.run(PENDING, pendingDate)
        pendingStored = true
      }
      // FTS5 collects rows in memory, but flushes them to a new index segment whenever another
      // table is written or a rowid is lower than the last one. So: after the rest, in id order.
      texts.sort((a, b) => a.id - b.id)
      for (const { id, replace, title, content } of texts) (replace ? replaceFts : insertFts).run(id, title, content)
    })
    stats.processed += rows.length
    stats.added += count.added
    stats.updated += count.updated
    stats.unchanged += count.unchanged
    stats.failed += count.failed
    limitWal()
  }

  /**
   * SQLite reuses the WAL from its beginning only if no reader is using it at that moment. If
   * constant reading has prevented that, wait (up to the busy timeout) for the readers to finish.
   */
  const limitWal = () => {
    const size = statSync(walPath, { throwIfNoEntry: false })?.size ?? 0
    if (size > WAL_LIMIT_BYTES) db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  return { fingerprint, write }
}

/** Worker threads that parse, stem and compress batches. */
class WorkerPool {
  readonly size: number
  private workers: { thread: Worker; jobs: PromiseWithResolvers<PrepareResponse>[] }[]
  private failure: Error | undefined
  private signal: AbortSignal
  private onAbort = () => void this.close()

  constructor(size: number, url: URL, signal: AbortSignal) {
    this.size = size
    this.signal = signal
    this.workers = Array.from({ length: size }, () => {
      const worker = { thread: new Worker(url, { resourceLimits: { maxYoungGenerationSizeMb: WORKER_YOUNG_MB } }), jobs: [] as PromiseWithResolvers<PrepareResponse>[] }
      // A worker answers its jobs in the order it got them.
      worker.thread.on('message', (response: PrepareResponse) => worker.jobs.shift()!.resolve(response))
      worker.thread.on('messageerror', (e) => this.fail(e))
      worker.thread.on('error', (e) => this.fail(e instanceof Error ? e : new Error(String(e))))
      worker.thread.on('exit', (code) => this.fail(new Error(`Import worker exited with code ${code}`)))
      return worker
    })
    signal.addEventListener('abort', this.onAbort)
  }

  /** Prepares raw records on the least busy worker. Rejects if any worker has died. */
  prepare(raws: Buffer[]): Promise<PrepareResponse> {
    const job = Promise.withResolvers<PrepareResponse>()
    if (this.failure) {
      job.reject(this.failure)
      return job.promise
    }
    const worker = this.workers.reduce((a, b) => (b.jobs.length < a.jobs.length ? b : a))
    worker.jobs.push(job)
    const request: PrepareRequest = { data: pack(raws), lengths: raws.map((r) => r.length) }
    worker.thread.postMessage(request, [request.data.buffer])
    return job.promise
  }

  async close(): Promise<void> {
    this.signal.removeEventListener('abort', this.onAbort)
    await Promise.all(this.workers.map((w) => w.thread.terminate()))
  }

  private fail(e: Error): void {
    this.failure ??= e
    for (const { jobs } of this.workers) for (const job of jobs.splice(0)) job.reject(this.failure)
  }
}
