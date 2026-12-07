import { useEffect, useRef, useState } from 'react'
import type { ImportOutcome, ImportProgress } from '../shared/types.ts'
import type { MessageKey } from './i18n.ts'
import { type Sample, timeLeft } from './state.ts'

export type ImportState =
  | { phase: 'idle' }
  | { phase: 'running'; progress: ImportProgress | null; secondsLeft: number | null; cancelling: boolean }
  | { phase: 'older'; path: string; dates: string[] }
  | { phase: 'ended'; outcome: Exclude<ImportOutcome, { status: 'error' }> }
  | { phase: 'failed'; message: MessageKey }

const WINDOW_MS = 60_000
// An import started before this window was opened reports progress but not its end.
const SILENCE_MS = 30_000
const STARTING: ImportState = { phase: 'running', progress: null, secondsLeft: null, cancelling: false }

function afterOutcome(outcome: ImportOutcome, path: string): ImportState {
  if (outcome.status !== 'error') return { phase: 'ended', outcome }
  switch (outcome.code) {
    case 'older-dump': return { phase: 'older', path, dates: outcome.detail.match(/\d{4}-\d{2}-\d{2}/g) ?? [] }
    case 'bad-archive': return { phase: 'failed', message: 'errorBadArchive' }
    case 'not-a-dump': return { phase: 'failed', message: 'errorNotADump' }
    case 'disk-full': return { phase: 'failed', message: 'errorDiskFull' }
    case 'unknown': return { phase: 'failed', message: 'errorUnknown' }
  }
}

function rejected(e: unknown): MessageKey {
  const code = e instanceof Error ? e.message : ''
  return code === 'busy' ? 'errorBusy' : code === 'not-a-file' || code === 'forbidden' ? 'errorNotAFile' : 'errorUnknown'
}

export function useImport(onEnd: () => void) {
  const [state, setState] = useState<ImportState>({ phase: 'idle' })
  const own = useRef(false)
  const samples = useRef<Sample[]>([])
  const ended = useRef(onEnd)
  ended.current = onEnd

  useEffect(() => {
    let silence: ReturnType<typeof setTimeout> | undefined
    const stop = window.api.onImportProgress((progress) => {
      const now = performance.now()
      samples.current = [...samples.current.filter((s) => now - s.at < WINDOW_MS), { at: now, bytes: progress.bytesRead }]
      const secondsLeft = timeLeft(samples.current, progress.bytesTotal)
      setState((s) => {
        // The last event can arrive after the outcome.
        if (s.phase !== 'running' && s.phase !== 'idle') return s
        return { phase: 'running', progress, secondsLeft, cancelling: s.phase === 'running' && s.cancelling }
      })
      clearTimeout(silence)
      silence = setTimeout(() => {
        if (own.current) return
        setState({ phase: 'idle' })
        ended.current()
      }, SILENCE_MS)
    })
    return () => {
      stop()
      clearTimeout(silence)
    }
  }, [])

  async function start(path: string, allowOlder = false) {
    own.current = true
    samples.current = []
    setState(STARTING)
    try {
      setState(afterOutcome(await window.api.startImport(path, allowOlder), path))
    } catch (e) {
      setState({ phase: 'failed', message: rejected(e) })
    }
    own.current = false
    ended.current()
  }

  return {
    state,
    start,
    async choose() {
      const path = await window.api.pickDump().catch(() => null)
      if (path) await start(path)
    },
    async cancel() {
      setState((s) => (s.phase === 'running' ? { ...s, cancelling: true } : s))
      await window.api.cancelImport().catch(() => {})
      if (own.current) return // `start` reports the outcome
      setState((s) => (s.phase === 'running' ? { phase: 'idle' } : s))
      ended.current()
    },
    dismiss: () => setState({ phase: 'idle' })
  }
}
export type Importer = ReturnType<typeof useImport>
