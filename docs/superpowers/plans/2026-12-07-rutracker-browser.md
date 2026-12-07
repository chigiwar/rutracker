# RuTracker Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Desktop app that imports, updates, searches and browses the RuTracker dump, and gives a magnet link or a `.torrent`.

**Architecture:** Three Electron utility processes keep heavy work off the UI: `importer` (xz stream, record splitter, worker pool, single SQLite writer), `query` (read-only SQLite) and `torrent` (WebTorrent, metadata only). Main only routes typed IPC. First import and update are the same upsert.

**Tech Stack:** Electron 45, electron-vite, React 19, TypeScript, `node:sqlite` (FTS5), `node:zlib` zstd, node-liblzma 5, saxes, snowball-stemmers, webtorrent 3, @tanstack/react-virtual, vitest, electron-builder.

**Spec:** `docs/superpowers/specs/2026-12-07-rutracker-browser-design.md`

## Measured facts
- Full dump: 2,872,683 releases, 92,195 deleted (the same number has `tracker_id="0"`), 150.9M files, 1,343 forums, no `dup`. Some forum names are CDATA.
- `xz -dc -T0` still used one core: about 4 minutes for the file.
- 60k-record spike in Electron 45.6.1 (Node 24.23): 33 s single-threaded; stemming 11.6 s, FTS 7.9 s, zstd 2.7 s; FTS with word positions 93 MB (49 MB without), zstd bodies 138 MB. Extrapolated: 26-41 min single-threaded, 11-17 GB database.

## Global Constraints
- Never unpack the dump to disk or buffer it whole.
- Import and SQLite queries never run on the Electron main or renderer thread.
- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`; no raw HTML from the dump.
- Every UI string exists in Russian and English.
- `.torrent` metadata timeout: 60 s. Default sort: date, newest first. Deleted releases hidden by default.
- Tests run with `npx vitest run`; `npm run typecheck` passes before every commit.

## Review Focus
1. Description contains a literal `</torrent>` line inside CDATA: the record is not cut in half (Task 2).
2. Truncated or corrupt `.xz` (unfinished download): clear error, committed data stays searchable, dump version is not advanced (Task 4).
3. Search text with FTS syntax (`C++`, `"`, `AND`, `*`, `-`): never a SQL error (Task 5).
4. Disk fills up during import: refused up front below 25 GB free for a first import, and `SQLITE_FULL` is reported as "disk full" (Task 4).
5. Typing quickly during a slow query: older results never replace newer ones (Task 7).

## File Structure
```
src/shared/types.ts          IPC and domain types
src/core/splitter.ts         byte stream -> raw records
src/core/record.ts           raw record -> ParsedRelease
src/core/text.ts             BBCode stripping, stemming, name keys
src/core/schema.ts           open and migrate the database
src/core/importer.ts         the upsert pipeline
src/core/prepare-worker.ts   worker thread: parse + stem + compress
src/core/search.ts           queries
src/core/categories.ts       forum names -> tree
src/core/magnet.ts           magnet links
src/core/metadata.ts         .torrent from peers
src/main/                    index.ts, ipc.ts, importer-process.ts, query-process.ts, torrent-process.ts
src/preload/index.ts         window.api
src/renderer/                App.tsx, i18n.ts, bbcode.tsx, theme.css, state.ts, components/
tests/fixtures/make.ts       XML builders, compressed to .xz in tests
```

## Shared types (`src/shared/types.ts`, created in Task 1)
```ts
export type FileNode = { name: string; size: number; children?: FileNode[] }
export type ParsedRelease = { id: number; title: string; unixts: number; size: number; hash: string
  trackerId: number; forumId: number; forumName: string; deleted: boolean; content: string; files: FileNode[] }
export type Scope = 'title' | 'content' | 'both'
export type SearchParams = { text: string; scope: Scope; forumIds: number[]; includeDeleted: boolean
  sort: 'date' | 'size' | 'name' | 'relevance'; dir: 'asc' | 'desc'; offset: number; limit: number }
export type ReleaseRow = { id: number; title: string; unixts: number; size: number; forumId: number; deleted: boolean }
export type SearchResult = { total: number; rows: ReleaseRow[] }
export type ReleaseDetails = ReleaseRow & { content: string; files: FileNode[]; forumName: string; magnet: string }
export type CategoryNode = { key: string; name: string; forumIds: number[]; count: number; children: CategoryNode[] }
export type ImportStats = { processed: number; added: number; updated: number; unchanged: number; failed: number }
export type ImportProgress = ImportStats & { bytesRead: number; bytesTotal: number }
export type ImportError = 'older-dump' | 'bad-archive' | 'not-a-dump' | 'disk-full' | 'unknown'
export type ImportOutcome = { status: 'done' | 'cancelled'; stats: ImportStats } | { status: 'error'; code: ImportError; detail: string }
export type DbInfo = { releases: number; dumpDate: string | null; updatedAt: number | null }
```

