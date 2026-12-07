import { useRef, useState } from 'react'
import type { I18n } from './i18n.ts'
import { prefs } from './state.ts'

export type TorrentStatus = 'searching' | 'timeout' | 'error'

/** Saves of .torrent files. Several can run while the user looks at other releases. */
export function useTorrents(i18n: I18n, notify: (text: string) => void, selectedId: number | null) {
  const [statuses, setStatuses] = useState<ReadonlyMap<number, TorrentStatus>>(new Map())
  const [noticeAccepted, setNoticeAccepted] = useState(() => prefs.get('peersNotice', ['accepted', ''], '') === 'accepted')
  const latest = useRef({ i18n, selectedId })
  latest.current = { i18n, selectedId }

  const set = (id: number, status: TorrentStatus | null) =>
    setStatuses((before) => {
      const next = new Map(before)
      if (status) next.set(id, status)
      else next.delete(id)
      return next
    })

  return {
    status: (id: number) => statuses.get(id),
    /** Whether the user knows that peers see their IP address. */
    noticeAccepted,
    acceptNotice() {
      prefs.set('peersNotice', 'accepted')
      setNoticeAccepted(true)
    },
    async save(id: number, name: string) {
      set(id, 'searching')
      const result = await window.api.saveTorrent(id).catch(() => 'error' as const)
      set(id, result === 'timeout' || result === 'error' ? result : null)
      const { i18n: { t }, selectedId: current } = latest.current
      if (result === 'saved') notify(t('torrentSaved'))
      else if (result !== 'cancelled' && id !== current) notify(t(result === 'timeout' ? 'torrentTimeoutOther' : 'torrentErrorOther', { name }))
    },
    cancel: (id: number) => void window.api.cancelTorrent(id).catch(() => {})
  }
}
export type Torrents = ReturnType<typeof useTorrents>
