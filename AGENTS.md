# AGENTS.md

Desktop app for browsing and searching a local RuTracker dump.
Stack: Electron, React, TypeScript, SQLite (FTS5).

Status: design approved, no application code yet. Add build, run and test commands here
once they exist.

Design: `docs/superpowers/specs/2026-12-07-rutracker-browser-design.md`. Read it first.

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
