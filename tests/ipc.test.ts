import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerIpc, torrentFileName } from '../src/main/ipc'
import { type ApiMethod, type ApiReply, isSuperseded } from '../src/shared/api'
import { llamaFolder } from '../src/shared/llama'

type Call = { id: number; method: string; args: unknown[] }

/** Stands in for a utility process. A test answers its calls by hand. */
class FakeProcess extends EventEmitter {
  calls: Call[] = []
  killed = false
  name: string
  args: string[]
  constructor(path: string, args: string[]) {
    super()
    this.name = path.replace(/^.*[\\/]|\.js$/g, '')
    this.args = args
  }
  postMessage(call: Call) {
    this.calls.push(call)
  }
  kill() {
    this.killed = true
  }
  async next(method: string): Promise<{ args: unknown[]; answer(value?: unknown): void; fail(): void }> {
    const call = await vi.waitFor(() => {
      const i = this.calls.findIndex((c) => c.method === method)
      if (i < 0) throw new Error(`no call to ${method}`)
      return this.calls.splice(i, 1)[0]
    })
    return {
      args: call.args,
      answer: (value) => this.emit('message', { id: call.id, value }),
      fail: () => this.emit('message', { id: call.id, failed: true })
    }
  }
}

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  fork: undefined as unknown as (path: string, args: string[]) => unknown,
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  powerSaveBlocker: { start: vi.fn(() => 7), stop: vi.fn() }
}))
vi.mock('node:fs/promises', { spy: true })
vi.mock('electron', () => ({
  ...electron,
  app: { getPath: () => '/data', getAppPath: () => '/app' },
  ipcMain: {
    handle: (name: string, fn: never) => electron.handlers.set(name, fn),
    on: (name: string, fn: never) => electron.listeners.set(name, fn)
  },
  utilityProcess: { fork: (path: string, args: string[]) => electron.fork(path, args) }
}))

const mainFrame = {}
const webContents = { mainFrame, send: vi.fn() }
const processes: FakeProcess[] = []
let background: ReturnType<typeof registerIpc>
let dir: string
let dump: string

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  processes.length = 0
  electron.fork = (path, args) => {
    const child = new FakeProcess(path, args)
    processes.push(child)
    return child
  }
  background = registerIpc(() => ({ webContents }) as never)
  dir = mkdtempSync(join(tmpdir(), 'rt-ipc-'))
  dump = join(dir, 'dump.xml.xz')
  writeFileSync(dump, '')
  drop(dump)
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const callFrom = (event: unknown, method: ApiMethod, ...args: unknown[]) => electron.handlers.get(`api:${method}`)!(event, ...args) as Promise<ApiReply>
const ownFrame = { sender: webContents, senderFrame: mainFrame }
const call = (method: ApiMethod, ...args: unknown[]) => callFrom(ownFrame, method, ...args)
/** What the preload's pathForFile sends. */
function drop(path: unknown, from: object = ownFrame) {
  const event = { ...from, returnValue: undefined }
  electron.listeners.get('preload:dropped')!(event, path)
  expect(event.returnValue).toBeNull()
}
/** The newest process of that kind. */
const child = (name: string) => vi.waitFor(() => processes.findLast((p) => p.name === name) ?? Promise.reject(new Error(`no ${name}`)))

const params = { mode: 'words', text: 'a', scope: 'both', forumIds: [1, 2], includeDeleted: false, sort: 'date', dir: 'desc', offset: 0, limit: 100 }
const stats = { processed: 0, added: 0, updated: 0, unchanged: 0, failed: 0 }

