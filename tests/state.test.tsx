import { describe, expect, it } from 'vitest'
import { fromScroll, scrollRange, toScroll } from '../src/renderer/components/VirtualList.tsx'
import { defaultDir, flattenFiles, isFindKey, type Query, Results, rowTitle, splitTitle, timeLeft, validSort } from '../src/renderer/state.ts'
import type { SearchParams, SearchResult } from '../src/shared/types.ts'

const query = (text: string): Query => ({ mode: 'words', text, scope: 'title', forumIds: [], includeDeleted: false, sort: 'date', dir: 'desc' })
const page = (p: SearchParams, total = 1000): SearchResult => ({
  total,
  rows: Array.from({ length: Math.max(0, Math.min(p.limit, total - p.offset)) }, (_, i) => ({
    id: p.offset + i + 1, title: `${p.text} ${p.offset + i}`, unixts: 0, size: 0, forumId: 1, deleted: false
  }))
})

function setup() {
  const calls: (SearchParams & { answer(total?: number): Promise<void>; fail(message: string): Promise<void> })[] = []
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve))
  const results = new Results((p) => {
    const { promise, resolve, reject } = Promise.withResolvers<SearchResult>()
    calls.push({
      ...p,
      answer: (total) => (resolve(page(p, total)), settle()),
      fail: (message) => (reject(new Error(message)), settle())
    })
    return promise
  })
  return { results, calls, title: (i: number) => results.snapshot().row(i)?.title }
}

describe('Results', () => {
  it('ignores a late response to an older query', async () => {
    const { results, calls, title } = setup()
    results.setQuery(query('old'))
    results.setQuery(query('new'))
    await calls[1].answer(5)
    await calls[0].answer(900)
    expect(title(0)).toBe('new 0')
    expect(results.snapshot()).toMatchObject({ total: 5, status: 'ready' })
  })

  it('keeps the old rows until the new ones arrive', async () => {
    const { results, calls, title } = setup()
    results.setQuery(query('old'))
    await calls[0].answer()
    results.setQuery(query('new'))
    expect(title(0)).toBe('old 0')
    expect(results.snapshot().status).toBe('loading')
    await calls[1].fail('failed')
    expect(title(0)).toBe('old 0')
    expect(results.snapshot().status).toBe('error')
    results.retry()
    await calls[2].answer()
    expect(title(0)).toBe('new 0')
  })

  it('loads the pages of the visible rows one at a time, and only those still visible', async () => {
    const { results, calls, title } = setup()
    results.setQuery(query('a'))
    await calls[0].answer()
    results.show(0, 20)
    expect(calls).toHaveLength(1)
    results.show(290, 310)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatchObject({ offset: 200, limit: 100 })
    results.show(890, 899)
    await calls[1].answer()
    expect(calls.map((c) => c.offset)).toEqual([0, 200, 800])
    expect(title(250)).toBe('a 250')
    expect(title(850)).toBeUndefined()
  })

  it('asks again for a superseded page that is still needed', async () => {
    const { results, calls, title } = setup()
    results.setQuery(query('a'))
    await calls[0].fail('superseded')
    expect(calls).toHaveLength(2)
    await calls[1].answer()
    results.show(500, 510)
    await calls[2].fail('superseded')
    expect(calls[3].offset).toBe(500)
    await calls[3].answer()
    expect(title(505)).toBe('a 505')
  })

  it('does not ask again for a superseded page of an older query', async () => {
    const { results, calls } = setup()
    results.setQuery(query('a'))
    results.setQuery(query('b'))
    await calls[0].fail('superseded')
    expect(calls).toHaveLength(2)
  })

  it('refreshes in place: the same query, rows replaced on arrival', async () => {
    const { results, calls, title } = setup()
    results.setQuery(query('a'))
    await calls[0].answer()
    const { queryId } = results.snapshot()
    results.refresh()
    expect(title(0)).toBe('a 0')
    await calls[1].answer(7)
    expect(results.snapshot()).toMatchObject({ total: 7, queryId })
  })

  it('keeps the rows on screen during a refresh until their replacements arrive', async () => {
    const { results, calls, title } = setup()
    results.setQuery(query('a'))
    await calls[0].answer()
    results.show(500, 510)
    await calls[1].answer()
    results.refresh()
    expect(calls[2].offset).toBe(0) // makes the search process look at the new data
    await calls[2].answer(900)
    expect(calls[3].offset).toBe(500)
    expect(title(505)).toBe('a 505')
    expect(results.snapshot()).toMatchObject({ total: 1000, status: 'loading' })
    await calls[3].answer(900)
    expect(title(505)).toBe('a 505')
    expect(results.snapshot()).toMatchObject({ total: 900, status: 'ready' })
    results.refresh()
    await calls[4].answer(7) // the visible rows are gone
    expect(results.snapshot()).toMatchObject({ total: 7, status: 'ready' })
  })

  it('keeps old rows when part of a refresh fails, and retries that part', async () => {
    const { results, calls, title } = setup()
    results.setQuery(query('a'))
    await calls[0].answer()
    results.show(500, 510)
    await calls[1].answer()
    results.refresh()
    await calls[2].answer()
    await calls[3].fail('failed')
    expect(title(505)).toBe('a 505')
    results.retry()
    expect(calls[4].offset).toBe(500)
    await calls[4].answer(800)
    expect(results.snapshot()).toMatchObject({ total: 1000, status: 'ready' })
  })

  it('does not take the place in the old rows for one in the new query', async () => {
    const { results, calls } = setup()
    results.setQuery(query('a'))
    await calls[0].answer()
    results.setQuery(query('b'))
    results.show(500, 510) // scrolling the old rows
    await calls[1].answer()
    expect(calls).toHaveLength(2)
    expect(results.snapshot().status).toBe('ready')
  })
})

