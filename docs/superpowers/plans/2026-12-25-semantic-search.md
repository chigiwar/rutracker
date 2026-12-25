# Semantic Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "By meaning" search over titles and descriptions, in Russian and English, with a local embedding model.

**Architecture:** A new utility process, `semantic-process`, owns the model, background indexing and vector search. The index lives in `rutracker.db`, in tables that schema version 2 adds; version 1 databases are upgraded in place when opened. Indexing is suspended while the app imports, and its write transactions are short, so an import from the command line can run beside it. Search scans 1-bit codes held in memory, then re-scores the best candidates with int8 vectors from disk; no native vector extension is needed.

**Tech Stack:** existing stack, plus `@huggingface/tokenizers` and one inference runtime chosen in Task 1 (default `onnxruntime-node`; alternative `node-llama-cpp`).

**Spec:** `docs/superpowers/specs/2026-12-25-semantic-search-design.md`

## Global Constraints
- Work on branch `feat/semantic-search`. `npm run typecheck` and `npx vitest run` pass before every commit; run them at the same time.
- Embedding and vector search never run on the Electron main or renderer thread.
- `src/core` files that scripts or tests load use `.ts` import extensions and erasable TypeScript only.
- Every UI string exists in Russian and English. Snippets are rendered as plain text, never HTML.
- 200 results at most; chunks up to 1,000 characters, at most 8 per release.
- The feature is off until the user turns it on. After the download nothing goes to the network.
- Models, databases and release texts never go into git.
- Never write to the user's real database. Try the app with `--user-data-dir=<absolute path>` and a clone made with `cp -c`.
- A measuring script takes about a minute. Speed measurements run one at a time: parallel ones distort each other.

## Changes after Task 1 (they override the tasks below)
- The spec's section "Decided after the measurements" holds. Model and text are fixed.
- `src/core/semantic/passage.ts` replaces `chunks.ts`: `excerpt(content: string): string` (up to `MAX_EXCERPT = 500`) and `passage(title: string, forum: string, content: string): string`.
- One vector for a release. No `Kind`, no `ord`: `Entry = { id, fingerprint, vector: Float32Array }`, `Block = { no, ids, ns, bits }`, `semantic_release(id, fingerprint, n)`, `semantic_vec(n, id, v)`, `semantic_block(no, ids, ns, bits)`.
- Search by meaning ignores `scope`; the interface hides the choice while it is on. The snippet is the release's excerpt and is shown for every row. Tests about scopes and chunk counts fall away.
- `Embedder` is implemented over `llama-server` (`src/core/semantic/embedder.ts`): `openEmbedder({ server, model, spec })` starts it on a Unix socket in a new private temporary folder, waits for `/health`, and `close()` ends it. If the server dies, pending and later calls reject. It must not outlive the app, even after a crash.
- `scripts/fetch-llama.mjs` downloads the pinned release into `vendor/llama/` (git-ignored) and checks its SHA-256. `make app` and `npm run dist` run it; electron-builder copies it to `Resources/llama`. No new npm dependency.

## Review Focus
1. The app is quit or crashes in the middle of indexing: no release is lost or indexed twice (Task 3).
2. A release changes in an update: its old text is no longer found (Task 3).
3. A narrow category that holds none of the globally closest releases still gives results (Task 4).
4. The download is cut off or altered: the file is never loaded, and trying again works (Task 5).
5. `make import` replaces the database file: the index of unchanged releases survives (Task 3).
6. An empty, symbols-only or 500-character query, or a release with an empty description: no error (Tasks 2 and 4).

## File Structure
```
src/core/semantic/chunks.ts      description -> plot -> chunks
src/core/semantic/codes.ts       int8 and 1-bit codes, scan, dot product
src/core/semantic/model.json     chosen model: files, hashes, prefixes, mean vector
src/core/semantic/embedder.ts    Embedder interface and its implementation
src/core/semantic/store.ts       the index tables in rutracker.db
src/core/semantic/indexer.ts     the background loop
src/core/semantic/searcher.ts    query -> 200 rows
src/core/semantic/download.ts    model files, verified
src/main/semantic-process.ts     utility process
src/renderer/useSemantic.ts      status for the UI
scripts/semantic-bench.ts        speed and quality measurements
```

