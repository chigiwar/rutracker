import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { transaction } from '../schema.ts'
import { toBits, toInt8 } from './codes.ts'

/** What the index depends on. */
export type IndexModel = { id: string; dims: number; mean: number[] }
export type Entry = { id: number; fingerprint: Uint8Array; vector: Float32Array }
export type Block = { no: number; ids: Int32Array; ns: Uint32Array; bits: Uint32Array }

const MODEL = 'semantic_model'
const RUNNING = 'semantic_running'
const NEXT_N = 'semantic_next_n'
const CLEAR = 'DELETE FROM semantic_release; DELETE FROM semantic_vec; DELETE FROM semantic_block;'

const getMeta = (db: DatabaseSync, key: string) =>
  (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
const setMeta = (db: DatabaseSync, key: string, value: string) =>
  void db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(key, value)

const bytes = (a: Int8Array | Int32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
/** A copy, because SQLite may give memory that is not aligned. */
const aligned = (b: Uint8Array) => new Uint8Array(b).buffer

/** The vectors of releases, in the tables `semantic_*`. `db` has to be writable. */
export class SemanticStore {
  private db: DatabaseSync
  private model: IndexModel
  private total: number
  private getVector: StatementSync

  /** An index of another model is of no use and gets deleted. */
  constructor(db: DatabaseSync, model: IndexModel) {
    this.db = db
    this.model = model
    if (getMeta(db, MODEL) !== model.id) {
      transaction(db, () => {
        db.exec(CLEAR)
        setMeta(db, MODEL, model.id)
      })
    }
    this.total = (db.prepare('SELECT count(*) AS n FROM semantic_release').get() as { n: number }).n
    this.getVector = db.prepare('SELECT id, v FROM semantic_vec WHERE n = ?')
  }

  /** Adds or replaces releases, all or none. */
  put(entries: Entry[]): void {
    if (entries.length === 0) return
    const { db, model } = this
    let added = 0
    transaction(db, () => {
      let n = Number(getMeta(db, NEXT_N) ?? 1)
      const words = Math.ceil(model.dims / 32)
      const ids = new Int32Array(entries.length)
      const ns = new Uint32Array(entries.length)
      const bits = new Uint32Array(entries.length * words)
      const old = db.prepare('SELECT n FROM semantic_release WHERE id = ?')
      const remove = db.prepare('DELETE FROM semantic_vec WHERE n = ?')
      const putVector = db.prepare('INSERT INTO semantic_vec(n, id, v) VALUES (?, ?, ?)')
      const putRelease = db.prepare('INSERT OR REPLACE INTO semantic_release(id, fingerprint, n) VALUES (?, ?, ?)')
      entries.forEach(({ id, fingerprint, vector }, i) => {
        const before = old.get(id) as { n: number } | undefined
        if (before) remove.run(before.n)
        else added++
        putVector.run(n, id, bytes(toInt8(vector)))
        putRelease.run(id, fingerprint, n)
        ids[i] = id
        ns[i] = n++
        bits.set(toBits(vector, model.mean), i * words)
      })
      db.prepare('INSERT INTO semantic_block(ids, ns, bits) VALUES (?, ?, ?)').run(bytes(ids), bytes(ns), bytes(bits))
      setMeta(db, NEXT_N, String(n))
    })
    this.total += added
  }

  /** The next blocks with a higher number than `no`, in order. */
  blocksAfter(no: number, limit = -1): Block[] {
    const rows = this.db.prepare('SELECT no, ids, ns, bits FROM semantic_block WHERE no > ? ORDER BY no LIMIT ?').all(no, limit) as
      { no: number; ids: Uint8Array; ns: Uint8Array; bits: Uint8Array }[]
    return rows.map((r) => ({ no: r.no, ids: new Int32Array(aligned(r.ids)), ns: new Uint32Array(aligned(r.ns)), bits: new Uint32Array(aligned(r.bits)) }))
  }

  /** Undefined if the release has a newer vector. */
  vector(n: number): { id: number; v: Int8Array } | undefined {
    const row = this.getVector.get(n) as { id: number; v: Uint8Array } | undefined
    return row && { id: row.id, v: new Int8Array(row.v.buffer, row.v.byteOffset, row.v.byteLength) }
  }

  /** Number of releases that have a vector. */
  count(): number {
    return this.total
  }

  /** Whether the user wants indexing to go on, also after a restart. */
  get running(): boolean {
    return isRunning(this.db)
  }
  set running(on: boolean) {
    setRunning(this.db, on)
  }

  /** Whether it was turned off on purpose, unlike an index that came with the app. */
  get paused(): boolean {
    return getMeta(this.db, RUNNING) === '0'
  }
}

export const isRunning = (db: DatabaseSync): boolean => getMeta(db, RUNNING) === '1'
export const setRunning = (db: DatabaseSync, on: boolean): void => setMeta(db, RUNNING, on ? '1' : '0')
export const hasIndex = (db: DatabaseSync): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'semantic_release'").get() !== undefined &&
  db.prepare('SELECT 1 FROM semantic_release LIMIT 1').get() !== undefined

/**
 * Copies the index of `from` into `to`, which has none: only for releases that are the same in both.
 * All or nothing. Whether indexing is turned on is not copied.
 */
export function carryIndex(to: DatabaseSync, from: DatabaseSync): void {
  if (!hasIndex(from)) return
  transaction(to, () => {
    to.exec(CLEAR)
    const known = to.prepare('SELECT 1 FROM release WHERE id = ? AND fingerprint = ?')
    const putRelease = to.prepare('INSERT INTO semantic_release(id, fingerprint, n) VALUES (?, ?, ?)')
    const taken = new Set<number>()
    for (const row of from.prepare('SELECT id, fingerprint, n FROM semantic_release ORDER BY id').iterate()) {
      const { id, fingerprint, n } = row as { id: number; fingerprint: Uint8Array; n: number }
      if (!known.get(id, fingerprint)) continue
      putRelease.run(id, fingerprint, n)
      taken.add(n)
    }
    const putVector = to.prepare('INSERT INTO semantic_vec(n, id, v) VALUES (?, ?, ?)')
    for (const row of from.prepare('SELECT n, id, v FROM semantic_vec ORDER BY n').iterate()) {
      const { n, id, v } = row as { n: number; id: number; v: Uint8Array }
      if (taken.has(n)) putVector.run(n, id, v)
    }
    const putBlock = to.prepare('INSERT INTO semantic_block(no, ids, ns, bits) VALUES (?, ?, ?, ?)')
    for (const row of from.prepare('SELECT no, ids, ns, bits FROM semantic_block ORDER BY no').iterate()) {
      const { no, ids, ns, bits } = row as { no: number; ids: Uint8Array; ns: Uint8Array; bits: Uint8Array }
      putBlock.run(no, ids, ns, bits)
    }
    for (const key of [MODEL, NEXT_N]) {
      const value = getMeta(from, key)
      if (value !== undefined) setMeta(to, key, value)
    }
  })
}
