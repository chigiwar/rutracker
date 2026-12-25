import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CategoryNode, DbInfo, Scope } from '../shared/types.ts'
import { CategoryTree } from './components/CategoryTree.tsx'
import { Details } from './components/Details.tsx'
import { DropTarget, FirstRun, ImportBar, OlderDumpDialog } from './components/ImportDialog.tsx'
import { ResultList } from './components/ResultList.tsx'
import { FilterBar, SearchBar } from './components/SearchBar.tsx'
import { PartialNote } from './components/SemanticSettings.tsx'
import { Settings } from './components/Settings.tsx'
import { Splitter } from './components/Splitter.tsx'
import type { ListHandle } from './components/VirtualList.tsx'
import { createI18n, I18nContext, languageChoice, resolveLanguage, useI18n } from './i18n.ts'
import { canSearchByMeaning, defaultDir, isFindKey, type Order, pickSearch, prefs, type Query, Results, type Sort } from './state.ts'
import { carrySelection, coversAll, type Selection, selectedNodes, toggleNode, withReleases } from './tree.ts'
import { type Importer, useImport } from './useImport.ts'
import { type Semantic, useSemantic } from './useSemantic.ts'
import { useTorrents } from './useTorrents.ts'

const TYPING_MS = 250
const TOAST_MS = 3000
// While an import runs. The first releases should show up soon; later on counting them takes longer.
const POLL_EMPTY_MS = 2000
const POLL_MS = 20_000
const MIN_LIST = 320

export function App() {
  const [language, setLanguage] = useState(languageChoice)
  const lang = resolveLanguage(language)
  const i18n = useMemo(() => createI18n(lang), [lang])
  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])

  const [info, setInfo] = useState<DbInfo | null>(null)
  const [failed, setFailed] = useState(false)
  /** Grows when the database may have changed. */
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((r) => r + 1), [])
  useEffect(() => {
    window.api.info().then(
      (value) => {
        setInfo(value)
        setFailed(false)
      },
      () => setFailed(true)
    )
  }, [revision])

  /** Number of imports that have ended. */
  const [imports, setImports] = useState(0)
  const importer = useImport(() => {
    setImports((n) => n + 1)
    reload()
  })
  const importing = importer.state.phase === 'running'
  const isEmpty = !info || info.releases === 0
  useEffect(() => {
    if (!importing) return
    const timer = setInterval(reload, isEmpty ? POLL_EMPTY_MS : POLL_MS)
    return () => clearInterval(timer)
  }, [importing, isEmpty, reload])

  const semantic = useSemantic(!isEmpty, imports)

  const [toast, setToast] = useState<{ text: string } | null>(null)
  const notify = useCallback((text: string) => setToast({ text }), [])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  const settings = (
    <Settings
      info={info} importing={importing} semantic={semantic} language={language}
      onLanguage={(choice) => {
        prefs.set('language', choice)
        setLanguage(choice)
      }}
    />
  )
  return (
    <I18nContext value={i18n}>
      {info === null ? (
        <div className="starting">{failed && <p role="alert">{i18n.t('startFailed')} <button type="button" onClick={reload}>{i18n.t('retry')}</button></p>}</div>
      ) : info.releases === 0 ? (
        <>
          <div className="toolbar first-run-bar">{settings}</div>
          <FirstRun importer={importer} />
        </>
      ) : (
        <Browser info={info} revision={revision} imports={imports} importer={importer} semantic={semantic} notify={notify}>{settings}</Browser>
      )}
      <OlderDumpDialog importer={importer} />
      <DropTarget onFile={(path) => (importing ? notify(i18n.t('errorBusy')) : void importer.start(path))} />
      <div className="toast" role="status">{toast && <span>{toast.text}</span>}</div>
    </I18nContext>
  )
}

function useWidth(key: string, initial: number) {
  const [width, setWidth] = useState(() => prefs.getNumber(key, initial))
  const change = (value: number) => {
    prefs.set(key, value)
    setWidth(value)
  }
  return [width, change] as const
}

function useWindowWidth() {
  const subscribe = useCallback((changed: () => void) => {
    window.addEventListener('resize', changed)
    return () => window.removeEventListener('resize', changed)
  }, [])
  return useSyncExternalStore(subscribe, () => window.innerWidth)
}

type BrowserProps = { info: DbInfo; revision: number; imports: number; importer: Importer; semantic: Semantic; notify(text: string): void; children: React.ReactNode }

