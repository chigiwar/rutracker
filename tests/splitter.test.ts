import { describe, expect, it } from 'vitest'
import { NotADumpError, TruncatedError, splitRecords } from '../src/core/splitter'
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

  it('yields buffers that stay valid after the generator advances', async () => {
    const out: Buffer[] = []
    const src = Buffer.from(dumpXml(records))
    for await (const b of splitRecords(chunked(Buffer.from(src), 3))) out.push(b)
    expect(out.map((b) => b.toString() + '\n')).toEqual(records)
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
