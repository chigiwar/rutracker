import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runImport } from '../src/core/importer.ts'
import { openDb } from '../src/core/schema.ts'
import { ModelError, modelPath } from '../src/core/semantic/download.ts'
import type { Embedder } from '../src/core/semantic/embedder.ts'
import { SemanticSearcher } from '../src/core/semantic/searcher.ts'
import { SemanticService, type ServiceOptions } from '../src/core/semantic/service.ts'
import type { SearchParams, SemanticStatus } from '../src/shared/types.ts'
import { fakeEmbedder, fakeModel } from './fixtures/embedder.ts'
import { dumpXz, releaseXml } from './fixtures/make.ts'

const model = { ...fakeModel, maxTokens: 512, indexBytes: 10, file: { name: 'm.gguf', url: 'http://localhost/', bytes: 3, sha256: '' } }
let dir: string
let dbPath: string
let services: SemanticService[]
let seen: SemanticStatus[]
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rt-service-'))
  dbPath = join(dir, 'a.db')
  services = []
  seen = []
  await load(dbPath, 12)
})
afterEach(async () => {
  for (const s of services) await s.close()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

async function load(path: string, count: number) {
  const records = Array.from({ length: count }, (_, i) => releaseXml({ id: i + 1, title: `Release ${i + 1}` }))
  await runImport({ xzPath: await dumpXz(records), dbPath: path, signal: new AbortController().signal, onProgress() {} }, { workers: 1 })
}
const download: ServiceOptions['download'] = async ({ dir, model, onProgress }) => {
  mkdirSync(dirname(modelPath(dir, model)), { recursive: true })
  writeFileSync(modelPath(dir, model), 'abc')
  onProgress(3)
}
function create(o: Partial<ServiceOptions> = {}) {
  const service = new SemanticService({
    dbPath, model, modelsDir: join(dir, 'models'), server: '/llama-server', bundledDb: join(dir, 'none.db'), batch: 4,
    onStatus: (s) => seen.push(s), openEmbedder: async () => fakeEmbedder(), download, freeSpace: async () => 1e12, ...o
  })
  services.push(service)
  return service
}
const phase = (s: SemanticService, expected: SemanticStatus['phase']) => vi.waitFor(() => expect(s.status().phase).toBe(expected))
const params: SearchParams = { mode: 'meaning', text: 'Release 5', scope: 'title', forumIds: [], includeDeleted: false, sort: 'relevance', dir: 'desc', offset: 0, limit: 10 }
/** A model that waits to be let through. */
function gated() {
  const inner = fakeEmbedder()
  let open!: () => void
  const gate = new Promise<void>((resolve) => (open = resolve))
  return { open, embedder: { ...inner, embed: async (texts: string[]) => (await gate, inner.embed(texts)) } as Embedder }
}

describe('SemanticService', () => {
  it('does nothing until it is turned on', async () => {
    const fetched = vi.fn(download)
    const service = create({ download: fetched })
    expect(service.status()).toEqual({
      phase: 'off', indexed: 0, total: 12, secondsLeft: null, downloadedBytes: 0, downloadBytes: 3, indexBytes: 10, error: null
    })
    await expect(service.search(params)).rejects.toThrow()
    expect(fetched).not.toHaveBeenCalled()
  })

  it('downloads, indexes and then finds', async () => {
    const service = create()
    service.start()
    await phase(service, 'ready')
    expect(service.status()).toMatchObject({ indexed: 12, total: 12, error: null })
    expect(seen.map((s) => s.phase)).toEqual(expect.arrayContaining(['downloading', 'indexing', 'ready']))
    expect(seen.at(-1)?.phase).toBe('ready')
    expect((await service.search(params)).rows[0].title).toBe('Release 5')
  })

  it('pauses, stays paused after a restart, and goes on when asked', async () => {
    const { open, embedder } = gated()
    const service = create({ openEmbedder: async () => embedder })
    service.start()
    await phase(service, 'indexing')
    const paused = service.pause()
    open()
    await paused
    expect(service.status().phase).toBe('paused')
    await service.close()
    const next = create()
    expect(next.status().phase).toBe('paused')
    next.start()
    await phase(next, 'ready')
  })

  it('can be paused and resumed while only changed releases are left', async () => {
    const service = create()
    service.start()
    await phase(service, 'ready')
    await service.close()
    const db = openDb(dbPath, 'rw')
    db.exec("UPDATE release SET fingerprint = x'01' WHERE id = 1")
    db.close()
    const { open, embedder } = gated()
    const next = create({ openEmbedder: async () => embedder })
    await phase(next, 'indexing')
    const paused = next.pause()
    open()
    await paused
    expect(next.status()).toMatchObject({ phase: 'paused', indexed: 12, total: 12 })
    next.start()
    await phase(next, 'ready')
  })

  it('goes on by itself after a restart', async () => {
    const { open, embedder } = gated()
    const service = create({ openEmbedder: async () => embedder })
    service.start()
    await phase(service, 'indexing')
    open()
    await service.close()
    await phase(create(), 'ready')
  })

  it('waits for an import, then indexes what it brought', async () => {
    const service = create()
    service.start()
    await phase(service, 'ready')
    await service.suspend()
    expect(service.status().phase).toBe('waiting')
    service.start()
    expect(service.status().phase).toBe('waiting')
    await load(dbPath, 15)
    const ended = vi.spyOn(SemanticSearcher.prototype, 'importEnded')
    service.resume()
    expect(ended).toHaveBeenCalledTimes(1)
    ended.mockRestore()
    await phase(service, 'ready')
    expect(service.status()).toMatchObject({ indexed: 15, total: 15 })
  })

  it('an import does not turn it on', async () => {
    const service = create()
    await service.suspend()
    service.resume()
    expect(service.status().phase).toBe('off')
  })

  it.each<[string, Partial<ServiceOptions>, SemanticStatus['error']]>([
    ['no network', { download: () => Promise.reject(new ModelError('network', 'x')) }, 'network'],
    ['a bad file', { download: () => Promise.reject(new ModelError('bad-file', 'x')) }, 'bad-file'],
    ['a full disk', { freeSpace: async () => 12 }, 'disk-full'],
    ['a disk that fills up', { download: () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOSPC' })) }, 'disk-full'],
    ['a model that does not start', { openEmbedder: () => Promise.reject(new Error('x')) }, 'model'],
    ['a model that dies', { openEmbedder: async () => ({ ...fakeEmbedder(), embed: () => Promise.reject(new Error('x')) }) }, 'model']
  ])('reports %s, and can be started again', async (_, broken, error) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const service = create(broken)
    service.start()
    await phase(service, 'failed')
    expect(service.status().error).toBe(error)
    await service.close()
    const next = create()
    next.start()
    await phase(next, 'ready')
    expect(next.status().error).toBeNull()
  })

  it('starts one model for several searches, and ends it after a while without any', async () => {
    const service = create()
    service.start()
    await phase(service, 'ready')
    await service.close()
    const closed = vi.fn(async () => {})
    const openEmbedder = vi.fn(async () => ({ ...fakeEmbedder(), close: closed }))
    const next = create({ openEmbedder, idleMs: 50 })
    await phase(next, 'ready')
    await Promise.all([next.search(params), next.search({ ...params, text: 'x' })])
    const started = openEmbedder.mock.calls.length
    await vi.waitFor(() => expect(closed).toHaveBeenCalled())
    await next.search({ ...params, text: 'y' })
    expect(openEmbedder.mock.calls.length).toBe(started + 1)
  })

  it('reads an existing index before the first search', async () => {
    const service = create()
    const prepare = vi.spyOn(SemanticSearcher.prototype, 'prepare')
    service.status()
    expect(prepare).not.toHaveBeenCalled() // nothing to search yet
    service.start()
    await phase(service, 'ready')
    await service.close()
    const next = create()
    next.status()
    expect(prepare).toHaveBeenCalledTimes(1)
    await next.close() // even while it reads
    prepare.mockRestore()
  })

  it('takes the index of a bundled database, but only if it has none', async () => {
    const bundledDb = join(dir, 'bundled.db')
    await load(bundledDb, 10)
    const maker = create({ dbPath: bundledDb })
    maker.start()
    await phase(maker, 'ready')
    await maker.close()
    const bundled: DatabaseSync = openDb(bundledDb, 'rw')
    bundled.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    bundled.close()

    rmSync(join(dir, 'models'), { recursive: true })
    const service = create({ bundledDb })
    expect(service.status()).toMatchObject({ phase: 'off', indexed: 10, total: 12 })
    expect(existsSync(`${bundledDb}-wal`)).toBe(false)
    service.start()
    await phase(service, 'ready')
    await service.close()
    const again = create({ bundledDb })
    expect(again.status().indexed).toBe(12)
  })
})
