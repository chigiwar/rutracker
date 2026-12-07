import { useMemo, useState } from 'react'
import type { FileNode } from '../../shared/types.ts'
import { useI18n } from '../i18n.ts'
import { flattenFiles } from '../state.ts'
import { Icon } from './Icon.tsx'
import { VirtualList } from './VirtualList.tsx'

const OPEN_UP_TO = 200
const MAX_INDENT = 10

/** Short lists start fully open, long ones closed except for a single top directory. */
function initiallyOpen(files: FileNode[]): Set<FileNode> {
  const all = flattenFiles(files, () => true)
  const dirs = all.length <= OPEN_UP_TO ? all.map((r) => r.node) : files.length === 1 ? files : []
  return new Set(dirs.filter((n) => n.children))
}

export function FileTree({ files }: { files: FileNode[] }) {
  const { t, size } = useI18n()
  const [open, setOpen] = useState(() => initiallyOpen(files))
  const rows = useMemo(() => flattenFiles(files, (dir) => open.has(dir)), [files, open])
  const toggle = (dir: FileNode) => {
    const next = new Set(open)
    if (!next.delete(dir)) next.add(dir)
    setOpen(next)
  }
  if (files.length === 0) return <p className="quiet pane-note">{t('noFiles')}</p>
  return (
    <VirtualList className="files" count={rows.length} rowHeight={26} tabIndex={0} aria-label={t('files')} role="group">
      {(i) => {
        const { node, depth } = rows[i]
        const isOpen = open.has(node)
        const content = (
          <>
            <span className={`twisty ${isOpen ? 'open' : ''}`}>{node.children && <Icon name="chevron" />}</span>
            <span className="file-name">{node.name}</span>
            <span className="file-size">{size(node.size)}</span>
          </>
        )
        const props = { className: 'file', title: node.name, style: { paddingInlineStart: 8 + Math.min(depth, MAX_INDENT) * 14 } }
        return node.children ? <button type="button" {...props} aria-expanded={isOpen} onClick={() => toggle(node)}>{content}</button> : <div {...props}>{content}</div>
      }}
    </VirtualList>
  )
}
