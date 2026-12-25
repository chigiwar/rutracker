import { DatabaseSync } from 'node:sqlite'

const SCHEMA_VERSION = 2
const BUSY_TIMEOUT_MS = 10_000

const SCHEMA = `
CREATE TABLE forum(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE release(id INTEGER PRIMARY KEY, title TEXT NOT NULL, name_key TEXT NOT NULL, unixts INTEGER NOT NULL,
  size INTEGER NOT NULL, forum_id INTEGER NOT NULL, deleted INTEGER NOT NULL, hash BLOB NOT NULL,
  tracker_id INTEGER NOT NULL, fingerprint BLOB NOT NULL);
CREATE TABLE body(id INTEGER PRIMARY KEY, data BLOB NOT NULL);
CREATE INDEX release_date ON release(unixts, id, forum_id, deleted);
CREATE INDEX release_size ON release(size, id, forum_id, deleted);
CREATE INDEX release_name ON release(name_key, id, forum_id, deleted);
CREATE INDEX release_forum ON release(forum_id, deleted, unixts, size, name_key);
CREATE INDEX release_hit ON release(id, unixts, size, name_key, forum_id, deleted);
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE VIRTUAL TABLE fts USING fts5(t, c, content='', contentless_delete=1, detail=full, tokenize='unicode61 remove_diacritics 2');
`

// Version 2: search by meaning. A vector has a number `n` that is never used again. `semantic_block` has
// what every search goes through; its entries whose `n` is no longer in `semantic_vec` are out of date.
const SEMANTIC_SCHEMA = `
CREATE TABLE semantic_release(id INTEGER PRIMARY KEY, fingerprint BLOB NOT NULL, n INTEGER NOT NULL);
CREATE TABLE semantic_vec(n INTEGER PRIMARY KEY, id INTEGER NOT NULL, v BLOB NOT NULL);
CREATE TABLE semantic_block(no INTEGER PRIMARY KEY, ids BLOB NOT NULL, ns BLOB NOT NULL, bits BLOB NOT NULL);
`

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
}

/**
 * 'rw' creates the file and schema when missing, and upgrades an older schema. 'ro' needs an existing database and uses
 * SQLite's read-only open flag (not query_only), so temp tables still work on the connection.
 */
export function openDb(path: string, mode: 'rw' | 'ro'): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: mode === 'ro' })
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
    const version = userVersion(db)
    if (version > SCHEMA_VERSION) {
      throw new Error(`Database schema version ${version} is newer than supported version ${SCHEMA_VERSION}; update the app`)
    }
    if (mode === 'rw') db.exec('PRAGMA journal_mode = WAL')
    if (version < SCHEMA_VERSION) {
      if (mode === 'ro') throw new Error(version === 0 ? `Database ${path} is not initialized` : `Database ${path} has schema version ${version} and needs an upgrade`)
      transaction(db, () => {
        // Another process may have done this while we waited for the lock.
        const current = userVersion(db)
        if (current < 1) db.exec(SCHEMA)
        if (current < 2) db.exec(SEMANTIC_SCHEMA)
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      })
    }
    return db
  } catch (e) {
    db.close()
    throw e
  }
}

export function transaction(db: DatabaseSync, fn: () => void): void {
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

/** Has to be called in every transaction that changes releases: others see by it that they did. */
export const raiseRevision = (db: DatabaseSync): void =>
  db.exec("INSERT INTO meta(key, value) VALUES ('releases_revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1")

/** A database from before version 2 has no number until its releases change. */
export const releasesRevision = (db: DatabaseSync): string =>
  (db.prepare("SELECT value FROM meta WHERE key = 'releases_revision'").get() as { value: string } | undefined)?.value ?? '0'
