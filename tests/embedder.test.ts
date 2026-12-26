import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Embedder, openEmbedder } from '../src/core/semantic/embedder.ts'
import model from '../src/core/semantic/model.json' with { type: 'json' }
import { llamaFolder } from '../src/shared/llama.ts'

const server = resolve('tests/fixtures/llama-server.mjs')
const spec = { dims: 4, maxTokens: 512 }
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let dir: string
let opened: Embedder | undefined
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'embedder-'))
  vi.stubEnv('PID_FILE', join(dir, 'pid'))
})
afterEach(async () => {
  await opened?.close()
  opened = undefined
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})
const open = async () => (opened = await openEmbedder({ server, model: '/models/good.gguf', spec }))
const pid = () => Number(readFileSync(join(dir, 'pid'), 'utf8'))

describe('openEmbedder', () => {
  it('gives normalised vectors in the order of the texts', async () => {
    const embedder = await open()
    const vectors = await embedder.embed(['aaa', 'a'])
    expect(vectors).toHaveLength(2)
    expect(vectors[0][0]).toBeCloseTo(3 / Math.hypot(3, 1))
    expect(vectors[1][0]).toBeCloseTo(1 / Math.hypot(1, 1))
    expect(await embedder.embed([])).toEqual([])
  })

  it('shortens only the text that is too long for the model', async () => {
    const [short, long] = await (await open()).embed(['abc', 'long '.repeat(100)])
    expect(short[0]).toBeCloseTo(3 / Math.hypot(3, 1))
    expect(long[0]).toBeGreaterThan(0.9)
  })

  it('rejects when the server cannot start', async () => {
    await expect(openEmbedder({ server, model: '/models/broken.gguf', spec })).rejects.toThrow(/exited/)
    await expect(openEmbedder({ server: '/nowhere/llama-server', model: '/models/good.gguf', spec })).rejects.toThrow()
  })

  it('rejects the pending and the later calls when the server dies', async () => {
    const embedder = await open()
    await expect(embedder.embed(['crash'])).rejects.toThrow()
    await expect(embedder.embed(['fine'])).rejects.toThrow()
  })

  it('ends the server on close', async () => {
    const embedder = await open()
    const id = pid()
    expect(isAlive(id)).toBe(true)
    await embedder.close()
    await vi.waitFor(() => expect(isAlive(id)).toBe(false))
  })

  it('leaves no server behind when its own process is killed', async () => {
    const script = `import { openEmbedder } from ${JSON.stringify(resolve('src/core/semantic/embedder.ts'))}
      await openEmbedder(${JSON.stringify({ server, model: '/models/good.gguf', spec })}); console.log('ready')`
    const owner = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise((resolve) => owner.stdout.once('data', resolve))
    const id = pid()
    expect(isAlive(id)).toBe(true)
    owner.kill('SIGKILL')
    await vi.waitFor(() => expect(isAlive(id)).toBe(false), 5000)
  })
})

// The real model: SEMANTIC_MODEL=<file.gguf> npx vitest run tests/embedder.test.ts, after node scripts/fetch-llama.mjs
const real = process.env.SEMANTIC_MODEL
const realServer = resolve('vendor/llama', llamaFolder(process.platform, process.arch), 'llama-server')
describe.skipIf(!real || !existsSync(realServer))('the real model', () => {
  it('understands both languages and survives odd texts', { timeout: 60_000 }, async () => {
    opened = await openEmbedder({ server: realServer, model: real!, spec: model })
    const [q, same, other, ...odd] = await opened.embed([
      'человек проживает один и тот же день', 'a man relives the same day', 'lossless jazz collection', '', '!!!', '😀'.repeat(2000)
    ])
    const dot = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, i) => sum + x * b[i], 0)
    expect(q).toHaveLength(model.dims)
    expect(dot(q, same)).toBeGreaterThan(dot(q, other) + 0.2)
    for (const v of odd) expect(v.every(Number.isFinite)).toBe(true)
  })
})
