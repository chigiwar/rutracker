# AGENTS.md

Desktop app for browsing and searching a local RuTracker dump.
Stack: Electron, React, TypeScript, SQLite (FTS5).

Status: working app. Import, update, search, details, magnet links, `.torrent` from peers and a macOS
arm64 package are done. The live check of `.torrent` saving against real peers is pending. The package
was run on macOS only; Windows and Linux are untested.

## Commands
- `npm install` (install scripts are blocked; if the Electron binary is missing run
  `node node_modules/electron/install.js`)
- `npm run dev`: start the app with hot reload
- `npm run build`: build main, preload and renderer into `out/`
- `npm run typecheck`: main, preload, renderer, core and tests
- `npm test` (or `npx vitest run`): unit tests
- `npm run import -- <dump.xml.xz> <db> [--limit N]`: import without the app, with statistics
- `make import [DUMP=<path>] [DB=<path>]`: new database from a dump, swapped in when complete.
  `make update`: the same dump into the existing database. Both use `scripts/make-db.ts`; the default
  `DB` is the user's real one, in Electron's `userData` for macOS or Linux
- `npm run fetch-llama`: download `llama-server` for the search by meaning into `vendor/llama/<os-arch>`
  (pinned, checked by SHA-256; macOS arm64 and Linux x64). `make app`, `make linux` and `npm run dist` run
  it; `npm run dev` needs it once. The Linux one uses the processor only and needs `libgomp1`
- `npm run dist`: build, then package a macOS arm64 app and dmg into `release/` (`electron-builder.yml`).
  There is no certificate: `scripts/adhoc-sign.mjs` gives the app an ad-hoc signature
- `make app`, `make dmg`: package with an empty database. `make app-full`, `make dmg-full [DB=<path>]`:
  with a database in the app's `Resources`, which `src/core/seed.ts` copies to the data folder on the
  first start. Copy databases with `cp -c`: Node cannot clone files on macOS
- Linux: `npm run fetch-llama && npm run build && npx electron-builder --linux dir` gives `release/linux-unpacked/`. On Ubuntu
  24.04+ Electron aborts with a `chrome-sandbox` error unless an AppArmor profile with `userns` covers
  its binary (both `node_modules/electron/dist/electron` and the packaged one). Never use `--no-sandbox`
- `make linux`: the same build. `make linux-install`: a launcher for it in the app menu, on the desktop and
  in the GNOME dock; `make linux-uninstall` removes it. The launcher runs `release/linux-unpacked/` in place

Only packages that main-process code loads at run time belong in `dependencies`: these get packaged.
To try the app without touching the real database, start it with `--user-data-dir=<absolute path>`.

Node runs `scripts/` and the import worker straight from source in tests, so `src/core` files they
load import each other with the `.ts` extension and use only erasable TypeScript syntax.

Design: `docs/superpowers/specs/2026-12-07-rutracker-browser-design.md`. Read it first.
Search by meaning: `docs/superpowers/specs/2026-12-25-semantic-search-design.md`. Its code is in
`src/core/semantic/`, run by `src/main/semantic-process.ts`. The index is in the database (`semantic_*`
tables, schema version 2). Changing the model, or the text in `passage.ts`, needs a new `id` in
`model.json`, which deletes every index: indexing takes 13-26 hours.

## Rules
- The dump is about 32 GB of XML. Always stream it; never unpack it to disk or buffer it whole.
- Import and SQLite queries never run on the Electron main or renderer thread.
- Initial import and update from a newer file are the same pipeline: upsert by topic id.
- Dump content is untrusted. Never render it as raw HTML. Keep `contextIsolation` and
  `sandbox` on and `nodeIntegration` off.
- Every UI string exists in both Russian and English.
- Dumps, databases and `.torrent` files never go into git. Tests use small fixtures.

## Dump format
```xml
<torrent id="TOPIC_ID" registred_at="Y.m.d H:i:s" unixts="UNIX_TS" size="BYTES">
 <title>…</title>
 <torrent hash="INFOHASH" tracker_id="N"/>
 <forum id="FORUM_ID">Category - Subcategory - Forum</forum>
 <del/>
 <content>BBCode</content>
 <dir name="…"><file size="BYTES" name="…"/></dir>
 <old hash="…" time="…" unixts="…">old title</old>
 <dup p="PERCENT" id="TOPIC_ID">title</dup>
</torrent>
```
- The attribute really is spelled `registred_at`. A `<torrent>` is nested in `<torrent>`.
- `del`, `dir`, `file`, `old` and `dup` are optional. `dir` nests; a single-file release
  has `file` directly under `torrent`.
- Tracker 1 is `http://bt.t-ru.org/ann?magnet`, tracker N is `http://btN.t-ru.org/ann?magnet`.
  `tracker_id="0"` also occurs: no tracker.
- Forum names may contain ` - ` themselves, so splitting them into a tree is ambiguous.
