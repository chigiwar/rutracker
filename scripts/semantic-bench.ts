// node scripts/semantic-bench.ts <database> --model e5|user2|gemma|bekko-a25m|bekko-a8m --runtime cpu|coreml|webgpu|llama --files <dir> --modules <dir>
//   [--forum] [--text full|<characters>] [--speed-only] [--sample 3000] [--batch 32] [--url http://127.0.0.1:8099]
// Speed and search quality of an embedding model on a sample of the database. Run one at a time: runs
// distort each other's speed. `--modules` is a folder whose node_modules has the runtimes, `--files` one
// with <model>/tokenizer.json and the weights. `--forum` puts the name of the forum into the passages.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import { chunkDescription, passage } from '../src/core/semantic/chunks.ts'


type Spec = { dims: number; maxTokens: number; pooling: 'mean' | 'output'; query: string; passage: string; files: Record<string, string>; output?: string }
const MODELS: Record<string, Spec> = {
  e5: { dims: 384, maxTokens: 512, pooling: 'mean', query: 'query: ', passage: 'passage: ', files: { cpu: 'int8.onnx', gpu: 'fp16.onnx', llama: 'f16.gguf' } },
  user2: { dims: 384, maxTokens: 512, pooling: 'mean', query: 'search_query: ', passage: 'search_document: ', files: { cpu: 'int8.onnx', gpu: 'fp16.onnx' } },
  'bekko-a25m': { dims: 384, maxTokens: 512, pooling: 'mean', query: '', passage: '', files: { cpu: 'int8.onnx', gpu: 'fp16.onnx', llama: 'f16.gguf' } },
  'bekko-a8m': { dims: 384, maxTokens: 512, pooling: 'mean', query: '', passage: '', files: { cpu: 'int8.onnx', gpu: 'fp16.onnx', llama: 'f16.gguf' } },
  gemma: { dims: 256, maxTokens: 512, pooling: 'output', output: 'sentence_embedding', query: 'task: search result | query: ', passage: 'title: none | text: ', files: { cpu: 'model_fp16.onnx', gpu: 'model_fp16.onnx', llama: 'q8.gguf' } }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', default: 'e5' }, runtime: { type: 'string', default: 'cpu' }, files: { type: 'string' }, modules: { type: 'string' }, url: { type: 'string' }, text: { type: 'string', default: 'full' }, batch: { type: 'string', default: '32' },
    forum: { type: 'boolean', default: false }, 'speed-only': { type: 'boolean', default: false }, sample: { type: 'string', default: '3000' }
  }
})
const { model, runtime } = values
const SAMPLE = Number(values.sample)
const BATCH = Number(values.batch)
const SPEED_MS = values['speed-only'] ? 15_000 : 40_000
const spec = MODELS[model]
if (!positionals[0] || !spec || !values.files || !values.modules) throw new Error('Usage: see the top of this file')
const require = createRequire(join(resolve(values.modules), 'x.js'))
const dir = join(resolve(values.files), model)

type Release = { id: number; title: string; forum: string; data: Uint8Array }
const db = new DatabaseSync(positionals[0], { readOnly: true })
db.exec('PRAGMA busy_timeout = 10000')
const queries = JSON.parse(readFileSync(new URL('semantic-queries.json', import.meta.url), 'utf8')) as { query: string; lang: string; id: number }[]
const genres = JSON.parse(readFileSync(new URL('semantic-genres.json', import.meta.url), 'utf8')) as { query: string; match: string }[]

function sample(): Release[] {
  const next = db.prepare(`SELECT r.id, r.title, f.name AS forum, b.data FROM release r JOIN forum f ON f.id = r.forum_id JOIN body b ON b.id = r.id
    WHERE r.id >= ? AND r.deleted = 0 ORDER BY r.id LIMIT 1`)
  const { last } = db.prepare('SELECT max(id) AS last FROM release').get() as { last: number }
  const found = new Map<number, Release>()
  const add = (id: number) => {
    const r = next.get(id) as Release | undefined
    if (r) found.set(r.id, r)
  }
  for (const q of queries) add(q.id)
  // The same releases in every run, spread evenly.
  for (let i = 0; found.size < SAMPLE && i < SAMPLE * 2; i++) add(Math.floor(((i * 0.618034) % 1) * last))
  return [...found.values()]
}

type Embed = (texts: string[]) => Promise<Float32Array[]>