describe('argument validation', () => {
  const bad: [ApiMethod, ...unknown[]][] = [
    ...['details', 'copyMagnet', 'saveTorrent', 'cancelTorrent', 'openTopic'].flatMap((method) =>
      [undefined, null, '1', 1.5, NaN, Infinity, 0, -1, 2 ** 53, [1], {}].map((id): [ApiMethod, unknown] => [method as ApiMethod, id])
    ),
    ['categories'],
    ['categories', 1],
    ['search'],
    ['search', null],
    ...Object.entries({
      text: [undefined, 1, ['a']],
      mode: [undefined, 'magic'],
      scope: [undefined, 'all', 'toString'],
      forumIds: [undefined, 1, [1.5], ['1'], [null], Array(2001).fill(1), { length: 0 }],
      includeDeleted: [undefined, 1],
      sort: [undefined, 'unixts', 'constructor'],
      dir: [undefined, 'DESC'],
      offset: [undefined, -1, 1.5, '0'],
      limit: [undefined, -1, 501, NaN]
    }).flatMap(([key, values]) => values.map((value): [ApiMethod, unknown] => ['search', { ...params, [key]: value }])),
    ['startImport', 5, false],
    ['startImport', undefined, false]
  ]
  it.each(bad)('%s rejects %j', async (...args) => {
    expect(await call(...args)).toEqual({ error: 'bad-argument' })
    expect(processes).toEqual([])
    expect(electron.shell.openExternal).not.toHaveBeenCalled()
  })

  it('passes on valid search parameters only, with the text cut', async () => {
    const reply = call('search', { ...params, text: 'я'.repeat(600), forumIds: Array(2000).fill(1), limit: 500, extra: 1 })
    const { args, answer } = await (await child('query-process')).next('search')
    expect(args).toEqual([{ ...params, text: 'я'.repeat(500), forumIds: Array(2000).fill(1), limit: 500 }])
    answer({ total: 0, rows: [] })
    expect(await reply).toEqual({ value: { total: 0, rows: [] } })
  })

  it('imports only from an existing regular file', async () => {
    for (const path of ['', join(dir, 'missing'), dir, 'a\0b', '/dev/null']) {
      drop(path)
      expect(await call('startImport', path, false)).toEqual({ error: 'not-a-file' })
    }
    expect(await call('startImport', dump, 'yes')).toEqual({ error: 'bad-argument' })
    expect(processes).toEqual([])
  })

  it('does not even look at a file the user did not choose', async () => {
    const other = join(dir, 'other.xz')
    writeFileSync(other, '')
    drop(other, { sender: webContents, senderFrame: {} })
    for (const path of [other, '\\\\host\\share\\x']) expect(await call('startImport', path, false)).toEqual({ error: 'forbidden' })
    expect(stat).not.toHaveBeenCalled()
    expect(processes).toEqual([])
  })

  it('imports a picked file, and again with allowOlder', async () => {
    const picked = join(dir, 'picked.xz')
    writeFileSync(picked, '')
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] }).mockResolvedValueOnce({ canceled: false, filePaths: [picked] })
    expect(await call('pickDump')).toEqual({ value: null })
    expect(await call('pickDump')).toEqual({ value: picked })
    const older = { status: 'error', code: 'older-dump', detail: 'Dump 1 is older than 2' }
    for (const allowOlder of [false, true]) {
      const started = call('startImport', picked, allowOlder)
      const importer = await vi.waitFor(() => processes[allowOlder ? 1 : 0] ?? Promise.reject(new Error('not started')))
      const run = await importer.next('run')
      expect(run.args[2]).toBe(allowOlder)
      run.answer(older)
      expect(await started).toEqual({ value: older })
    }
  })

  it('refuses other frames and windows', async () => {
    for (const event of [{ sender: webContents, senderFrame: {} }, { sender: webContents, senderFrame: null }, { sender: { mainFrame }, senderFrame: mainFrame }]) {
      expect(await callFrom(event, 'info')).toEqual({ error: 'forbidden' })
    }
    expect(processes).toEqual([])
  })
})

describe('queries', () => {
  it('reject when the process fails or dies, and work again after', async () => {
    const first = call('info')
    const query = await child('query-process')
    expect(query.args).toEqual([join('/data', 'rutracker.db')])
    ;(await query.next('info')).fail()
    expect(await first).toEqual({ error: 'failed' })

    const pending = [call('info'), call('details', 1)]
    await query.next('details')
    query.emit('error', 'FatalError', 'somewhere', '') // throws if nothing listens
    query.emit('exit', 1)
    expect(await Promise.all(pending)).toEqual([{ error: 'failed' }, { error: 'failed' }])

    const again = call('details', 1)
    const restarted = await child('query-process')
    expect(restarted).not.toBe(query)
    ;(await restarted.next('details')).answer(null)
    expect(await again).toEqual({ value: null })
  })
})

