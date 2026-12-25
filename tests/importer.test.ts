import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { check, xzAsync } from 'node-liblzma'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dumpDateFromName, type ImportInternals, type ImportOptions, runImport } from '../src/core/importer'
import { openDb } from '../src/core/schema'
import type { ImportOutcome, ImportProgress, ParsedRelease } from '../src/shared/types'
import { dumpXml, releaseXml } from './fixtures/make'

const GB = 1e9
const space = (bytes: number) => async () => ({ bavail: bytes, bsize: 1 })

let dir: string
let dbPath: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rt-import-'))
  dbPath = join(dir, 'db.sqlite')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function dump(name: string, records: string[]): Promise<string> {
  const path = join(dir, name)
  writeFileSync(path, await xzAsync(Buffer.from(dumpXml(records)), { check: check.CRC64, preset: 0 }))
  return path
}

const run = (xzPath: string, o: Partial<ImportOptions> = {}, internals: ImportInternals = {}) =>
  runImport(
    { xzPath, dbPath, signal: new AbortController().signal, onProgress: () => {}, ...o },
    { workers: 2, statfs: space(100 * GB), ...internals }
  )

function query<T = Record<string, unknown>>(sql: string, ...args: (string | number)[]): T[] {
  const db = openDb(dbPath, 'ro')
  try {
    return db.prepare(sql).all(...args) as T[]
  } finally {
    db.close()
  }
}
const match = (q: string) => query<{ rowid: number }>('SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY rowid', q).map((r) => r.rowid)
const meta = (key: string) => query<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value
const ids = () => query<{ id: number }>('SELECT id FROM release ORDER BY id').map((r) => r.id)
const title = (id: number) => query<{ title: string }>('SELECT title FROM release WHERE id = ?', id)[0]?.title
/** Everything the import stores, apart from the time of the run. */
const state = () => ({
  releases: query('SELECT * FROM release ORDER BY id'),
  bodies: query('SELECT * FROM body ORDER BY id'),
  forums: query('SELECT * FROM forum ORDER BY id'),
  indexed: match('word'),
  dumpDate: meta('dump_date'),
  pending: meta('pending_dump_date')
})
const stats = (processed: number, s: Partial<Record<'added' | 'updated' | 'unchanged' | 'failed', number>>) => ({
  processed, added: 0, updated: 0, unchanged: 0, failed: 0, ...s
})
const done = (processed: number, s: Parameters<typeof stats>[1]): ImportOutcome => ({ status: 'done', stats: stats(processed, s) })
const rel = (id: number, title: string, p: Partial<ParsedRelease> = {}) => releaseXml({ id, title, ...p })
const many = (n: number, text = 'word') => Array.from({ length: n }, (_, i) => rel(i + 1, `${text} ${i + 1}`))
/** Records big and random enough that a decoder reads them in several steps. */
const bulky = (n: number) =>
  Array.from({ length: n }, (_, i) => rel(i + 1, `word ${i + 1}`, { content: randomBytes(50_000).toString('base64') }))

describe('dumpDateFromName', () => {
  it('reads the date from the file name', () => {
    expect(dumpDateFromName('/a/20200101/rutracker-20261128.xml.xz')).toBe('2026-11-28')
    expect(dumpDateFromName('rutracker-20261128 (1).xml.xz')).toBe('2026-11-28')
    expect(dumpDateFromName('/a/20200101/dump.xml.xz')).toBeNull()
    expect(dumpDateFromName('rutracker-20261399.xml.xz')).toBeNull()
    expect(dumpDateFromName('rutracker-1202611281.xml.xz')).toBeNull()
  })
})

