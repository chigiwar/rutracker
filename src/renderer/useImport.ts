import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Api } from '../shared/api.ts'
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
// An import started before this page was loaded reports progress but not its end.
export const SILENCE_MS = 30_000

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

/** The import as the user sees it. An outcome stays until it is dismissed or another import starts. */
export class Importer {
  state: ImportState = { phase: 'idle' }
  onEnd = () => {}
  private api: Pick<Api, 'pickDump' | 'startImport' | 'cancelImport'>
  private listeners = new Set<() => void>()
  /** Whether this page started the running import, and so will get its outcome. */
  private own = false
  private choosing = false
  private samples: Sample[] = []
  private silence: ReturnType<typeof setTimeout> | undefined

  constructor(api: Pick<Api, 'pickDump' | 'startImport' | 'cancelImport'>) {
    this.api = api
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  start = async (path: string, allowOlder = false): Promise<void> => {
    if (this.state.phase === 'running') return
    this.own = true
    this.samples = []
    this.set({ phase: 'running', progress: null, secondsLeft: null, cancelling: false })
    const end = await this.api.startImport(path, allowOlder).then(
      (outcome) => afterOutcome(outcome, path),
      (e): ImportState => ({ phase: 'failed', message: rejected(e) })
    )
    this.own = false
    this.set(end)
    this.onEnd()
  }

  choose = async (): Promise<void> => {
    if (this.choosing || this.state.phase === 'running') return
    this.choosing = true
    const path = await this.api.pickDump().catch(() => null)
    this.choosing = false
    if (path) await this.start(path)
  }

  cancel = async (): Promise<void> => {
    if (this.state.phase !== 'running') return
    this.set({ ...this.state, cancelling: true })
    await this.api.cancelImport().catch(() => {})
    if (!this.own) this.endForeign() // otherwise `start` reports the outcome
  }

  dismiss = () => this.set({ phase: 'idle' })

  progress = (progress: ImportProgress) => {
    const { state } = this
    // The last event can arrive after the outcome.
    if (state.phase !== 'running' && state.phase !== 'idle') return
    const now = performance.now()
    this.samples = [...this.samples.filter((s) => now - s.at < WINDOW_MS), { at: now, bytes: progress.bytesRead }]
    this.set({
      phase: 'running', progress, secondsLeft: timeLeft(this.samples, progress.bytesTotal),
      cancelling: state.phase === 'running' && state.cancelling
    })
    if (!this.own) this.silence = setTimeout(() => this.endForeign(), SILENCE_MS)
  }

  /** Stops the timer. */
  release = () => clearTimeout(this.silence)

  private endForeign(): void {
    if (this.state.phase !== 'running') return
    this.set({ phase: 'idle' })
    this.onEnd()
  }

  private set(state: ImportState): void {
    clearTimeout(this.silence) // it belongs to the state before
    this.state = state
    for (const listener of this.listeners) listener()
  }
}

export function useImport(onEnd: () => void): Importer {
  const [importer] = useState(() => new Importer(window.api))
  useSyncExternalStore(importer.subscribe, () => importer.state)
  const latest = useRef(onEnd)
  latest.current = onEnd
  useEffect(() => {
    importer.onEnd = () => latest.current()
    const stop = window.api.onImportProgress(importer.progress)
    return () => {
      stop()
      importer.release()
    }
  }, [importer])
  return importer
}
