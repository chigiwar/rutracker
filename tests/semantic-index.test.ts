import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runImport } from '../src/core/importer.ts'
import { openDb } from '../src/core/schema.ts'
import type { Embedder } from '../src/core/semantic/embedder.ts'
import { runIndexer } from '../src/core/semantic/indexer.ts'
import { carryIndex, SemanticStore } from '../src/core/semantic/store.ts'
import type { ParsedRelease } from '../src/shared/types.ts'
import { fakeEmbedder, fakeModel } from './fixtures/embedder.ts'
import { dumpXz, releaseXml } from './fixtures/make.ts'

let dir: string
let file: string
let db: DatabaseSync
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rt-semantic-'))
  file = join(dir, 'a.db')
  db = openDb(file, 'rw')
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

type Release = Partial<ParsedRelease> & { id: number }
async function load(dbPath: string, releases: Release[]) {
  const outcome = await runImport({ xzPath: await dumpXz(releases.map(releaseXml)), dbPath, signal: new AbortController().signal, onProgress() {} }, { workers: 1 })
  expect(outcome.status).toBe('done')
}
const some = (count: number): Release[] => Array.from({ length: count }, (_, i) => ({ id: i + 1, title: `Release ${i + 1}`, content: `text ${i + 1}` }))
const index = (embedder: Embedder, o: { batch?: number; signal?: AbortSignal; onProgress?(p: { indexed: number; total: number }): void; store?: SemanticStore } = {}) =>
  runIndexer({ db, store: o.store ?? new SemanticStore(db, fakeModel), embedder, signal: o.signal ?? new AbortController().signal, batch: o.batch ?? 8, onProgress: o.onProgress ?? (() => {}) })
const number = (sql: string) => Object.values(db.prepare(sql).get() as object)[0] as number
const nOf = (id: number) => number(`SELECT n FROM semantic_release WHERE id = ${id}`)

describe('runIndexer', () => {
  it('gives every release a vector, the newest first', async () => {
    await load(file, some(30))
    const embedder = fakeEmbedder()
    const progress: number[] = []
    await index(embedder, { onProgress: ({ indexed, total }) => (progress.push(indexed), expect(total).toBe(30)) })
    expect(embedder.texts[0]).toBe('Release 30\nCat - Forum\ntext 30')
    expect(embedder.texts).toHaveLength(30)
    expect(progress.at(-1)).toBe(30)
    expect(progress).toEqual([...progress].sort((a, b) => a - b))
    expect([number('SELECT count(*) FROM semantic_release'), number('SELECT count(*) FROM semantic_vec')]).toEqual([30, 30])
  })

  it('continues where it was stopped', async () => {
    await load(file, some(30))
    const abort = new AbortController()
    await index(fakeEmbedder(), { signal: abort.signal, onProgress: ({ indexed }) => indexed >= 16 && abort.abort() })
    expect(number('SELECT count(*) FROM semantic_release')).toBe(16)
    const second = fakeEmbedder()
    await index(second)
    expect(second.texts).toHaveLength(14)
    expect([number('SELECT count(*) FROM semantic_release'), number('SELECT count(*) FROM semantic_vec')]).toEqual([30, 30])
  })

  it('keeps finished batches when the model fails', async () => {
    await load(file, some(30))
    const good = fakeEmbedder()
    let calls = 0
    const failing: Embedder = { ...good, embed: (texts) => (++calls > 1 ? Promise.reject(new Error('died')) : good.embed(texts)) }
    await expect(index(failing)).rejects.toThrow('died')
    expect(number('SELECT count(*) FROM semantic_release')).toBe(8)
  })

  it('embeds only what an update has added or changed', async () => {
    await load(file, some(20))
    await index(fakeEmbedder())
    const old = nOf(5)
    await load(file, [...some(20).map((r) => (r.id === 5 ? { ...r, content: 'other' } : r)), { id: 21, title: 'New' }])
    const embedder = fakeEmbedder()
    const store = new SemanticStore(db, fakeModel)
    await index(embedder, { store })
    expect(embedder.texts.map((t) => t.split('\n')[0]).sort()).toEqual(['New', 'Release 5'])
    expect(store.vector(old)).toBeUndefined()
    expect(store.vector(nOf(5))?.id).toBe(5)
    expect(store.count()).toBe(21)
  })

  it('notices releases that are added while it runs', async () => {
    await load(file, some(10))
    const embedder = fakeEmbedder()
    let added = false
    const slow: Embedder = { ...embedder, async embed(texts) {
      if (!added) {
        added = true
        await load(file, [...some(10), { id: 50, title: 'Late' }])
      }
      return embedder.embed(texts)
    } }
    await index(slow)
    expect(nOf(50)).toBeGreaterThan(0)
  })

  it('indexes a release whose stored description is damaged by its title', async () => {
    await load(file, some(3))
    db.exec("UPDATE body SET data = x'00' WHERE id = 2")
    const embedder = fakeEmbedder()
    await index(embedder)
    expect(embedder.texts).toContain('Release 2\nCat - Forum')
  })
})

