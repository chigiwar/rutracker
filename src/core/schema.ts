import { DatabaseSync } from 'node:sqlite'

const SCHEMA_VERSION = 1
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

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
}

/**
 * 'rw' creates the file and schema when missing. 'ro' needs an existing database and uses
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
    if (version === 0) {
      if (mode === 'ro') throw new Error(`Database ${path} is not initialized`)
      db.exec('BEGIN IMMEDIATE')
      try {
        // Another process may have created the schema while we waited for the lock.
        if (userVersion(db) === 0) {
          db.exec(SCHEMA)
          db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
        }
        db.exec('COMMIT')
      } catch (e) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // keep the original error
        }
        throw e
      }
    }
    return db
  } catch (e) {
    db.close()
    throw e
  }
}