describe('sorting', () => {
  it('offers relevance only with text', () => {
    expect(validSort('relevance', ' ')).toBe('date')
    expect(validSort('relevance', 'x')).toBe('relevance')
    expect(validSort('size', '')).toBe('size')
  })
  it('starts with the newest, the largest and А', () => {
    expect(['date', 'size', 'name'].map((s) => defaultDir(s as Query['sort']))).toEqual(['desc', 'desc', 'asc'])
  })
})

describe('splitTitle', () => {
  it.each([
    ['Вулканический удар / Whasango (Ким) [2001, DVDRip]', 'Вулканический удар', 'Whasango (Ким) [2001, DVDRip]'],
    ['Давид-Бек (Амо Бек-Назаров) [1943, DVDRip]', 'Давид-Бек', '(Амо Бек-Назаров) [1943, DVDRip]'],
    ['(Blues) Johnny Winter - (2001) 38-32-29 Blues - 2001, FLAC (image + .cue)', 'Johnny Winter - (2001) 38-32-29 Blues', '(Blues) 2001, FLAC (image + .cue)'],
    ['[TR24] Riis (Bjorn) - Lifandi (Live) - 2026 (Rock)', 'Riis (Bjorn) - Lifandi', '[TR24] (Live) - 2026 (Rock)'],
    ['Sabatini Rafael / Сабатини Рафаэль - Captain Blood / Одиссея капитана Блада [2010, EPUB, DEU]', 'Sabatini Rafael / Сабатини Рафаэль - Captain Blood', 'Одиссея капитана Блада [2010, EPUB, DEU]'],
    ['[английский] Whates, Ian (ed) - 2001: An Odyssey in Words / Уэйтс, Йен (ред) - Одиссея [2018, EPUB]', 'Whates, Ian (ed) - 2001: An Odyssey in Words', '[английский] Уэйтс, Йен (ред) - Одиссея [2018, EPUB]'],
    ['[Английский] Eames Nicholas / Имз Николас - The Band / Банда [Jeff Harding, 2017-2018, MP3, 64 kbps]', 'Eames Nicholas / Имз Николас - The Band', '[Английский] Банда [Jeff Harding, 2017-2018, MP3, 64 kbps]'],
    ['Джордж Оруэлл / George Orwell - 1984 [2010, PDF]', 'Джордж Оруэлл / George Orwell - 1984', '[2010, PDF]'],
    ['(Smooth Jazz) Keiko Matsui - 1999 - Live, APE - 1999, APE (image + .cue)', 'Keiko Matsui - 1999 - Live, APE', '(Smooth Jazz) 1999, APE (image + .cue)'],
    ['(Soundtrack) Бегущий по лезвию / Blade Runner - 1982, APE (image + .cue)', 'Бегущий по лезвию', '(Soundtrack) Blade Runner - 1982, APE (image + .cue)'],
    ['(Score) [CD] Приключения Одиссея / Ulisse (Reissue) (by Cicognini) - 1992 (1954), FLAC', 'Приключения Одиссея', '(Score) [CD] Ulisse (Reissue) (by Cicognini) - 1992 (1954), FLAC'],
    ['(French rap) Arsenik - Discography (group) - 1998-2007, MP3 320kbps', 'Arsenik - Discography', '(French rap) (group) - 1998-2007, MP3 320kbps'],
    ['Ребёнок убийца / Дитя - убийца / Killer Kid (Жилль Де Мэтр) [1994, драма, DVD5] MVO', 'Ребёнок убийца', 'Дитя - убийца / Killer Kid (Жилль Де Мэтр) [1994, драма, DVD5] MVO'],
    ['Карл Май - Желтый дьявол / Karl May - Der Schut (Роберт Сьодмак) [1964, DVD9]', 'Карл Май - Желтый дьявол', 'Karl May - Der Schut (Роберт Сьодмак) [1964, DVD9]'],
    ['[Windows Mobile] Acrobat Reader for Pocket PC', 'Acrobat Reader for Pocket PC', '[Windows Mobile]'],
    ['Ремонтируем Святогор', 'Ремонтируем Святогор', ''],
    ['[2005]', '[2005]', ''],
    ['(a', '(a', '']
  ])('%s', (title, name, rest) => {
    expect(splitTitle(title)).toEqual({ name, rest })
  })
  it('leaves the deleted mark out only where the label replaces it', () => {
    const row = { id: 1, title: '[УДАЛЕНО] (Psy) Zorak - Space Odyssey - 2023, FLAC', unixts: 0, size: 0, forumId: 1, deleted: true }
    expect(rowTitle(row)).toEqual({ name: 'Zorak - Space Odyssey', rest: '(Psy) 2023, FLAC' })
    expect(rowTitle({ ...row, deleted: false }).rest).toBe('[УДАЛЕНО] (Psy) 2023, FLAC')
    expect(rowTitle({ ...row, title: '[УДАЛЕНО]' }).name).toBe('[УДАЛЕНО]')
  })
  it('is fast on hostile titles', () => {
    const started = performance.now()
    for (const part of ['(', '[', '(a) ', ' - ', ' ', ' (', ' / ', ') [', ' - 2005']) splitTitle(part.repeat(100_000))
    expect(performance.now() - started).toBeLessThan(1000)
  })
})

