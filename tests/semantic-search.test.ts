import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, raiseRevision } from '../src/core/schema.ts'
import { runIndexer } from '../src/core/semantic/indexer.ts'
import { MAX_RESULTS, SemanticSearcher } from '../src/core/semantic/searcher.ts'
import { SemanticStore } from '../src/core/semantic/store.ts'
import type { SearchParams } from '../src/shared/types.ts'
import { fakeEmbedder, fakeModel } from './fixtures/embedder.ts'

let dir: string
let db: DatabaseSync
let store: SemanticStore
let searcher: SemanticSearcher
const embedder = fakeEmbedder({ автомобиль: 'машина', car: 'машина' })
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rt-meaning-'))
  db = openDb(join(dir, 'a.db'), 'rw')
  store = new SemanticStore(db, fakeModel)
  searcher = new SemanticSearcher(db, store, fakeModel)
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

type Release = { id: number; title?: string; content?: string; forumId?: number; deleted?: boolean; size?: number; unixts?: number }
let version = 0
/** Stores the releases and indexes them. */
async function add(releases: Release[], indexed = true): Promise<void> {
  db.exec('BEGIN')
  version++
  for (const r of releases) {
    db.prepare("INSERT OR IGNORE INTO forum(id, name) VALUES (?, 'F')").run(r.forumId ?? 1)
    db.prepare('INSERT OR REPLACE INTO release(id, title, name_key, unixts, size, forum_id, deleted, hash, tracker_id, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
      .run(r.id, r.title ?? 'x', (r.title ?? 'x').toLowerCase(), r.unixts ?? r.id, r.size ?? 1, r.forumId ?? 1, r.deleted ? 1 : 0, Buffer.alloc(20), Buffer.from([version]))
    db.prepare('INSERT OR REPLACE INTO body(id, data) VALUES (?, ?)').run(r.id, zstdCompressSync(JSON.stringify({ content: r.content ?? '', files: [] })))
  }
  raiseRevision(db)
  db.exec('COMMIT')
  if (indexed) await runIndexer({ db, store, embedder, signal: new AbortController().signal, onProgress() {} })
}
const search = (p: Partial<SearchParams> = {}) =>
  searcher.search({ mode: 'meaning', text: 'машина', scope: 'title', forumIds: [], includeDeleted: false, sort: 'relevance', dir: 'desc', offset: 0, limit: 100, ...p }, embedder)
const ids = async (p: Partial<SearchParams> = {}) => (await search(p)).rows.map((r) => r.id)
const many = (count: number, from: number, r: Omit<Release, 'id'>): Release[] => Array.from({ length: count }, (_, i) => ({ id: from + i, ...r }))

describe('SemanticSearcher', () => {
  it('finds other words with the same meaning, the closest first, whatever the scope', async () => {
    await add([{ id: 1, title: 'музыка концерт' }, { id: 2, title: 'красный автомобиль дорога' }, { id: 3, title: 'автомобиль' }, { id: 4, title: 'y', content: 'car' }])
    expect((await ids()).slice(0, 3).sort()).toEqual([2, 3, 4])
    expect(await ids()).toHaveLength(4)
    expect((await ids()).at(-1)).toBe(1)
    expect((await ids()).indexOf(3)).toBeLessThan((await ids()).indexOf(2))
  })

  it('gives rows with the text that was searched', async () => {
    await add([{ id: 1, title: 'A', content: '[b]Описание[/b]: про <b>машину</b> &amp; дом' }, { id: 2, title: 'B' }])
    const { total, rows } = await search()
    expect(total).toBe(2)
    expect(rows[0]).toEqual({ id: 1, title: 'A', unixts: 1, size: 1, forumId: 1, deleted: false, snippet: 'про <b>машину</b> & дом' })
    expect(rows[1].snippet).toBeUndefined()
  })

  it('stops at the limit, in pages that do not overlap', async () => {
    await add(many(300, 1, { title: 'машина' }))
    const first = await search()
    const second = await search({ offset: 100 })
    const all = [...first.rows, ...second.rows].map((r) => r.id)
    expect([first.total, second.total]).toEqual([MAX_RESULTS, MAX_RESULTS])
    expect(new Set(all).size).toBe(200)
    expect((await search({ offset: 200 })).rows).toEqual([])
  })

  it('finds distant releases in a chosen category behind many closer ones elsewhere', async () => {
    await add([...many(9000, 10, { title: 'машина' }), ...many(3, 1, { title: 'музыка', forumId: 2 })])
    expect((await ids({ forumIds: [2] })).sort()).toEqual([1, 2, 3])
    expect((await search({ forumIds: [1, 2] })).total).toBe(MAX_RESULTS)
    expect((await search({ forumIds: [77] })).total).toBe(0)
  })

  it('finds deleted releases only when asked', async () => {
    await add([{ id: 1, title: 'машина', deleted: true }, { id: 2, title: 'машина' }])
    expect(await ids()).toEqual([2])
    expect((await ids({ includeDeleted: true })).sort()).toEqual([1, 2])
  })

  it.each([['date', [1, 2, 3]], ['size', [3, 1, 2]], ['name', [2, 3, 1]]] as const)('sorts the same releases by %s', async (sort, ascending) => {
    await add([
      { id: 1, title: 'c машина', unixts: 10, size: 20 }, { id: 2, title: 'a машина', unixts: 20, size: 30 }, { id: 3, title: 'b машина', unixts: 30, size: 10 }
    ])
    expect(await ids({ sort, dir: 'asc' })).toEqual(ascending)
    expect(await ids({ sort, dir: 'desc' })).toEqual([...ascending].reverse())
  })

  it('sees what was indexed and changed since the last search', async () => {
    await add([{ id: 1, title: 'машина' }, ...many(250, 100, { title: 'музыка' })])
    expect((await ids())[0]).toBe(1)
    await add([{ id: 1, title: 'музыка' }, { id: 2, title: 'автомобиль', forumId: 5 }])
    expect((await ids())[0]).toBe(2)
    expect((await ids({ forumIds: [5] }))).toEqual([2])
    expect((await search()).rows.filter((r) => r.id === 1).length).toBeLessThanOrEqual(1)
  })

  it('keeps the results of the first page for the later ones', async () => {
    await add(many(150, 1, { title: 'машина' }))
    const first = await ids()
    await add(many(150, 1000, { title: 'машина' }))
    const second = await ids({ offset: 100 })
    expect(second).toHaveLength(50)
    expect(second.some((id) => first.includes(id) || id >= 1000)).toBe(false)
  })

  it('has nothing to find before anything is indexed', async () => {
    await add([{ id: 1 }], false)
    expect(await search()).toEqual({ total: 0, rows: [] })
  })

  it.each(['!!!', 'a'.repeat(500), '"', '😀'])('takes any text: %s', async (text) => {
    await add([{ id: 1, title: 'машина' }])
    expect((await search({ text })).total).toBe(1)
  })
})

describe('prepare', () => {
  it('can be followed by searches at once, and each release is found once', async () => {
    await add(many(300, 1, { title: 'машина', forumId: 5 }))
    const prepared = searcher.prepare()
    const [a, b] = await Promise.all([ids(), ids({ forumIds: [5] })])
    await prepared
    expect(new Set(a).size).toBe(100)
    expect(b).toEqual(a)
    await add([{ id: 1000, title: 'машина' }])
    expect(await ids()).toContain(1000)
  })
})

describe('while an import runs', () => {
  it('reads the categories again only after a while, and at once when it has ended', async () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000))
    await add([{ id: 1, title: 'машина' }])
    expect(await ids()).toEqual([1])
    await add([{ id: 2, title: 'машина' }])
    expect(await ids()).toEqual([1])
    searcher.importEnded()
    expect((await ids()).sort()).toEqual([1, 2])
    clock.mockRestore()
  })
})

describe('changes', () => {
  it('does not find a release by its old text until it is indexed again', async () => {
    await add([{ id: 1, title: 'машина' }, { id: 2, title: 'машина' }])
    await add([{ id: 1, title: 'музыка' }], false)
    expect(await ids()).toEqual([2])
  })
})
