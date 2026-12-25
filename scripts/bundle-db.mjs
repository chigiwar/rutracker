// node scripts/bundle-db.mjs <database> <app>: puts a copy of the database into a packaged macOS app.
import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function fail(message) {
  console.error(message)
  process.exit(1)
}

const [dbPath, app] = process.argv.slice(2)
if (!existsSync(dbPath)) fail(`No database at ${dbPath}. Import a dump in the app first, or pass DB=<path>.`)

const db = new DatabaseSync(dbPath)
db.exec('PRAGMA busy_timeout = 10000')
const { date, pending } = db.prepare(`SELECT (SELECT value FROM meta WHERE key = 'dump_date') AS date,
  (SELECT value FROM meta WHERE key = 'pending_dump_date') AS pending`).get()
if (pending) fail(`The import of the dump of ${pending} is not finished. Finish it first.`)
if (!db.prepare('SELECT 1 FROM release LIMIT 1').get()) fail(`The database ${dbPath} is empty.`)

// Everything has to be in the main file, and has to stay as it is while it is copied.
if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) fail('The database is in use. Quit the app and try again.')
db.exec('BEGIN IMMEDIATE')
if (statSync(`${dbPath}-wal`, { throwIfNoEntry: false })?.size) fail('The database is in use. Quit the app and try again.')
// `cp -c` clones the file on APFS, which Node cannot do.
const bundled = join(app, 'Contents/Resources/rutracker.db')
execFileSync('/bin/cp', ['-c', dbPath, bundled])
db.exec('ROLLBACK')
db.close()
// The search by meaning is off until the user of the packaged app turns it on.
const copy = new DatabaseSync(bundled)
copy.exec("DELETE FROM meta WHERE key = 'semantic_running'; PRAGMA wal_checkpoint(TRUNCATE)")
copy.close()
console.log(`Added the database, dump of ${date ?? 'unknown date'}`)
