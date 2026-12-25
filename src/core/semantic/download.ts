import { createHash } from 'node:crypto'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { SemanticError } from '../../shared/types.ts'

const STALLED_MS = 30_000

export class ModelError extends Error {
  readonly code: SemanticError
  constructor(code: SemanticError, message: string, cause?: unknown) {
    super(message, { cause })
    this.code = code
  }
}

export type ModelFile = { id: string; file: { name: string; url: string; bytes: number; sha256: string } }

export const modelPath = (dir: string, { id, file }: ModelFile) => join(dir, id, file.name)
/** The file gets its name only after it has been checked. */
export const hasModel = (dir: string, model: ModelFile) => statSync(modelPath(dir, model), { throwIfNoEntry: false })?.size === model.file.bytes

export type DownloadOptions = { model: ModelFile; dir: string; signal: AbortSignal; onProgress(bytes: number): void }

/** Downloads the model unless it is there. Rejects with a `ModelError`, the reason of `signal`, or an error of the file system. */
export async function downloadModel({ model, dir, signal, onProgress }: DownloadOptions): Promise<void> {
  if (hasModel(dir, model)) return
  const { url, bytes, sha256 } = model.file
  const path = modelPath(dir, model)
  const part = `${path}.part`
  await mkdir(join(dir, model.id), { recursive: true })
  const stalled = new AbortController()
  let timer = setTimeout(() => stalled.abort(), STALLED_MS)
  const file = await open(part, 'w')
  let complete = false
  try {
    const chunks = receive(url, AbortSignal.any([signal, stalled.signal]))
    const hash = createHash('sha256')
    let received = 0
    for (;;) {
      const { done, value } = await chunks.next().catch((e: unknown) => {
        signal.throwIfAborted()
        throw new ModelError('network', `Could not download ${url}`, e)
      })
      if (done) break
      clearTimeout(timer)
      timer = setTimeout(() => stalled.abort(), STALLED_MS)
      received += value.length
      if (received > bytes) break
      hash.update(value)
      await file.writeFile(value)
      onProgress(received)
      signal.throwIfAborted()
    }
    await chunks.return(undefined).catch(() => {})
    if (received !== bytes || hash.digest('hex') !== sha256) throw new ModelError('bad-file', `${url} is not the expected file`)
    await file.sync()
    complete = true
  } finally {
    clearTimeout(timer)
    await file.close()
    if (complete) await rename(part, path)
    else await rm(part, { force: true })
  }
}

async function* receive(url: string, signal: AbortSignal): AsyncGenerator<Uint8Array, void> {
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) throw new Error(`HTTP status ${response.status}`)
  yield* response.body as unknown as AsyncIterable<Uint8Array>
}
