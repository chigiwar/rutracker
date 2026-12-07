import { openDb } from '../core/schema.ts'
import { Searcher } from '../core/search.ts'
import type { SearchParams } from '../shared/types.ts'
import { serve } from './rpc.ts'

const dbPath = process.argv[2]
let opened: Searcher | undefined

function searcher(): Searcher {
  if (!opened) {
    openDb(dbPath, 'rw').close() // creates the database on the first run
    opened = new Searcher(openDb(dbPath, 'ro'))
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