describe('runImport', () => {
  it('imports a first dump', async () => {
    const files = [{ name: 'd', size: 5, children: [{ name: 'a.mkv', size: 5 }] }]
    const xz = await dump('rutracker-20260101.xml.xz', [
      rel(1, 'Новые фильмы', { content: '[b]Описание[/b] картины', files, hash: 'ab'.repeat(20), trackerId: 3 }),
      rel(2, 'Second movie'),
      rel(3, 'Third', { forumId: 8, forumName: 'Cat - Other' })
    ])
    const progress: ImportProgress[] = []
    expect(await run(xz, { onProgress: (p) => progress.push(p) })).toEqual(done(3, { added: 3 }))
    expect(match('t:фильм')).toEqual([1])
    expect(match('c:картин')).toEqual([1])
    expect(match('t:movi')).toEqual([2])
    expect(match('t:third')).toEqual([3])
    expect(match('c:bodi')).toEqual([2, 3])
    const [body] = query<{ data: Uint8Array }>('SELECT data FROM body WHERE id = 1')
    expect(JSON.parse(zstdDecompressSync(body.data).toString())).toEqual({ content: '[b]Описание[/b] картины', files })
    const [row] = query('SELECT title, name_key, unixts, size, forum_id, deleted, lower(hex(hash)) AS hash, tracker_id, length(fingerprint) AS fp FROM release WHERE id = 1')
    expect(row).toEqual({
      title: 'Новые фильмы', name_key: 'новые фильмы', unixts: 1181379840, size: 1000, forum_id: 7, deleted: 0,
      hash: 'ab'.repeat(20), tracker_id: 3, fp: 8
    })
    expect(query('SELECT id, name FROM forum ORDER BY id')).toEqual([{ id: 7, name: 'Cat - Forum' }, { id: 8, name: 'Cat - Other' }])
    expect(meta('dump_date')).toBe('2026-01-01')
    expect(Math.abs(Date.now() - Number(meta('updated_at')))).toBeLessThan(60_000)
    expect(progress.length).toBeGreaterThan(0)
    expect(progress[0].bytesTotal).toBeGreaterThan(0)
  })

  it('skips unchanged records without using workers', async () => {
    const xz = await dump('rutracker-20260101.xml.xz', many(3))
    await run(xz)
    const broken = { workerUrl: pathToFileURL(join(dir, 'missing.js')) }
    expect(await run(xz, {}, broken)).toEqual(done(3, { unchanged: 3 }))
  })

  it('updates from a newer dump', async () => {
    await run(await dump('rutracker-20260101.xml.xz', [rel(1, 'same'), rel(2, 'before'), rel(3, 'removed'), rel(4, 'absent')]))
    const newer = await dump('rutracker-20260201.xml.xz', [
      rel(1, 'same'), rel(2, 'after'), rel(3, 'removed', { deleted: true }), rel(5, 'brand', { forumName: 'Renamed' })
    ])
    expect(await run(newer)).toEqual(done(4, { added: 1, updated: 2, unchanged: 1 }))
    expect(match('before')).toEqual([])
    expect(match('after')).toEqual([2])
    expect(match('brand')).toEqual([5])
    expect(match('absent')).toEqual([4])
    expect(query('SELECT id FROM release WHERE deleted = 1')).toEqual([{ id: 3 }])
    expect(ids()).toEqual([1, 2, 3, 4, 5])
    expect(query('SELECT name FROM forum')).toEqual([{ name: 'Renamed' }])
    expect(meta('dump_date')).toBe('2026-02-01')
  })

  it('refuses an older dump unless allowed', async () => {
    await run(await dump('rutracker-20260201.xml.xz', [rel(1, 'word new')]))
    const older = await dump('rutracker-20260101.xml.xz', [rel(1, 'word old')])
    const before = state()
    expect(await run(older)).toMatchObject({ status: 'error', code: 'older-dump' })
    expect(state()).toEqual(before)
    expect(await run(older, { allowOlder: true })).toEqual(done(1, { updated: 1 }))
    expect(title(1)).toBe('word old')
    expect(meta('dump_date')).toBe('2026-01-01')
  })

  it('keeps dump_date when the file name has no date', async () => {
    await run(await dump('rutracker-20260201.xml.xz', many(1)))
    expect(await run(await dump('copy.xml.xz', many(2)))).toEqual(done(2, { added: 1, unchanged: 1 }))
    expect(meta('dump_date')).toBe('2026-02-01')
  })

  it('stops at limit without writing the dump version', async () => {
    const xz = await dump('rutracker-20260101.xml.xz', many(5))
    expect(await run(xz, { limit: 3 })).toEqual(done(3, { added: 3 }))
    expect(query("SELECT * FROM meta WHERE key LIKE '%_date'")).toEqual([])
  })

  it('reports a truncated archive and keeps committed batches', { timeout: 30_000 }, async () => {
    await run(await dump('rutracker-20260101.xml.xz', [rel(1000, 'word')]))
    const full = await xzAsync(Buffer.from(dumpXml(bulky(150))), { preset: 0 })
    const xz = join(dir, 'rutracker-20260201.xml.xz')
    writeFileSync(xz, full.subarray(0, Math.floor(full.length * 0.8)))
    expect(await run(xz, {}, { batchSize: 5 })).toMatchObject({ status: 'error', code: 'bad-archive' })
    expect(match('word').length).toBeGreaterThan(1)
    expect(match('word')).toEqual(ids())
    expect(meta('dump_date')).toBe('2026-01-01')

    writeFileSync(xz, full) // the download was finished
    expect(await run(xz)).toMatchObject({ status: 'done' })
    expect(ids()).toHaveLength(151)
  })

  it('tells damaged archives from files that are not dumps', async () => {
    const good = await xzAsync(Buffer.from(dumpXml(many(200))), { check: check.CRC64, preset: 0 })
    const code = async (data: Buffer) => {
      const path = join(dir, 'x.xml.xz')
      writeFileSync(path, data)
      const r = await run(path)
      return r.status === 'error' ? r.code : r.status
    }
    const flipped = Buffer.from(good)
    flipped[good.length >> 1] ^= 0xff
    expect(await code(flipped)).toBe('bad-archive')
    expect(await code(good.subarray(0, -5))).toBe('bad-archive') // all records present, footer missing
    expect(await code(Buffer.alloc(0))).toBe('bad-archive')
    expect(await code(Buffer.from('plain text, not an archive'))).toBe('bad-archive')
    expect(await code(await xzAsync(Buffer.from(dumpXml(many(2)).replace('</torrents>', ''))))).toBe('bad-archive')
    expect(await code(await xzAsync(Buffer.from('<html>hello</html>')))).toBe('not-a-dump')
    expect(await code(await xzAsync(Buffer.alloc(0)))).toBe('not-a-dump')
    expect(query("SELECT * FROM meta WHERE key LIKE '%_date'")).toEqual([])
  })

  it('can be cancelled and then completed', { timeout: 30_000 }, async () => {
    const xz = await dump('rutracker-20260101.xml.xz', bulky(150))
    const abort = new AbortController()
    const onProgress = (p: ImportProgress) => {
      if (p.processed > 0) abort.abort()
    }
    const cancelled = await run(xz, { signal: abort.signal, onProgress }, { batchSize: 5, progressMs: 0 })
    expect(cancelled.status).toBe('cancelled')
    const stored = ids().length
    expect(stored).toBeGreaterThan(0)
    expect(stored).toBeLessThan(150)
    expect(cancelled).toMatchObject({ stats: stats(stored, { added: stored }) })
    expect(query("SELECT * FROM meta WHERE key LIKE '%_date'")).toEqual([{ key: 'pending_dump_date', value: '2026-01-01' }])

    expect(await run(xz)).toEqual(done(150, { added: 150 - stored, unchanged: stored }))
    const resumed = state()
    dbPath = join(dir, 'clean.sqlite')
    await run(xz)
    expect(resumed).toEqual(state())
  })

  it('does nothing when already cancelled', async () => {
    const xz = await dump('rutracker-20260101.xml.xz', many(1))
    expect(await run(xz, { signal: AbortSignal.abort() })).toEqual({ status: 'cancelled', stats: stats(0, {}) })
  })

  it('counts malformed records, keeps stored versions and retries later', async () => {
    const bad = (id: number) => rel(id, 'word broken').replace('</title>', '</titel>')
    await run(await dump('rutracker-20260101.xml.xz', [rel(1, 'word kept')]))
    const reasons: number[] = []
    const xz = await dump('rutracker-20260201.xml.xz', [
      bad(1), bad(2), rel(3, 'word fine'), rel(4, 'word', { hash: 'xyz' }),
      rel(5, 'word').replace(/size="1000"/, 'size="1.5"'),
      rel(6, 'word').replace('id="6"', 'id="99999999999999999999"'),
      rel(7, 'word').replace('id="7"', 'id="seven"')
    ])
    expect(await run(xz, {}, { onFailed: (id) => reasons.push(id) })).toEqual(done(7, { added: 1, failed: 6 }))
    expect(reasons).toHaveLength(6)
    expect(ids()).toEqual([1, 3])
    expect(title(1)).toBe('word kept')
    expect(match('kept')).toEqual([1])
    expect(await run(xz)).toEqual(done(7, { unchanged: 1, failed: 6 }))
  })

  it('lets the last record win when an id repeats, across batches too', async () => {
    await run(await dump('rutracker-20260101.xml.xz', [rel(1, 'alpha')]))
    const xz = await dump('rutracker-20260201.xml.xz', [rel(1, 'other'), rel(2, 'first'), rel(2, 'second'), rel(1, 'alpha')])
    for (const batchSize of [1, 500]) {
      expect(await run(xz, {}, { batchSize })).toMatchObject({ status: 'done' })
      expect([title(1), title(2)]).toEqual(['alpha', 'second'])
      expect([match('other'), match('first'), match('alpha'), match('second')]).toEqual([[], [], [1], [2]])
    }
  })

  it('needs 25 GB of free space for a first import only', async () => {
    const xz = await dump('rutracker-20260101.xml.xz', many(1))
    expect(await run(xz, {}, { statfs: space(24.9 * GB) })).toMatchObject({ status: 'error', code: 'disk-full' })
    expect(existsSync(dbPath)).toBe(false)
    expect(await run(xz, {}, { statfs: space(25 * GB) })).toMatchObject({ status: 'done' })
    expect(await run(xz, {}, { statfs: space(1 * GB) })).toMatchObject({ status: 'done' })
  })

  it('reports SQLITE_FULL as disk-full', async () => {
    const xz = await dump('rutracker-20260101.xml.xz', many(3))
    await run(xz)
    // The page limit is per connection, so it is set on the importer's own one.
    const newer = await dump('rutracker-20260201.xml.xz', bulky(20))
    const r = await run(newer, {}, { onOpen: (d) => d.exec('PRAGMA max_page_count = 1') })
    expect(r).toMatchObject({ status: 'error', code: 'disk-full' })
    expect(meta('dump_date')).toBe('2026-01-01')
    expect(match('word')).toEqual([1, 2, 3])
  })

  it('reports a missing file and a crashed worker as unknown', async () => {
    const missing = await run(join(dir, 'nope.xml.xz'))
    expect(missing).toMatchObject({ status: 'error', code: 'unknown', detail: expect.stringContaining('ENOENT') })
    expect(existsSync(dbPath)).toBe(false)

    const xz = await dump('rutracker-20260101.xml.xz', many(3))
    for (const code of ["throw new Error('boom')", "require('worker_threads').parentPort.on('message', () => process.exit(3))"]) {
      const worker = join(dir, 'worker.cjs')
      writeFileSync(worker, code)
      expect(await run(xz, {}, { workerUrl: pathToFileURL(worker) })).toMatchObject({
        status: 'error', code: 'unknown', detail: expect.stringMatching(/boom|worker/)
      })
      expect(ids()).toEqual([])
    }
  })
})

