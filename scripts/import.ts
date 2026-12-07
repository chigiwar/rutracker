import { statSync } from 'node:fs'
import { parseArgs } from 'node:util'
import type { Worker } from 'node:worker_threads'
import { runImport } from '../src/core/importer.ts'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { limit: { type: 'string' } } })
const [xzPath, dbPath] = positionals
const limit = values.limit === undefined ? undefined : Number(values.limit)
if (!xzPath || !dbPath || (limit !== undefined && !(Number.isInteger(limit) && limit > 0))) {
  console.error('Usage: npm run import -- <dump.xml.xz> <db> [--limit N]')
  process.exit(2)
}

const abort = new AbortController()
process.once('SIGINT', () => abort.abort())

// Share of time each worker was busy, sampled while they are alive.
const workers: Worker[] = []
process.on('worker', (w) => workers.push(w))
let workerLoad: number[] = []
let failures = 0
const started = performance.now()
const seconds = () => ((performance.now() - started) / 1000).toFixed(1)
let printed = 0

const outcome = await runImport(
  {
    xzPath, dbPath, limit, signal: abort.signal,
    onProgress(p) {
      workerLoad = workers.map((w) => w.performance.eventLoopUtilization().utilization)
      if (performance.now() - printed < 5000) return
      printed = performance.now()
      console.log(`${seconds()} s: ${p.processed} records, ${((100 * p.bytesRead) / p.bytesTotal).toFixed(1)}% read`)
    }
  },
  {
    onFailed(id, reason) {
      if (failures++ < 10) console.log(`failed ${id}: ${reason}`)
    }
  }
)

const cpu = process.cpuUsage()
const mainCpu = process.threadCpuUsage()
console.log(outcome)
console.log({
  seconds: seconds(),
  // maxRSS is in kilobytes on every platform
  peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
  dbMb: Math.round((statSync(dbPath, { throwIfNoEntry: false })?.size ?? 0) / 1e6),
  writerThreadCpuSeconds: ((mainCpu.user + mainCpu.system) / 1e6).toFixed(1),
  writerThreadUtilization: performance.eventLoopUtilization().utilization.toFixed(2),
  totalCpuSeconds: ((cpu.user + cpu.system) / 1e6).toFixed(1),
  workerUtilization: workerLoad.map((u) => u.toFixed(2)).join(' ')
})
process.exitCode = outcome.status === 'done' ? 0 : 1
