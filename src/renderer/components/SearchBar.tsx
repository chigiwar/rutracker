import { type ReactNode, type Ref, useLayoutEffect, useRef, useState } from 'react'
import type { CategoryNode, Scope } from '../../shared/types.ts'
import { type MessageKey, useI18n } from '../i18n.ts'
import type { Query, Sort } from '../state.ts'
import { Icon } from './Icon.tsx'

const SCOPES: [Scope, MessageKey][] = [['title', 'scopeTitle'], ['content', 'scopeContent'], ['both', 'scopeBoth']]
const SORTS: [Sort, MessageKey][] = [['relevance', 'sortRelevance'], ['date', 'sortDate'], ['size', 'sortSize'], ['name', 'sortName']]
const MAX_TEXT = 500
const CHIP_WIDTH = 150
const ROOM_TO_CLEAR = 250

type SearchProps = {
  ref: Ref<HTMLInputElement>
  text: string
  scope: Scope
  byMeaning: boolean
  /** Otherwise the switch leads to the settings, where it can be turned on. */
  canUseMeaning: boolean
  onText(text: string): void
  onScope(scope: Scope): void
  onMeaning(on: boolean): void
  onMove(step: number): void
  children: ReactNode
}

/** The search field, where to search, and whatever else goes in the top row. */
export function SearchBar({ ref, text, scope, byMeaning, canUseMeaning, onText, onScope, onMeaning, onMove, children }: SearchProps) {
  const { t } = useI18n()
  const canBePhrase = !byMeaning && /\S\s+\S/.test(text) && !/["«»“”„]/.test(text)
  return (
    <div className="toolbar">
      <div className="field search" role="search">
        <Icon name="search" />
        <input
          ref={ref} type="text" value={text} maxLength={MAX_TEXT} autoFocus spellCheck={false}
          placeholder={t(byMeaning ? 'meaningPlaceholder' : 'searchPlaceholder')} aria-label={t('search')} title={byMeaning ? undefined : t('asPhraseHint')}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
            if (!step) return
            e.preventDefault()
            onMove(step)
          }}
        />
        {canBePhrase && (
          <button type="button" className="text-button" title={t('asPhraseHint')} onClick={() => onText(`"${text.trim()}"`)}>
            {t('asPhrase')}
          </button>
        )}
        {text && (
          <button type="button" className="icon-button" aria-label={t('clearSearch')} title={t('clearSearch')} onClick={() => onText('')}>
            <Icon name="close" />
          </button>
        )}
        <button
          type="button" className="meaning" aria-pressed={byMeaning} title={t('byMeaningHint')}
          {...(canUseMeaning ? { onClick: () => onMeaning(!byMeaning) } : { popoverTarget: 'settings' })}
        >
          {t('byMeaning')}
        </button>
      </div>
      {!byMeaning && <Segments label={t('scope')} options={SCOPES.map(([value, key]) => [value, t(key)])} value={scope} onChange={onScope} />}
      {children}
    </div>
  )
}

type SegmentsProps<T extends string> = { label: string; options: [T, string][]; value: T; onChange(value: T): void }

export function Segments<T extends string>({ label, options, value, onChange }: SegmentsProps<T>) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map(([option, name]) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>{name}</button>
      ))}
    </div>
  )
}

type FilterProps = {
  total: number | null
  chips: CategoryNode[]
  onRemove(node: CategoryNode): void
  onClear(): void
  sort: Sort
  dir: Query['dir']
  hasText: boolean
  onSort(sort: Sort): void
}

/** The number of results, the chosen categories and the sort order. */
export function FilterBar({ total, chips, onRemove, onClear, sort, dir, hasText, onSort }: FilterProps) {
  const { t } = useI18n()
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [all, setAll] = useState(false)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  // Room for "+N" and "Clear" is kept free.
  const fitting = Math.max(1, Math.floor((width - 120) / CHIP_WIDTH))
  const shown = all ? chips : chips.slice(0, fitting)
  const hidden = chips.length - shown.length

  return (
    <div className="filters">
      <span className="total" role="status">{total !== null && t('releases', { count: total })}</span>
      <div ref={box} className={`chips ${all ? 'all' : ''}`}>
        {shown.map((node) => (
          <button
            key={`${node.key}:${node.forumIds.length}`} type="button" className="chip" title={node.key}
            aria-label={t('removeCategory', { name: node.name })} onClick={() => onRemove(node)}
          >
            <span>{node.name}</span>
            <Icon name="close" />
          </button>
        ))}
        {hidden > 0 && (
          <button type="button" className="text-button" title={t('moreCategories', { count: hidden })} aria-label={t('moreCategories', { count: hidden })} onClick={() => setAll(true)}>
            +{hidden}
          </button>
        )}
        {all && chips.length > fitting && <button type="button" className="text-button" onClick={() => setAll(false)}>{t('collapse')}</button>}
        {chips.length > 1 && (all || width >= ROOM_TO_CLEAR) && <button type="button" className="text-button" onClick={onClear}>{t('clearCategories')}</button>}
      </div>
      <div className="sorts" role="group" aria-label={t('sort')}>
        {SORTS.map(([value, key]) => {
          if (value === 'relevance' && !hasText) return null
          const active = value === sort
          const arrow = active && value !== 'relevance'
          return (
            <button
              key={value} type="button" aria-pressed={active} onClick={() => onSort(value)}
              aria-label={arrow ? `${t(key)}, ${t(dir === 'asc' ? 'ascending' : 'descending')}` : undefined}
            >
              {t(key)}
              {arrow && <Icon name={dir === 'asc' ? 'up' : 'down'} />}
            </button>
          )
        })}
      </div>
    </div>
  )
}