describe('an unfinished import', () => {
  const dates = () => [meta('dump_date'), meta('pending_dump_date')]
  const refused = (current: string) => ({ status: 'error', code: 'older-dump', detail: expect.stringContaining(`imported ${current}`) })
  /** Two records, of which a cancelled run stores only the first. */
  const version = (date: string, text = date) => dump(`rutracker-${date}.xml.xz`, [rel(1, `word ${text}`), rel(2, `word ${text}`)])
  async function interrupt(xz: string, o: Partial<ImportOptions> = {}) {
    const abort = new AbortController()
    const onProgress = (p: ImportProgress) => {
      if (p.added + p.updated > 0) abort.abort()
    }
    const r = await run(xz, { ...o, signal: abort.signal, onProgress }, { batchSize: 1, workers: 1, progressMs: 0 })
    expect(r).toMatchObject({ status: 'cancelled' })
  }

  it('keeps an older dump out after a killed first import, and can be finished', { timeout: 30_000 }, async () => {
    const xz = await dump('rutracker-20261128.xml.xz', bulky(150))
    const script = join(dir, 'kill.mjs')
    writeFileSync(script, `
      import { runImport } from ${JSON.stringify(new URL('../src/core/importer.ts', import.meta.url).href)}
      const [xzPath, dbPath] = process.argv.slice(2)
      await runImport(
        { xzPath, dbPath, signal: new AbortController().signal, onProgress: (p) => p.added > 0 && process.kill(process.pid, 'SIGKILL') },
        { workers: 1, batchSize: 5, progressMs: 0, statfs: async () => ({ bavail: 1e12, bsize: 1 }) }
      )`)
    expect(spawnSync(process.execPath, [script, xz, dbPath]).signal).toBe('SIGKILL')
    const stored = ids().length
    expect(stored).toBeGreaterThan(0)
    expect(stored).toBeLessThan(150)
    expect(dates()).toEqual([undefined, '2026-11-28'])

    const before = state()
    expect(await run(await dump('rutracker-20260101.xml.xz', [rel(1, 'word old')]))).toMatchObject(refused('2026-11-28'))
    expect(state()).toEqual(before)
    expect(await run(xz)).toEqual(done(150, { added: 150 - stored, unchanged: stored }))
    expect(dates()).toEqual(['2026-11-28', undefined])
  })

  it('keeps the previous dump out after a cancelled update, and can be finished', async () => {
    const old = await version('20261128')
    const newer = await version('20261205')
    await run(old)
    await interrupt(newer)
    expect([title(1), title(2)]).toEqual(['word 20261205', 'word 20261128'])
    expect(dates()).toEqual(['2026-11-28', '2026-12-05'])
    expect(await run(old)).toMatchObject(refused('2026-12-05'))
    expect(title(1)).toBe('word 20261205')
    expect(await run(newer)).toEqual(done(2, { updated: 1, unchanged: 1 }))
    expect(dates()).toEqual(['2026-12-05', undefined])
  })

  it('can be given up for a confirmed older dump', async () => {
    const old = await version('20261128')
    await run(old)
    await interrupt(await version('20261205'))
    // Rows of 5 December can remain until a run completes, so an interrupted one does not lower the date.
    await interrupt(old, { allowOlder: true })
    expect(dates()).toEqual(['2026-11-28', '2026-12-05'])
    expect(await run(old)).toMatchObject(refused('2026-12-05'))
    expect(await run(old, { allowOlder: true })).toMatchObject({ status: 'done' })
    expect([title(1), title(2)]).toEqual(['word 20261128', 'word 20261128'])
    expect(dates()).toEqual(['2026-11-28', undefined])
  })

  it('of a confirmed older dump is confirmed again, or undone by the current dump', async () => {
    const old = await version('20261128')
    const current = await version('20261205')
    for (const [finish, allowOlder, date] of [[current, false, '2026-12-05'], [old, true, '2026-11-28']] as const) {
      await run(current)
      await interrupt(old, { allowOlder: true })
      expect(dates()).toEqual(['2026-12-05', '2026-11-28'])
      expect(await run(old)).toMatchObject(refused('2026-12-05'))
      expect(await run(finish, { allowOlder })).toEqual(done(2, { updated: 1, unchanged: 1 }))
      expect(title(1)).toBe(title(2))
      expect(dates()).toEqual([date, undefined])
    }
  })

  it('stays unfinished after a dump without a date and after a run with a limit', async () => {
    await run(await version('20261128'))
    await interrupt(await version('20261205'))
    const undated = await dump('copy.xml.xz', many(3))
    await interrupt(undated)
    expect(await run(undated)).toMatchObject({ status: 'done' })
    expect(await run(await version('20261212'), { limit: 1 })).toMatchObject({ status: 'done' })
    expect(dates()).toEqual(['2026-11-28', '2026-12-05'])
  })

  it('leaves no trace if it changed nothing', async () => {
    await run(await version('20261128', 'same'))
    const abort = new AbortController()
    const onProgress = (p: ImportProgress) => {
      if (p.unchanged > 0) abort.abort()
    }
    expect(await run(await version('20261205', 'same'), { signal: abort.signal, onProgress }, { progressMs: 0 })).toMatchObject({ status: 'cancelled' })
    expect(dates()).toEqual(['2026-11-28', undefined])
  })
})
