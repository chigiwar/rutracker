import { stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, type BrowserWindow, clipboard, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, powerSaveBlocker, shell } from 'electron'
import { type Api, API_METHODS, type ApiErrorCode, type ApiMethod, type ApiReply, channel, DROPPED_CHANNEL, PROGRESS_CHANNEL, type SaveTorrentResult, SEMANTIC_CHANNEL } from '../shared/api.ts'
import { llamaFolder } from '../shared/llama.ts'
import type { ImportError, ImportOutcome, SearchParams, SearchResult, SemanticStatus } from '../shared/types.ts'
import type { ImporterMethods } from './importer-process.ts'
import type { QueryMethods } from './query-process.ts'
import { Background } from './rpc.ts'
import type { SemanticMethods } from './semantic-process.ts'
import type { TorrentMethods } from './torrent-process.ts'

const METADATA_TIMEOUT_MS = 60_000
const QUIT_TIMEOUT_MS = 15_000
const MAX_FETCHES = 3
const MAX_TEXT = 500
const MAX_FORUMS = 2000
const MAX_LIMIT = 500
const MAX_NAME_BYTES = 180

/** An error the renderer is told about. Any other reaches it as `failed`. */
class ApiError extends Error {
  readonly code: ApiErrorCode
  constructor(code: ApiErrorCode) {
    super(code)
    this.code = code
  }
}

// Arguments come from the renderer, which displays untrusted content, so they can be anything.
function check(ok: boolean): asserts ok {
  if (!ok) throw new ApiError('bad-argument')
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  check(Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max)
  return value as number
}
const topicId = (value: unknown) => integer(value, 1)

function boolean(value: unknown): boolean {
  check(typeof value === 'boolean')
  return value
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  check(allowed.includes(value as T))
  return value as T
}

function searchParams(value: unknown): SearchParams {
  check(typeof value === 'object' && value !== null)
  const p = value as Record<keyof SearchParams, unknown>
  check(typeof p.text === 'string')
  check(Array.isArray(p.forumIds) && p.forumIds.length <= MAX_FORUMS)
  return {
    mode: oneOf(p.mode, ['words', 'meaning']),
    text: p.text.slice(0, MAX_TEXT),
    scope: oneOf(p.scope, ['title', 'content', 'both']),
    forumIds: Array.from(p.forumIds, (id) => integer(id, 0)),
    includeDeleted: boolean(p.includeDeleted),
    sort: oneOf(p.sort, ['date', 'size', 'name', 'relevance']),
    dir: oneOf(p.dir, ['asc', 'desc']),
    offset: integer(p.offset, 0),
    limit: integer(p.limit, 0, MAX_LIMIT)
  }
}