---

### Task 1: Chunks, then choose the model (stops for the user)

**Files:** Create `src/core/semantic/chunks.ts`, `tests/chunks.test.ts`, `scripts/semantic-bench.ts`, `scripts/semantic-queries.json`, `src/core/semantic/model.json`

**Interfaces — produces:**
```ts
export const MAX_CHUNK = 1000, OVERLAP = 100, MAX_CHUNKS = 8
/** Plain-text chunks of the plot, or one chunk of the cleaned beginning. Empty if there is no text. */
export function chunkDescription(content: string): string[]
/** What the model gets for a chunk. */
export const passage = (title: string, chunk: string) => `${title}\n${chunk}`
```
`model.json`: `{ id, dims, maxTokens, pooling: 'mean' | 'cls', queryPrefix, passagePrefix, mean: number[], indexBytes, files: { name, url, bytes, sha256 }[] }`. URLs contain a commit hash, not `main`.

- [ ] **Step 1: Write failing tests** in `tests/chunks.test.ts`:
  - `[b]Жанр[/b]: драма\n[b]Описание[/b]: Герой живёт один день.\n[b]Видео[/b]: XviD, 720x400` gives one chunk that contains `драма` and `Герой живёт один день.` and not `XviD`.
  - The same with `Genre` / `Description` / `Video`, and with the colon inside the bold tag.
  - Without a plot heading: exactly one chunk, at most `MAX_CHUNK` long, without URLs or tags.
  - A plot of 3,000 characters in sentences: each chunk is at most 1,000, none starts or ends inside a word, neighbours share text, every sentence is in some chunk.
  - One 5,000-character word, and a 100,000-character plot: at most 8 chunks, each at most 1,000.
  - `''` and `[img]http://x/y.jpg[/img]` give `[]`.
