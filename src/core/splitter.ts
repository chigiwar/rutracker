export class NotADumpError extends Error {
  constructor(detail = 'no <torrents> root element') {
    super(`Not a dump: ${detail}`)
    this.name = 'NotADumpError'
  }
}

export class TruncatedError extends Error {
  constructor() {
    super('Dump is truncated: no closing </torrents>')
    this.name = 'TruncatedError'
  }
}

const ROOT_OPEN = Buffer.from('<torrents>')
const ROOT_CLOSE = Buffer.from('</torrents>')
const RECORD_OPEN = Buffer.from('<torrent id=')
const RECORD_END = Buffer.from('\n</torrent>\n')
/** Bytes of `\n</torrent>` that belong to the record; the final `\n` does not. */
const RECORD_END_LEN = RECORD_END.length - 1
/** The root element must start within this many bytes, otherwise this is not a dump. */
const HEAD_LIMIT = 64 * 1024

/** Far above any real record. Without a limit, a damaged or hostile file could fill the memory. */
export const MAX_RECORD_BYTES = 64 << 20

type Match = 'yes' | 'no' | 'more'

/** Does `needle` start at `at`? 'more' when the buffer ends while still matching. */
function matchAt(buf: Buffer, len: number, at: number, needle: Buffer): Match {
  const n = Math.min(needle.length, len - at)
  for (let i = 0; i < n; i++) if (buf[at + i] !== needle[i]) return 'no'
  return n === needle.length ? 'yes' : 'more'
}

/**
 * Splits a byte stream of the dump into raw records, from `<torrent id=` through the
 * closing `</torrent>`. A record ends at `\n</torrent>\n` only when what follows is another
 * record or `</torrents>`, so a description holding such a line is not cut in half.
 * A record over `maxRecord` bytes means that this is not a dump.
 * Yielded buffers are copies and stay valid after the generator advances.
 */
export async function* splitRecords(chunks: AsyncIterable<Buffer>, maxRecord = MAX_RECORD_BYTES): AsyncGenerator<Buffer> {
  let buf = Buffer.allocUnsafe(1 << 20)
  let len = 0
  let pos = 0 // start of the unconsumed region
  let scan = 0 // everything in [pos, scan) is known not to contain what we look for
  type State = 'head' | 'start' | 'record' | 'done'
  let state = 'head' as State // mutated inside drain(), which the compiler cannot see

  const checkSize = (end: number) => {
    if (end - pos > maxRecord) throw new NotADumpError(`a record is over ${maxRecord} bytes`)
  }

  // Returns records that are complete in the buffer; advances the state machine.
  function* drain(): Generator<Buffer> {
    for (;;) {
      if (state === 'head') {
        const i = buf.subarray(0, len).indexOf(ROOT_OPEN, scan)
        if (i < 0) {
          if (len > HEAD_LIMIT) throw new NotADumpError()
          scan = Math.max(0, len - ROOT_OPEN.length + 1)
          return
        }
        pos = i + ROOT_OPEN.length
        state = 'start'
      } else if (state === 'start') {
        while (pos < len && (buf[pos] === 0x0a || buf[pos] === 0x0d || buf[pos] === 0x20 || buf[pos] === 0x09)) pos++
        const close = matchAt(buf, len, pos, ROOT_CLOSE)
        const open = matchAt(buf, len, pos, RECORD_OPEN)
        if (close === 'yes') state = 'done'
        else if (open === 'yes') {
          state = 'record'
          scan = pos
        } else if (close === 'no' && open === 'no') throw new NotADumpError('unexpected content inside <torrents>')
        else return
      } else if (state === 'record') {
        const i = buf.subarray(0, len).indexOf(RECORD_END, scan)
        if (i < 0) {
          scan = Math.max(pos, len - RECORD_END.length + 1)
          return
        }
        const after = i + RECORD_END.length
        const next = matchAt(buf, len, after, RECORD_OPEN)
        const last = matchAt(buf, len, after, ROOT_CLOSE)
        if (next === 'yes' || last === 'yes') {
          checkSize(i + RECORD_END_LEN)
          yield Buffer.from(buf.subarray(pos, i + RECORD_END_LEN))
          pos = after
          state = 'start'
        } else if (next === 'more' || last === 'more') {
          scan = i // wait for the bytes that decide it
          return
        } else scan = i + 1
      } else return
    }
  }

  for await (const chunk of chunks) {
    if (state === 'done') continue
    if (len + chunk.length > buf.length) {
      // Drop consumed bytes first; grow geometrically only if the open record needs it.
      const keep = len - pos
      const next = keep + chunk.length > buf.length ? Buffer.allocUnsafe(Math.max(buf.length * 2, keep + chunk.length)) : buf
      buf.copy(next, 0, pos, len)
      buf = next
      scan -= pos
      len = keep
      pos = 0
    }
    chunk.copy(buf, len)
    len += chunk.length
    yield* drain()
    // The end of the record and what decides it may be in the buffer already.
    if (state === 'record') checkSize(len - RECORD_END.length - ROOT_CLOSE.length - 1)
  }
  if (state === 'head') throw new NotADumpError()
  if (state !== 'done') throw new TruncatedError()
}
