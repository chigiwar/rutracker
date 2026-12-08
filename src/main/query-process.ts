import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { openDb } from '../core/schema.ts'
import { Searcher } from '../core/search.ts'
import { installSeed } from '../core/seed.ts'
import type { WarmRequest } from '../core/warm-worker.ts'
import type { SearchParams } from '../shared/types.ts'
import { serve } from './rpc.ts'

const WARM_THREADS = 8 // they wait for the disk, not for a processor

const dbPath = process.argv[2]
let opened: Searcher | undefined

/**
 * After a restart of the computer nothing of the database is in the disk cache, and index pages are
 * scattered all over the file. Queries read them one at a time, which took the first search 5 s on
 * the full database. Several threads get them all in little more than a second.
 */
function warmUp(): void {
  for (let part = 0; part < WARM_THREADS; part++) {
    const workerData: WarmRequest = { dbPath, part, parts: WARM_THREADS }
    new Worker(join(__dirname, 'warm-worker.js'), { workerData }).on('error', (e) => console.error('warm-up:', e))
  }
}

function searcher(): Searcher {
  if (!opened) {
    try {
      installSeed(join(process.resourcesPath, 'rutracker.db'), dbPath)
    } catch (e) {
      console.error('bundled database:', e) // the app still works with an empty one
    }
    openDb(dbPath, 'rw').close() // creates the database on the first run
    opened = new Searcher(openDb(dbPath, 'ro'))
    warmUp()
  }
  return opened
}

const methods = {
  search: (p: SearchParams) => searcher().search(p),
  details: (id: number) => searcher().details(id),
  categories: (includeDeleted: boolean) => searcher().categories(includeDeleted),
  info: () => searcher().info(),
  magnet: (id: number) => {
    const release = searcher().details(id)
    return release && { title: release.title, magnet: release.magnet }
  }
}
export type QueryMethods = typeof methods

serve(methods)