describe('search queue', () => {
  const search = (text: string) => call('search', { ...params, text })
  const sent = (query: FakeProcess) => query.calls.map((c) => (c.method === 'search' ? (c.args[0] as typeof params).text : c.method))

  it('keeps one search running and only the newest waiting, and drops nothing else', async () => {
    const [a, b, details, categories, info, copied, c] = [search('a'), search('b'), call('details', 1), call('categories', true), call('info'), call('copyMagnet', 1), search('c')]
    expect(await b).toEqual({ error: 'superseded' })
    const query = await child('query-process')
    expect(sent(query)).toEqual(['a', 'details', 'categories', 'info', 'magnet'])
    for (const method of ['details', 'categories', 'info', 'magnet']) (await query.next(method)).answer({ magnet: 'm' })
    for (const reply of [details, categories, info, copied]) expect(await reply).toHaveProperty('value')
    expect(sent(query)).toEqual(['a'])

    ;(await query.next('search')).answer(1)
    expect(await a).toEqual({ value: 1 })
    const d = search('d')
    await vi.waitFor(() => expect(sent(query)).toEqual(['c']))
    ;(await query.next('search')).answer(2)
    expect(await c).toEqual({ value: 2 })
    ;(await query.next('search')).answer(3)
    expect(await d).toEqual({ value: 3 })
  })

  it('goes on with the waiting search after a crash', async () => {
    const [a, b] = [search('a'), search('b')]
    const query = await child('query-process')
    query.emit('exit', 1)
    expect(await a).toEqual({ error: 'failed' })
    const restarted = await child('query-process')
    expect(restarted).not.toBe(query)
    ;(await restarted.next('search')).answer(1)
    expect(await b).toEqual({ value: 1 })
  })

  it('has a recognisable error', () => {
    expect(isSuperseded(new Error('superseded'))).toBe(true)
    expect(isSuperseded(new Error('failed'))).toBe(false)
  })
})