describe('SemanticStore', () => {
  it('starts over for another model, but stays turned on', async () => {
    await load(file, some(5))
    const store = new SemanticStore(db, fakeModel)
    expect(store.running).toBe(false)
    store.running = true
    await index(fakeEmbedder(), { store })
    const last = nOf(1)
    const other = new SemanticStore(db, { ...fakeModel, id: 'other' })
    expect([other.count(), number('SELECT count(*) FROM semantic_vec'), other.blocksAfter(0).length]).toEqual([0, 0, 0])
    expect(other.running).toBe(true)
    await index(fakeEmbedder(), { store: other })
    expect(nOf(5)).toBeGreaterThan(last) // a number is never used again
  })

  it('gives the blocks that were added since', async () => {
    await load(file, some(20))
    const store = new SemanticStore(db, fakeModel)
    await index(fakeEmbedder(), { store })
    const all = store.blocksAfter(0)
    expect(all.flatMap((b) => [...b.ids]).sort((a, b) => a - b)).toEqual(some(20).map((r) => r.id))
    expect(all.every((b) => b.bits.length === b.ids.length * 2 && b.ns.length === b.ids.length)).toBe(true)
    expect(store.blocksAfter(all[0].no)).toHaveLength(all.length - 1)
  })
})

describe('carryIndex', () => {
  it('takes over the releases that are the same', async () => {
    await load(file, some(20))
    const from = new SemanticStore(db, fakeModel)
    from.running = true
    await index(fakeEmbedder(), { store: from })
    const target = join(dir, 'b.db')
    // 1 is changed, 2 is missing.
    await load(target, some(20).filter((r) => r.id !== 2).map((r) => (r.id === 1 ? { ...r, content: 'other' } : r)))
    const source = db
    db = openDb(target, 'rw')
    try {
      carryIndex(db, source)
    } finally {
      source.close()
    }
    const store = new SemanticStore(db, fakeModel)
    expect([store.count(), number('SELECT count(*) FROM semantic_vec'), store.running]).toEqual([18, 18, false])
    const embedder = fakeEmbedder()
    await index(embedder, { store })
    expect(embedder.texts).toEqual(['Release 1\nCat - Forum\nother'])
    expect(number('SELECT count(DISTINCT n) FROM semantic_release')).toBe(19)
  })

  it('copies nothing from a database without an index, and leaves none when it fails', async () => {
    await load(file, some(5))
    await index(fakeEmbedder())
    const target = openDb(join(dir, 'b.db'), 'rw')
    const old = openDb(join(dir, 'old.db'), 'rw')
    old.exec('DROP TABLE semantic_release; DROP TABLE semantic_vec; DROP TABLE semantic_block')
    carryIndex(target, old)
    old.close()
    db.exec('DROP TABLE semantic_block')
    expect(() => carryIndex(target, db)).toThrow()
    expect(target.prepare('SELECT count(*) AS n FROM semantic_release').get()).toEqual({ n: 0 })
    target.close()
  })
})
