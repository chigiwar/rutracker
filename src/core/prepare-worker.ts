import { parentPort } from 'node:worker_threads'
import { zstdCompressSync } from 'node:zlib'
import { pack } from './pack.ts'
import { parseRecord } from './record.ts'
import { nameKey, stemText, stripBbcode } from './text.ts'

/** Raw records of one batch, back to back in a single transferable buffer. */
export type PrepareRequest = { data: Uint8Array<ArrayBuffer>; lengths: number[] }

export type PreparedRow = {
  title: string
  nameKey: string
  unixts: number
  size: number
  forumId: number
  forumName: string
  deleted: boolean
  trackerId: number
  /** Byte lengths of this row's parts in `PrepareResponse.data`, in this order. */
  lengths: [hash: number, body: number, ftsTitle: number, ftsContent: number]
}

/** One entry per record, in request order. `data` holds the binary parts back to back. */
export type PrepareResponse = { data: Uint8Array<ArrayBuffer>; rows: (PreparedRow | { error: string })[] }

const HASH = /^[0-9a-f]{40}$/i

function prepare(raw: Buffer): { row: PreparedRow; parts: Buffer[] } {
  const { id, title, unixts, size, hash, trackerId, forumId, forumName, deleted, content, files } = parseRecord(raw)
  // SQLite would reject these in the writer and fail the whole import, not just this record.
  for (const [name, n] of Object.entries({ id, unixts, size, trackerId, forumId })) {
    if (!Number.isSafeInteger(n)) throw new Error(`record has a bad ${name}: ${n}`)
  }
  if (!HASH.test(hash)) throw new Error(`record has a bad hash: ${hash.slice(0, 50)}`)
  const parts = [
    Buffer.from(hash, 'hex'),
    zstdCompressSync(JSON.stringify({ content, files })),
    Buffer.from(stemText(title)),
    Buffer.from(stemText(stripBbcode(content)))
  ]
  const lengths = parts.map((p) => p.length) as PreparedRow['lengths']
  return { row: { title, nameKey: nameKey(title), unixts, size, forumId, forumName, deleted, trackerId, lengths }, parts }
}

parentPort?.on('message', ({ data, lengths }: PrepareRequest) => {
  const all: Buffer[] = []
  let at = 0
  const rows = lengths.map((length) => {
    const raw = Buffer.from(data.buffer, at, length)
    at += length
    try {
      const { row, parts } = prepare(raw)
      all.push(...parts)
      return row
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })
  const response: PrepareResponse = { data: pack(all), rows }
  parentPort!.postMessage(response, [response.data.buffer])
})