describe('search by meaning', () => {
  const meaning = { ...params, mode: 'meaning' }
  const status = { phase: 'indexing', indexed: 5, total: 10, secondsLeft: null, downloadedBytes: 0, downloadBytes: 1, indexBytes: 1, error: null }
  const methods = (p: FakeProcess) => p.calls.map((c) => c.method)

  it('goes to its own process, unless there is no text', async () => {
    const found = call('search', meaning)
    const semantic = await child('semantic-process')
    expect(semantic.args).toEqual([join('/data', 'rutracker.db'), join('/data', 'models'), join('/app', 'vendor', 'llama', llamaFolder(process.platform, process.arch), 'llama-server')])
    const { args, answer } = await semantic.next('search')
    expect(args).toEqual([meaning])
    answer(1)
    expect(await found).toEqual({ value: 1 })
    const all = call('search', { ...meaning, text: '  ' })
    ;(await (await child('query-process')).next('search')).answer(2)
    expect(await all).toEqual({ value: 2 })
  })

  it('shares the queue with the word search', async () => {
    const [a, b, c] = [call('search', meaning), call('search', params), call('search', { ...meaning, text: 'c' })]
    expect(await b).toEqual({ error: 'superseded' })
    const semantic = await child('semantic-process')
    ;(await semantic.next('search')).answer(1)
    expect(await a).toEqual({ value: 1 })
    ;(await semantic.next('search')).answer(3)
    expect(await c).toEqual({ value: 3 })
    expect(processes).toHaveLength(1)
  })

  it('passes on calls and the status', async () => {
    const asked = call('semanticStatus')
    const semantic = await child('semantic-process')
    ;(await semantic.next('status')).answer(status)
    expect(await asked).toEqual({ value: status })
    const [started, paused] = [call('semanticStart'), call('semanticPause')]
    ;(await semantic.next('start')).answer()
    ;(await semantic.next('pause')).answer()
    expect([await started, await paused]).toEqual([{ value: undefined }, { value: undefined }])
    semantic.emit('message', { event: status })
    expect(webContents.send).toHaveBeenCalledWith('api:semantic-status', status)
  })

  it.each([['done'], ['fail'], ['exit']])('holds indexing during an import: %s', async (end) => {
    const asked = call('semanticStatus')
    const semantic = await child('semantic-process')
    ;(await semantic.next('status')).answer(status)
    await asked
    const imported = call('startImport', dump, false)
    const importer = await child('importer-process')
    const run = await importer.next('run')
    ;(await semantic.next('suspend')).answer()
    expect(methods(semantic)).toEqual([])
    if (end === 'done') run.answer({ status: 'done', stats })
    else if (end === 'fail') run.fail()
    else importer.emit('exit', 1)
    await imported
    ;(await semantic.next('resume')).answer()
  })

  it('tells a process that starts during an import about it first', async () => {
    void call('startImport', dump, false)
    await (await child('importer-process')).next('run')
    expect(processes).toHaveLength(1)
    void call('semanticStatus')
    const semantic = await child('semantic-process')
    await vi.waitFor(() => expect(methods(semantic)).toEqual(['suspend', 'status']))
  })

  it('keeps the computer awake only while it works', async () => {
    void call('semanticStatus')
    const semantic = await child('semantic-process')
    semantic.emit('message', { event: { ...status, phase: 'downloading' } })
    semantic.emit('message', { event: status })
    expect(electron.powerSaveBlocker.start).toHaveBeenCalledTimes(1)
    expect(electron.powerSaveBlocker.stop).not.toHaveBeenCalled()
    semantic.emit('message', { event: { ...status, phase: 'paused' } })
    semantic.emit('message', { event: { ...status, phase: 'ready' } })
    expect(electron.powerSaveBlocker.stop.mock.calls).toEqual([[7]])
  })

  it('reports a crash, and the word search still works', async () => {
    void call('semanticStatus')
    const semantic = await child('semantic-process')
    semantic.emit('message', { event: status })
    semantic.emit('exit', 1)
    expect(webContents.send).toHaveBeenLastCalledWith('api:semantic-status', { ...status, phase: 'failed', error: 'unknown' })
    expect(electron.powerSaveBlocker.stop).toHaveBeenCalledTimes(1)
    const found = call('search', params)
    ;(await (await child('query-process')).next('search')).answer(1)
    expect(await found).toEqual({ value: 1 })
  })
})