---

### Task 1: Application shell
**Files:** `package.json`, `electron.vite.config.ts`, `tsconfig*.json`, `vitest.config.ts`, `src/shared/types.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/{index.html,main.tsx,App.tsx}`; test `tests/runtime.test.ts`

**Produces:** scripts `dev`, `build`, `typecheck`, `test`, `dist`; the shared types above.

- [ ] Scaffold electron-vite with React and TypeScript. CSP: `default-src 'self'; img-src 'self' https: http:; style-src 'self' 'unsafe-inline'`. Deny `window.open` and navigation.
- [ ] Test `runtime supports the stack`: xz round trip through `node-liblzma`; FTS5 table with `content='', contentless_delete=1, detail=full` accepts insert, match and delete; `zstdCompressSync` exists.
- [ ] Run the test and `npm run dev`. Expected: PASS, and an empty window opens.
- [ ] Add the commands to `AGENTS.md`. Commit `feat: scaffold electron app`.

### Task 2: Splitting and parsing records
**Files:** `src/core/splitter.ts`, `src/core/record.ts`, `tests/fixtures/make.ts`; tests `tests/splitter.test.ts`, `tests/record.test.ts`

**Produces:** `splitRecords(chunks: AsyncIterable<Buffer>): AsyncGenerator<Buffer>`, which throws `NotADumpError` without a `<torrents>` root and `TruncatedError` without `</torrents>`; `parseRecord(raw: Buffer): ParsedRelease`; fixtures `releaseXml(p: Partial<ParsedRelease>): string`, `dumpXml(records: string[]): string`, `dumpXz(records: string[]): Promise<string>` (temp file path).

- [ ] Failing splitter tests: the same records come out for chunk sizes 1, 7 and 65536; a CDATA description containing `\n</torrent>\n` stays one record; missing root and missing end throw the named errors.
- [ ] Implement on Buffers. A record ends at `\n</torrent>\n` only when followed by `<torrent id=` or `</torrents>`.
- [ ] Failing record tests: the single-file and nested-`dir` examples from the dump; CDATA forum name; entities decoded; `<del/>` gives `deleted: true`; the inner `<torrent hash>` does not overwrite the outer attributes; `old` text does not leak into `title`.
- [ ] Implement with saxes. Run both files: PASS. Commit `feat: parse dump records`.

### Task 3: Text processing and schema
**Files:** `src/core/text.ts`, `src/core/schema.ts`; tests `tests/text.test.ts`, `tests/schema.test.ts`

**Produces:** `stripBbcode(s: string): string`, `stemText(s: string): string`, `tokenize(s: string): string[]`, `stemWord(w: string): string`, `nameKey(title: string): string`, `openDb(path: string, mode: 'rw' | 'ro'): DatabaseSync`.

- [ ] Failing tests: `stemText('Ключи') === stemText('ключ')`; `stemText('movies') === stemText('movie')`; `ё` equals `е`; `stripBbcode('[b]Год[/b]: 2005 [img]http://x/y.png[/img]')` keeps `Год` and `2005` and drops the URL; `[url=http://x]Текст[/url]` keeps `Текст`; `nameKey('[Ёлка] Два') === 'елка] два'`.
- [ ] Implement. Tokens are `/[\p{L}\p{N}]+/gu`; Cyrillic words use the Russian stemmer, ASCII words the English one; stems are cached up to 1M words. `nameKey`: lowercase, `ё` to `е`, leading non-alphanumerics removed, first 24 characters.
- [ ] Implement the schema (WAL, `user_version = 1`):
```sql
CREATE TABLE forum(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE release(id INTEGER PRIMARY KEY, title TEXT NOT NULL, name_key TEXT NOT NULL, unixts INTEGER NOT NULL,
  size INTEGER NOT NULL, forum_id INTEGER NOT NULL, deleted INTEGER NOT NULL, hash BLOB NOT NULL,
  tracker_id INTEGER NOT NULL, fingerprint BLOB NOT NULL);
CREATE TABLE body(id INTEGER PRIMARY KEY, data BLOB NOT NULL); -- zstd JSON {content, files}
CREATE INDEX release_date ON release(unixts, id, forum_id, deleted);
CREATE INDEX release_size ON release(size, id, forum_id, deleted);
CREATE INDEX release_name ON release(name_key, id, forum_id, deleted);
CREATE INDEX release_hit ON release(id, unixts, size, name_key, forum_id, deleted);
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL); -- dump_date, updated_at
CREATE VIRTUAL TABLE fts USING fts5(t, c, content='', contentless_delete=1, detail=full, tokenize='unicode61 remove_diacritics 2');
```
- [ ] Test: `openDb` twice on one file works; `ro` rejects writes. Run: PASS. Commit `feat: text processing and schema`.

