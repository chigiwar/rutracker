import type { SemanticError, SemanticStatus } from '../../shared/types.ts'
import { type I18n, type MessageKey, useI18n } from '../i18n.ts'

const ERRORS: Record<SemanticError, MessageKey> = {
  network: 'semanticNetwork', 'bad-file': 'semanticBadFile', 'disk-full': 'semanticDiskFull', model: 'semanticModel', unknown: 'semanticUnknown'
}

function timeText({ t }: I18n, seconds: number | null): string {
  if (seconds === null) return ''
  if (seconds < 60) return t('underMinute')
  return seconds < 5400 ? t('minutesLeft', { count: Math.round(seconds / 60) }) : t('hoursLeft', { count: Math.round(seconds / 3600) })
}

type Props = { status: SemanticStatus; onStart(): void; onPause(): void }

/** Turns the search by meaning on, and tells how far its index is. */
export function SemanticSettings({ status, onStart, onPause }: Props) {
  const i18n = useI18n()
  const { t, percent } = i18n
  const { phase, indexed, total, error } = status
  const share = total ? indexed / total : 0
  const start = (label: MessageKey, className = '') => <button type="button" className={className} onClick={onStart}>{t(label)}</button>
  const pause = <button type="button" onClick={onPause}>{t('semanticPause')}</button>
  const done = <p>{t('semanticIndexed', { percent: percent(share) })}</p>
  return (
    <div className="semantic">
      {phase === 'off' && (
        <>
          <p>{t('semanticIntro', { model: i18n.size(status.downloadBytes), index: i18n.size(status.indexBytes) })}</p>
          {start('semanticEnable', 'primary')}
        </>
      )}
      {phase === 'downloading' && (
        <>
          <p>{t('semanticDownloading', { percent: percent(status.downloadedBytes / status.downloadBytes) })}</p>
          <Bar share={status.downloadedBytes / status.downloadBytes} />
          {pause}
        </>
      )}
      {phase === 'indexing' && (
        <>
          <p className="numbers">{[t('semanticIndexed', { percent: percent(share) }), timeText(i18n, status.secondsLeft)].filter(Boolean).join(', ')}</p>
          <Bar share={share} />
          {pause}
        </>
      )}
      {phase === 'paused' && <>{done}<Bar share={share} />{start('semanticResume')}</>}
      {phase === 'waiting' && <>{done}<p>{t('semanticWaiting')}</p></>}
      {phase === 'ready' && <p>{t('semanticReady')}</p>}
      {phase === 'failed' && <><p role="alert">{t(ERRORS[error ?? 'unknown'])}</p>{start('retry')}</>}
    </div>
  )
}

const Bar = ({ share }: { share: number }) => <div className="bar" aria-hidden="true"><div style={{ transform: `scaleX(${share})` }} /></div>

/** Above the results, while some releases cannot be found by meaning yet. */
export function PartialNote({ status: { indexed, total } }: { status: SemanticStatus }) {
  const { t, percent } = useI18n()
  return indexed < total ? <p className="partial">{t('semanticPartial', { percent: percent(indexed / total) })}</p> : null
}