describe('import', () => {
  it('runs one at a time and passes on progress', async () => {
    const first = call('startImport', dump, true)
    const importer = await child('importer-process')
    const run = await importer.next('run')
    expect(run.args).toEqual([dump, join('/data', 'rutracker.db'), true])
    expect(await call('startImport', dump, false)).toEqual({ error: 'busy' })
    importer.emit('message', { event: { processed: 5 } })
    expect(webContents.send).toHaveBeenCalledWith('api:import-progress', { processed: 5 })
    run.answer({ status: 'done', stats })
    expect(await first).toEqual({ value: { status: 'done', stats } })
    expect(importer.killed).toBe(true)

    const second = call('startImport', dump, false)
    const next = await vi.waitFor(async () => {
      const latest = await child('importer-process')
      expect(latest).not.toBe(importer)
      return latest
    })
    next.emit('exit', 9)
    expect(await second).toEqual({ error: 'failed' })
  })

  it('cancels and waits for the end', async () => {
    expect(await call('cancelImport')).toEqual({ value: undefined })
    const started = call('startImport', dump, false)
    const importer = await child('importer-process')
    const run = await importer.next('run')
    const cancelled = vi.fn()
    const cancel = call('cancelImport').then(cancelled)
    ;(await importer.next('cancel')).answer()
    expect(cancelled).not.toHaveBeenCalled()
    run.answer({ status: 'cancelled', stats })
    await cancel
    expect(await started).toEqual({ value: { status: 'cancelled', stats } })
  })

  it.each(['unknown', 'disk-full'])('keeps the detail of %s, which can contain paths, in main', async (code) => {
    const started = call('startImport', dump, false)
    const run = await (await child('importer-process')).next('run')
    run.answer({ status: 'error', code, detail: `open ${dump}` })
    expect(await started).toEqual({ value: { status: 'error', code, detail: '' } })
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(dump))
  })

  it.each<[string, (importer: FakeProcess, run: Awaited<ReturnType<FakeProcess['next']>>) => void]>([
    ['done', (_, run) => run.answer({ status: 'done', stats })],
    ['cancelled', (_, run) => run.answer({ status: 'cancelled', stats })],
    ['error', (_, run) => run.answer({ status: 'error', code: 'bad-archive', detail: '' })],
    ['a failed call', (_, run) => run.fail()],
    ['a crash', (importer) => importer.emit('exit', 9)]
  ])('keeps the computer awake until the end: %s', async (_, end) => {
    const started = call('startImport', dump, false)
    const importer = await child('importer-process')
    const run = await importer.next('run')
    expect(electron.powerSaveBlocker.start.mock.calls).toEqual([['prevent-app-suspension']])
    expect(electron.powerSaveBlocker.stop).not.toHaveBeenCalled()
    end(importer, run)
    await started
    expect(electron.powerSaveBlocker.stop.mock.calls).toEqual([[7]])
  })

  it('stops for quitting, and refuses a new one', async () => {
    const started = call('startImport', dump, false)
    const importer = await child('importer-process')
    const run = await importer.next('run')
    expect(background.isImporting()).toBe(true)
    const stopped = background.stopImport()
    expect(stopped).toBeInstanceOf(Promise)
    await importer.next('cancel')
    run.answer({ status: 'cancelled', stats })
    await stopped
    await started
    expect(background.isImporting()).toBe(false)
    expect(background.stopImport()).toBeUndefined()
    expect(await call('startImport', dump, false)).toEqual({ error: 'busy' })
  })

  it('does not hold up quitting for ever', async () => {
    void call('startImport', dump, false)
    const importer = await child('importer-process')
    await importer.next('run')
    vi.useFakeTimers()
    const stopped = background.stopImport()
    await vi.advanceTimersByTimeAsync(15_000)
    await stopped
    expect(importer.killed).toBe(true)
    expect(electron.powerSaveBlocker.stop.mock.calls).toEqual([[7]])
    expect(background.stopImport()).toBeUndefined()
  })
})