### Task 4: Import and update
**Files:** `src/core/importer.ts`, `src/core/prepare-worker.ts`; test `tests/importer.test.ts`; script `scripts/import.ts` (`npm run import -- <xz> <db> [--limit N]`)

**Consumes:** Tasks 2 and 3. **Produces:** `runImport(o: { xzPath: string; dbPath: string; allowOlder?: boolean; limit?: number; signal: AbortSignal; onProgress(p: ImportProgress): void }): Promise<ImportOutcome>`; `dumpDateFromName(path: string): string | null` (`rutracker-20261128.xml.xz` gives `2026-11-28`).

- [ ] Failing tests, using `.xz` fixtures:
  - first import of 3 releases: `added: 3`, all searchable in `fts`;
  - the same file again: `unchanged: 3, added: 0, updated: 0`;
  - **newer file** with one new, one retitled, one now `<del/>` and one missing: counts match, the old title no longer matches in `fts`, the new one does, the deleted one is flagged, the missing one is kept, `dump_date` advances;
  - older file: error `older-dump` and no change; with `allowOlder` it runs;
  - truncated `.xz`: `bad-archive`, committed batches remain, `dump_date` unchanged;
  - abort midway: `cancelled`, and a rerun completes to the same state as a clean import;
  - one malformed record: `failed: 1`, the others are imported;
  - free space below 25 GB on a first import (injected `statfs`): `disk-full`.
- [ ] Implement. Fingerprint is the first 8 bytes of SHA-1 of the raw record; unchanged records skip parsing. Changed ones go to `max(1, cores - 2)` workers in batches of 500 with at most `2 * workers` batches in flight. One writer, one transaction per batch, replacing `release`, `body`, `fts` and `forum` rows together. Progress at most 5 times a second, based on compressed bytes. `limit` runs never write `dump_date`.
- [ ] Run tests: PASS.
- [ ] Benchmark the real dump with `--limit 200000` into the scratch directory. Expected: under 90 s and main RSS under 1.5 GB. If it misses, profile before going on. Commit `feat: import and update from xz dump`.

### Task 5: Search, categories, magnet
**Files:** `src/core/search.ts`, `src/core/categories.ts`, `src/core/magnet.ts`; tests with matching names

**Produces:** `buildMatch(text: string, scope: Scope): string | null`; `class Searcher { constructor(db: DatabaseSync); search(p: SearchParams): SearchResult; details(id: number): ReleaseDetails | null; categories(includeDeleted: boolean): CategoryNode[]; info(): DbInfo }`; `buildTree(forums: { id: number; name: string; count: number }[]): CategoryNode[]`; `buildMagnet(r: { hash: string; title: string; trackerId: number }): string`.

- [ ] Failing search tests: each scope; word forms; words split between title and description match in `both`; last word matches as a prefix; two `forumIds` give the union; an empty `forumIds` means all; each of date, size and name in both directions with `id` as tie-breaker; `"ключ от всех дверей"` in quotes matches those words adjacent and in order, in any word form, and not the same words scattered; a phrase does not span title and description; phrase and loose words combine with AND; an unclosed quote runs to the end of the text; `«»` and `“”` work as quotes; `relevance` ranks a title match above a description-only match, ignores `dir`, and falls back to date, newest first, when there is no text; deleted hidden or included; pages neither overlap nor skip; `C++`, `"`, `AND`, `*`, `-`, `NEAR(` never throw; text without letters or digits behaves as empty.
- [ ] Implement. A quoted phrase becomes one FTS5 phrase of stems. Every other token is quoted; all parts are joined with AND; a last token outside quotes becomes `("stem" OR "raw"*)`. `relevance` is `ORDER BY bm25(fts, 10.0, 1.0), id DESC`. Text searches fill a temp table `hits(pos INTEGER PRIMARY KEY, id)` once per distinct query and page from it; browsing without text uses the sort indexes. Reset the cached query when `PRAGMA data_version` changes.
- [ ] Failing tree tests: names split on the first two ` - ` only, so `Спорт - 🏒 Хоккей - СССР - Канада` has leaf `СССР - Канада`; a two-part forum that is also a parent keeps its own releases in the parent's `forumIds`; parent `forumIds` and `count` include children; sorted with `localeCompare('ru')`. Implement.
- [ ] Failing magnet tests: tracker 1 gives `tr=http%3A%2F%2Fbt.t-ru.org%2Fann%3Fmagnet`; tracker 3 uses `bt3`; tracker 0 has no `tr`; the title is encoded in `dn`. Implement.
- [ ] On the 200k benchmark database `фильм` in `both`, sorted by date, returns page one in under 300 ms. Commit `feat: search, categories and magnet links`.

