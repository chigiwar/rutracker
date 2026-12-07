import { useEffect, useMemo, useState } from 'react'
import type { ReleaseDetails } from '../../shared/types.ts'
import { BBCode, countImages, parseBBCode } from '../bbcode.tsx'
import { type I18n, useI18n } from '../i18n.ts'
import type { Torrents } from '../useTorrents.ts'
import { FileTree } from './FileTree.tsx'

type Props = { id: number | null; torrents: Torrents; notify(text: string): void }

const countFiles = (release: ReleaseDetails) => {
  let count = 0
  const stack = [...release.files]
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!node.children) count++
    else for (const child of node.children) stack.push(child)
  }
  return count
}

/** The release stays on screen until the next one has loaded. */
export function Details({ id, torrents, notify }: Props) {
  const { t } = useI18n()
  const [shown, setShown] = useState<{ id: number; release: ReleaseDetails | null } | 'failed' | null>(null)

  useEffect(() => {
    if (id === null) return setShown(null)
    let current = true
    // Holding an arrow key passes many releases.
    const timer = setTimeout(() => {
      window.api.details(id).then(
        (release) => current && setShown({ id, release }),
        () => current && setShown('failed')
      )
    }, 60)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [id])

  return (
    <aside className="details" aria-label={t('details')}>
      {shown === null && <p className="quiet pick">{id === null && t('pickRelease')}</p>}
      {shown === 'failed' && <p className="quiet pick">{t('detailsFailed')}</p>}
      {shown !== null && shown !== 'failed' && (
        shown.release ? <Release key={shown.id} release={shown.release} torrents={torrents} notify={notify} /> : <p className="quiet pick">{t('releaseMissing')}</p>
      )}
    </aside>
  )
}

type ReleaseProps = Omit<Props, 'id'> & { release: ReleaseDetails }

function Release({ release, torrents, notify }: ReleaseProps) {
  const i18n = useI18n()
  const { t } = i18n
  const [tab, setTab] = useState<'description' | 'files'>('description')
  const fileCount = useMemo(() => countFiles(release), [release])

  const onTabKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const next = tab === 'files' ? 'description' : 'files'
    setTab(next)
    e.currentTarget.querySelector<HTMLElement>(`#tab-${next}`)?.focus()
  }
  const tabProps = (name: typeof tab) => ({
    id: `tab-${name}`, type: 'button' as const, role: 'tab', 'aria-selected': tab === name, 'aria-controls': 'tab-panel',
    tabIndex: tab === name ? 0 : -1, onClick: () => setTab(name)
  })

  return (
    <>
      <header>
        <h1>{release.title}</h1>
        <p className="facts">
          <span>{i18n.size(release.size)}</span>
          <span>{i18n.longDate(release.unixts)}</span>
          {release.deleted && <b>{t('deletedNote')}</b>}
        </p>
        <p className="quiet">{release.forumName}</p>
      </header>
      <div className="tabs" role="tablist" onKeyDown={onTabKey}>
        <button {...tabProps('description')}>{t('description')}</button>
        <button {...tabProps('files')}>{t('files')} <span>{i18n.number(fileCount)}</span></button>
      </div>
      <div id="tab-panel" className="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {/* Kept while the files are shown, with its open spoilers and loaded images. */}
        <div className="description" tabIndex={0} hidden={tab !== 'description'}>
          <Description content={release.content} i18n={i18n} notify={notify} />
        </div>
        {tab === 'files' && <FileTree files={release.files} />}
      </div>
      <Actions release={release} torrents={torrents} notify={notify} />
    </>
  )
}

function Description({ content, i18n, notify }: { content: string; i18n: I18n; notify(text: string): void }) {
  const { t } = i18n
  const [loadImages, setLoadImages] = useState(false)
  const nodes = useMemo(() => parseBBCode(content), [content])
  const images = useMemo(() => countImages(nodes), [nodes])
  const copyLink = useMemo(
    () => (url: string) => void navigator.clipboard.writeText(url).then(() => notify(t('linkCopied', { url })), () => notify(t('copyFailed'))),
    [notify, t]
  )
  if (nodes.length === 0) return <p className="quiet">{t('noDescription')}</p>
  return (
    <>
      {images > 0 && !loadImages && (
        <button type="button" className="text-button load-images" title={t('loadImagesHint')} onClick={() => setLoadImages(true)}>
          {t('loadImages', { count: images })}
        </button>
      )}
      <BBCode source={nodes} loadImages={loadImages} onCopyLink={copyLink} />
    </>
  )
}

function Actions({ release, torrents, notify }: ReleaseProps) {
  const { t } = useI18n()
  const { id, title } = release
  const [asking, setAsking] = useState(false)
  const status = torrents.status(id)

  const copy = () => void window.api.copyMagnet(id).then(() => notify(t('magnetCopied')), () => notify(t('copyFailed')))
  const save = () => {
    if (!torrents.noticeAccepted) return setAsking(true)
    torrents.save(id, title)
  }
  const accept = () => {
    setAsking(false)
    torrents.acceptNotice()
    torrents.save(id, title)
  }
  const failed = status === 'timeout' || status === 'error'

  return (
    <footer className="actions">
      {asking && (
        <div className="torrent-note" role="group" aria-label={t('saveTorrent')}>
          <p>{t('peersNotice')}</p>
          <button type="button" autoFocus onClick={accept}>{t('peersAccept')}</button>
          <button type="button" className="text-button" onClick={() => setAsking(false)}>{t('cancel')}</button>
        </div>
      )}
      <div role="status">
        {status === 'searching' && (
          <div className="torrent-note searching">
            <p>{t('torrentSearching')}</p>
            <button type="button" className="text-button" onClick={() => torrents.cancel(id)}>{t('cancel')}</button>
          </div>
        )}
        {failed && <div className="torrent-note"><p>{t(status === 'timeout' ? 'torrentTimeout' : 'torrentError')}</p></div>}
      </div>
      <div className="buttons">
        <button type="button" className="primary" onClick={copy}>{t('copyMagnet')}</button>
        <button type="button" disabled={asking || status === 'searching'} onClick={save}>{t('saveTorrent')}</button>
      </div>
      <button type="button" className="text-button" onClick={() => void window.api.openTopic(id).catch(() => notify(t('openFailed')))}>{t('openTopic')}</button>
    </footer>
  )
}