- [ ] **Step 2: Run** `npx vitest run tests/chunks.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Find headings in the BBCode before stripping, then use `stripBbcode` from `src/core/text.ts`. Plot headings: описание, сюжет, о фильме, аннотация, содержание, краткое содержание, об игре, о книге, description, plot, about, overview. The plot ends at the next bold heading with a colon or at `[spoiler`. Prefix the first chunk with the genre.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Write `scripts/semantic-queries.json`:** 40 entries `{ query, lang, id }`. Pick releases from the user's database with varied categories and describe each from its plot without words from its title: 10 Russian and 10 English queries for descriptions in the same language, 20 across languages. If English descriptions are too few, say so in the report.
- [ ] **Step 6: Write `scripts/semantic-bench.ts`** `<db> --model <name> --runtime <name>`: opens the database read-only, takes 3,000 releases (the 40 answers and random others), and prints passages per second, recall@10 and MRR by language pair, and peak memory. Stop embedding for the speed figure after 40 s.
- [ ] **Step 7: Measure, one run at a time.** Models: `multilingual-e5-small`, `USER2-small`, `EmbeddingGemma-300m` cut to 256 dimensions; skip one that has no usable public file and report that. Runtimes: `onnxruntime-node` on CPU with int8, on CoreML and on WebGPU; `node-llama-cpp` on Metal. Try every runtime with e5-small, then the fastest with the other models.
- [ ] **Step 8: For the best candidate** also print how many of the exact top 200 survive "1-bit scan, best 4,000, int8 re-score", with the mean subtracted before taking bits. Required: at least 95%. On 3,000 vectors a 4,000 cut proves nothing, so use a cut in the same proportion as 4,000 of 6 M, but not below 200, and say in the report that this is an approximation. Task 7 checks it at full size.
- [ ] **Step 9: Report to the user and wait:** a table of the results, projected hours for ~6 M passages, download and index size, and a recommendation. If the time is too long, offer cuts, such as titles and one chunk only, or chosen categories.
- [ ] **Step 10: Write `model.json`** for the approved model, with the mean over the sample. Install only the approved runtime as a dependency. Commit: `feat: description chunks and the choice of an embedding model`.

### Task 2: Codes and the embedder

**Files:** Create `src/core/semantic/codes.ts`, `src/core/semantic/embedder.ts`, `tests/codes.test.ts`, `tests/fixtures/embedder.ts`

**Interfaces — produces:**
```ts
export function toInt8(v: Float32Array): Int8Array               // scaled by the vector's own maximum
export function cosine(a: Float32Array, b: Int8Array): number    // normalises b
export function toBits(v: Float32Array, mean: ArrayLike<number>): Uint32Array  // bit = v[i] > mean[i]
/** Positions of the `k` codes closest to `query` for which `keep` is true. */
export function scanBits(codes: Uint32Array, query: Uint32Array, k: number, keep: (pos: number) => boolean): Uint32Array

export interface Embedder {
  readonly dims: number
  /** One normalised vector per text, row after row. */
  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array>
  close(): Promise<void>
}
export function openEmbedder(dir: string, model: Model): Promise<Embedder>
```
`tests/fixtures/embedder.ts` exports `fakeEmbedder(synonyms?: Record<string, string>): Embedder`: 64 dimensions, each stemmed word hashed to one of them, synonyms mapped first. Later tests use it, so none needs a model.

- [ ] **Step 1: Write failing tests:** `cosine(v, toInt8(v)) > 0.999` for random `v`; `scanBits` returns the same set as sorting by Hamming distance over 10,000 random codes, for `k` of 1, 50 and 20,000; it honours `keep`; zero vectors give no NaN.
- [ ] **Step 2: Run** `npx vitest run tests/codes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Select by a histogram of distances (0..dims), not by sorting. Texts longer than `maxTokens` are truncated by the tokenizer; batches are sorted by length to limit padding.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Check the real embedder** in a test that is skipped unless `SEMANTIC_MODEL_DIR` is set: «человек проживает один и тот же день» is closer to `a man relives the same day` than to `lossless jazz collection`; `''` and 500 emoji give finite vectors. Run it once with the variable set.
- [ ] **Step 6: Commit** `feat: embedder and vector codes`.

### Task 3: Store and indexer

**Files:** Create `src/core/semantic/store.ts`, `src/core/semantic/indexer.ts`, `tests/semantic-index.test.ts`; modify `src/core/schema.ts`, `src/core/importer.ts`, `src/core/search.ts`, `scripts/make-db.ts`, `tests/schema.test.ts`, `tests/search.test.ts`

**Interfaces — consumes:** `chunkDescription`, `passage`, `Embedder`, `toInt8`, `toBits`. **Produces:**
```ts
export type Kind = 0 | 1 // title, text
export type Block = { no: number; kind: Kind; ids: Int32Array; ns: Uint32Array; bits: Uint32Array }
export type Entry = { id: number; fingerprint: Uint8Array; vectors: Float32Array[] } // title first, then chunks
export class SemanticStore {
  constructor(db: DatabaseSync, model: Model)       // a connection opened with 'rw'
  put(entries: Entry[]): void                       // one transaction, one block per kind
  fingerprints(ids: number[]): Map<number, Uint8Array>
  blocksAfter(no: number): Block[]
  vector(n: number): { id: number; ord: number; v: Int8Array } | undefined
  count(): number
  get running(): boolean; set running(on: boolean)  // survives a restart
}
/** Copies the index of the database at `fromPath` into `db`, whose own is empty: only releases that `db` has with the same fingerprint. */
export function carryIndex(db: DatabaseSync, fromPath: string): void
/** Indexes everything that is missing or changed, newest first. Resolves when done or aborted. */
export function runIndexer(o: { db: DatabaseSync; store: SemanticStore; embedder: Embedder; signal: AbortSignal
  batch?: number; onProgress(p: { indexed: number; total: number }): void }): Promise<void>
```
Schema version 2 adds these to a new database and to one of version 1:
```sql
CREATE TABLE semantic_release(id INTEGER PRIMARY KEY, fingerprint BLOB NOT NULL, first_n INTEGER NOT NULL, count INTEGER NOT NULL);
CREATE TABLE semantic_vec(n INTEGER PRIMARY KEY, id INTEGER NOT NULL, ord INTEGER NOT NULL, v BLOB NOT NULL);
CREATE TABLE semantic_block(no INTEGER PRIMARY KEY, kind INTEGER NOT NULL, ids BLOB NOT NULL, ns BLOB NOT NULL, bits BLOB NOT NULL);
```
The existing `meta` table holds `semantic_model`, `semantic_running`, `semantic_next_n`, and `releases_revision`, which the importer raises in every transaction that changes releases. `n` comes from `semantic_next_n` and is never reused. Replacing a release deletes its `semantic_vec` rows; its old bits stay in their block and are ignored because `vector(n)` finds nothing.

- [ ] **Step 1: Write failing tests**, with databases made by `runImport` from `dumpXz` fixtures and `fakeEmbedder`:
  - 30 releases, batch 8: `count()` is 30; each has `1 + chunks` vectors; the highest ids come first.
  - Abort after the second batch, reopen the store, run again: 30 indexed, no release has vectors twice.
  - An embedder that throws in batch 2: the promise rejects, batch 1 is kept.
  - Import a second dump with one release changed and one added: exactly 2 are embedded, and the old `n` of the changed one gives `undefined`.
  - A release with an empty description has only a title vector.
  - Opening a store made with another model id empties it and keeps `running`.
  - `openDb(path, 'rw')` upgrades a version 1 database: its releases and word search are intact, `user_version` is 2. Two processes that open it at once both succeed. `'ro'` on version 1 throws.
  - `carryIndex` into a new database made from a dump with one release changed: only that one is embedded again. From a version 1 database it copies nothing and does not throw. Releases that the target lacks are not counted by `count()` and have no vectors. Interrupted halfway, it leaves the target's index empty.
  - Indexing a batch does not make `Searcher` forget its cached counts; an import does.
- [ ] **Step 2: Run** `npx vitest run tests/semantic-index.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Page through `release` by descending id in short statements, so that a running import can reuse its WAL. `synchronous = NORMAL` on the indexer's connection. Embed outside the transaction, so that the write lock is held only for the inserts. Default batch: 256 releases. `Searcher` drops its caches when `releases_revision` changes instead of on every `data_version` change. In `make-db.ts --fresh`, call `carryIndex` after the import and before the swap, from the current database if there is one, and wait until no program has it open first.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Try the upgrade** on a `cp -c` clone of the real database: it takes seconds, and a word search still works.
- [ ] **Step 6: Commit** `feat: semantic index and its background indexer`.

### Task 4: Searcher

**Files:** Create `src/core/semantic/searcher.ts`, `tests/semantic-search.test.ts`; modify `src/shared/types.ts`

**Interfaces — produces:**
```ts
// types.ts
SearchParams gains `mode: 'words' | 'meaning'`; ReleaseRow gains `snippet?: string`
// searcher.ts
export const MAX_RESULTS = 200
export class SemanticSearcher {
  constructor(db: DatabaseSync, store: SemanticStore, model: Model)
  search(p: SearchParams, embedder: Embedder): Promise<SearchResult>
}
```

- [ ] **Step 1: Write failing tests** with `fakeEmbedder` and synonyms:
  - A query made of synonyms only finds the release; a match in a description gives a `snippet` with that chunk's text; a match in a title gives none.
  - Scope `title` ignores descriptions, `content` ignores titles, `both` uses both.
  - 300 matching releases give `total` 200, each id once; pages at offset 0 and 100 do not overlap.
  - 5,000 close releases in forum 1 and 3 distant ones in forum 2: with `forumIds: [2]` all 3 are returned.
  - Deleted releases appear only with `includeDeleted`.
  - Sorts `date`, `size` and `name` reorder the same 200 ids, in both directions.
  - Releases indexed after the first search are found by the next one; a changed release is not found by its old text.
  - `'!!!'` and 500 characters do not throw. (Empty text never gets here, see Task 5.)
- [ ] **Step 2: Run** `npx vitest run tests/semantic-search.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep bits, ids and ns of each kind in growing typed arrays and load `blocksAfter(last)` before a search at offset 0. Keep forum and deleted flag by release id in typed arrays, reloaded when `releases_revision` changes, and filter inside `scanBits`. Re-score the best 8,000, take 200, cache them for later pages. Make snippets by running `chunkDescription` on the stored body, only for the requested page.
- [ ] **Step 4: Run** the tests, and fix the `SearchParams` literals that `npm run typecheck` reports by adding `mode: 'words'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: search by meaning`.

### Task 5: Download, process and IPC

**Files:** Create `src/core/semantic/download.ts`, `src/main/semantic-process.ts`, `tests/semantic-download.test.ts`; modify `src/shared/types.ts`, `src/shared/api.ts`, `src/preload/index.ts`, `src/main/ipc.ts`, `src/main/index.ts`, `electron.vite.config.ts`, `tests/ipc.test.ts`

**Interfaces — produces:**
```ts
export type SemanticError = 'network' | 'bad-file' | 'disk-full' | 'model' | 'unknown'
export type SemanticStatus = {
  phase: 'off' | 'downloading' | 'indexing' | 'paused' | 'waiting' | 'ready' | 'failed' // waiting: an import runs
  indexed: number; total: number; secondsLeft: number | null
  downloadedBytes: number; downloadBytes: number; indexBytes: number; error: SemanticError | null }
// Api
semanticStatus(): Promise<SemanticStatus>
semanticStart(): Promise<void>   // turns it on, continues after a pause, tries again after a failure
semanticPause(): Promise<void>
onSemanticStatus(cb: (s: SemanticStatus) => void): () => void
// download.ts
export function downloadModel(o: { model: Model; dir: string; signal: AbortSignal; fetch?: typeof fetch
  onProgress(bytes: number): void }): Promise<void>
```

- [ ] **Step 1: Write failing download tests** against a local `http` server: files arrive and match; a wrong hash rejects with `bad-file` and leaves nothing loadable; a connection cut halfway rejects with `network`, and a second call succeeds; files already verified are not fetched again; abort removes the `.part` file.
- [ ] **Step 2: Write failing IPC tests** in `tests/ipc.test.ts`:
  - `mode: 'meaning'` with text goes to `semantic-process`; with blank text, or `mode: 'words'`, to `query-process`. An unknown mode gives `bad-argument`.
  - A newer semantic search supersedes a waiting one, as for word search.
  - Starting an import calls `suspend` on the process, and its end calls `resume`, also after an error.
  - With a bundled database that has an index: it is carried into a database that has releases and no index, and never into one that has an index. Releases stay as they were. Without a bundled database nothing happens.
  - If `semantic-process` exits, a word search still works, and the status becomes `failed`.
- [ ] **Step 3: Run** both files. Expected: FAIL.
- [ ] **Step 4: Implement the download:** stream to `<name>.part`, hash on the way, rename only when size and hash match. Files go to `<userData>/models/<model id>/`.
- [ ] **Step 5: Implement `semantic-process`**, given the path of `rutracker.db`, with methods `status`, `start`, `pause`, `suspend`, `resume`, `search`. At its start, if the index is empty and `<resourcesPath>/rutracker.db` has one, it calls `carryIndex`; a failure is logged and leaves the index empty. The bundled file is opened read-only and never upgraded. It opens the model only for indexing or a search. Before the download it requires free space for the model and the index, else `disk-full`. If `store.running` is set, main calls `start` once the window has loaded. Status events at most every 500 ms; `secondsLeft` from the speed of the last minute. Hold a `powerSaveBlocker` while indexing, as imports do.
- [ ] **Step 6: Run** the tests. Expected: PASS. **Commit** `feat: semantic process, model download and IPC`.

### Task 6: Interface

**Files:** Create `src/renderer/useSemantic.ts`, `tests/semantic-ui.test.tsx`; modify `App.tsx`, `state.ts`, `i18n.ts`, `theme.css`, `components/SearchBar.tsx`, `components/Settings.tsx`, `components/ResultList.tsx` in `src/renderer/`

**Interfaces — consumes:** the API of Task 5. **Produces:** `useSemantic(): SemanticStatus | null`.

Copy (ru / en):

| Key | Russian | English |
|---|---|---|
| `byMeaning` | По смыслу | By meaning |
| `semanticIntro` | Ищет по смыслу, даже если слова другие. Модель ({model}) скачивается один раз с huggingface.co, индекс займёт около {index}. Запросы не покидают компьютер. | Finds releases by meaning, even in other words. The model ({model}) is downloaded once from huggingface.co; the index takes about {index}. Queries never leave this computer. |
| `semanticEnable` | Скачать и включить | Download and turn on |
| `semanticIndexing` | Проиндексировано {percent} | {percent} indexed |
| `semanticPartial` | Поиск идёт по {percent} раздач: индекс ещё строится | Searching {percent} of releases: the index is still being built |
| `semanticPause` / `semanticResume` | Приостановить / Продолжить | Pause / Resume |
| `semanticWaiting` | Продолжится после импорта | Continues after the import |
| `semanticNetwork` | Не удалось скачать модель. Проверьте подключение. | Could not download the model. Check your connection. |
| `semanticBadFile` | Файл модели повреждён. Скачайте ещё раз. | The model file is damaged. Download it again. |
| `semanticDiskFull` | Не хватает места на диске. | Not enough disk space. |
| `semanticModel` | Не удалось запустить модель. | Could not start the model. |
| `semanticUnknown` | Индексация прервалась. | Indexing stopped. |

- [ ] **Step 1: Write failing tests:**
  - While the phase is `off`, pressing "By meaning" opens the settings popover and the mode stays `words`. With any indexed release it switches the mode.
  - In meaning mode the sort starts as `relevance` and is kept apart from the word search's sort: switching back restores the old one.
  - A `snippet` containing `<img src=x>` is shown as text.
  - Each phase and each error shows its text and the right button in both languages.
  - The partial note shows only in meaning mode with `indexed < total`.
  - The "as a phrase" button is hidden in meaning mode.
- [ ] **Step 2: Run** `npx vitest run tests/semantic-ui.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** The switch is a button with `aria-pressed` inside the search field. Rows in meaning mode are 64 px high with the snippet on a third line, cut with an ellipsis; `VirtualList` already takes `rowHeight`. Remember the mode with `prefs`. The settings popover gets a section with intro, progress, time left and the button.
- [ ] **Step 4: Run** the tests. Expected: PASS. **Commit** `feat: search by meaning in the interface`.

### Task 7: Real data, package, docs

**Files:** Modify `electron-builder.yml`, `AGENTS.md`, `README.md`

- [ ] **Step 1: Package.** Unpack the runtime's native files, including `.dylib`, from the asar, and leave out binaries for other systems. Run `make app`, then start the packaged app with a separate `--user-data-dir` holding a clone of the database. Expected: the model downloads and loads, and indexing progresses.
- [ ] **Step 2: Try it** in that app: pause, quit and restart in the middle, search while indexing, both languages, both themes, and start an import during indexing.
- [ ] **Step 3: Measure at full size.** Fill a new database with 6 M random codes and vectors in the scratchpad (about 3 GB; delete it afterwards) and time the first and later searches. Target: under 1 s once loaded, memory of the process under 1 GB. Repeat the check of Task 1 Step 8 on the real partial index with the real cut of 8,000. Report misses to the user.
- [ ] **Step 4: Update docs:** status, the new process, schema version 2, `models/`, the bench script, and that `make app-full` includes the semantic index but not the model.
- [ ] **Step 5: Commit** `docs: search by meaning`. Then ask the user before starting the full index on their real database.
