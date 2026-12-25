import { memo, type Ref } from 'react'
import type { ReleaseRow } from '../../shared/types.ts'
import { useI18n } from '../i18n.ts'
import { type Query, type ResultsSnapshot, rowTitle } from '../state.ts'
import { type ListHandle, VirtualList } from './VirtualList.tsx'

const ROW_HEIGHT = 46
const ROW_HEIGHT_WITH_SNIPPET = 64

type RowProps = { row: ReleaseRow | undefined; index: number; total: number; selected: boolean; onSelect(index: number): void }

export const Row = memo(function Row({ row, index, total, selected, onSelect }: RowProps) {
  const i18n = useI18n()
  if (!row) return <div className="row loading" aria-hidden="true"><i /><i /></div>
  const { name, rest } = rowTitle(row)
  return (
    <div
      id={`row-${index}`} role="option" aria-selected={selected} aria-posinset={index + 1} aria-setsize={total}
      className="row" title={row.title} onClick={() => onSelect(index)}
    >
      <span className="row-name">{name}</span>
      <span className="row-size">{i18n.size(row.size)}</span>
      <span className="row-rest">
        {row.deleted && <b>{i18n.t('deleted')}</b>}
        {rest}
      </span>
      <span className="row-date">{i18n.date(row.unixts)}</span>
      {row.snippet && <span className="row-snippet">{row.snippet}</span>}
    </div>
  )
})

type Props = {
  ref: Ref<ListHandle>
  results: ResultsSnapshot
  query: Query
  selectedId: number | null
  cursor: number
  onSelect(index: number): void
  onShow(first: number, last: number): void
  onRetry(): void
  onSearchBoth(): void
  onAllCategories(): void
}

export function ResultList({ ref, results, query, selectedId, cursor, onSelect, onShow, onRetry, onSearchBoth, onAllCategories }: Props) {
  const { t } = useI18n()
  const { total, status } = results
  const rowHeight = results.mode === 'meaning' ? ROW_HEIGHT_WITH_SNIPPET : ROW_HEIGHT
  const byWords = query.mode === 'words' && query.text.trim() !== ''

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const page = Math.max(1, Math.floor(e.currentTarget.clientHeight / rowHeight) - 1)
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity }
    const step = steps[e.key]
    if (step === undefined) return
    e.preventDefault()
    onSelect(cursor + step)
  }

  return (
    <section className="results" aria-label={t('results')} aria-busy={status === 'loading'}>
      {status === 'loading' && <div className="busy-line" />}
      {status === 'error' && (
        <div className="notice" role="alert">
          {t('searchFailed')} <button type="button" onClick={onRetry}>{t('retry')}</button>
        </div>
      )}
      {results.loaded && total === 0 && status !== 'error' ? (
        <div className="empty">
          <h2>{t('noResults')}</h2>
          {byWords && <p>{t(/["«“„]/.test(query.text) ? 'noResultsPhrase' : 'noResultsWords')}</p>}
          {byWords && query.scope !== 'both' && (
            <p>{t(query.scope === 'title' ? 'noResultsInTitles' : 'noResultsInContent')} <button type="button" className="text-button" onClick={onSearchBoth}>{t('searchEverywhere')}</button></p>
          )}
          {query.forumIds.length > 0 && (
            <p>{t('noResultsCategories')} <button type="button" className="text-button" onClick={onAllCategories}>{t('allCategories')}</button></p>
          )}
        </div>
      ) : (
        <VirtualList
          ref={ref} count={total} rowHeight={rowHeight} resetKey={results.queryId} onSettle={onShow}
          className={status === 'loading' ? 'stale' : ''} role="listbox" aria-label={t('results')} tabIndex={0}
          aria-activedescendant={cursor >= 0 ? `row-${cursor}` : undefined} onKeyDown={onKeyDown}
        >
          {(i) => {
            const row = results.row(i)
            return <Row row={row} index={i} total={total} selected={row !== undefined && row.id === selectedId} onSelect={onSelect} />
          }}
        </VirtualList>
      )}
    </section>
  )
}
