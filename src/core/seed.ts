import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, rmSync } from 'node:fs'
import { openDb } from './schema.ts'

function hasReleases(dbPath: string): boolean {
  const db = openDb(dbPath, 'rw')
  try {
    return db.prepare('SELECT 1 FROM release LIMIT 1').get() !== undefined
  } finally {
    db.close()
  }
}

/** Node cannot clone files on macOS. `cp -c` can, and makes a real copy where cloning is impossible. */
function copyFile(from: string, to: string): void {
  if (process.platform === 'darwin') execFileSync('/bin/cp', ['-c', from, to])
  else copyFileSync(from, to)
}

/**
 * Copies the database that a filled build carries (`make app-full`) to `dbPath`, unless there are
 * releases there already. On APFS the copy is a clone: it is instant and shares the disk space.
 */
export function installSeed(seedPath: string, dbPath: string): void {
  if (!existsSync(seedPath)) return
  if (existsSync(dbPath)) {
    if (hasReleases(dbPath)) return
    for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
  }
  const copy = `${dbPath}-seed`
  try {
    rmSync(copy, { force: true }) // left by a copy that was cut short
    copyFile(seedPath, copy)
    // Unlike a rename, this fails if an import has created the database during a slow copy.
    linkSync(copy, dbPath)
  } finally {
    rmSync(copy, { force: true })
  }
}
