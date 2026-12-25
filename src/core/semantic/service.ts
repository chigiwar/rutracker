import { existsSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import type { SearchParams, SearchResult, SemanticError, SemanticStatus } from '../../shared/types.ts'
import { openDb, releasesRevision } from '../schema.ts'
import { downloadModel, hasModel, ModelError, type ModelFile, modelPath } from './download.ts'
import { type Embedder, type EmbedderOptions, openEmbedder } from './embedder.ts'
import { runIndexer } from './indexer.ts'
import { SemanticSearcher } from './searcher.ts'
import { carryIndex, hasIndex, type IndexModel, SemanticStore } from './store.ts'

const IDLE_MS = 5 * 60_000
const STATUS_MS = 500
const SPEED_WINDOW_MS = 60_000
const MIN_SPAN_MS = 5000
const SQLITE_FULL = 13

export type Model = IndexModel & ModelFile & { maxTokens: number; indexBytes: number }
export type ServiceOptions = {
  dbPath: string
  model: Model
  /** Where downloaded models are. */
  modelsDir: string
  /** Path of `llama-server`. */
  server: string
  /** The database that a filled build carries; it may not exist. */
  bundledDb: string
  onStatus(status: SemanticStatus): void
  // For tests
  batch?: number
  idleMs?: number
  openEmbedder?(o: EmbedderOptions): Promise<Embedder>
  download?: typeof downloadModel
  freeSpace?(dir: string): Promise<number>
}

type Opened = { db: DatabaseSync; store: SemanticStore; searcher: SemanticSearcher }

function errorCode(e: unknown): SemanticError {
  if (e instanceof ModelError) return e.code
  const { code, errcode } = e as { code?: unknown; errcode?: unknown }
  return code === 'ENOSPC' || (typeof errcode === 'number' && (errcode & 0xff) === SQLITE_FULL) ? 'disk-full' : 'unknown'
}

const freeBytes = async (dir: string) => {
  const { bavail, bsize } = await statfs(dir)
  return bavail * bsize
}

/** Search by meaning as a whole: gets the model, keeps the index up to date in the background, and searches. */
export class SemanticService {
  private o: ServiceOptions
  private opened: Opened | undefined
  private step: 'downloading' | 'indexing' | null = null
  private work: Promise<void> | undefined
  private abort = new AbortController()
  private suspended = false
  private closed = false
  private error: SemanticError | null = null
  private downloadedBytes = 0
  private total: { revision: string | undefined; count: number } | undefined
  private samples: { at: number; indexed: number }[] = []
  private reportedAt = -Infinity
  private embedder: Promise<Embedder> | undefined
  private searches = 0
  private idle: ReturnType<typeof setTimeout> | undefined

  constructor(o: ServiceOptions) {
    this.o = o
  }

  status(): SemanticStatus {
    const { db, store } = this.open()
    const { model, modelsDir } = this.o
    const revision = releasesRevision(db)
    if (!this.total || this.total.revision !== revision) {
      this.total = { revision, count: (db.prepare('SELECT count(*) AS n FROM release').get() as { n: number }).n }
    }
    const indexed = store.count()
    const total = this.total.count
    return {
      phase: this.phase(store, indexed < total), indexed, total, secondsLeft: this.secondsLeft(total),
      downloadedBytes: hasModel(modelsDir, model) ? model.file.bytes : this.downloadedBytes, downloadBytes: model.file.bytes,
      indexBytes: model.indexBytes, error: this.error
    }
  }

  /** Turns it on, goes on after a pause, and tries again after a failure. */
  start(): void {
    this.open().store.running = true
    this.error = null
    this.go()
    this.report()
  }

  /** Resolves once nothing is running. */
  async pause(): Promise<void> {
    this.open().store.running = false
    this.error = null
    await this.stop()
    this.report()
  }

  /** Holds the work while an import runs. */
  async suspend(): Promise<void> {
    this.suspended = true
    await this.stop()
    this.report()
  }

  resume(): void {
    this.suspended = false
    this.opened?.searcher.importEnded()
    this.go()
    this.report()
  }

  async search(p: SearchParams): Promise<SearchResult> {
    const { searcher } = this.open()
    this.searches++
    try {
      return await searcher.search(p, await this.model())
    } finally {
      this.searches--
      this.endWhenIdle()
    }
  }

  async close(): Promise<void> {
    this.closed = true
    await this.stop()
    await this.endModel()
    await this.opened?.searcher.close()
    this.opened?.db.close()
    this.opened = undefined
  }

  private open(): Opened {
    if (this.opened) return this.opened
    const { dbPath, model } = this.o
    // The query process creates the database, maybe from a bundled one.
    if (!existsSync(dbPath)) throw new Error('There is no database yet')
    const db = openDb(dbPath, 'rw')
    try {
      db.exec('PRAGMA synchronous = NORMAL; PRAGMA checkpoint_fullfsync = 1')
      this.takeBundledIndex(db)
      const store = new SemanticStore(db, model)
      this.opened = { db, store, searcher: new SemanticSearcher(db, store, model) }
    } catch (e) {
      db.close()
      throw e
    }
    const { store, searcher } = this.opened
    if (store.count() > 0 && hasModel(this.o.modelsDir, model)) searcher.prepare().catch((e) => console.error('index:', e)) // a search tries again
    this.go()
    return this.opened
  }

  private takeBundledIndex(db: DatabaseSync): void {
    const { bundledDb } = this.o
    if (hasIndex(db) || !existsSync(bundledDb)) return
    try {
      // `immutable`: SQLite must not put any files next to it, inside the app.
      const url = pathToFileURL(bundledDb)
      url.search = 'immutable=1'
      const from = new DatabaseSync(url, { readOnly: true })
      try {
        carryIndex(db, from)
      } finally {
        from.close()
      }
    } catch (e) {
      console.error('bundled index:', e) // it can be made here, too
    }
  }

  private phase(store: SemanticStore, incomplete: boolean): SemanticStatus['phase'] {
    if (this.error) return 'failed'
    if (!store.running) return !hasModel(this.o.modelsDir, this.o.model) ? 'off' : incomplete || store.paused ? 'paused' : 'ready'
    if (this.suspended) return 'waiting'
    return this.step ?? 'ready'
  }

  private go(): void {
    if (this.work || this.suspended || this.closed || this.error || !this.opened?.store.running) return
    this.abort = new AbortController()
    const { signal } = this.abort
    this.step = hasModel(this.o.modelsDir, this.o.model) ? 'indexing' : 'downloading'
    this.work = this.run(this.opened, signal)
      .catch((e) => {
        if (signal.aborted) return
        console.error('search by meaning:', e)
        this.error = errorCode(e)
      })
      .then(() => {
        this.work = undefined
        this.step = null
        this.samples = []
        this.endWhenIdle()
        if (signal.aborted) this.go() // it may have been started again meanwhile
        this.report()
      })
  }

  private async stop(): Promise<void> {
    this.abort.abort()
    await this.work
  }

  private async run({ db, store }: Opened, signal: AbortSignal): Promise<void> {
    const { model, modelsDir, dbPath, batch, download = downloadModel, freeSpace = freeBytes } = this.o
    if (!hasModel(modelsDir, model)) {
      if ((await freeSpace(dirname(dbPath))) < model.file.bytes + model.indexBytes) throw new ModelError('disk-full', 'Not enough space for the model and the index')
      signal.throwIfAborted()
      this.report()
      await download({ model, dir: modelsDir, signal, onProgress: (bytes) => {
        this.downloadedBytes = bytes
        this.report(true)
      } })
      this.step = 'indexing'
    }
    signal.throwIfAborted()
    this.report()
    const missing = db.prepare(`SELECT 1 FROM release r LEFT JOIN semantic_release s ON s.id = r.id AND s.fingerprint = r.fingerprint
      WHERE s.id IS NULL LIMIT 1`).get()
    if (!missing) return
    const embedder = await this.model()
    signal.throwIfAborted()
    await runIndexer({ db, store, embedder, signal, batch, onProgress: ({ indexed }) => {
      const now = performance.now()
      this.samples = [...this.samples.filter((s) => now - s.at < SPEED_WINDOW_MS), { at: now, indexed }]
      this.report(true)
    } })
  }

  /** The running model, started if there is none. */
  private async model(): Promise<Embedder> {
    clearTimeout(this.idle)
    const { model, modelsDir, server } = this.o
    if (!hasModel(modelsDir, model)) throw new ModelError('model', 'The model is not downloaded')
    const starting = (this.embedder ??= (this.o.openEmbedder ?? openEmbedder)({ server, model: modelPath(modelsDir, model), spec: model }))
    const failed = (e: unknown): never => {
      if (this.embedder === starting) this.embedder = undefined
      throw new ModelError('model', 'The model failed', e)
    }
    const embedder = await starting.catch(failed)
    return {
      close: () => embedder.close(),
      embed: (texts) => embedder.embed(texts).catch((e) => {
        void embedder.close().catch(() => {})
        return failed(e)
      })
    }
  }

  /** The model takes about 1 GB of memory. */
  private endWhenIdle(): void {
    clearTimeout(this.idle)
    if (!this.embedder || this.work || this.searches > 0) return
    this.idle = setTimeout(() => {
      if (!this.work && this.searches === 0) void this.endModel()
    }, this.o.idleMs ?? IDLE_MS)
  }

  private async endModel(): Promise<void> {
    clearTimeout(this.idle)
    const { embedder } = this
    this.embedder = undefined
    await embedder?.then((e) => e.close()).catch(() => {})
  }

  private secondsLeft(total: number): number | null {
    const first = this.samples[0]
    const last = this.samples.at(-1)
    if (!first || !last || last.at - first.at < MIN_SPAN_MS || last.indexed <= first.indexed) return null
    return ((total - last.indexed) * (last.at - first.at)) / (last.indexed - first.indexed) / 1000
  }

  private report(often = false): void {
    if (this.closed) return
    const now = performance.now()
    if (often && now - this.reportedAt < STATUS_MS) return
    this.reportedAt = now
    this.o.onStatus(this.status())
  }
}
