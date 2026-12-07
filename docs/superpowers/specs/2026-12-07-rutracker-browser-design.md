# RuTracker Browser: design

Status: approved by the user on 2026-12-07.

## Intent
Desktop app to browse and search a local copy of the unofficial RuTracker dump
(`rutracker-YYYYMMDD.xml.xz`). Modern, pleasant, minimalist UI in Russian and English.

## Goals (decided by the user)
- Import the `.xml.xz` dump into SQLite from the UI.
- Update the existing database from a newer dump file, from the UI. Mandatory scenario.
- Full-text search over titles and/or descriptions, including phrase search.
- Category tree: searchable, filterable, several categories selected at once.
- Sort by publication date, size, name, and relevance of the match.
- Copy a magnet link.
- Save a `.torrent` built from metadata fetched from peers via the magnet link.

## Non-goals
- Seeder counts and sorting by seeders: the dump has no such data.
- Downloading torrent content; logging in to rutracker.

## Constraints
- Dump 20261128: 4.28 GB compressed, 31.8 GB of XML, 963 xz blocks. Never unpack it
  to disk or load it into memory.
- A `.torrent` cannot be generated from the dump alone: it has no piece hashes.
- Development machine: macOS arm64, 8 cores, 16 GB RAM, Node 26.

## Approaches
- **Shell:** Electron + React + TypeScript (picked) over React Native, which is a weaker
  fit for desktop and a multi-gigabyte local SQLite database.
- **.torrent:** metadata from peers (picked; needs a live peer, exposes the user's IP to
  peers and trackers) over downloading from rutracker (needs login) and magnet only.

## Behaviour
- **Import/update:** one streaming pipeline in a background process, with progress and
  cancel. Upsert by topic id; unchanged records are skipped. An interrupted run leaves a
  usable database and can be run again. Search keeps working during an update.
- **Deleted releases** (`<del/>`): stored, hidden by default, with a toggle.
- **Search:** scope is titles, descriptions or both; Russian and English word forms match.
- **Phrases:** words in quotes must be adjacent and in order; word forms still match.
- **Sort:** date (default, newest first), size, name, in both directions; relevance when there
  is search text, with title matches weighing more than description matches.
- **Layout:** category tree | search, chips and results | details (description, files, actions).
- **.torrent:** fetch metadata only, verify it against the infohash, then save. After a
  60 s timeout, offer the magnet link instead.
- **Themes:** light and dark, following the system.

## Builder's calls (not discussed with the user)
- Descriptions and file lists are stored compressed.
- Topics missing from a newer dump are kept; only `<del/>` marks deletion.
- An older dump than the current one is refused unless the user confirms.
- Remote images in descriptions are not loaded until the user asks.
- `tracker_id` 0 is undocumented; its count equals the number of deleted releases (92,195).
  Emit a magnet without a tracker.
- The index stores word positions for phrase search, at a cost of about 2-3 GB.