function normalise(v: Float32Array): Float32Array {
  const norm = Math.hypot(...v) || 1
  return v.map((x) => x / norm)
}

async function onnx(provider: string): Promise<Embed> {
  const ort = require('onnxruntime-node')
  const { Tokenizer } = require('@huggingface/tokenizers')
  const json = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
  const tokenizer = new Tokenizer(json('tokenizer.json'), json('tokenizer_config.json'))
  const session = await ort.InferenceSession.create(join(dir, spec.files[provider === 'cpu' ? 'cpu' : 'gpu']), {
    executionProviders: provider === 'cpu' ? ['cpu'] : [provider, 'cpu'], logSeverityLevel: 3, enableMemPattern: false
  })
  return async (texts) => {
    const ids = texts.map((t) => {
      const all = tokenizer.encode(t).ids as number[]
      return all.length > spec.maxTokens ? [...all.slice(0, spec.maxTokens - 1), all.at(-1)!] : all
    })
    const width = Math.max(...ids.map((x) => x.length))
    const input = new BigInt64Array(texts.length * width)
    const mask = new BigInt64Array(texts.length * width)
    ids.forEach((row, i) => row.forEach((id, j) => {
      input[i * width + j] = BigInt(id)
      mask[i * width + j] = 1n
    }))
    const dims = [texts.length, width]
    const feeds: Record<string, unknown> = { input_ids: new ort.Tensor('int64', input, dims), attention_mask: new ort.Tensor('int64', mask, dims) }
    if (session.inputNames.includes('token_type_ids')) feeds.token_type_ids = new ort.Tensor('int64', new BigInt64Array(input.length), dims)
    const result = await session.run(feeds)
    const out = result[spec.output ?? session.outputNames[0]]
    const data = Float32Array.from(out.data as ArrayLike<number>)
    const full = out.dims.at(-1) as number
    return ids.map((row, i) => {
      if (spec.pooling === 'output') return normalise(data.slice(i * full, i * full + spec.dims))
      const v = new Float32Array(full)
      for (let j = 0; j < row.length; j++) for (let k = 0; k < full; k++) v[k] += data[(i * width + j) * full + k]
      return normalise(v.slice(0, spec.dims))
    })
  }
}

async function llama(): Promise<Embed> {
  const { getLlama } = await import(pathToFileURL(require.resolve('node-llama-cpp')).href)
  const engine = await getLlama({ gpu: 'metal', build: 'never', logLevel: 'error' })
  const loaded = await engine.loadModel({ modelPath: join(dir, spec.files.llama) })
  const context = await loaded.createEmbeddingContext({ contextSize: spec.maxTokens, batchSize: spec.maxTokens })
  return (texts) => Promise.all(texts.map(async (text) => {
    const tokens = loaded.tokenize(text).slice(0, spec.maxTokens - 8)
    const { vector } = await context.getEmbeddingFor(tokens)
    return normalise(Float32Array.from(vector as number[]).slice(0, spec.dims))
  }))
}