### Task 6: Processes, IPC and .torrent
**Files:** `src/core/metadata.ts`, `src/main/{ipc,importer-process,query-process,torrent-process}.ts`, `src/preload/index.ts`; tests `tests/metadata.test.ts`, `tests/ipc.test.ts`

**Produces:** `fetchTorrentFile(magnet: string, timeoutMs: number, signal: AbortSignal): Promise<Buffer>`, throwing `MetadataTimeoutError`; and
```ts
window.api: { search(p: SearchParams): Promise<SearchResult>; details(id: number): Promise<ReleaseDetails | null>
  categories(includeDeleted: boolean): Promise<CategoryNode[]>; info(): Promise<DbInfo>
  pickDump(): Promise<string | null>; startImport(path: string, allowOlder: boolean): Promise<ImportOutcome>
  cancelImport(): Promise<void>; onImportProgress(cb: (p: ImportProgress) => void): () => void
  copyMagnet(id: number): Promise<void>; saveTorrent(id: number): Promise<'saved' | 'cancelled' | 'timeout' | 'error'>
  cancelTorrent(id: number): Promise<void>; openTopic(id: number): Promise<void> }
```
- [ ] Failing metadata tests: a local seeder on 127.0.0.1 (DHT and trackers off) yields a file whose infohash equals the magnet's; no peers with 500 ms gives `MetadataTimeoutError`; the client is destroyed either way.
- [ ] Implement with WebTorrent: no file selected, upload limit 0, client destroyed on `metadata`, temporary store removed.
- [ ] Implement processes and IPC. Arguments are validated in main; a second import is rejected while one runs; a crashed process rejects its pending calls and restarts on the next call; quitting aborts the import and waits for the current batch. Database: `app.getPath('userData')/rutracker.db`. `openTopic` opens only `https://rutracker.org/forum/viewtopic.php?t=<id>`.
- [ ] Test argument validation. Run: PASS. Commit `feat: background processes and torrent metadata`.

### Task 7: Interface
**Files:** `src/renderer/{App.tsx,i18n.ts,bbcode.tsx,theme.css,state.ts}`, `src/renderer/components/{CategoryTree,SearchBar,ResultList,Details,ImportDialog,Settings}.tsx`; tests `tests/{i18n,bbcode,state,tree-select}.test.ts(x)`

**Consumes:** `window.api`. Use the frontend-design skill for the visual pass.

- [ ] Failing tests: `ru` and `en` have identical keys, with Russian plurals through `Intl.PluralRules`; BBCode renders `b i u s size color url img spoiler list quote code`, leaves unknown or unclosed tags as text, rejects non-http(s) links and shows images as "load" placeholders; a late response to an older query is ignored; selecting a parent selects its children, partial selection shows as mixed, category search keeps ancestors of matches.
- [ ] Implement three resizable panes: tree with its own search and checkboxes; search box (250 ms debounce), scope switch, removable category chips, sort by date/size/name with direction, sort by relevance (offered only when there is search text), a hint that quotes search for a phrase, deleted toggle, virtualised list in pages of 100; details with description, file tree, **Copy magnet**, **Save .torrent** and a link to the topic.
- [ ] Implement the import flow. Empty database: first-run screen with one "Choose dump file" button. Afterwards an **Update database** button shows the current dump date, accepts a newer file by dialog or drag and drop, runs in a slim progress bar with time left and cancel, and ends with added/updated/unchanged counts and refreshed results. `older-dump` asks for confirmation; other errors have their own text.
- [ ] States: no results, torrent search with cancel, 60 s timeout offering the magnet instead.
- [ ] Language follows the system, switchable in settings and remembered. Light and dark follow the system. Keys: Cmd/Ctrl+F focuses search, arrows move through results, Esc clears.
- [ ] Run tests, then check both languages and themes in the app with screenshots. Commit `feat: user interface`.

### Task 8: Full run and packaging
**Files:** `electron-builder.yml`, `README.md`, `AGENTS.md`

- [ ] Import the full dump through the UI. Expected: 2,872,683 processed, 92,195 deleted; record time and database size in the README; searching works during the import.
- [ ] Run the update with the same file. Expected: everything unchanged; record the time.
- [ ] On the full database the first page of `фильм` (by date and by relevance), `"ключ от"`, `ключ от всех дверей` and an unfiltered list sorted by name each appear in under 2 s. If not, profile and fix.
- [ ] Copy a magnet link and save a `.torrent` for one live release the user agrees to.
- [ ] `npm run dist` builds an unsigned macOS arm64 app; it starts and opens the database. Commit `chore: package app`.
