import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export interface Embedder {
  /** One normalised vector for each text. */
  embed(texts: string[]): Promise<Float32Array[]>
  close(): Promise<void>
}

export type EmbedderOptions = {
  /** Path of `llama-server`. */
  server: string
  /** Path of the model file. */
  model: string
  spec: { dims: number; maxTokens: number }
}

const START_TIMEOUT_MS = 60_000
const STOP_TIMEOUT_MS = 3000
const SLOTS = 32
const BATCH_TOKENS = 4096

// The server does not notice the end of its parent, so a shell waits for that: its input closes even
// when the app crashes. The server itself gets no input.
const GUARD = 'exec 3<&0; "$@" 3<&- </dev/null & server=$!; { cat <&3 >/dev/null; kill "$server" 2>/dev/null; } & wait "$server"'

class RefusedError extends Error {}

/** Starts `llama-server` on a Unix socket in a private folder, so nothing else can reach it. */
export async function openEmbedder({ server, model, spec }: EmbedderOptions): Promise<Embedder> {
  const dir = await mkdtemp(join(tmpdir(), 'rt-')) // short: a socket path has at most 103 characters
  const socket = join(dir, 'l.sock')
  const child = spawn('/bin/sh', ['-c', GUARD, 'sh', server,
    '-m', model, '--embeddings', '--pooling', 'mean', '--host', socket, '--offline', '-ngl', '99',
    '-np', String(SLOTS), '-c', String(SLOTS * spec.maxTokens * 2), '-b', String(BATCH_TOKENS), '-ub', String(BATCH_TOKENS)
  ], { stdio: ['pipe', 'ignore', 'pipe'] })

  let log = ''
  child.stderr.setEncoding('utf8').on('data', (text: string) => (log = (log + text).slice(-2000)))
  child.stdin.on('error', () => {}) // it may be gone already
  let ended: Error | undefined
  const exited = new Promise<void>((resolve) => {
    const end = (error: Error) => {
      ended ??= error
      child.stdin.destroy()
      void rm(dir, { recursive: true, force: true }).then(resolve, () => resolve())
    }
    child.on('error', end)
    child.on('exit', (code) => end(new Error(`llama-server exited with code ${code}: ${log.trim()}`)))
  })

  const call = (method: string, path: string, body?: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    if (ended) return reject(ended)
    const failed = (e: Error) => reject(ended ?? e)
    const outgoing = request({ socketPath: socket, method, path, headers: { 'content-type': 'application/json' }, agent: false }, (response) => {
      let text = ''
      response.setEncoding('utf8').on('data', (part: string) => (text += part)).on('end', () => resolve({ status: response.statusCode!, text })).on('error', failed)
    })
    outgoing.on('error', failed).end(body)
  })

  const close = async () => {
    child.stdin.destroy()
    const inTime = await Promise.race([exited.then(() => true), sleep(STOP_TIMEOUT_MS, false, { ref: false })])
    if (!inTime) child.kill('SIGKILL')
  }

  const send = async (texts: string[]): Promise<Float32Array[]> => {
    const { status, text } = await call('POST', '/v1/embeddings', JSON.stringify({ input: texts, encoding_format: 'float' }))
    if (status !== 200) throw new RefusedError(`llama-server answered ${status}: ${text.slice(0, 300)}`)
    const { data } = JSON.parse(text) as { data: { index: number; embedding: number[] }[] }
    const vectors: Float32Array[] = new Array(texts.length)
    for (const { index, embedding } of data) vectors[index] = normalise(embedding, spec.dims)
    return vectors
  }

  const embed = async (texts: string[]): Promise<Float32Array[]> => {
    if (texts.length === 0) return []
    try {
      return await send(texts)
    } catch (e) {
      // One text with too many tokens makes the server refuse all of them.
      if (!(e instanceof RefusedError)) throw e
      if (texts.length > 1) {
        const vectors: Float32Array[] = []
        for (const text of texts) vectors.push(...(await embed([text])))
        return vectors
      }
      if (texts[0].length < 2) throw e
      return embed([texts[0].slice(0, texts[0].length >> 1).toWellFormed()])
    }
  }

  const started = performance.now()
  for (;;) {
    const healthy = await call('GET', '/health').then(({ status }) => status === 200, () => false)
    if (healthy) break
    if (ended) {
      await exited
      throw ended
    }
    if (performance.now() - started > START_TIMEOUT_MS) {
      await close()
      throw new Error(`llama-server did not start: ${log.trim()}`)
    }
    await sleep(50)
  }
  return { embed, close }
}

function normalise(embedding: number[], dims: number): Float32Array {
  if (embedding.length !== dims) throw new Error(`The model gave ${embedding.length} numbers instead of ${dims}`)
  const norm = Math.hypot(...embedding)
  if (!Number.isFinite(norm)) throw new Error('The model gave a vector that is not finite')
  return Float32Array.from(embedding, (x) => (norm ? x / norm : 0))
}