/** `Title [id].torrent`, as a file name that macOS, Windows and Linux all accept. */
export function torrentFileName(title: string, id: number): string {
  const clean = title
    .normalize('NFC')
    .replace(/\p{Cf}/gu, '') // invisible, and can make a name read as another one
    // Windows dialogs expand %VARIABLES%.
    .replace(/[\p{C}\s<>:"/\\|?*%]+/gu, ' ')
    .replace(/^[. ]+/, '')
    .replace(/^(con|prn|aux|nul|(com|lpt)[\d¹²³]) ?\./i, '_$&') // Windows device names
  let name = ''
  let bytes = 0
  for (const char of clean) {
    bytes += Buffer.byteLength(char.normalize('NFD')) // the longest form a file system may store
    if (bytes > MAX_NAME_BYTES) break
    name += char
  }
  return `${name.trim()} [${id}].torrent`.trimStart()
}

/** Details of other errors can come from Node or SQLite and contain local paths. */
const PATHLESS: ImportError[] = ['older-dump', 'bad-archive', 'not-a-dump']

function withoutPaths(outcome: ImportOutcome): ImportOutcome {
  if (outcome.status !== 'error' || PATHLESS.includes(outcome.code)) return outcome
  console.error(`Import failed, ${outcome.code}: ${outcome.detail}`)
  return { ...outcome, detail: '' }
}

/** Handles `window.api` for the window that `getWindow` returns. */
export function registerIpc(getWindow: () => BrowserWindow | null): { isImporting(): boolean; stopImport(): Promise<void> | undefined } {
  const dbPath = join(app.getPath('userData'), 'rutracker.db')
  const query = new Background<QueryMethods>('query-process', [dbPath])
  const torrents = new Background<TorrentMethods>('torrent-process')
  const semanticArgs = [dbPath, join(app.getPath('userData'), 'models'), join(app.getAppPath(), 'vendor', 'llama', llamaFolder(process.platform, process.arch), 'llama-server')]
  const semanticProcess = new Background<SemanticMethods>('semantic-process', semanticArgs, (status) => showSemantic(status as SemanticStatus), () => {
    if (!lastSemantic) return
    const { phase } = lastSemantic
    if (phase === 'downloading' || phase === 'indexing' || phase === 'waiting') showSemantic({ ...lastSemantic, phase: 'failed', error: 'unknown' })
  })
  let lastSemantic: SemanticStatus | undefined
  let semanticBlocker: number | undefined
  let searching = false
  let waitingSearch: PromiseWithResolvers<void> | undefined
  /** Dumps the user has picked or dropped. */
  const approved = new Set<string>()
  let importing: { worker: Background<ImporterMethods>; end(): void; finished: Promise<void> } | undefined
  let quitting = false
  const saves = new Map<number, { abort: AbortController; finished: Promise<unknown> }>()
  let fetching = 0
  const waitingFetches = new Set<PromiseWithResolvers<boolean>>()
  let lastDialog: Promise<unknown> = Promise.resolve()

  function showSemantic(status: SemanticStatus): void {
    lastSemantic = status
    const works = status.phase === 'downloading' || status.phase === 'indexing'
    if (works) semanticBlocker ??= powerSaveBlocker.start('prevent-app-suspension')
    else if (semanticBlocker !== undefined) {
      powerSaveBlocker.stop(semanticBlocker)
      semanticBlocker = undefined
    }
    getWindow()?.webContents.send(SEMANTIC_CHANNEL, status)
  }

  function semantic(): Background<SemanticMethods> {
    // A process that starts now does not know of the import.
    if (importing && !semanticProcess.isRunning) semanticProcess.call('suspend').catch(() => {})
    return semanticProcess
  }

  /** Fast typing must not queue up slow searches, so only the newest one waits for the running one. */
  async function search(p: SearchParams): Promise<SearchResult> {
    if (searching) {
      waitingSearch?.reject(new ApiError('superseded'))
      waitingSearch = Promise.withResolvers()
      await waitingSearch.promise
    }
    searching = true
    try {
      return await (p.mode === 'meaning' && p.text.trim() ? semantic() : query).call('search', p)
    } finally {
      // `searching` stays true for the next one, so that no other search gets in before it.
      if (waitingSearch) waitingSearch.resolve()
      else searching = false
      waitingSearch = undefined
    }
  }

  /** Even a look at an arbitrary path can do harm: on Windows `\\host\share` connects to that host. */
  async function approvedFile(path: unknown): Promise<string> {
    check(typeof path === 'string')
    if (!approved.has(path)) throw new ApiError('forbidden')
    const isFile = await stat(path).then((s) => s.isFile(), () => false)
    if (!isFile) throw new ApiError('not-a-file')
    return path
  }

  function runImport(xzPath: string, allowOlder: boolean): Promise<ImportOutcome> {
    if (importing || quitting) throw new ApiError('busy')
    const worker = new Background<ImporterMethods>('importer-process', [], (progress) => getWindow()?.webContents.send(PROGRESS_CHANNEL, progress))
    const outcome = worker.call('run', xzPath, dbPath, allowOlder)
    const blocker = powerSaveBlocker.start('prevent-app-suspension')
    let ended = false
    const end = () => {
      if (ended) return
      ended = true
      powerSaveBlocker.stop(blocker)
      worker.kill()
      importing = undefined
      if (semanticProcess.isRunning) semanticProcess.call('resume').catch(() => {})
    }
    if (semanticProcess.isRunning) semanticProcess.call('suspend').catch(() => {})
    importing = { worker, end, finished: outcome.then(end, end) }
    return outcome
  }

  async function cancelImport(): Promise<void> {
    if (!importing) return
    importing.worker.call('cancel').catch(() => {}) // it may exit before it answers
    await importing.finished
  }

  async function fetchFile(id: number, magnet: string, signal: AbortSignal): Promise<Uint8Array | 'timeout' | 'cancelled'> {
    if (fetching < MAX_FETCHES) fetching++
    else {
      const turn = Promise.withResolvers<boolean>()
      waitingFetches.add(turn)
      signal.addEventListener('abort', () => waitingFetches.delete(turn) && turn.resolve(false))
      if (!(await turn.promise)) return 'cancelled'
    }
    const cancel = () => torrents.call('cancel', id).catch(() => {})
    try {
      if (signal.aborted) return 'cancelled'
      signal.addEventListener('abort', cancel)
      return await torrents.call('fetch', id, magnet, METADATA_TIMEOUT_MS)
    } finally {
      signal.removeEventListener('abort', cancel)
      // The next one takes over this place.
      const [next] = waitingFetches
      if (next) {
        waitingFetches.delete(next)
        next.resolve(true)
      } else fetching--
    }
  }

  async function saveTorrent(id: number, signal: AbortSignal): Promise<SaveTorrentResult> {
    const release = await query.call('magnet', id)
    if (signal.aborted) return 'cancelled'
    if (!release) return 'error'
    const file = await fetchFile(id, release.magnet, signal)
    if (typeof file === 'string') return file
    const path = await askWhereToSave(torrentFileName(release.title, id), signal)
    if (!path) return 'cancelled'
    await writeFile(path, file)
    return 'saved'
  }

  /** One dialog at a time: several saves can be ready at once. */
  function askWhereToSave(defaultPath: string, signal: AbortSignal): Promise<string | null> {
    const ask = async () => {
      const win = getWindow()
      if (!win || signal.aborted) return null
      const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath, filters: [{ name: '.torrent', extensions: ['torrent'] }] })
      return canceled || signal.aborted ? null : filePath
    }
    const answer = lastDialog.then(ask)
    lastDialog = answer.catch(() => {})
    return answer
  }

  const handlers: { [K in ApiMethod]: (...args: unknown[]) => ReturnType<Api[K]> } = {
    search: async (p) => search(searchParams(p)),
    details: async (id) => query.call('details', topicId(id)),
    categories: async (includeDeleted) => query.call('categories', boolean(includeDeleted)),
    info: () => query.call('info'),
    async pickDump() {
      const win = getWindow()
      if (!win) return null
      const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: '.xml.xz', extensions: ['xz'] }] })
      if (canceled || !filePaths[0]) return null
      approved.add(filePaths[0])
      return filePaths[0]
    },
    async startImport(path, allowOlder) {
      const older = boolean(allowOlder)
      return withoutPaths(await runImport(await approvedFile(path), older))
    },
    cancelImport,
    async copyMagnet(id) {
      const release = await query.call('magnet', topicId(id))
      if (!release) throw new ApiError('not-found')
      clipboard.writeText(release.magnet)
    },
    async saveTorrent(value) {
      const id = topicId(value)
      if (saves.has(id)) throw new ApiError('busy')
      const abort = new AbortController()
      const result = saveTorrent(id, abort.signal)
        .catch((e): SaveTorrentResult => {
          console.error('saveTorrent:', e)
          return 'error'
        })
        .finally(() => saves.delete(id))
      saves.set(id, { abort, finished: result })
      return result
    },
    async cancelTorrent(id) {
      const save = saves.get(topicId(id))
      save?.abort.abort()
      await save?.finished
    },
    semanticStatus: () => semantic().call('status'),
    semanticStart: async () => semantic().call('start'),
    semanticPause: () => semantic().call('pause'),
    openTopic: async (id) => shell.openExternal(`https://rutracker.org/forum/viewtopic.php?t=${topicId(id)}`)
  }

  const isOwnFrame = ({ sender, senderFrame }: IpcMainInvokeEvent | IpcMainEvent) => {
    const own = getWindow()?.webContents
    return own !== undefined && sender === own && senderFrame === own.mainFrame
  }

  ipcMain.on(DROPPED_CHANNEL, (event, path: unknown) => {
    if (isOwnFrame(event) && typeof path === 'string') approved.add(path)
    event.returnValue = null // the preload waits for this
  })

  for (const method of API_METHODS) {
    ipcMain.handle(channel(method), async (event, ...args): Promise<ApiReply> => {
      try {
        if (!isOwnFrame(event)) throw new ApiError('forbidden')
        return { value: await handlers[method](...args) }
      } catch (e) {
        if (e instanceof ApiError) return { error: e.code }
        console.error(`${method}:`, e)
        return { error: 'failed' }
      }
    })
  }

  return {
    isImporting: () => importing !== undefined,
    /** For quitting: no import can start any more. Returns undefined if none is running. */
    stopImport() {
      quitting = true
      if (!importing) return undefined
      const { end } = importing
      const timeout = new Promise<void>((resolve) => setTimeout(resolve, QUIT_TIMEOUT_MS))
      return Promise.race([cancelImport(), timeout]).then(end)
    }
  }
}
