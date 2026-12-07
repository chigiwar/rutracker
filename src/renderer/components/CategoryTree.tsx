import { useMemo, useState } from 'react'
import type { CategoryNode } from '../../shared/types.ts'
import { useI18n } from '../i18n.ts'
import { checkState, filterTree, type Selection, toggleNode } from '../tree.ts'
import { Icon } from './Icon.tsx'

type Row = { node: CategoryNode; level: number; parent: number; open: boolean }

function visibleRows(nodes: CategoryNode[], open: ReadonlySet<string>): Row[] {
  const rows: Row[] = []
  const add = (list: CategoryNode[], level: number, parent: number) => {
    for (const node of list) {
      const isOpen = node.children.length > 0 && open.has(node.key)
      const index = rows.push({ node, level, parent, open: isOpen }) - 1
      if (isOpen) add(node.children, level + 1, index)
    }
  }
  add(nodes, 1, -1)
  return rows
}

type Props = { nodes: CategoryNode[]; selected: Selection; onChange(selected: Selection): void }

export function CategoryTree({ nodes, selected, onChange }: Props) {
  const { t, number } = useI18n()
  const [text, setText] = useState('')
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [openInSearch, setOpenInSearch] = useState<ReadonlySet<string>>(new Set())
  const [focusKey, setFocusKey] = useState('')

  const searching = text.trim() !== ''
  const filtered = useMemo(() => filterTree(nodes, text).nodes, [nodes, text])
  const rows = useMemo(() => visibleRows(filtered, searching ? openInSearch : open), [filtered, searching, openInSearch, open])
  const focused = Math.max(0, rows.findIndex((r) => r.node.key === focusKey))

  const find = (value: string) => {
    setText(value)
    setOpenInSearch(filterTree(nodes, value).open)
  }
  const toggleOpen = (key: string) =>
    (searching ? setOpenInSearch : setOpen)((before) => {
      const next = new Set(before)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const onTreeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const row = rows[focused]
    if (!row || e.metaKey || e.ctrlKey || e.altKey) return
    let target = focused
    if (e.key === 'ArrowDown') target++
    else if (e.key === 'ArrowUp') target--
    else if (e.key === 'Home') target = 0
    else if (e.key === 'End') target = rows.length - 1
    else if (e.key === 'ArrowRight' && row.node.children.length) row.open ? target++ : toggleOpen(row.node.key)
    else if (e.key === 'ArrowLeft') row.open ? toggleOpen(row.node.key) : (target = Math.max(0, row.parent))
    else if (e.key === ' ' || e.key === 'Enter') onChange(toggleNode(row.node, selected))
    else return
    e.preventDefault()
    if (target === focused || !rows[target]) return
    setFocusKey(rows[target].node.key)
    e.currentTarget.querySelectorAll<HTMLElement>('[role=treeitem]')[target]?.focus()
  }

  return (
    <>
      <div className="field tree-search">
        <Icon name="search" />
        <input
          type="text" value={text} placeholder={t('findCategory')} aria-label={t('findCategory')} spellCheck={false}
          onChange={(e) => find(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !text) return
            e.stopPropagation() // the results keep their search text
            find('')
          }}
        />
      </div>
      <div className="tree" role="tree" aria-label={t('categories')} aria-multiselectable="true" onKeyDown={onTreeKey}>
        {rows.map(({ node, level, open: isOpen }, i) => {
          const checked = checkState(node, selected)
          return (
            <div
              key={node.key} role="treeitem" aria-level={level} aria-checked={checked} aria-expanded={node.children.length ? isOpen : undefined}
              tabIndex={i === focused ? 0 : -1} className="tree-row" style={{ paddingInlineStart: 4 + (level - 1) * 16 }} title={node.key}
              onFocus={() => setFocusKey(node.key)} onClick={() => onChange(toggleNode(node, selected))}
            >
              <span
                className={`twisty ${isOpen ? 'open' : ''}`} title={node.children.length ? t(isOpen ? 'collapse' : 'expand') : undefined}
                onClick={(e) => {
                  if (!node.children.length) return
                  e.stopPropagation()
                  toggleOpen(node.key)
                }}
              >
                {node.children.length > 0 && <Icon name="chevron" />}
              </span>
              <span className="check" data-state={checked} />
              <span className="tree-name">{node.name}</span>
              <span className="tree-count">{number(node.count)}</span>
            </div>
          )
        })}
        {searching && rows.length === 0 && <p className="quiet tree-empty">{t('noCategories')}</p>}
      </div>
    </>
  )
}
