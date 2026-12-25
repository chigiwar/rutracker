import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, raiseRevision } from '../src/core/schema'
import { buildMatch, Searcher } from '../src/core/search'
import { nameKey, stemText, stripBbcode } from '../src/core/text'
import type { ParsedRelease, SearchParams } from '../src/shared/types'

let dir: string
let writer: DatabaseSync
let reader: DatabaseSync
let searcher: Searcher
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rt-search-'))
  writer = openDb(join(dir, 'db.sqlite'), 'rw')
  reader = openDb(join(dir, 'db.sqlite'), 'ro')
  searcher = new Searcher(reader)
})
afterEach(() => {
  reader.close()
  writer.close()
  rmSync(dir, { recursive: true, force: true })
})

/** Stores releases the way the importer does. */
function add(...releases: (Partial<ParsedRelease> & { id: number })[]): void {
  writer.exec('BEGIN')
  for (const p of releases) {
    const r = { title: 'Title', unixts: p.id, size: 1, hash: 'AB'.repeat(20), trackerId: 1, forumId: 1, deleted: false, content: '', files: [], ...p }
    writer.prepare('INSERT OR REPLACE INTO forum(id, name) VALUES (?, ?)').run(r.forumId, r.forumName ?? `Cat - Forum ${r.forumId}`)
    writer
      .prepare('INSERT OR REPLACE INTO release(id, title, name_key, unixts, size, forum_id, deleted, hash, tracker_id, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.id, r.title, nameKey(r.title), r.unixts, r.size, r.forumId, r.deleted ? 1 : 0, Buffer.from(r.hash, 'hex'), r.trackerId, Buffer.alloc(8))
    writer.prepare('INSERT OR REPLACE INTO body(id, data) VALUES (?, ?)').run(r.id, zstdCompressSync(JSON.stringify({ content: r.content, files: r.files })))
    writer.prepare('INSERT OR REPLACE INTO fts(rowid, t, c) VALUES (?, ?, ?)').run(r.id, stemText(r.title), stemText(stripBbcode(r.content)))
  }
  raiseRevision(writer)
  writer.exec('COMMIT')
}

const search = (p: Partial<SearchParams> = {}) =>
  searcher.search({ mode: 'words', text: '', scope: 'both', forumIds: [], includeDeleted: false, sort: 'date', dir: 'desc', offset: 0, limit: 100, ...p })
/** Ids in result order. */
const ids = (p: Partial<SearchParams> = {}) => search(p).rows.map((r) => r.id)
/** Matching ids in ascending order. */
const found = (text: string, p: Partial<SearchParams> = {}) => ids({ text, dir: 'asc', ...p })

describe('buildMatch', () => {
  it.each<[string, string | null]>([
    ['', null],
    [' \t', null],
    ['+++ "—" *', null],
    ['фильмы ', '"фильм"'],
    ['Фильмы', '("фильм" OR "фильмы"*)'],
    ['новые фильмы', '"нов" AND ("фильм" OR "фильмы"*)'],
    ['"новые фильмы"', '"нов фильм"'],
    ['"новые фильмы', '"нов фильм"'],
    ['«новые фильмы» 2020 ', '"нов фильм" AND "2020"'],
    ['2020 “новые фильмы”', '"2020" AND "нов фильм"'],
    ['„новые фильмы“ 2020', '"нов фильм" AND ("2020" OR "2020"*)'],
    ['фильмы "', '"фильм"'],
    ['фильмы»', '"фильм"'],
    ['с', '"с"'],
    ['C++', '"c"'],
    ['год из', '"год" AND "из"'],
    ['годы', '("год" OR "годы"*)'],
    ['год', '("год" OR "год"*)'],
    ['a AND b* ', '"a" AND "and" AND "b"']
  ])('%j', (text, match) => {
    expect(buildMatch(text, 'both')).toBe(match)
  })
  it('limits the whole expression to one column', () => {
    expect(buildMatch('a b ', 'title')).toBe('t : ("a" AND "b")')
    expect(buildMatch('a b ', 'content')).toBe('c : ("a" AND "b")')
    expect(buildMatch('', 'title')).toBeNull()
  })
})

describe('text search', () => {
  it('looks in the chosen scope', () => {
    add({ id: 1, title: 'Матрица' }, { id: 2, content: 'про матрицу' }, { id: 3 })
    expect(found('матрица', { scope: 'title' })).toEqual([1])
    expect(found('матрица', { scope: 'content' })).toEqual([2])
    expect(found('матрица')).toEqual([1, 2])
  })
  it('limits every word and phrase to the scope', () => {
    add({ id: 1, title: 'ключ', content: 'дверь' }, { id: 2, title: 'ключ дверь' }, { id: 3, content: 'ключ дверь' })
    for (const text of ['ключ дверь', '"ключ" "дверь"']) {
      expect(found(text, { scope: 'title' })).toEqual([2])
      expect(found(text, { scope: 'content' })).toEqual([3])
    }
  })
  it('matches Russian and English word forms', () => {
    add({ id: 1, title: 'Ёлочные игрушки' }, { id: 2, title: 'Running dogs' })
    expect(found('елочная игрушка ')).toEqual([1])
    expect(found('ИГРУШКАМИ ')).toEqual([1])
    expect(found('dog runs ')).toEqual([2])
  })
  it('matches words split between title and description', () => {
    add({ id: 1, title: 'Матрица', content: 'фантастика' }, { id: 2, title: 'Матрица' })
    expect(found('матрица фантастика')).toEqual([1])
  })
  it('matches the last word as a prefix until it is finished', () => {
    add({ id: 1, title: 'Матрица перезагрузка' })
    expect(found('матрица перезаг')).toEqual([1])
    expect(found('перезаг')).toEqual([1])
    expect(found('перезаг ')).toEqual([])
    expect(found('перезаг матрица')).toEqual([])
    expect(found('"перезаг"')).toEqual([])
  })
  it('needs three characters for a prefix', () => {
    add({ id: 1, title: 'Матрица' }, { id: 2, title: 'ма' })
    expect(found('м')).toEqual([])
    expect(found('ма')).toEqual([2])
    expect(found('мат')).toEqual([1])
  })
})

describe('phrases', () => {
  beforeEach(() =>
    add(
      { id: 1, title: 'Ключ от всех дверей' },
      { id: 2, content: 'нет ключа от всех [b]дверей[/b] тут' },
      { id: 3, title: 'От всех дверей ключ' },
      { id: 4, content: 'ключ от почти всех дверей' },
      { id: 5, title: 'Ключ от', content: 'всех дверей' }
    )
  )
  it('match adjacent words in order, in any form', () => {
    expect(found('"ключ от всех дверей"')).toEqual([1, 2])
    expect(found('"ключи от всех дверь"')).toEqual([1, 2])
  })
  it('do not span title and description', () => {
    expect(found('ключ от всех дверей ')).toEqual([1, 2, 3, 4, 5])
    expect(found('"от всех"')).toEqual([1, 2, 3])
  })
  it('combine with loose words and other phrases', () => {
    expect(found('"всех дверей" нет ')).toEqual([2])
    expect(found('почти "всех дверей"')).toEqual([4])
    expect(found('"ключ от" "всех дверей"')).toEqual([1, 2, 4, 5])
  })
  it('run to the end when the quote is not closed', () => {
    expect(found('"ключ от всех дверей')).toEqual([1, 2])
  })
  it.each(['«ключ от всех дверей»', '“ключ от всех дверей”'])('accept other quotes: %s', (text) => {
    expect(found(text)).toEqual([1, 2])
  })
})

describe('odd text', () => {
  const symbols = ['"', '""', '*', '-', '+', '(', ')', ':', '^', "'", '«', '»', '“', '\0', '🏒', '\ud83d', ' ']
  it.each(symbols)('%j behaves as empty', (text) => {
    add({ id: 1 }, { id: 2 })
    for (const sort of ['date', 'relevance'] as const) expect(ids({ text, sort })).toEqual([2, 1])
  })
  it.each(['C++', 'AND', 'OR', 'NOT', 'NEAR(', 'NEAR(a b, 2)', 't:a', '{t c}: a', 'a*', '-a', '^a', 'a"b', "a'b", 'a OR', '(a', 'a\0b', '𞤀'])('%j does not throw', (text) => {
    add({ id: 1, title: 'C++ for dummies' })
    for (const scope of ['title', 'content', 'both'] as const) {
      for (const sort of ['date', 'relevance'] as const) expect(() => search({ text, scope, sort })).not.toThrow()
    }
  })
  it('finds C++', () => {
    add({ id: 1, title: 'C++ for dummies' }, { id: 2, title: 'Pascal' })
    expect(found('C++')).toEqual([1])
  })
  it('survives a very long text', () => {
    add({ id: 1 })
    const text = Array.from({ length: 20_000 }, (_, i) => `w${i}`).join(' ')
    expect(search({ text }).total).toBe(0)
    expect(search({ text: `"${text}"`, scope: 'title' }).total).toBe(0)
  })
})

describe('filters', () => {
  beforeEach(() =>
    add(
      { id: 1, title: 'слово', forumId: 1 },
      { id: 2, title: 'слово', forumId: 2 },
      { id: 3, title: 'слово', forumId: 3 },
      { id: 4, title: 'слово', forumId: 2, deleted: true }
    )
  )
  it.each(['', 'слово'])('by forum and deleted, text %j', (text) => {
    expect(ids({ text })).toEqual([3, 2, 1])
    expect(ids({ text, forumIds: [1, 2] })).toEqual([2, 1])
    expect(ids({ text, includeDeleted: true })).toEqual([4, 3, 2, 1])
    expect(search({ text, forumIds: [2], includeDeleted: true })).toMatchObject({
      total: 2, rows: [{ id: 4, forumId: 2, deleted: true }, { id: 2, deleted: false }]
    })
    expect(search({ text, forumIds: [99] })).toEqual({ total: 0, rows: [] })
  })
  it.each(['', 'слово'])('accepts thousands of forums, text %j', (text) => {
    expect(ids({ text, forumIds: Array.from({ length: 40_000 }, (_, i) => i + 2) })).toEqual([3, 2])
  })
})

describe('order', () => {
  beforeEach(() =>
    add(
      { id: 1, title: 'Ёлка слово', unixts: 30, size: 5 },
      { id: 2, title: '[Б] слово', unixts: 10, size: 7 },
      { id: 3, title: 'яма слово', unixts: 20, size: 5 },
      { id: 4, title: '«Ёлка» слово', unixts: 20, size: 6 },
      { id: 5, title: 'ЁЛКА слово', unixts: 10, size: 5 }
    )
  )
  const ascending = { date: [2, 5, 3, 4, 1], size: [1, 3, 5, 4, 2], name: [2, 1, 5, 4, 3] }
  const cases = (['date', 'size', 'name'] as const).flatMap((sort) => ['', 'слово'].flatMap((text) => [[], [1]].map((forumIds) => ({ sort, text, forumIds }))))
  it.each(cases)('$sort with id as tie-breaker, text "$text", forums $forumIds', ({ sort, text, forumIds }) => {
    expect(ids({ text, forumIds, sort, dir: 'asc' })).toEqual(ascending[sort])
    expect(ids({ text, forumIds, sort, dir: 'desc' })).toEqual(ascending[sort].toReversed())
  })
})

describe('relevance', () => {
  it('ranks a title match above a description match and ignores the direction', () => {
    add(
      { id: 1, title: 'Матрица', content: 'фильм про хакера' },
      { id: 2, title: 'Другой фильм', content: 'матрица' },
      { id: 3, title: 'Матрица', content: 'фильм про хакера' },
      ...Array.from({ length: 10 }, (_, i) => ({ id: 10 + i, content: 'ничего общего' }))
    )
    for (const dir of ['asc', 'desc'] as const) expect(ids({ text: 'матрица', sort: 'relevance', dir })).toEqual([3, 1, 2])
  })
  it('is newest first without text', () => {
    add({ id: 1, unixts: 5 }, { id: 2, unixts: 9 }, { id: 3, unixts: 7 })
    for (const dir of ['asc', 'desc'] as const) expect(ids({ sort: 'relevance', dir })).toEqual([2, 3, 1])
  })
})

describe('paging', () => {
  const cases = (['date', 'size', 'name', 'relevance'] as const).flatMap((sort) => ['', 'слово'].map((text) => ({ sort, text })))
  it.each(cases)('neither overlaps nor skips: $sort, text "$text"', ({ sort, text }) => {
    add(...Array.from({ length: 25 }, (_, i) => ({ id: i + 1, title: `слово ${i % 3}`, unixts: i % 4, size: i % 5 })))
    const all = ids({ sort, text })
    expect(new Set(all).size).toBe(25)
    const pages = [0, 7, 14, 21, 28].map((offset) => search({ sort, text, offset, limit: 7 }))
    expect(pages.flatMap((p) => p.rows.map((r) => r.id))).toEqual(all)
    expect(pages.map((p) => p.total)).toEqual([25, 25, 25, 25, 25])
  })
  it('pages from the stored hits until the query changes', () => {
    add({ id: 1, title: 'слово' }, { id: 2, title: 'слово' })
    search({ text: 'слово', limit: 1 })
    reader.exec('DELETE FROM temp.hits WHERE pos = 2')
    expect(search({ text: 'слово', offset: 1 })).toEqual({ total: 2, rows: [] })
    expect(ids({ text: 'слово', dir: 'asc' })).toEqual([1, 2])
  })
  it('keeps its counts while only the index for the search by meaning changes', () => {
    add({ id: 1 })
    expect(search().total).toBe(1)
    writer.exec("INSERT INTO release SELECT 2, title, name_key, unixts, size, forum_id, deleted, hash, tracker_id, fingerprint FROM release")
    writer.exec("INSERT INTO semantic_release VALUES (1, x'00', 1)")
    expect(search().total).toBe(1) // counted before; nobody has told of a changed release
    add({ id: 3 })
    expect(search().total).toBe(3)
  })

  it('sees what another connection wrote', () => {
    add({ id: 1, title: 'слово' })
    expect([search().total, search({ text: 'слово' }).total, searcher.info().releases]).toEqual([1, 1, 1])
    add({ id: 2, title: 'слово' })
    expect([ids(), ids({ text: 'слово' }), searcher.info().releases]).toEqual([[2, 1], [2, 1], 2])
    expect([search().total, search({ text: 'слово' }).total]).toEqual([2, 2])
  })
  it.each(['date', 'relevance'] as const)('keeps text results for later pages while another connection writes: %s', (sort) => {
    add(...[1, 2, 3, 4].map((id) => ({ id, title: 'слово' })))
    const page = (offset: number) => {
      const { total, rows } = search({ text: 'слово', sort, offset, limit: 2 })
      return { total, ids: rows.map((r) => r.id) }
    }
    expect(page(0)).toEqual({ total: 4, ids: [4, 3] })
    add({ id: 5, title: 'слово' })
    searcher.info()
    searcher.categories(false)
    searcher.details(1)
    expect(page(2)).toEqual({ total: 4, ids: [2, 1] })
    expect(page(0)).toEqual({ total: 5, ids: [5, 4] })
    expect(page(2)).toEqual({ total: 5, ids: [3, 2] })
  })
  it('keeps the total for later pages without text, but reads live rows', () => {
    add(...[1, 2, 3, 4].map((id) => ({ id })))
    expect(search({ limit: 2 }).total).toBe(4)
    add({ id: 5 })
    expect(searcher.info().releases).toBe(5)
    expect(search({ offset: 2, limit: 2 })).toMatchObject({ total: 4, rows: [{ id: 3 }, { id: 2 }] })
    expect(search({ limit: 2 })).toMatchObject({ total: 5, rows: [{ id: 5 }, { id: 4 }] })
  })
  it('runs a different query afresh at any offset', () => {
    add({ id: 1, title: 'слово' }, { id: 2, title: 'слово' })
    search({ text: 'слово' })
    add({ id: 3, title: 'слово' })
    expect(search({ text: 'слово', dir: 'asc', offset: 1 })).toMatchObject({ total: 3, rows: [{ id: 2 }, { id: 3 }] })
    expect(search({ text: 'слово', dir: 'asc' }).total).toBe(3)
  })
  it('never keeps a snapshot open between calls', () => {
    add({ id: 1, title: 'слово' }, { id: 2, title: 'слово' })
    const calls = [
      () => search({ limit: 1 }), () => search({ text: 'слово', limit: 1 }), () => search({ text: 'слово', sort: 'relevance', limit: 1 }),
      () => search({ forumIds: [1], limit: 1 }), () => searcher.details(1), () => searcher.categories(false), () => searcher.info()
    ]
    writer.exec('PRAGMA busy_timeout = 0')
    for (const [i, call] of calls.entries()) {
      call()
      add({ id: 10 + i })
      expect(writer.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()).toMatchObject({ busy: 0 })
    }
  })
})

describe('details, categories and info', () => {
  it('returns a whole release', () => {
    const files = [{ name: 'd', size: 3, children: [{ name: 'a.txt', size: 3 }] }]
    add({ id: 7, title: 'Имя', unixts: 5, size: 3, forumId: 4, forumName: 'А - Б', content: '[b]текст[/b]', files, hash: 'ab'.repeat(20), trackerId: 2, deleted: true })
    expect(searcher.details(7)).toEqual({
      id: 7, title: 'Имя', unixts: 5, size: 3, forumId: 4, deleted: true, forumName: 'А - Б', content: '[b]текст[/b]', files,
      magnet: `magnet:?xt=urn:btih:${'AB'.repeat(20)}&dn=%D0%98%D0%BC%D1%8F&tr=http%3A%2F%2Fbt2.t-ru.org%2Fann%3Fmagnet`
    })
    expect(searcher.details(8)).toBeNull()
  })
  it('counts releases per category', () => {
    add({ id: 1, forumId: 1 }, { id: 2, forumId: 1, deleted: true }, { id: 3, forumId: 2, deleted: true })
    expect(searcher.categories(false)).toMatchObject([
      { name: 'Cat', count: 1, forumIds: [1, 2], filledIds: [1], children: [{ name: 'Forum 1', count: 1 }, { name: 'Forum 2', count: 0 }] }
    ])
    expect(searcher.categories(true)).toMatchObject([{ count: 3, children: [{ count: 2 }, { count: 1 }] }])
  })
  it('reports the database state', () => {
    expect(searcher.info()).toEqual({ releases: 0, dumpDate: null, pendingDumpDate: null, updatedAt: null })
    add({ id: 1 }, { id: 2, deleted: true })
    writer.exec("INSERT INTO meta VALUES ('dump_date', '2026-11-28'), ('updated_at', '1796000000000'), ('pending_dump_date', '2026-12-05')")
    expect(searcher.info()).toEqual({ releases: 2, dumpDate: '2026-11-28', pendingDumpDate: '2026-12-05', updatedAt: 1796000000000 })
  })
})
