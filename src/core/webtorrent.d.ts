/** The few parts of WebTorrent 3 that metadata.ts uses; the package has no types. */
declare module 'webtorrent' {
  import type { EventEmitter } from 'node:events'

  export interface UtMetadata extends EventEmitter {
    /** The info dictionary as the peer sent it. */
    metadata: Uint8Array
  }
  export interface Torrent extends EventEmitter {
    addPeer(address: string): boolean
  }
  export default class WebTorrent extends EventEmitter {
    constructor(options: Record<string, unknown>)
    readonly destroyed: boolean
    add(torrent: { infoHash: string; announce: string[] }, options: Record<string, unknown>): Torrent
    destroy(done: () => void): void
  }
}