function Browser({ info, revision, imports, importer, semantic, notify, children }: BrowserProps) {
  const i18n = useI18n()
  const { t } = i18n

  // What to search for
  const [text, setText] = useState('')
  const [searchedText, setSearchedText] = useState('')
  const [scope, setScope] = useState(() => prefs.get<Scope>('scope', ['title', 'content', 'both'], 'title'))
  const [sort, setSort] = useState(() => prefs.get<Sort>('sort', ['date', 'size', 'name'], 'date'))
  const [dir, setDir] = useState(() => prefs.get<Query['dir']>('dir', ['asc', 'desc'], defaultDir(sort)))
  const [wantsMeaning, setWantsMeaning] = useState(() => prefs.get('mode', ['words', 'meaning'], 'words') === 'meaning')
  const [meaningOrder, setMeaningOrder] = useState<Order>({ sort: 'relevance', dir: 'desc' })
  const canUseMeaning = canSearchByMeaning(semantic.status)
  const byMeaning = wantsMeaning && canUseMeaning
  const [includeDeleted, setIncludeDeleted] = useState(false)
  const [categories, setCategories] = useState<CategoryNode[]>([])
  const [selected, setSelected] = useState<Selection>(new Set())

  useEffect(() => {
    const timer = setTimeout(() => setSearchedText(text), TYPING_MS)
    return () => clearTimeout(timer)
  }, [text])
  useEffect(() => {
    prefs.set('scope', scope)
    if (sort === 'relevance') return // there is no text at the next start
    prefs.set('sort', sort)
    prefs.set('dir', dir)
  }, [scope, sort, dir])

  const changeText = (value: string) => {
    setText(value)
    if (value.trim()) return
    setSearchedText(value) // clearing does not wait
    if (sort === 'relevance') changeSort('date')
  }
  const changeSort = (next: Sort) => {
    const order = pickSearch(text, byMeaning, { sort, dir }, meaningOrder)
    const nextDir = next === order.sort && next !== 'relevance' ? (order.dir === 'asc' ? 'desc' : 'asc') : defaultDir(next)
    if (order.mode === 'meaning') return setMeaningOrder({ sort: next, dir: nextDir })
    setDir(nextDir)
    setSort(next)
  }
  const changeMeaning = (on: boolean) => {
    prefs.set('mode', on ? 'meaning' : 'words')
    setWantsMeaning(on)
    setMeaningOrder({ sort: 'relevance', dir: 'desc' })
  }

  const shownCategories = useRef(categories)
  useEffect(() => {
    let current = true
    window.api.categories(includeDeleted).then(
      (next) => {
        if (!current) return
        const before = shownCategories.current
        shownCategories.current = next
        setCategories(next)
        setSelected((s) => {
          const carried = carrySelection(before, next, s)
          return carried.size === s.size ? s : carried
        })
      },
      () => {} // the old tree stays; the next refresh tries again
    )
    return () => {
      current = false
    }
  }, [includeDeleted, revision])

  // Results
  const [results] = useState(() => new Results((p) => window.api.search(p)))
  const snapshot = useSyncExternalStore(results.subscribe, results.snapshot)
  const everything = coversAll(categories, selected)
  const query = useMemo<Query>(
    () => ({ text: searchedText, scope, forumIds: everything ? [] : [...selected], includeDeleted, ...pickSearch(searchedText, byMeaning, { sort, dir }, meaningOrder) }),
    [searchedText, scope, selected, everything, includeDeleted, sort, dir, byMeaning, meaningOrder]
  )
  useEffect(() => results.setQuery(query), [results, query])

  const [selectedId, setSelectedId] = useState<number | null>(null)
  const importing = importer.state.phase === 'running'
  // During the first import the list would stay nearly empty. Otherwise rows do not move until it ends.
  const refreshed = useRef(revision)
  useEffect(() => {
    if (refreshed.current === revision) return
    refreshed.current = revision
    if (!importing || (info.updatedAt === null && selectedId === null)) results.refresh()
  }, [revision])

  const [cursor, setCursor] = useState(-1)
  /** Where the cursor went before its page was loaded. */
  const pending = useRef<number | null>(null)
  const list = useRef<ListHandle>(null)
  const select = useCallback(
    (index: number) => {
      const { total, row } = results.snapshot()
      if (total === 0) return
      const target = Math.max(0, Math.min(total - 1, index))
      const release = row(target)
      pending.current = release ? null : target
      setCursor(target)
      list.current?.reveal(target)
      if (release) setSelectedId(release.id)
    },
    [results]
  )
  const shownQuery = useRef(snapshot.queryId)
  useEffect(() => {
    if (shownQuery.current !== snapshot.queryId) pending.current = null
    shownQuery.current = snapshot.queryId
    if (pending.current !== null) {
      const release = snapshot.row(pending.current)
      if (!release) return
      pending.current = null
      setSelectedId(release.id)
    } else if (selectedId !== null && snapshot.row(cursor)?.id !== selectedId) setCursor(snapshot.indexOf(selectedId))
  }, [snapshot])

  const torrents = useTorrents(i18n, notify, selectedId)

  // Keys
  const searchField = useRef<HTMLInputElement>(null)
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  onKey.current = (e) => {
    if (document.querySelector('dialog[open], :popover-open')) return
    if (isFindKey(e)) {
      e.preventDefault()
      searchField.current?.select()
    } else if (e.key === 'Escape') {
      if (text) changeText('')
      else {
        pending.current = null
        setSelectedId(null)
        setCursor(-1)
      }
    } else if (e.target === document.body && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      select(cursor + (e.key === 'ArrowDown' ? 1 : -1))
    }
  }
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  // Panes
  const windowWidth = useWindowWidth()
  const [sideWidth, setSideWidth] = useWidth('sideWidth', 264)
  const [detailsWidth, setDetailsWidth] = useWidth('detailsWidth', 400)
  const sideMax = Math.min(480, windowWidth - MIN_LIST - 280)
  const side = Math.max(200, Math.min(sideMax, sideWidth))
  const detailsMax = windowWidth - side - MIN_LIST
  const details = Math.max(280, Math.min(detailsMax, detailsWidth))

  const chips = useMemo(() => selectedNodes(categories, selected), [categories, selected])
  const tree = useMemo(() => withReleases(categories), [categories])
  const unfinished = importing ? null : info.pendingDumpDate
  const clearCategories = () => setSelected(new Set())

  const order = pickSearch(text, byMeaning, { sort, dir }, meaningOrder)

  return (
    <div className="browser" style={{ '--side': `${side}px`, '--details': `${details}px` } as React.CSSProperties}>
      <nav className="side" aria-label={t('categories')}>
        <h2 className="side-title">{t('categories')}</h2>
        <CategoryTree nodes={tree} selected={selected} onChange={setSelected} />
        <div className="side-foot">
          <label><input type="checkbox" checked={includeDeleted} onChange={(e) => setIncludeDeleted(e.target.checked)} /> {t('showDeleted')}</label>
          {(info.updatedAt !== null || !unfinished) && (
            <p className="quiet">
              {info.updatedAt === null ? t('importUnfinished') : info.dumpDate ? t('dumpDate', { date: i18n.day(info.dumpDate) }) : t('updatedAt', { date: i18n.longDate(info.updatedAt / 1000) })}
            </p>
          )}
          {unfinished && <p>{t('dumpUnfinished', { date: i18n.day(unfinished) })}</p>}
          <button type="button" disabled={importing} onClick={importer.choose}>{t('updateDatabase')}</button>
        </div>
      </nav>
      <Splitter className="at-side" label={t('resizeCategories')} side={1} value={side} min={200} max={sideMax} onChange={setSideWidth} />
      <main>
        <SearchBar
          ref={searchField} text={text} scope={scope} byMeaning={byMeaning} canUseMeaning={canUseMeaning}
          onText={changeText} onScope={setScope} onMeaning={changeMeaning} onMove={(step) => select(cursor + step)}
        >
          {children}
        </SearchBar>
        <FilterBar
          total={snapshot.loaded ? snapshot.total : null} chips={chips} onRemove={(node) => setSelected(toggleNode(node, selected))} onClear={clearCategories}
          sort={order.sort} dir={order.dir} hasText={text.trim() !== ''} onSort={changeSort}
        />
        {order.mode === 'meaning' && semantic.status && <PartialNote status={semantic.status} />}
        <div className="content">
          <ResultList
            ref={list} results={snapshot} query={query} selectedId={selectedId} cursor={cursor} onSelect={select}
            onShow={(first, last) => results.show(first, last)} onRetry={() => results.retry()}
            onSearchBoth={() => setScope('both')} onAllCategories={clearCategories}
          />
          <Splitter className="at-details" label={t('resizeDetails')} side={-1} value={details} min={280} max={detailsMax} onChange={setDetailsWidth} />
          <Details id={selectedId} version={imports} torrents={torrents} notify={notify} />
        </div>
      </main>
      <ImportBar importer={importer} />
    </div>
  )
}
