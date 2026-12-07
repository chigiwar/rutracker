import type { DatabaseSync } from 'node:sqlite'
import { workerData } from 'node:worker_threads'
import { openDb } from './schema.ts'

const ID_STEP = 50_000

/**
 * Reads one of `parts` shares of the indexes that category counts and text search go through, to get
 * them into the disk cache. Returns the number of entries read from each.
 */
export function readIndexes(db: DatabaseSync, part: number, parts: number): { forum: number; hit: number } {
  // Many short statements: a long one would keep a running import from reusing its WAL.
  const byForum = db.prepare('SELECT count(size) AS n FROM release INDEXED BY release_forum WHERE forum_id = ?')
  const byId = db.prepare('SELECT count(size) AS n FROM release INDEXED BY release_hit WHERE id >= ? AND id < ?')
  const entries = (row: unknown) => (row as { n: number }).n
  const forums = db.prepare('SELECT id FROM forum ORDER BY id').all() as { id: number }[]
  const { last } = db.prepare('SELECT coalesce(max(id), -1) AS last FROM release').get() as { last: number }
  let forum = 0
  let hit = 0
  for (let i = part; i < forums.length; i += parts) forum += entries(byForum.get(forums[i].id))
  for (let i = part; i * ID_STEP <= last; i += parts) hit += entries(byId.get(i * ID_STEP, (i + 1) * ID_STEP))
  return { forum, hit }
}

export type WarmRequest = { dbPath: string; part: number; parts: number }

const request = workerData as WarmRequest | null
if (request?.dbPath) {
  const db = openDb(request.dbPath, 'ro')
  readIndexes(db, request.part, request.parts)
  db.close()
}
