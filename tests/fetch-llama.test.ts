import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BUILDS, isNeeded } from '../scripts/fetch-llama.mjs'
import { llamaFolder as folder } from '../src/shared/llama.ts'

describe('fetch-llama', () => {
  it('has a pinned build for each platform the app is packaged for', () => {
    expect(Object.keys(BUILDS)).toEqual(['mac-arm64', 'linux-x64'])
    for (const { sha256 } of Object.values(BUILDS)) expect(sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keeps the server, its libraries and the code for every processor', () => {
    const needed = [
      'llama-server', 'LICENSE', 'libllama-server-impl.dylib', 'libggml-metal.1.3.0.dylib', 'libggml-cpu.1.dylib',
      'libllama-server-impl.so', 'libllama.so', 'libllama.so.1', 'libggml-base.so.1.3.0', 'libggml-cpu-haswell.so', 'libggml-cpu-x64.so'
    ]
    expect(needed.filter((name) => !isNeeded(name))).toEqual([])
    expect(['llama-cli', 'llama', 'libllama-cli-impl.so', 'libllama-bench-impl.so', 'ggml-rpc-server', '../llama-server'].filter(isNeeded)).toEqual([])
  })

  it('names platforms as electron-builder does', () => {
    expect([folder('darwin', 'arm64'), folder('linux', 'x64')]).toEqual(Object.keys(BUILDS))
  })

  it('is packaged from the folder of the platform', () => {
    expect(readFileSync('electron-builder.yml', 'utf8')).toContain('from: vendor/llama/${os}-${arch}\n')
  })
})
