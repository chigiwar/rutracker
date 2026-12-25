import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { downloadModel, hasModel, modelPath } from '../src/core/semantic/download.ts'

const body = Buffer.alloc(300_000, 'model')
let dir: string
let server: Server
let respond: RequestListener
let requests: number
let url: string
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rt-model-'))
  requests = 0
  respond = (_, response) => void response.end(body)
  server = createServer((request, response) => {
    requests++
    respond(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/m`
})
afterEach(() => {
  server.closeAllConnections()
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

const model = () => ({ id: 'm-1', file: { name: 'm.gguf', url, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') } })
const get = (signal = new AbortController().signal, onProgress: (bytes: number) => void = () => {}) => downloadModel({ model: model(), dir, signal, onProgress })
const files = () => readdirSync(dir, { recursive: true }).filter((name) => String(name).includes('gguf'))

describe('downloadModel', () => {
  it('stores the file, reports progress, and does not download it again', async () => {
    const seen: number[] = []
    expect(hasModel(dir, model())).toBe(false)
    await get(undefined, (bytes) => seen.push(bytes))
    expect(readFileSync(modelPath(dir, model())).equals(body)).toBe(true)
    expect(seen.at(-1)).toBe(body.length)
    expect(hasModel(dir, model())).toBe(true)
    await get()
    expect(requests).toBe(1)
  })

  it.each<[string, RequestListener]>([
    ['altered', (_, response) => void response.end(Buffer.alloc(body.length, 'other'))],
    ['longer', (_, response) => void response.end(Buffer.concat([body, body]))],
    ['shorter', (_, response) => void response.end(body.subarray(1))]
  ])('refuses a file that is %s, and can try again', async (_, bad) => {
    const good = respond
    respond = bad
    await expect(get()).rejects.toMatchObject({ code: 'bad-file' })
    expect(files()).toEqual([])
    respond = good
    await get()
    expect(hasModel(dir, model())).toBe(true)
  })

  it.each<[string, RequestListener]>([
    ['a cut connection', (_, response) => {
      response.writeHead(200, { 'content-length': body.length })
      response.write(body.subarray(0, 1000), () => response.destroy())
    }],
    ['a refusal', (_, response) => void response.writeHead(503).end()]
  ])('reports %s as a network error, and can try again', async (_, bad) => {
    const good = respond
    respond = bad
    await expect(get()).rejects.toMatchObject({ code: 'network' })
    expect(files()).toEqual([])
    respond = good
    await get()
    expect(hasModel(dir, model())).toBe(true)
  })

  it('leaves nothing behind when aborted', async () => {
    respond = (_, response) => {
      response.writeHead(200, { 'content-length': body.length })
      response.write(body.subarray(0, 100_000))
    }
    const abort = new AbortController()
    await expect(get(abort.signal, () => abort.abort())).rejects.toThrow()
    expect(files()).toEqual([])
  })
})
