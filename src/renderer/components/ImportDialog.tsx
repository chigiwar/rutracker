import { useEffect, useRef, useState } from 'react'
import { type I18n, useI18n } from '../i18n.ts'
import type { Importer, ImportState } from '../useImport.ts'
import { Icon } from './Icon.tsx'

function progressText({ t }: I18n, state: Extract<ImportState, { phase: 'running' }>): string {
  const { progress, secondsLeft } = state
  if (state.cancelling) return t('importCancelling')
  if (!progress) return t('importStarting')
  if (progress.bytesRead >= progress.bytesTotal) return t('importFinishing')
  if (secondsLeft === null) return ''
  return secondsLeft < 60 ? t('underMinute') : t('minutesLeft', { count: Math.round(secondsLeft / 60) })
}

/** Progress of an import and how it ended. */
export function ImportBar({ importer }: { importer: Importer }) {
  const i18n = useI18n()
  const { t } = i18n
  const { state } = importer
  if (state.phase === 'idle' || state.phase === 'older') return null

  if (state.phase === 'running') {
    const { progress } = state
    const share = progress && progress.bytesTotal > 0 ? progress.bytesRead / progress.bytesTotal : 0
    return (
      <div className="import-bar">
        <div className="progress" role="progressbar" aria-label={t('importing')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
          <div style={{ transform: `scaleX(${share})` }} />
        </div>
        <strong>{t('importing')}</strong>
        {progress && <span className="numbers">{t('releases', { count: progress.processed })}</span>}
        <span className="quiet">{progressText(i18n, state)}</span>
        <button type="button" className="text-button" disabled={state.cancelling} onClick={importer.cancel}>{t('cancel')}</button>
      </div>
    )
  }

  return (
    <div className="import-bar" role={state.phase === 'failed' ? 'alert' : 'status'}>
      {state.phase === 'failed' ? <span>{t(state.message)}</span> : (
        <>
          {state.outcome.status === 'done' ? <strong>{t('importDone')}</strong> : <span>{t('importCancelled')}</span>}
          <span className="numbers">{t('importCounts', { added: state.outcome.stats.added, updated: state.outcome.stats.updated, unchanged: state.outcome.stats.unchanged })}</span>
          {state.outcome.stats.failed > 0 && <span className="quiet">{t('importFailed', { count: state.outcome.stats.failed })}</span>}
        </>
      )}
      <button type="button" className="icon-button" aria-label={t('close')} title={t('close')} onClick={importer.dismiss}><Icon name="close" /></button>
    </div>
  )
}

/** Asks before an older dump is imported. */
export function OlderDumpDialog({ importer }: { importer: Importer }) {
  const { t, day } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const { state } = importer
  const asking = state.phase === 'older'
  useEffect(() => {
    if (asking) dialog.current?.showModal()
  }, [asking])
  if (!asking) return null
  const [chosen = '?', current = '?'] = state.dates
  return (
    <dialog ref={dialog} aria-labelledby="older-title" onClose={importer.dismiss}>
      <h2 id="older-title">{t('olderTitle')}</h2>
      <p>{t('olderText', { chosen: day(chosen), current: day(current) })}</p>
      <div className="buttons">
        <button type="button" onClick={() => importer.start(state.path, true)}>{t('olderAccept')}</button>
        <button type="button" className="primary" autoFocus onClick={importer.dismiss}>{t('cancel')}</button>
      </div>
    </dialog>
  )
}

export function FirstRun({ importer }: { importer: Importer }) {
  const { t } = useI18n()
  const running = importer.state.phase === 'running'
  return (
    <main className="first-run">
      <div>
        <h1>{t('welcome')}</h1>
        <p>{t('welcomeText')}</p>
        <p>{t('welcomeNeeds')}</p>
        {!running && (
          <p className="choose">
            <button type="button" className="primary" onClick={importer.choose}>{t('chooseDump')}</button>
            <span className="quiet">{t('orDrop')}</span>
          </p>
        )}
        <ImportBar importer={importer} />
      </div>
    </main>
  )
}

/** Takes a file dropped anywhere on the window. */
export function DropTarget({ onFile }: { onFile(path: string): void }) {
  const { t } = useI18n()
  const [over, setOver] = useState(false)
  const drop = useRef(onFile)
  drop.current = onFile
  useEffect(() => {
    // An image dragged out of a description also counts as a file.
    let fromPage = false
    const onDragStart = () => {
      fromPage = true
    }
    const onDragDone = () => {
      fromPage = false
    }
    const hasFiles = (e: DragEvent) => !fromPage && (e.dataTransfer?.types.includes('Files') ?? false)
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setOver(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setOver(false)
      const file = e.dataTransfer?.files[0]
      const path = file && window.api.pathForFile(file)
      if (path) drop.current(path)
    }
    window.addEventListener('dragstart', onDragStart)
    window.addEventListener('dragend', onDragDone)
    window.addEventListener('pointerdown', onDragDone) // `dragend` is lost if the dragged element is gone
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragstart', onDragStart)
      window.removeEventListener('dragend', onDragDone)
      window.removeEventListener('pointerdown', onDragDone)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])
  return over ? <div className="drop-target"><p>{t('dropHere')}</p></div> : null
}