describe('scrolling a list taller than the browser allows', () => {
  const rows = 2_872_683
  const range = scrollRange(rows * 46, 600)
  it('reaches both ends and stays in order', () => {
    expect(range.scroll).toBeLessThan(15_000_000)
    expect(fromScroll(0, range)).toBe(0)
    expect(fromScroll(range.scroll, range)).toBe(rows * 46 - 600)
    let last = -1
    for (let i = 0; i <= 100; i++) {
      const top = fromScroll((range.scroll * i) / 100, range)
      expect(top).toBeGreaterThan(last)
      expect(toScroll(top, range)).toBeCloseTo((range.scroll * i) / 100, 2)
      last = top
    }
  })
  it('is one to one near the ends and for short lists', () => {
    expect(toScroll(5000, range)).toBe(5000)
    const short = scrollRange(46_000, 600)
    expect(toScroll(30_000, short)).toBe(30_000)
  })
})

it('knows Cmd/Ctrl+F in any keyboard layout', () => {
  const key = (key: string, code: string, more = {}) => isFindKey({ key, code, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, ...more })
  expect([key('f', 'KeyF'), key('F', 'KeyF'), key('а', 'KeyF'), key('f', 'KeyY')]).toEqual([true, true, true, true])
  expect([key('u', 'KeyF'), key('f', 'KeyF', { metaKey: false }), key('f', 'KeyF', { shiftKey: true })]).toEqual([false, false, false])
})

it('estimates the time left from recent progress', () => {
  const samples = [{ at: 0, bytes: 0 }, { at: 10_000, bytes: 100 }, { at: 20_000, bytes: 300 }]
  expect(timeLeft(samples, 900)).toBe(40)
  expect(timeLeft(samples.slice(0, 1), 900)).toBeNull()
  expect(timeLeft([{ at: 0, bytes: 5 }, { at: 9000, bytes: 5 }], 900)).toBeNull()
})

it('lists open directories, also very deep ones', () => {
  let deep = { name: 'file', size: 1 } as Parameters<typeof flattenFiles>[0][number]
  for (let i = 0; i < 20_000; i++) deep = { name: 'd', size: 1, children: [deep] }
  expect(flattenFiles([deep], () => true)).toHaveLength(20_001)
  const files = [{ name: 'a', size: 3, children: [{ name: 'b', size: 1 }, { name: 'c', size: 2 }] }, { name: 'z', size: 1 }]
  expect(flattenFiles(files, () => false).map((f) => f.node.name)).toEqual(['a', 'z'])
  expect(flattenFiles(files, () => true).map((f) => [f.node.name, f.depth])).toEqual([['a', 0], ['b', 1], ['c', 1], ['z', 0]])
})
