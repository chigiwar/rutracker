import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, releasesRevision } from '../src/core/schema'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rt-schema-'))
  file = join(dir, 'db.sqlite')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('openDb', () => {
  it('creates the schema in rw and can be opened twice', () => {
    const a = openDb(file, 'rw')
    const b = openDb(file, 'rw')
    expect((a.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(2)
    expect((a.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal')
    b.prepare("INSERT INTO forum(id, name) VALUES (1, 'x')").run()
    a.prepare("INSERT INTO fts(rowid, t, c) VALUES (1, 'ключ', 'movie')").run()
    expect(a.prepare("SELECT rowid FROM fts WHERE fts MATCH 'ключ'").all()).toEqual([{ rowid: 1 }])
    a.close()
    b.close()
  })
  it('ro sees data, rejects writes, allows temp tables', () => {
    const w = openDb(file, 'rw')
    w.prepare("INSERT INTO forum(id, name) VALUES (1, 'x')").run()
    const r = openDb(file, 'ro')
    expect(r.prepare('SELECT name FROM forum').all()).toEqual([{ name: 'x' }])
    expect(() => r.prepare("INSERT INTO forum(id, name) VALUES (2, 'y')").run()).toThrow()
    r.exec('CREATE TEMP TABLE t(a INTEGER)')
    r.prepare('INSERT INTO t VALUES (1)').run()
    expect(r.prepare('SELECT a FROM t').all()).toEqual([{ a: 1 }])
    r.close()
    w.close()
  })
  it('ro on a missing file throws', () => {
    expect(() => openDb(file, 'ro')).toThrow()
  })
  it('rejects a newer schema version', () => {
    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA user_version = 3')
    raw.close()
    expect(() => openDb(file, 'rw')).toThrow(/version 3/)
    expect(() => openDb(file, 'ro')).toThrow(/version 3/)
  })
  it('upgrades a version 1 database in place, also from two connections at once', () => {
    const old = openDb(file, 'rw')
    old.exec(`DROP TABLE semantic_release; DROP TABLE semantic_vec; DROP TABLE semantic_block; PRAGMA user_version = 1;
      INSERT INTO forum VALUES (1, 'x'); INSERT INTO fts(rowid, t, c) VALUES (1, 'ключ', 'movie')`)
    old.close()
    expect(() => openDb(file, 'ro')).toThrow(/version 1/)
    const a = openDb(file, 'rw')
    const b = openDb(file, 'rw')
    expect(a.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 })
    expect(releasesRevision(a)).toBeDefined() // caches that depend on it would never last
    expect(b.prepare('SELECT count(*) AS n FROM semantic_release').get()).toEqual({ n: 0 })
    expect(a.prepare("SELECT rowid FROM fts WHERE fts MATCH 'ключ'").all()).toEqual([{ rowid: 1 }])
    expect(a.prepare('SELECT name FROM forum').all()).toEqual([{ name: 'x' }])
    a.close()
    b.close()
  })
})
