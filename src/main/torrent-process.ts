import { fetchTorrentFile, MetadataTimeoutError } from '../core/metadata.ts'
import { serve } from './rpc.ts'

const running = new Map<number, AbortController>()

const methods = {
  /** `id` is for `cancel`; only one fetch at a time may use it. */
  async fetch(id: number, magnet: string, timeoutMs: number): Promise<Uint8Array | 'timeout' | 'cancelled'> {
    const abort = new AbortController()
    running.set(id, abort)
    try {
      return await fetchTorrentFile(magnet, timeoutMs, abort.signal)
    } catch (e) {
      if (abort.signal.aborted) return 'cancelled'
      if (e instanceof MetadataTimeoutError) return 'timeout'
      throw e
    } finally {
      running.delete(id)
    }
  },
  cancel: (id: number) => running.get(id)?.abort()
}
export type TorrentMethods = typeof methods

// WebTorrent throws from socket callbacks on some malformed messages. One bad peer must not end
// the other fetches; its own connection just goes quiet.
process.on('uncaughtException', (e) => console.error('torrent-process:', e))

serve(methods)
