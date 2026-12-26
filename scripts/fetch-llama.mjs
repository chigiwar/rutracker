// node scripts/fetch-llama.mjs [os-arch]: puts the pinned llama-server of llama.cpp for this or
// another platform into vendor/llama/<os-arch>.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { llamaFolder } from '../src/shared/llama.ts'

const VERSION = 'b13710'
/** Linux gets the build for processors only: it starts everywhere, also without graphics drivers. */
export const BUILDS = {
  'mac-arm64': { file: 'macos-arm64', sha256: 'b7230e12bf630c17c6a152aed77c5c9f9e2e154203013c0e54d5c1be7febb55d' },
  'linux-x64': { file: 'ubuntu-x64', sha256: '6ba5cdcfdaba4168a839c376a87619314eaa0fa2722d8e2653572556d8387c1c' }
}

const LIBRARY = /^lib(llama-server-impl|llama-common|mtmd|llama|ggml|ggml-(base|blas|metal|rpc|cpu(-\w+)?))((\.\d+)*\.dylib|\.so(\.\d+)*)$/
export const isNeeded = (name) => name === 'llama-server' || name === 'LICENSE' || LIBRARY.test(name)

async function fetchLlama(platform) {
  const build = BUILDS[platform]
  if (!build) throw new Error(`No llama-server is set up for ${platform}, only for ${Object.keys(BUILDS).join(' and ')}`)
  const vendor = join(import.meta.dirname, '../vendor/llama')
  const target = join(vendor, platform)
  const stamp = join(target, 'version')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === VERSION) return

  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${VERSION}/llama-${VERSION}-bin-${build.file}.tar.gz`
  mkdirSync(vendor, { recursive: true })
  const work = mkdtempSync(join(vendor, 'fetch-'))
  try {
    console.log(`Downloading llama.cpp ${VERSION} for ${platform}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    const archive = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(archive).digest('hex') !== build.sha256) throw new Error(`${url}: wrong checksum`)
    writeFileSync(join(work, 'llama.tar.gz'), archive)
    execFileSync('tar', ['xzf', 'llama.tar.gz'], { cwd: work })
    const from = join(work, `llama-${VERSION}`)
    const ready = join(work, 'ready')
    mkdirSync(ready)
    for (const name of readdirSync(from)) {
      if (isNeeded(name)) cpSync(join(from, name), join(ready, name), { verbatimSymlinks: true })
    }
    writeFileSync(join(ready, 'version'), VERSION)
    rmSync(target, { recursive: true, force: true })
    renameSync(ready, target)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === import.meta.filename) await fetchLlama(process.argv[2] ?? llamaFolder(process.platform, process.arch))
