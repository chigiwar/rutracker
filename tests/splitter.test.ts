import { describe, expect, it } from 'vitest'
import { MAX_RECORD_BYTES, NotADumpError, TruncatedError, splitRecords } from '../src/core/splitter'
import { dumpXml, releaseXml } from './fixtures/make'

async function* chunked(buf: Buffer, size: number): AsyncGenerator<Buffer> {
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size)
}
async function collect(it: AsyncIterable<Buffer>): Promise<Buffer[]> {
  const out: Buffer[] = []
  for await (const b of it) out.push(b)
  return out
}

const tricky = releaseXml({ id: 2, content: 'a\n</torrent>\nb\n</torrent>\nc' })
const records = [releaseXml({ id: 1 }), tricky, releaseXml({ id: 3, title: 'Привет' })]

describe('splitRecords', () => {
  it.each([1, 7, 65536])('yields the same records for chunk size %i', async (size) => {
    const out = await collect(splitRecords(chunked(Buffer.from(dumpXml(records)), size)))
    expect(out.map((b) => b.toString() + '\n')).toEqual(records)
  })

  it('keeps a CDATA description containing a </torrent> line in one record', async () => {
    const out = await collect(splitRecords(chunked(Buffer.from(dumpXml([tricky])), 5)))
    expect(out).toHaveLength(1)
    expect(out[0].toString()).toContain('b\n</torrent>\nc')
  })

  // Total well over the 1 MiB initial buffer: forces compaction, growth, and a record larger than the buffer.
  describe('large input', () => {
    const filler = 'x'.repeat(300) + '\n'
    const big: string[] = []
    for (let i = 0; i < 6; i++) big.push(releaseXml({ id: 100 + i, content: filler.repeat(1000 + i * 37) }))
    big.push(releaseXml({ id: 200, content: `head\n</torrent>\n${'y'.repeat(1_200_000)}\n</torrent>\ntail` }))
    for (let i = 0; i < 5; i++) big.push(releaseXml({ id: 300 + i, content: `a\n</torrent>\nb${i}` }))
    const xml = Buffer.from(dumpXml(big))

    it.each([1000, 700000])('keeps every record byte-identical and valid after advancing, chunk size %i', async (size) => {
      expect(xml.length).toBeGreaterThan(3 * (1 << 20))
      expect(big.some((r) => r.length > 1 << 20)).toBe(true)
      const out: Buffer[] = []
      for await (const b of splitRecords(chunked(Buffer.from(xml), size))) out.push(b) // read only after all were yielded
      expect(out).toHaveLength(big.length)
      out.forEach((b, i) => expect(b.equals(Buffer.from(big[i].slice(0, -1)))).toBe(true))
    })
  })

  it('refuses a record over the limit, without reading on', async () => {
    expect(MAX_RECORD_BYTES).toBe(64 * 1024 * 1024)
    const record = releaseXml({ content: 'x'.repeat(2000) })
    const xml = Buffer.from(dumpXml([releaseXml(), record]))
    const size = record.length - 1 // the last line break is not part of it
    for (const chunk of [100, xml.length]) {
      expect(await collect(splitRecords(chunked(xml, chunk), size))).toHaveLength(2)
      await expect(collect(splitRecords(chunked(xml, chunk), size - 1))).rejects.toThrow(NotADumpError)
    }

    let read = 0
    async function* endless() {
      yield Buffer.from('<torrents>\n<torrent id="1">')
      for (;;) {
        read += 1000
        yield Buffer.alloc(1000, '\n</torrent>\n')
      }
    }
    await expect(collect(splitRecords(endless(), 10_000))).rejects.toThrow(NotADumpError)
    expect(read).toBeLessThanOrEqual(11_000)
  })

  it('handles an empty dump', async () => {
    expect(await collect(splitRecords(chunked(Buffer.from(dumpXml([])), 4)))).toEqual([])
  })

  it('throws NotADumpError without a <torrents> root', async () => {
    await expect(collect(splitRecords(chunked(Buffer.from('<html><body>hi</body></html>'), 4)))).rejects.toThrow(NotADumpError)
    await expect(collect(splitRecords(chunked(Buffer.alloc(0), 4)))).rejects.toThrow(NotADumpError)
  })

  it('throws TruncatedError without </torrents>', async () => {
    const xml = dumpXml(records)
    const cut = xml.slice(0, xml.length - '</torrents>\n'.length)
    await expect(collect(splitRecords(chunked(Buffer.from(cut), 64)))).rejects.toThrow(TruncatedError)
    const mid = xml.slice(0, xml.indexOf('<torrent id="3"') + 40)
    await expect(collect(splitRecords(chunked(Buffer.from(mid), 64)))).rejects.toThrow(TruncatedError)
  })

  it('propagates source stream errors unchanged', async () => {
    const boom = new Error('disk gone')
    async function* bad() {
      yield Buffer.from('<?xml version="1.0"?>\n<torrents>\n')
      throw boom
    }
    await expect(collect(splitRecords(bad()))).rejects.toBe(boom)
  })
})