/** A running `llama-server --embeddings`, which takes many texts at a time. */
function server(url: string): Embed {
  return async (texts) => {
    const response = await fetch(`${url}/v1/embeddings`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: texts, encoding_format: 'float' })
    })
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`)
    const { data } = (await response.json()) as { data: { index: number; embedding: number[] }[] }
    const out: Float32Array[] = []
    for (const { index, embedding } of data) out[index] = normalise(Float32Array.from(embedding).slice(0, spec.dims))
    return out
  }
}

const releases = sample()
const texts: { release: number; text: string }[] = []
const bodies = releases.map((r) => (JSON.parse(zstdDecompressSync(r.data).toString()) as { content: string }).content)
releases.forEach((r, i) => {
  const title = values.forum ? `${r.title}\n${r.forum.split(' - ').slice(-2).join(' - ')}` : r.title
  const chunks = chunkDescription(bodies[i])
  if (values.text !== 'full') {
    // One passage for a release: `--text 400` has up to 400 characters of the description.
    texts.push({ release: i, text: passage(title, (chunks[0] ?? '').slice(0, Number(values.text))) })
    return
  }
  texts.push({ release: i, text: title })
  for (const chunk of chunks) texts.push({ release: i, text: passage(title, chunk) })
})
console.log(`${model} on ${runtime}${values.forum ? ' with forums' : ''}: ${releases.length} releases, ${texts.length} passages`)

const embed = values.url ? server(values.url) : runtime === 'llama' ? await llama() : await onnx(runtime)
await embed([spec.query + 'warm up'])

// Alike lengths go together, as in the indexer, but batches run in a mixed order so that a run cut short is typical.
const order = texts.map((_, i) => i).sort((a, b) => texts[a].text.length - texts[b].text.length)
const batches: number[][] = []
for (let i = 0; i < order.length; i += BATCH) batches.push(order.slice(i, i + BATCH))
const mixed = batches.map((_, i) => batches[(i * 37) % batches.length])
if (new Set(mixed).size !== batches.length) throw new Error('Change the step: it repeats batches')

const vectors: (Float32Array | undefined)[] = new Array(texts.length)
let done = 0
let timed = 0
let elapsed = 0
const started = performance.now()
for (const batch of mixed) {
  const result = await embed(batch.map((i) => spec.passage + texts[i].text))
  batch.forEach((i, j) => (vectors[i] = result[j]))
  done += batch.length
  if (performance.now() - started <= SPEED_MS || timed === 0) {
    timed = done
    elapsed = performance.now() - started
  } else if (values['speed-only']) break
}
const speed = (timed / elapsed) * 1000
console.log(`speed ${speed.toFixed(1)} passages/s; whole database: ${(2.87e6 * texts.length / releases.length / speed / 3600).toFixed(1)} h; memory ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`)
if (values['speed-only'] || done < texts.length) process.exit(0)

const dot = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, i) => sum + x * b[i], 0)
/** Release positions, closest first. */
async function rank(query: string): Promise<number[]> {
  const [q] = await embed([spec.query + query])
  const best = new Float32Array(releases.length).fill(-2)
  vectors.forEach((v, i) => (best[texts[i].release] = Math.max(best[texts[i].release], dot(q, v!))))
  return [...best.keys()].sort((a, b) => best[b] - best[a])
}

// How many of the exact best 10 are among the best 200 by 1-bit codes. The app needs 200 of the best 4,000, the same ratio.
const mean = new Float32Array(spec.dims)
for (const v of vectors) v!.forEach((x, i) => (mean[i] += x / vectors.length))
const bits = (v: Float32Array) => v.map((x, i) => (x > mean[i] ? 1 : 0))
const codes = vectors.map((v) => bits(v!))
let kept = 0
for (const { query } of [...queries, ...genres]) {
  const [q] = await embed([spec.query + query])
  const best = (score: (i: number) => number, count: number) => vectors.map((_, i) => [score(i), i]).sort((a, b) => b[0] - a[0]).slice(0, count).map((x) => x[1])
  const qBits = bits(q)
  const cut = new Set(best((i) => codes[i].reduce((same, bit, j) => same + (bit === qBits[j] ? 1 : 0), 0), 200))
  kept += best((i) => dot(q, vectors[i]!), 10).filter((i) => cut.has(i)).length
}
console.log(`1-bit codes keep ${((100 * kept) / (10 * (queries.length + genres.length))).toFixed(1)}% of the best`)

const byLang = new Map<string, number[]>()
for (const { query, lang, id } of queries) {
  const place = (await rank(query)).findIndex((i) => releases[i].id === id) + 1
  if (place === 0) throw new Error(`Release ${id} is missing`)
  byLang.set(lang, [...(byLang.get(lang) ?? []), place])
  byLang.set('all', [...(byLang.get('all') ?? []), place])
}
for (const [lang, places] of byLang) {
  const within = places.filter((p) => p <= 10).length / places.length
  const mrr = places.reduce((sum, p) => sum + 1 / p, 0) / places.length
  console.log(`${lang}: recall@10 ${within.toFixed(2)}, MRR ${mrr.toFixed(2)}, places ${places.join(' ')}`)
}
const shares: number[] = []
for (const { query, match } of genres) {
  const pattern = new RegExp(match, 'i')
  const fits = releases.map((r, i) => pattern.test(`${r.forum} ${r.title} ${bodies[i].slice(0, 1500)}`))
  const possible = Math.min(10, fits.filter(Boolean).length)
  const share = (await rank(query)).slice(0, 10).filter((i) => fits[i]).length / possible
  shares.push(share)
  console.log(`  ${share.toFixed(1)} ${query}`)
}
console.log(`genres: ${(shares.reduce((a, b) => a + b, 0) / shares.length).toFixed(2)} of the first 10 fit`)
process.exit(0)
