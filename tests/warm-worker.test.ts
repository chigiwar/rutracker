import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openDb } from '../src/core/schema'
import { readIndexes } from '../src/core/warm-worker'

it('reads both indexes completely, each entry in one share', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rt-warm-'))
  const db = openDb(join(dir, 'db.sqlite'), 'rw')
  try {
    const shares = () => [0, 1, 2].map((part) => readIndexes(db, part, 3))
    expect(shares()).toEqual([0, 1, 2].map(() => ({ forum: 0, hit: 0 })))
    const ids = [1, 49_999, 50_000, 100_000, 149_999, 7_000_000]
    const put = db.prepare("INSERT INTO release(id, title, name_key, unixts, size, forum_id, deleted, hash, tracker_id, fingerprint) VALUES (?, '', '', 1, 1, ?, ?, x'', 1, x'')")
    ids.forEach((id, i) => {
      db.prepare("INSERT INTO forum(id, name) VALUES (?, '')").run(i * 10)
      put.run(id, i * 10, i % 2)
    })
    expect(shares().reduce((a, b) => ({ forum: a.forum + b.forum, hit: a.hit + b.hit }))).toEqual({ forum: ids.length, hit: ids.length })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
