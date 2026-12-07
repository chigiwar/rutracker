import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { type AddressInfo, createServer, type Server } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
// @ts-expect-error no types
import { Client as Dht } from 'bittorrent-dht'
// @ts-expect-error no types
import Wire from 'bittorrent-protocol'
// @ts-expect-error no types
import utMetadata from 'ut_metadata'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchTorrentFile, MetadataTimeoutError } from '../src/core/metadata'

const never = new AbortController().signal
const magnetOf = (hash: string, rest = '') => `magnet:?xt=urn:btih:${hash}&dn=Title${rest}`
const infoOf = (name: string) => Buffer.from(`d6:lengthi4e4:name${name.length}:${name}12:piece lengthi16384e6:pieces20:${'x'.repeat(20)}e`)
const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest('hex')

/** Node drops a closed handle from this list slightly later, hence the wait. */
const expectListening = (count: number) =>
  vi.waitFor(() => expect(process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap' || r === 'UDPWrap')).toHaveLength(count))

const closers: (() => Promise<unknown>)[] = []
afterEach(() => Promise.all(closers.splice(0).map((close) => close())))

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(() => new Promise((resolve) => server.close(resolve)))
  return `127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** A peer on 127.0.0.1 that has the whole torrent and offers it; `log` lists what the client asks of it. */
async function seeder(info: Buffer, hash = sha1(info), accepts: 'both' | 'plain' | 'encrypted' = 'both') {
  const log: string[] = []
  const closed = Promise.withResolvers<void>()
  const server = createServer((socket) => {
    // Level 2 still takes a plaintext handshake, so that one is refused here.
    const wire = new Wire('tcpIncoming', { plain: 0, both: 1, encrypted: 2 }[accepts])
    if (accepts === 'encrypted') socket.once('data', (data) => data[0] === 19 && socket.destroy())
    socket.on('error', () => {})
    socket.on('close', () => closed.resolve())
    wire.on('error', () => {})
    socket.pipe(wire).pipe(socket)
    wire.use(utMetadata(info))
    wire.on('crypto-infohash', () => wire.setInfoHash(hash))
    wire.on('handshake', () => {
      log.push('handshake')
      wire.handshake(hash, Buffer.alloc(20, 'p').toString('hex'))
      wire.bitfield(Buffer.from([0x80]))
      wire.unchoke()
      wire.interested()
      wire.request(0, 0, 4, () => {})
    })
    for (const event of ['interested', 'request', 'unchoke', 'piece']) wire.on(event, () => log.push(event))
  })
  const address = await listen(server)
  return { log, closed: closed.promise, hash, address, options: { dht: false, trackers: false, peers: [address] } }
}

describe('fetchTorrentFile', () => {
  it('builds the file from metadata of a peer, without touching the content', async () => {
    const hadStore = existsSync('/tmp/webtorrent')
    const info = infoOf('file')
    const peer = await seeder(info)
    const tracker = 'http://bt2.t-ru.org/ann?magnet'
    const file = await fetchTorrentFile(magnetOf(peer.hash.toUpperCase(), `&tr=${encodeURIComponent(tracker)}`), 10_000, never, peer.options)
    expect(file.toString('latin1')).toBe(`d8:announce${tracker.length}:${tracker}4:info${info.toString('latin1')}e`)
    await peer.closed
    await expectListening(1) // the seeder
    await sleep(50)
    expect(peer.log).toEqual(['handshake'])
    expect(existsSync('/tmp/webtorrent')).toBe(hadStore)
  })

  it('keeps the exact bytes of unusual metadata, and needs no tracker', async () => {
    // Keys out of order and a name that is not UTF-8: encoding it again would change the infohash.
    const info = Buffer.from(`d4:name2:\xff\xfe6:lengthi4e12:piece lengthi16384e6:pieces20:${'x'.repeat(20)}e`, 'latin1')
    const peer = await seeder(info)
    const file = await fetchTorrentFile(magnetOf(peer.hash), 10_000, never, peer.options)
    expect(file).toEqual(Buffer.concat([Buffer.from('d4:info'), info, Buffer.from('e')]))
  })

  it.each(['plain', 'encrypted'] as const)('reaches a peer that accepts only %s connections', { timeout: 10_000 }, async (accepts) => {
    const peer = await seeder(infoOf('file'), undefined, accepts)
    const file = await fetchTorrentFile(magnetOf(peer.hash), 8000, never, peer.options)
    expect(sha1(file.subarray('d4:info'.length, -1))).toBe(peer.hash)
    await expectListening(1) // the seeder
    expect(peer.log).toEqual(['handshake'])
  })

  it('finds peers through the tracker in the magnet', async () => {
    const peer = await seeder(infoOf('file'))
    const [ip, port] = peer.address.split(':')
    const compact = Buffer.from([...ip.split('.').map(Number), Number(port) >> 8, Number(port) & 0xff])
    const requests: string[] = []
    const tracker = await listen(createHttpServer((request, response) => {
      requests.push(request.url!)
      response.setHeader('connection', 'close')
      response.end(Buffer.concat([Buffer.from('d8:intervali900e5:peers6:'), compact, Buffer.from('e')]))
    }))
    const url = `http://${tracker}/ann?magnet`
    const file = await fetchTorrentFile(magnetOf(peer.hash, `&tr=${encodeURIComponent(url)}`), 10_000, never, { dht: false })
    expect(file.toString('latin1')).toContain(url)
    expect(requests[0]).toMatch(/^\/ann\?magnet&.*left=16384.*info_hash=/)
  })

  it('finds peers through DHT', async () => {
    const peer = await seeder(infoOf('file'))
    const node = async (bootstrap: false | string[]) => {
      const dht = new Dht({ bootstrap })
      closers.push(() => new Promise((resolve) => dht.destroy(resolve)))
      await new Promise<void>((resolve) => dht.listen(0, '127.0.0.1', resolve))
      return dht
    }
    const address = `127.0.0.1:${(await node(false)).address().port}`
    const announcer = await node([address])
    await new Promise((resolve) => announcer.announce(peer.hash, Number(peer.address.split(':')[1]), resolve))
    const file = await fetchTorrentFile(magnetOf(peer.hash), 10_000, never, { dht: { bootstrap: [address] }, trackers: false })
    expect(sha1(file.subarray('d4:info'.length, -1))).toBe(peer.hash)
  })

  it('rejects metadata that does not match the infohash', async () => {
    const peer = await seeder(infoOf('fake'), sha1(infoOf('real')))
    await expect(fetchTorrentFile(magnetOf(peer.hash), 1000, never, peer.options)).rejects.toThrow(MetadataTimeoutError)
    expect(peer.log).toContain('handshake')
  })

  it('times out without peers', async () => {
    await expect(fetchTorrentFile(magnetOf('a'.repeat(40)), 500, never, { dht: false, trackers: false })).rejects.toThrow(MetadataTimeoutError)
    await expectListening(0)
  })

  it('can be aborted before and during the search', async () => {
    const options = { dht: false, trackers: false }
    await expect(fetchTorrentFile(magnetOf('a'.repeat(40)), 10_000, AbortSignal.abort(), options)).rejects.toThrow('abort')
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 100)
    await expect(fetchTorrentFile(magnetOf('a'.repeat(40)), 10_000, abort.signal, options)).rejects.toThrow('abort')
    await expectListening(0)
  })

  it('runs several at once', async () => {
    const peers = await Promise.all(['one', 'two', 'three'].map((name) => seeder(infoOf(name))))
    const files = await Promise.all(peers.map((p) => fetchTorrentFile(magnetOf(p.hash), 10_000, never, p.options)))
    expect(files.map((f) => sha1(f.subarray('d4:info'.length, -1)))).toEqual(peers.map((p) => p.hash))
  })

  it('refuses a magnet without a valid infohash', async () => {
    for (const bad of ['', '/etc/passwd', 'http://127.0.0.1/x.torrent', magnetOf('abc')]) {
      await expect(fetchTorrentFile(bad, 500, never, { dht: false, trackers: false })).rejects.toThrow('infohash')
    }
  })
})
