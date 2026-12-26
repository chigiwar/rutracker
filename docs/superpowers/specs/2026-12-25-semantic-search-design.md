# Semantic search: design

Status: approach and design approved by the user in conversation on 2026-12-25.
Extends `2026-12-07-rutracker-browser-design.md`; its constraints still hold.

## Intent
Find releases by meaning, in titles and descriptions, with an embedding model that runs on the
user's computer. Queries and releases may be in Russian or English, in any combination.
Assumed purpose (the builder's reading, not corrected by the user): finding something whose name
one does not remember, such as "a film where the hero lives the same day again and again".

## Goals
- A separate "By meaning" switch next to the search field. The word search does not change.
- Scope (titles, descriptions, both), categories and the deleted toggle work as in the word search.
- Long descriptions are cut into chunks by rules.
- Indexing runs in the background, with progress and pause, and continues after a restart. The part
  that is ready can be searched.
- After a database update only new and changed releases are indexed.
- After the model is downloaded, everything works offline. Queries never leave the computer.

## Non-goals
- An LLM for cutting or summarising texts, or for rewriting queries. The latter may be
  reconsidered if search quality is not enough.
- Mixing both kinds of search in one list.
- Semantic search over file lists.

## Measured on the user's database (2026-12-25)
2,872,683 releases, 92,195 of them deleted. Random sample of 4,000 that are not deleted, chunks of
up to 1,000 characters:

| Indexed text | Chunks per release | Vectors, with titles | Index at 384 bytes each |
|---|---|---|---|
| Whole description | 4.0 | ~14.5 M | ~5.6 GB |
| Plot section only | 1.2 (83% fit in one) | ~6 M | ~2.3 GB |

A simple rule found a plot section in 54% of releases. The second row counts one chunk for each of
the others. Indexing speed on the development machine (M1, 16 GB) is not measured yet.

## Approaches
- **Cutting:** rules (picked) over a local LLM. At even 1 s per release an LLM needs about 33 days
  for the whole database, and it can distort the text.
- **Text:** plot section, else the cleaned beginning (picked), over the whole description, which
  is mostly codecs, links and track lists and makes the index more than twice as large.
- **Storage:** inside `rutracker.db` (picked by the user, for simpler upkeep: one file to copy, bundle
  and delete) over a separate file beside it. The user accepts a full import for this, but adding
  empty tables to an existing database is enough.
- **UI:** separate switch (picked) over always mixing the two searches, which would put merely
  similar releases among exact matches and make the total meaningless.

## Behaviour
- **Text preparation:** strip BBCode and links. Take the genre and the plot section; without a plot
  section, take the beginning of the cleaned text as one chunk. Drop technical fields.
- **Chunks:** up to about 1,000 characters, cut at paragraphs, then sentences, with a small overlap,
  at most 8 per release. Each is embedded together with the title. Titles also get a vector of
  their own, which the title scope uses.
- **Results:** the 200 closest releases, most similar first; they can be re-sorted by date, size and
  name. A release appears once, by its best chunk, and that chunk is shown under the title as
  plain text.
- **Filters:** categories and the deleted toggle apply before the 200 are picked, not after.
- **Turning on:** in the settings, off by default. The model is downloaded once, from a pinned
  address, and checked against a pinned hash. The download size and index size are shown first.
- **Incomplete index:** the UI says what share is indexed when results come from a part.
- **Failures:** no network, a bad hash, a full disk and a model that does not load each get a message
  in both languages. The word search keeps working in every case.

## Constraints
- Embedding and vector search never run on the Electron main or renderer thread.
- An import and indexing must not block each other's writes for long.
- Existing 18 GB databases are upgraded in place, by adding tables; no new import.
- `make import` builds a new database file. It must carry the index over, or hours of work are lost.
- A filled build (`make app-full`) installed over an app that already has releases keeps that
  database, and carries the bundled index into it if it has none (approved by the user).
- Every UI string exists in Russian and English. Descriptions are never rendered as raw HTML.
- Native packages must load in the packaged, ad-hoc signed macOS arm64 app.

## First step: measure, then commit to a model
Compare 2-3 models on a small sample of the user's releases: speed on this machine, and quality on
Russian, English and cross-language queries. Starting candidate: multilingual-e5-small (118 M
parameters, 384 dimensions). Report the projected time for the full index to the user before
building on the choice; if it is too long, the user decides what to cut.

## Left to the builder
- The runtime for the model and the vector search method, chosen by the measurements.
- Exact chunk size and overlap, and the list of plot and technical headings.

## Decided after the measurements (approved by the user on 2026-12-25)
These replace what the sections above say on the same points.
- **Model:** `hotchpotch/bekko-embedding-v1-a25m` (MIT, 384 dimensions, 253 MB, F16 GGUF). On 1,500
  releases it found the wanted one among the first 10 for 97% of 40 queries, like EmbeddingGemma-300M,
  in less than half the time. USER2-small found 72%, multilingual-e5-small 50%.
- **Text:** one passage for a release: title, the last two parts of the forum name, and up to 500
  characters of genre and plot, else of the cleaned beginning. More chunks found no more in the test
  and take longer. Projected time for the whole database on the M1: 18-26 hours. Index: about 1.3 GB.
- **Scope:** titles and descriptions share a vector, so search by meaning has no choice of scope.
  Details deep in a long description are not found.
- **Runtime:** the official `llama-server` of llama.cpp as a child process, because the Node library
  embeds one text at a time. It listens on a Unix socket only, never on a network port.
  Linux x64 gets the build for processors only, which starts without graphics drivers. Its vectors equal
  those of the Mac, so an index can be copied between the two.
