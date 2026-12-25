// node scripts/fetch-llama.mjs: puts the pinned llama-server of llama.cpp into vendor/llama.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const VERSION = 'b13710'
const SHA256 = 'b7230e12bf630c17c6a152aed77c5c9f9e2e154203013c0e54d5c1be7febb55d'
const URL = `https://github.com/ggml-org/llama.cpp/releases/download/${VERSION}/llama-${VERSION}-bin-macos-arm64.tar.gz`
const NEEDED = /^(llama-server|LICENSE|lib(llama-server-impl|llama-common|mtmd|llama|ggml|ggml-(base|blas|cpu|metal|rpc))(\.\d+)*\.dylib)$/

const vendor = join(import.meta.dirname, '../vendor')
const target = join(vendor, 'llama')
const stamp = join(target, 'version')
if (existsSync(stamp) && readFileSync(stamp, 'utf8') === VERSION) process.exit(0)
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Only the macOS arm64 build is set up')

mkdirSync(vendor, { recursive: true })
const work = mkdtempSync(join(vendor, 'fetch-'))
try {
  console.log(`Downloading llama.cpp ${VERSION}`)
  const response = await fetch(URL)
  if (!response.ok) throw new Error(`${URL}: ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(archive).digest('hex') !== SHA256) throw new Error(`${URL}: wrong checksum`)
  writeFileSync(join(work, 'llama.tar.gz'), archive)
  execFileSync('/usr/bin/tar', ['xzf', 'llama.tar.gz'], { cwd: work })
  const from = join(work, `llama-${VERSION}`)
  const ready = join(work, 'llama')
  mkdirSync(ready)
  for (const name of readdirSync(from)) {
    if (NEEDED.test(name)) cpSync(join(from, name), join(ready, name), { verbatimSymlinks: true })
  }
  writeFileSync(join(ready, 'version'), VERSION)
  rmSync(target, { recursive: true, force: true })
  renameSync(ready, target)
} finally {
  rmSync(work, { recursive: true, force: true })
}
