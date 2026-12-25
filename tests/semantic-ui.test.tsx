import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Row } from '../src/renderer/components/ResultList.tsx'
import { FilterBar, SearchBar } from '../src/renderer/components/SearchBar.tsx'
import { PartialNote, SemanticSettings } from '../src/renderer/components/SemanticSettings.tsx'
import { createI18n, I18nContext, type Language } from '../src/renderer/i18n.ts'
import { canSearchByMeaning, pickSearch } from '../src/renderer/state.ts'
import type { SemanticStatus } from '../src/shared/types.ts'

const status = (o: Partial<SemanticStatus> = {}): SemanticStatus => ({
  phase: 'indexing', indexed: 50, total: 200, secondsLeft: null, downloadedBytes: 100, downloadBytes: 100, indexBytes: 1.4e9, error: null, ...o
})
const render = (node: ReactNode, lang: Language = 'en') =>
  renderToStaticMarkup(<I18nContext value={createI18n(lang)}>{node}</I18nContext>).replace(/\s/g, ' ')
const noop = () => {}

describe('canSearchByMeaning', () => {
  it('needs the model and at least one indexed release', () => {
    expect(canSearchByMeaning(null)).toBe(false)
    expect(canSearchByMeaning(status({ indexed: 0 }))).toBe(false)
    expect(canSearchByMeaning(status({ phase: 'off', downloadedBytes: 0 }))).toBe(false) // a bundled index without the model
    for (const phase of ['indexing', 'paused', 'waiting', 'ready', 'failed'] as const) expect(canSearchByMeaning(status({ phase }))).toBe(true)
  })
})

describe('pickSearch', () => {
  const words = { sort: 'size', dir: 'asc' } as const
  const meaning = { sort: 'relevance', dir: 'desc' } as const
  it('keeps the order of each search apart', () => {
    expect(pickSearch('кот', true, words, meaning)).toEqual({ mode: 'meaning', sort: 'relevance', dir: 'desc' })
    expect(pickSearch('кот', false, words, meaning)).toEqual({ mode: 'words', sort: 'size', dir: 'asc' })
  })
  it('lists everything in the usual way when there is no text', () => {
    expect(pickSearch('  ', true, words, meaning)).toEqual({ mode: 'words', sort: 'size', dir: 'asc' })
    expect(pickSearch('', false, meaning, meaning).sort).toBe('date')
  })
})

describe('SearchBar', () => {
  const bar = (o: { byMeaning?: boolean; canUseMeaning?: boolean; lang?: Language } = {}) => render(
    <SearchBar ref={null} text="два слова" scope="title" byMeaning={o.byMeaning ?? false} canUseMeaning={o.canUseMeaning ?? true}
      onText={noop} onScope={noop} onMeaning={noop} onMove={noop}>{null}</SearchBar>, o.lang)

  it('switches the kind of search', () => {
    expect(bar()).toMatch(/<button[^>]*aria-pressed="false"[^>]*>By meaning</)
    expect(bar({ byMeaning: true, lang: 'ru' })).toMatch(/<button[^>]*aria-pressed="true"[^>]*>По смыслу</)
  })
  it('opens the settings while there is nothing to search', () => {
    expect(bar({ canUseMeaning: false })).toMatch(/<button[^>]*popoverTarget="settings"[^>]*>By meaning</i)
    expect(bar()).not.toMatch(/popoverTarget/i)
  })
  it('has no phrases and no scope in the search by meaning', () => {
    expect(bar()).toContain('As a phrase')
    expect(bar()).toContain('Titles')
    expect(bar({ byMeaning: true })).not.toContain('As a phrase')
    expect(bar({ byMeaning: true })).not.toContain('Titles')
  })
})

describe('Row', () => {
  it('shows what was found as plain text', () => {
    const row = { id: 1, title: 'A', unixts: 0, size: 0, forumId: 1, deleted: false, snippet: '<img src=x> сюжет' }
    const html = render(<Row row={row} index={0} total={1} selected={false} onSelect={noop} />)
    expect(html).toContain('&lt;img src=x&gt; сюжет')
    expect(html).not.toContain('<img')
  })
})

describe('SemanticSettings', () => {
  const settings = (o: Partial<SemanticStatus>, lang: Language = 'en') => render(<SemanticSettings status={status(o)} onStart={noop} onPause={noop} />, lang)

  it.each<[string, Partial<SemanticStatus>, RegExp, string | null, RegExp, string | null]>([
    ['off', { phase: 'off', indexed: 0, downloadedBytes: 0 }, /huggingface\.co/, 'Download and turn on', /huggingface\.co/, 'Скачать и включить'],
    ['downloading', { phase: 'downloading', downloadedBytes: 50 }, /Downloading the model: 50%/, 'Pause', /Модель скачивается: 50 %/, 'Приостановить'],
    ['indexing', { secondsLeft: 7200 }, /25% indexed, about 2 hours left/, 'Pause', /Проиндексировано 25 %, осталось примерно 2 часа/, 'Приостановить'],
    ['paused', { phase: 'paused' }, /25% indexed/, 'Resume', /Проиндексировано 25 %/, 'Продолжить'],
    ['waiting', { phase: 'waiting' }, /Continues after the import/, null, /Продолжится после импорта/, null],
    ['ready', { phase: 'ready', indexed: 200 }, /All releases are indexed/, null, /Проиндексированы все раздачи/, null],
    ['no network', { phase: 'failed', error: 'network' }, /Could not download/, 'Try again', /Не удалось скачать/, 'Повторить'],
    ['a bad file', { phase: 'failed', error: 'bad-file' }, /damaged/, 'Try again', /поврежд/, 'Повторить'],
    ['a full disk', { phase: 'failed', error: 'disk-full' }, /disk space/, 'Try again', /места на диске/, 'Повторить'],
    ['a broken model', { phase: 'failed', error: 'model' }, /Could not start the model/, 'Try again', /Не удалось запустить модель/, 'Повторить'],
    ['another failure', { phase: 'failed', error: 'unknown' }, /Indexing stopped/, 'Try again', /Индексация прервалась/, 'Повторить']
  ])('explains the state and offers what can be done: %s', (_, o, en, enButton, ru, ruButton) => {
    for (const [lang, text, button] of [['en', en, enButton], ['ru', ru, ruButton]] as const) {
      const html = settings(o, lang)
      expect(html).toMatch(text)
      const buttons = [...html.matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1])
      expect(buttons).toEqual(button ? [button] : [])
    }
  })

  it('never says 100% before the end', () => {
    expect(settings({ indexed: 1_999_999, total: 2_000_000 })).toContain('99.9%')
  })
})

describe('PartialNote', () => {
  it('shows only while the index is incomplete', () => {
    expect(render(<PartialNote status={status()} />)).toMatch(/Searching 25% of releases/)
    expect(render(<PartialNote status={status()} />, 'ru')).toMatch(/Поиск идёт по 25 % раздач/)
    expect(render(<PartialNote status={status({ indexed: 200 })} />)).toBe('')
  })
})

it('FilterBar offers relevance for text', () => {
  const html = render(<FilterBar total={1} chips={[]} onRemove={noop} onClear={noop} sort="relevance" dir="desc" hasText onSort={noop} />)
  expect(html).toContain('Relevance')
})