describe('release actions', () => {
  const release = { title: 'Фильм / Film', magnet: 'magnet:?x' }
  const found = async (value: unknown) => (await (await child('query-process')).next('magnet')).answer(value)

  it('copies the magnet', async () => {
    const copied = call('copyMagnet', 5)
    await found(release)
    expect(await copied).toEqual({ value: undefined })
    expect(electron.clipboard.writeText).toHaveBeenCalledWith('magnet:?x')
    const missing = call('copyMagnet', 6)
    await found(null)
    expect(await missing).toEqual({ error: 'not-found' })
  })

  it('opens only the topic page', async () => {
    await call('openTopic', 123)
    expect(electron.shell.openExternal.mock.calls).toEqual([['https://rutracker.org/forum/viewtopic.php?t=123']])
  })

  it('saves where the user chose', async () => {
    const filePath = join(dir, 'chosen.torrent')
    electron.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath })
    const saved = call('saveTorrent', 5)
    expect(await call('saveTorrent', 5)).toEqual({ error: 'busy' })
    await found(release)
    const fetch = await (await child('torrent-process')).next('fetch')
    expect(fetch.args).toEqual([5, 'magnet:?x', 60_000])
    expect(electron.dialog.showSaveDialog).not.toHaveBeenCalled()
    fetch.answer(new Uint8Array([1, 2]))
    expect(await saved).toEqual({ value: 'saved' })
    expect(electron.dialog.showSaveDialog.mock.calls[0][1]).toMatchObject({ defaultPath: 'Фильм Film [5].torrent' })
    expect([...readFileSync(filePath)]).toEqual([1, 2])
  })

  it('reports a timeout, a crash, a missing release, a closed dialog and a failed write', async () => {
    const save = async (act: (torrents: FakeProcess) => unknown) => {
      const saved = call('saveTorrent', 5)
      await found(release)
      await act(await child('torrent-process'))
      return saved
    }
    const fetched = async (p: FakeProcess) => (await p.next('fetch')).answer(new Uint8Array(1))
    expect(await save(async (p) => (await p.next('fetch')).answer('timeout'))).toEqual({ value: 'timeout' })
    electron.dialog.showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' })
    expect(await save(fetched)).toEqual({ value: 'cancelled' })
    electron.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(dir, 'no', 'such') })
    expect(await save(fetched)).toEqual({ value: 'error' })
    expect(await save((p) => p.emit('exit', 1))).toEqual({ value: 'error' })
    const missing = call('saveTorrent', 6)
    await found(null)
    expect(await missing).toEqual({ value: 'error' })
  })

  it('cancels one of two saves', async () => {
    electron.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(dir, 'b.torrent') })
    const a = call('saveTorrent', 1)
    await found(release)
    const b = call('saveTorrent', 2)
    await found(release)
    const torrents = await child('torrent-process')
    const fetchA = await torrents.next('fetch')
    const fetchB = await torrents.next('fetch')
    const cancelled = call('cancelTorrent', 1)
    expect((await torrents.next('cancel')).args).toEqual([1])
    fetchA.answer('cancelled')
    fetchB.answer(new Uint8Array(1))
    expect(await Promise.all([a, b, cancelled])).toEqual([{ value: 'cancelled' }, { value: 'saved' }, { value: undefined }])
  })

  it('fetches three at a time, and a waiting one can be cancelled', async () => {
    const saved = []
    for (const id of [1, 2, 3, 4, 5]) {
      saved.push(call('saveTorrent', id))
      await found(release)
    }
    const torrents = await child('torrent-process')
    const fetchedIds = () => torrents.calls.map((c) => c.args[0])
    await vi.waitFor(() => expect(fetchedIds()).toEqual([1, 2, 3]))
    await call('cancelTorrent', 4)
    expect(await saved[3]).toEqual({ value: 'cancelled' })
    expect(torrents.calls.every((c) => c.method === 'fetch')).toBe(true)
    expect(fetchedIds()).toEqual([1, 2, 3])
    ;(await torrents.next('fetch')).answer('timeout')
    await vi.waitFor(() => expect(fetchedIds()).toEqual([2, 3, 5]))
    for (let i = 0; i < 3; i++) (await torrents.next('fetch')).answer('timeout')
    expect(await Promise.all([saved[0], saved[1], saved[2], saved[4]])).toEqual(Array(4).fill({ value: 'timeout' }))
    // All places are free again.
    for (const id of [6, 7, 8]) {
      void call('saveTorrent', id)
      await found(release)
    }
    await vi.waitFor(() => expect(fetchedIds()).toEqual([6, 7, 8]))
  })

  it('cancels a save before it reaches the network', async () => {
    const saved = call('saveTorrent', 1)
    const cancelled = call('cancelTorrent', 1)
    await found(release)
    expect(await saved).toEqual({ value: 'cancelled' })
    await cancelled
    expect(processes.map((p) => p.name)).toEqual(['query-process'])
  })
})

describe('torrentFileName', () => {
  it('is safe on every system', () => {
    expect(torrentFileName('../../etc/passwd', 1)).toBe('etc passwd [1].torrent')
    expect(torrentFileName('a<b>:"c"\\d|e?*\0\n\u202Egnp.exe %TEMP%\uD800', 1)).toBe('a b c d e gnp.exe TEMP [1].torrent')
    expect(torrentFileName('  ...hidden. ', 1)).toBe('hidden. [1].torrent')
    expect(torrentFileName('con.txt', 1)).toBe('_con.txt [1].torrent')
    expect(torrentFileName('Con Air', 1)).toBe('Con Air [1].torrent')
    expect(torrentFileName('???', 1)).toBe('[1].torrent')
  })

  it('fits the file name limits', () => {
    for (const title of ['й'.repeat(500), 'a'.repeat(500), '👨‍👩‍👧'.repeat(100)]) {
      const name = torrentFileName(title, Number.MAX_SAFE_INTEGER)
      expect(Buffer.byteLength(name.normalize('NFD'))).toBeLessThanOrEqual(255)
      expect(name.isWellFormed()).toBe(true)
      expect(name).toMatch(/ \[9007199254740991\]\.torrent$/)
    }
  })
})
