import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Importer, SILENCE_MS } from '../src/renderer/useImport.ts'
import type { ImportOutcome, ImportProgress } from '../src/shared/types.ts'

const stats = { processed: 5, added: 5, updated: 0, unchanged: 0, failed: 0 }
const progress: ImportProgress = { ...stats, bytesRead: 1, bytesTotal: 2 }

function setup() {
  const runs: PromiseWithResolvers<ImportOutcome>[] = []
  const api = {
    pickDump: vi.fn(async (): Promise<string | null> => '/dump'),
    startImport: vi.fn((_path: string, _allowOlder: boolean) => {
      runs.push(Promise.withResolvers())
      return runs.at(-1)!.promise
    }),
    cancelImport: vi.fn(async () => {})
  }
  const importer = new Importer(api)
  const onEnd = vi.fn()
  importer.onEnd = onEnd
  return { importer, api, runs, onEnd }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('Importer', () => {
  it.each<[ImportOutcome, string]>([
    [{ status: 'done', stats }, 'ended'],
    [{ status: 'cancelled', stats }, 'ended'],
    [{ status: 'error', code: 'disk-full', detail: '' }, 'failed'],
    [{ status: 'error', code: 'older-dump', detail: 'Dump 2026-01-01 is older than the imported 2026-06-01' }, 'older']
  ])('keeps the outcome %j until it is dismissed', async (outcome, phase) => {
    const { importer, runs, onEnd } = setup()
    const run = importer.start('/dump')
    importer.progress(progress)
    runs[0].resolve(outcome)
    await run
    importer.progress(progress) // a late event
    await vi.advanceTimersByTimeAsync(10 * SILENCE_MS)
    expect(importer.state.phase).toBe(phase)
    expect(onEnd).toHaveBeenCalledTimes(1)
    importer.dismiss()
    expect(importer.state.phase).toBe('idle')
  })

  it('does not give up its own import during a long silence', async () => {
    const { importer } = setup()
    void importer.start('/dump')
    importer.progress(progress)
    await vi.advanceTimersByTimeAsync(10 * SILENCE_MS)
    expect(importer.state.phase).toBe('running')
  })

  it('shows an import started before the page was loaded until it goes silent', async () => {
    const { importer, onEnd } = setup()
    importer.progress(progress)
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    importer.progress(progress)
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    expect(importer.state.phase).toBe('running')
    await vi.advanceTimersByTimeAsync(1)
    expect(importer.state.phase).toBe('idle')
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('starts one import and opens one dialog at a time', async () => {
    const { importer, api, runs } = setup()
    const first = importer.choose()
    void importer.choose()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.pickDump).toHaveBeenCalledTimes(1)
    await importer.start('/other')
    await importer.choose()
    expect(api.startImport.mock.calls).toEqual([['/dump', false]])
    expect(api.pickDump).toHaveBeenCalledTimes(1)
    runs[0].resolve({ status: 'done', stats })
    await first
    void importer.choose()
    expect(api.pickDump).toHaveBeenCalledTimes(2)
  })

  it('waits for the outcome after cancelling', async () => {
    const { importer, runs } = setup()
    const run = importer.start('/dump')
    await importer.cancel()
    expect(importer.state).toMatchObject({ phase: 'running', cancelling: true })
    runs[0].resolve({ status: 'cancelled', stats })
    await run
    expect(importer.state.phase).toBe('ended')
  })
})
