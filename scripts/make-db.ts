// node scripts/make-db.ts <database> [dump.xml.xz] [--fresh]: `make update`, and with --fresh `make import`.
// Without a dump it takes the newest one in ~/Downloads.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { dumpDateFromName, runImport } from '../src/core/importer.ts'
import { openDb } from '../src/core/schema.ts'
import { carryIndex, isRunning, setRunning } from '../src/core/semantic/store.ts'

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const inHome = (path: string) => path.replace(/^~(?=\/)/, homedir()) // the shell leaves DUMP=~/file as it is

function newestDump(): string {
  const downloads = join(homedir(), 'Downloads')
  const name = readdirSync(downloads).filter((n) => /^rutracker-\d{8}\.xml\.xz$/.test(n)).sort().at(-1)
  return name ? join(downloads, name) : fail(`No rutracker-YYYYMMDD.xml.xz in ${downloads}. Pass DUMP=<path>.`)
}

function removeDb(path: string): void {
  for (const suffix of ['-wal', '-shm', '']) rmSync(path + suffix, { force: true })
}

/** Whether an earlier run stopped while making this database from the dump of that date. */
function canContinue(path: string, date: string | null): boolean {
  if (!date || !existsSync(path)) return false
  try {
    const db = new DatabaseSync(path)
    try {
      const dates = db.prepare("SELECT value FROM meta WHERE key IN ('dump_date', 'pending_dump_date')").all()
      return dates.length > 0 && dates.every((row) => row.value === date)
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}

function isOpen(path: string): boolean {
  try {
    execFileSync('/usr/sbin/lsof', ['-t', '--', path], { stdio: ['ignore', 'pipe', 'ignore'] })
    return true
  } catch (e) {
    if ((e as { status?: number }).status === 1) return false // nobody has it open, or there is no such file
    throw e
  }
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { fresh: { type: 'boolean', default: false } } })
if (!positionals[0]) fail('Usage: node scripts/make-db.ts <database> [dump.xml.xz] [--fresh]')
const dbPath = inHome(positionals[0])
const xzPath = positionals[1] ? inHome(positionals[1]) : newestDump()
if (!statSync(xzPath, { throwIfNoEntry: false })?.isFile()) fail(`No dump at ${xzPath}`)

const target = values.fresh ? `${dbPath}-new` : dbPath
mkdirSync(dirname(dbPath), { recursive: true })
if (values.fresh && !canContinue(target, dumpDateFromName(xzPath))) removeDb(target)

console.log(`Dump: ${xzPath}\nDatabase: ${dbPath}`)
if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref()

const abort = new AbortController()
process.once('SIGINT', () => abort.abort())
const started = performance.now()
const minutes = () => `${((performance.now() - started) / 60_000).toFixed(1)} min`
const EVERY_MS = process.stdout.isTTY ? 0 : 10_000
let printed = -Infinity

const outcome = await runImport({
  xzPath,
  dbPath: target,
  signal: abort.signal,
  onProgress(p) {
    if (performance.now() - printed < EVERY_MS) return
    printed = performance.now()
    const line = `${((100 * p.bytesRead) / p.bytesTotal).toFixed(1)}%, ${p.processed} releases, ${minutes()}`
    process.stdout.write(process.stdout.isTTY ? `\r\x1b[K${line}` : `${line}\n`)
  }
})
if (process.stdout.isTTY) console.log()

if (outcome.status === 'cancelled') fail('Stopped. Run the same command again to continue.')
if (outcome.status === 'error') {
  if (outcome.code === 'older-dump') fail(`${outcome.detail}. \`make import\` makes a new database from it.`)
  fail(`Import failed, ${outcome.code}: ${outcome.detail}${values.fresh ? '\nThe current database has not been changed.' : ''}`)
}

if (values.fresh) {
  // Replacing a database that a program has open can damage the new one.
  if (isOpen(dbPath)) {
    console.log('The new database is ready. Quit RuTracker Browser to put it in place.')
    while (isOpen(dbPath)) {
      if (abort.signal.aborted) fail('Stopped. The current database has not been changed. Run the same command again to finish.')
      await sleep(1000)
    }
  }
  if (statSync(dbPath, { throwIfNoEntry: false })?.size) {
    // The index for the search by meaning takes many hours to make, so releases that are the same keep it.
    console.log('Copying the index for the search by meaning')
    const from = new DatabaseSync(dbPath)
    const to = openDb(target, 'rw')
    try {
      carryIndex(to, from)
      setRunning(to, isRunning(from))
      to.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } finally {
      to.close()
      from.close()
    }
  }
  // SQLite would apply the old log to the new database.
  for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
  renameSync(target, dbPath)
}
const { added, updated, unchanged, failed } = outcome.stats
console.log(`Done in ${minutes()}: ${added} added, ${updated} updated, ${unchanged} unchanged, ${failed} failed`)
