import { hash } from 'node:crypto'
import { registerHooks } from 'node:module'
import type WebTorrent from 'webtorrent'
import type { Torrent, UtMetadata } from 'webtorrent'

/** Most peers accept encryption and have answered by then, which saves them a second connection. */
const PLAIN_DELAY_MS = 2000

export class MetadataTimeoutError extends Error {
  constructor() {
    super('No peer sent the metadata in time')
    this.name = 'MetadataTimeoutError'
  }
}

/** For tests: where to look for peers. */
export type PeerSources = { dht?: boolean | { bootstrap: string[] }; trackers?: boolean; peers?: string[] }

/**
 * Builds a `.torrent` file from metadata sent by peers, and checks it against the infohash.
 * Only the metadata is transferred, never the content. Settles once the client is shut down.
 */
export async function fetchTorrentFile(magnet: string, timeoutMs: number, signal: AbortSignal, sources: PeerSources = {}): Promise<Buffer> {
  const { infoHash, tracker } = parseMagnet(magnet)
  const Client = await loadWebTorrent()
  signal.throwIfAborted()
  const found = Promise.withResolvers<Buffer>()
  const clients: WebTorrent[] = []
  const timers = [setTimeout(() => found.reject(new MetadataTimeoutError()), timeoutMs)]
  const onAbort = () => found.reject(signal.reason)
  signal.addEventListener('abort', onAbort)

  const join = (options: Record<string, unknown>, announce: string[]): Torrent => {
    const client = new Client({ ...options, lsd: false, utp: false, natUpnp: false, natPmp: false, webSeeds: false })
    clients.push(client)
    client.on('error', found.reject)
    // Passing only these two leaves out anything else in the magnet that WebTorrent would connect to.
    // `uploadLimit: 0` is not usable: it would hold back the handshake too.
    const torrent = client.add({ infoHash, announce }, { uploads: 0 })
    torrent.on('error', found.reject)
    torrent.on('wire', ({ ut_metadata }: { ut_metadata: UtMetadata }) => {
      // Kept from WebTorrent itself: without metadata it cannot start on the content. It would also
      // encode the metadata anew, which changes the infohash of unusual torrents.
      ut_metadata.removeAllListeners('metadata')
      ut_metadata.on('metadata', () => {
        const info = Buffer.from(ut_metadata.metadata)
        if (hash('sha1', info) === infoHash) found.resolve(torrentFile(info, tracker))
      })
    })
    return torrent
  }

  try {
    // A client either encrypts all its outgoing connections (`secure: 1`) or none, and some peers
    // accept only one kind. So the second client tries the peers of the first one again, unencrypted.
    const plain = join({ secure: 0, dht: false, tracker: false, utPex: false }, [])
    const trackers = sources.trackers === false ? false : { wrtc: false }
    const torrent = join({ secure: 1, dht: sources.dht ?? true, tracker: trackers }, tracker ? [tracker] : [])
    torrent.on('peer', (peer: string) => timers.push(setTimeout(() => plain.addPeer(peer), PLAIN_DELAY_MS)))
    torrent.on('infoHash', () => sources.peers?.forEach((peer) => torrent.addPeer(peer)))
    return await found.promise
  } finally {
    timers.forEach(clearTimeout)
    signal.removeEventListener('abort', onAbort)
    // A client that failed has already destroyed itself.
    await Promise.all(clients.filter((c) => !c.destroyed).map((c) => new Promise<void>((resolve) => c.destroy(resolve))))
  }
}

function parseMagnet(magnet: string): { infoHash: string; tracker: string | null } {
  const params = new URLSearchParams(magnet.replace(/^magnet:\?/, ''))
  const infoHash = /^urn:btih:([\da-f]{40})$/i.exec(params.get('xt') ?? '')?.[1].toLowerCase()
  if (!infoHash) throw new Error('Magnet link has no valid infohash')
  return { infoHash, tracker: params.get('tr') }
}

function torrentFile(info: Buffer, tracker: string | null): Buffer {
  const announce = tracker ? `8:announce${Buffer.byteLength(tracker)}:${tracker}` : ''
  return Buffer.concat([Buffer.from(`d${announce}4:info`), info, Buffer.from('e')])
}

// Native modules for WebRTC and uTP. Neither is used, and WebTorrent does not load if the first one
// has not been built, so it gets these instead.
const STUBS = new Map([
  ['webrtc-polyfill', { format: 'module', source: 'export const RTCPeerConnection = undefined, RTCSessionDescription = undefined, RTCIceCandidate = undefined' }],
  ['utp-native', { format: 'commonjs', source: 'module.exports = {}' }]
])

let loading: Promise<typeof WebTorrent> | undefined

function loadWebTorrent(): Promise<typeof WebTorrent> {
  return (loading ??= (async () => {
    const hooks = registerHooks({
      resolve: (specifier, context, next) => (STUBS.has(specifier) ? { url: `stub:${specifier}`, shortCircuit: true } : next(specifier, context)),
      load: (url, context, next) => {
        const stub = url.startsWith('stub:') && STUBS.get(url.slice('stub:'.length))
        return stub ? { ...stub, shortCircuit: true } : next(url, context)
      }
    })
    try {
      return (await import('webtorrent')).default
    } finally {
      hooks.deregister()
    }
  })())
}
