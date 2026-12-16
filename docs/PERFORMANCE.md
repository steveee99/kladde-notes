# Performance with large vaults

Kladde should stay quick with vaults of thousands of notes, as an import from Obsidian brings them. This page describes
the benchmarks from issue #64 and records their numbers, so later changes can be compared against them.

## Benchmarks

Both use the same generated vault (`e2e/fixtures/largeVault.mjs`): by default **5,000 notes, 20,000 `[[links]]` and
10,000 tasks** in a PARA-like folder tree, with frontmatter, tags and some plain-text mentions. It is deterministic, so
runs are comparable.

```bash
npm run build
npm run bench        # shared logic in Node: link index, mentions, graph, tasks, search, queries
npm run bench:e2e    # in the browser (Playwright, Chromium): sync, start, typing, search, task page, graph
```

`npm run bench -- --notes 10000 --links 40000 --tasks 20000 --runs 9 --json` changes the size; `BENCH_NOTES=1000 npm run
bench:e2e` does the same for the browser benchmark, which writes its results to `test-results/perf-large-vault.json`.
Bundle contents: `ANALYZE=1 npm run build --workspace=packages/client` writes `packages/client/dist/stats.html`.

## Numbers (2.11.0)

Measured on a Linux container (Node 24, headless Chromium); absolute values depend on the machine, the ratios do not.

### Shared logic (`npm run bench`, 5,000 notes, median of 7 runs)

| Step | Before | After |
| --- | ---: | ---: |
| Link index after one keystroke | 66 ms | 1.6 ms |
| Link index, cold | 63 ms | 69 ms |
| Unlinked mentions of one note | 20.5 ms | 2.5 ms |
| Collect all tasks after one keystroke | 34.6 ms | 5.4 ms |
| Semantic search (MCP `semantic_search`, CLI `search`) | 2,509 ms | 136 ms |
| Semantic search after one note changed | – | 337 ms |
| Query block: open tasks due by tomorrow | 225 ms | 17 ms |
| Query block: table of a folder by tag | 12.7 ms | 3.4 ms |
| Graph (all nodes and edges) / local graph | 1.3 / 2 ms | 1.8 / 2.6 ms |

### In the browser (`npm run bench:e2e`)

| Step | 1,000 notes before | 1,000 notes after | 5,000 notes before | 5,000 notes after |
| --- | ---: | ---: | ---: | ---: |
| First sync until the notes are stored and home is shown | 256,698 ms | 937 ms | not finished after 9 min | 1,733 ms |
| Start from IndexedDB (reload until home) | 598 ms | 679 ms | – | 301 ms |
| Typing: median keystroke, key press to paint | 40 ms | 40 ms | – | 40 ms |
| Search overlay: results for two words | 349 ms | 86 ms | – | 109 ms |
| Task page until the first task | 3,549 ms | 577 ms | – | 862 ms |
| Graph page until the canvas | 996 ms | 787 ms | – | 2,186 ms |

"Before" is 2.10.0 plus the AI memory (the state of `main` before this work). With 5,000 notes it never finished the
first sync, so the later steps could not be measured.

### Bundle

Excalidraw, Mermaid (with its diagram types and cytoscape/elk), KaTeX and the PDF/Word export were already loaded only
when a note needs them. Pages that are opened now and then (settings and its sub pages, administration, files, trash,
tags, search page, share target, web clipper, OAuth consent) now load on first use as well: the entry chunk went from
1,631 KB to 1,515 KB (minified; 476 KB gzip). The service worker still precaches every chunk, so they work offline.
What remains in the entry chunk is mostly CodeMirror with the Markdown/HTML/JavaScript grammars, React, the two UI
languages and the icons.

## What changed

- **First sync** wrote and re-rendered once per note: every pulled note was its own IndexedDB transaction and woke up
  every view, which then recomputed tasks and links over the whole vault. Pulled notes now go into memory at once, to
  IndexedDB in one transaction, with one update of the UI.
- **Per-note memo** (`NoteMemo` in `shared/noteMemo.ts`): work that depends only on a note's path and text is kept
  until the note changes. Used for the link index, the task rows (navigation badge, home, task page), query blocks
  (`TaskCache`, parsed metadata) and the semantic search (indexed notes).
- **Link index from the previous index**: only changed notes are parsed again; when a change touches no title, path
  or link (the usual keystroke), the lookup tables and link lists are kept as they are.
- **Unlinked mentions** skip notes whose raw text does not contain the name before the exact check.
- **Semantic search** keeps its corpus statistics per user and updates them note by note, keeps the n-gram norms
  until something changes, caches word stems and builds snippets only for the returned hits.
- **Sorting** uses one cached `Intl.Collator` (`compareText` in `client/lib/i18n.ts`, and in query blocks) instead of
  `localeCompare` with a locale, which built a new collator per comparison; the folder list is computed once per
  change.
- **Long lists** (task buckets on home and the task page, Kanban columns) show 100 rows and more on request.
- **Graph** with more than 1,500 notes settles in fewer steps and labels only the notes in focus.

## 100,000 notes (Unreleased)

`BENCH_NOTES=100000 npm run bench:e2e` (400,000 links, 200,000 tasks, 92 MB of sync JSON), one run each:

| Step | Before | After |
| --- | ---: | ---: |
| First sync until the notes are stored and home is shown | 20,916 ms | 13,411 ms |
| Start from IndexedDB until home | 193 ms | 254 ms |
| Start from IndexedDB until the folder tree is filled | 12,641 ms | 9,596 ms |
| Typing: median keystroke, key press to paint | 32 ms | 24 ms |
| Typing: 30 keystrokes with 30 ms pauses | 881 ms | 881 ms |
| Search overlay: results for two words | 4,993 ms | 3,031 ms |
| Task page until the first task | 12,860 ms | 7,069 ms |
| Graph page until the canvas | 49,849 ms | 33,903 ms |

The per-note memos (`NoteMemo`) held at most 20,000 notes (the semantic search 10,000). A pass over more notes than
that evicts every entry before it is needed again, so above that size every pass parsed every note again. The limit is
now 250,000 (`MEMO_MAX_NOTES`), and a hit no longer moves its entry to the end of the map. The navigation badge counts
urgent tasks per note instead of building and sorting the list of all tasks on every change.

The benchmark runs without Playwright's trace: its DOM snapshots after every action made typing look like 114 s for
30 keystrokes, while key press to paint stayed below 40 ms. `BENCH_PROFILE=1` writes a CPU profile of the typing to
`test-results/perf-typing.cpuprofile` (open it in the Performance panel of Chrome DevTools).

What stays slow at this size is the work over every note on the device: storing and reading 100,000 notes, the folder
tree, the task page and the graph.

## Online mode at 100,000 notes (Unreleased)

Early baseline for `KLADDE_MODE=online`: a device keeps a catalog of the notes (path, version, access; no text, in memory
only) and the text of system notes and the notes it opened (at most 300, in its own IndexedDB `kladde-online-<user>`).
`GET /api/sync?light=1` sends the catalog (the server caches the decrypted paths by `seq`), `POST /api/sync/notes`
the texts, path changes and deletions go out with `keepContent`, and `POST /api/sync/relink` rewrites the links after
a rename on the server. `BENCH_ONLINE=1 BENCH_NOTES=100000 npm run bench:e2e` measures it against a second test server
in online mode; one run each, production build:

| Step | Offline mode | Online mode |
| --- | ---: | ---: |
| First sync: download | 5,643 ms (92 MB) | 4,294 ms (20 MB) |
| First sync until home is shown | 11,881 ms | 8,211 ms |
| Start until the folder tree is filled | 7,904 ms | 1,692 ms |
| Open a note until its text shows | 4,885 ms | 5,508 ms |
| Typing: 30 keystrokes with 30 ms pauses | 878 ms | 867 ms |
| Search overlay: results for two words | 654 ms | 1,367 ms |
| Task page until the first task | 8,068 ms | 2,037 ms |
| Graph page until the canvas | 28,852 ms | 124 ms |

The online numbers for search, tasks and the graph are not comparable yet: they only see the notes the device opened
(search finds the others by title). Opening a note costs the same in both modes, and is not the request (about 50 ms):
the CPU profile (`BENCH_PROFILE=open`) shows the link index over 100,000 titles, the auto-link pattern built from them
and the task badge. Those move to the server with link resolution, backlinks and tasks.

Both modes also gained from the changes made for it: the folder tree sorts a folder's notes again only when they
changed (100,000 notes were sorted after every change), the folder counts come from one pass per change instead of a
pass per folder row, and the feature settings are parsed once per change.

## Online mode, stage 2: search and backlinks on the server (Unreleased)

The server keeps one index per space (a user's own notes or a group's) in memory (`server/src/online/SpaceIndex.ts`):
the decrypted texts, a `LinkIndex` and the lower-cased search text per note. Everybody who sees a space shares its
index, so a group of 100,000 notes is held once however many members work in it. Before every question a space takes
the notes with a newer `seq` and compares its number of notes; it is built right after a device loaded its catalog
(`warm`) and dropped after 12 hours without questions. `GET /api/online/search` answers the search overlay and
`GET /api/online/backlinks/:id` the backlinks and unlinked mentions of a note. Links resolve inside a note's space; a
link from another visible space counts as a backlink when that space has no note of the name itself.

On the device the link index holds only the notes whose text is there; links to the others resolve through the
catalog (names and paths). The note list, the folders, the folder counts and the feature settings are kept until the
next change of a path instead of being computed again for every keystroke, in both modes.

Server side alone (`node` with 100,000 notes in one space, 600 MB heap in total):

| Step | Time |
| --- | ---: |
| Light pull, cold (decrypts every note) / warm (cached paths) | 3,083 / 476 ms |
| Building the space (decrypt, link index, search text) | 3,476 ms |
| Search for two words | 144 ms |
| Backlinks and mentions of a note | 104 ms |

In the browser, online mode (`BENCH_ONLINE=1 BENCH_NOTES=100000 npm run bench:e2e`, one run):

| Step | Stage 1 | Stage 2 |
| --- | ---: | ---: |
| First sync until home is shown | 8,211 ms | 9,679 ms |
| Start until the folder tree is filled | 1,692 ms | 1,894 ms |
| Open a note until its text shows | 5,508 ms | 2,764 ms |
| Search overlay: results for two words (now every note, not only opened ones) | 1,367 ms | 1,122 ms |

The first sync is slower because the server builds the space index right after it; that blocks the server for about
3 seconds once, instead of the first opened note waiting for it. The search overlay spends most of its time in the
browser (filtering the 100,000 catalog entries), not on the server. The open-note step is measured in the page
(`waitForFunction`): Playwright's retries of `toContainText` build an accessibility snapshot of the whole page each
time, which cost seconds with a large folder tree.

## Online mode, stage 3: tasks, tickets and database tables (Unreleased)

The space index also keeps the tasks of every note, parsed once per version of the note (and again on a new day, for
`due:heute`). `GET /api/online/tasks?since=&sig=` sends them as compact tuples (`OnlineTaskTuple`): the first time all
notes with tasks, then only the notes changed since the cursor of the previous answer; a change of the visible spaces
(a share, a group) or of the day sends everything again. The device asks once per sync and merges the rows with the
ones it parses itself from the notes whose text it holds. Database folders (the database note, the notes directly in
its folder and a project's `Meilensteine/`) are loaded in full and kept beside the 300 opened notes, so tables, boards
and tickets work as before. The catalog and the tasks are sent gzip-compressed (19.5 MB catalog: 1.8 MB; 13.7 MB of
tasks: 2.4 MB).

Server side alone (100,000 notes, 200,000 tasks): parsing every task 628 ms (once, done while warming the space), all
tasks again 41 ms, the changes since the last answer 29 ms.

In the browser (`BENCH_ONLINE=1 BENCH_NOTES=100000 npm run bench:e2e`, one run, production build):

| Step | Stage 2 | Stage 3 |
| --- | ---: | ---: |
| First sync until home is shown | 9,679 ms | 10,075 ms |
| Start until the folder tree is filled | 1,894 ms | 2,937 ms (2,068 ms in the run before) |
| Open a note until its text shows | 2,764 ms | 2,712 ms |
| Search overlay: results for two words | 1,122 ms | 628 ms |
| Task page until the first task (stage 2: only opened notes; stage 3: all 200,000 tasks) | 2,037 ms | 467 ms |

With every task on the device, the lists that are computed over all of them showed: `collectTasks` sorted with
`localeCompare` (seconds for 200,000 tasks; ISO dates now compare as strings), `bucketOf` built today's date for every
task, the sorted list was built again on every change of the vault, and the folder tree grouped 100,000 notes after
every keystroke. The rows from the server are now kept until a path, an answer or the day changes, the sorted list
while no note's rows changed, today's date for a second, and the folder grouping until a path changes.

## Online mode, stage 4: graph and query blocks (Unreleased)

The space index also builds the graph: `GET /api/online/graph` sends every visible note as `[id, title, kind, tags?]`
and the edges as pairs of indexes (links that a space cannot resolve go to a note of that name in another visible
space). A stamp of the visible spaces answers `same` while nothing changed. Query blocks run on the server
(`POST /api/online/query`, at most 2,000 rows per result, group or lane; totals count every row).

Server side alone (100,000 notes, 400,000 links): the graph 250 ms (type and tags are parsed while warming the space),
14.3 MB JSON, 3.8 MB gzipped.

Graphs above 1,500 notes are laid out in a Web Worker behind a progress bar (`client/lib/graphLayout.ts`). One step of
d3-force costs about 0.6 s at 100,000 nodes (Barnes–Hut charge 0.47 s, links 0.09 s), so above 8,000 notes the notes
are placed by folder instead (one sunflower disc per folder, the most linked notes in its middle): 80 ms. Drawing
batches lines and circles into a few paths and skips what is out of view.

In the browser (`npm run bench:e2e` with `BENCH_NOTES=100000`, page reloaded before the step, one run each):

| Step | Before | Stage 4 |
| --- | ---: | ---: |
| Online: graph until laid out and drawn (before: only opened notes) | 135 ms | 7,552 ms (canvas at 5,285 ms) |
| Offline: graph until laid out and drawn | 29,980 ms | 13,683 ms |

Online, most of the time before the canvas is the app starting next to it after the reload (100,000 catalog entries,
the first sync); the request itself takes about 0.6 s on the server. Moving to the graph inside the app skips that.

## Online mode, Phase 3: persistent compact catalog, async links, and virtualization (Unreleased)

- **Persistent compact catalog** (`shared/catalog.ts`, `client/data/db.ts` v3): `GET /api/sync?light=1&compact=1` packs
  catalog entries as tuples with a folder prefix tree and interned string table (`OnlineCompactCatalog`) alongside a
  `spaceSig` signature. The client stores the snapshot and cursor in IndexedDB `catalog`, renders the folder tree
  immediately on warm start, and pulls only deltas until `spaceSig` changes.
- **Async link resolution & auto-linking** (`shared/ahoCorasick.ts`, `client/editor/autoLink.worker.ts`,
  `POST /api/sync/notes?links=1`): opening a note no longer builds a 100k-title `LinkIndex` or `RegExp` on the main
  thread. Note text renders at once, while `POST /api/sync/notes?links=1` supplies pre-resolved wikilinks and
  auto-link hints from warm `SpaceIndexes` and a Web Worker Aho–Corasick automaton handles local/offline/fallback
  matching off the main thread.
- **Prefetching, adaptive `MAX_CACHED`, stale-while-revalidate**: link/row hover, open-note neighbors, open/pinned
  tabs, and recent daily notes prefetch into an in-memory cache without writing unopened bodies to IndexedDB `notes`;
  `MAX_CACHED` adapts to `navigator.deviceMemory` and is configurable in Settings; cached notes open immediately and
  refresh via `merge3` in the background.
- **Virtualization & server-only `SearchDialog`**: the folder tree (`Shell.tsx`) and note list/cards/table
  (`NoteList.tsx`) virtualize via `useVirtualWindow` when > 80 / > 60 rows; `SearchDialog` queries `/api/online/search`
  without scanning the catalog locally.

Shared logic (`npm run bench -- --notes 10000 --links 40000 --tasks 20000`, median of 7 runs, Node v24.22.3):

| Step | Time / Size | Notes |
| --- | ---: | --- |
| Compact catalog encode (10k notes) | 16.9 ms | 576.8 KB gzip (was 755 KB) |
| Compact catalog decode (10k notes) | 15.8 ms | lossless round-trip |
| Auto-link Aho–Corasick build (10k titles) | 23.2 ms | once per `pathStamp` in worker / `SpaceIndex` |
| Auto-link Aho–Corasick scan (note body) | 0.1 ms | vs 3.2 ms legacy global RegExp build+scan |

## Online mode, Phases 4–6 (Unreleased)

Small edits go through typed operations with an IndexedDB queue. Access-filtered SSE delivers note, catalog and task
deltas plus index stamps. Full pulls still reconcile the catalog after a reconnect or a change to the visible spaces.

Accounts and groups can override `KLADDE_MODE`. A mixed-mode device stores full copies of its offline spaces alongside
the online catalog. Device-local folder pins keep selected online folder trees in full. Changing modes flushes local edits
and queued operations before rebuilding the device's active store. See [Online mode](ONLINE.md) for setup and limits.

The browser benchmark checks the roadmap thresholds with
`BENCH_ONLINE=1 BENCH_NOTES=100000 BENCH_SLO_FAIL=1 npm run bench:e2e`.
Run `npm run bench:online -- --notes 100000 --users 10` for concurrent HTTP load on one group. Both use the same
encrypted synthetic fixture with 100,000 notes, 200,000 tasks and 400,000 links. Fixture creation is outside the timings.

### Browser SLO run at 100,000 notes

Each column records one measurement per step on the same runner. "Earlier isolated" and "Latest isolated" are two
separate runs of the same harness on a fresh database, run apart from the other test suites and the HTTP load
benchmark; "With concurrent load" ran alongside them. The latest run met the two-word search threshold, and the earlier
run met the cached-open threshold.

**Caveat:** every figure is a single sample, so none of them is a p95. The cached-open step alone swung between
249 ms and 1,787 ms.

| Step | With concurrent load (ms) | Earlier isolated (ms) | Latest isolated (ms) | Limit (ms) |
| --- | ---: | ---: | ---: | ---: |
| Warm start until the folder tree is filled | 8,012 | 2,708 | 2,174 | < 800 |
| First sync until home is shown | 109,781 | 15,620 | 13,360 | < 5,000 |
| Open an uncached note until its text shows | 3,910 | 2,256 | 1,495 | < 500 |
| Open a cached note until its text shows | 2,328 | 249 | 1,787 | < 300 |
| Two-word search results | 305 | 86 | 108 | < 300 |
| Task page until the first task | 5,018 | 1,618 | 808 | < 400 |
| Task operation until confirmed | 9,718 | 5,945 | 4,152 | < 150 |

The latest run downloaded the catalog (29.9 MB decoded JSON) in 4,628 ms and finished drawing the graph in
7,626 ms. The slowest recorded key-to-paint event was 40 ms. Strict mode exited with six SLO violations.

A later profile of the task tick (`BENCH_PROFILE=tick`) showed the server answering in under 80 ms while the page
was busy re-rendering: the task page sorted all 200,000 tasks with `Intl.Collator` on every change, and the shell and
sidebar scanned every note for the daily note and the navigation counts. The task page now sorts by cached collation
ranks, and the vault keeps a path index and the counts until a note appears, goes or moves. In a single run the tick
went from 3,672 ms to 2,196 ms (request sent after 536 ms instead of 1,198 ms). What remains is React re-rendering and
rebuilding the task rows after the change.

**Status: the 100,000-note acceptance criterion stays open.** The table is a single sample per step, so it cannot
establish a p95; the strict gate has to pass over repeated runs before the criterion counts as met.

### Concurrent HTTP load at 100,000 notes

One group, ten concurrent users and three rounds per user on Linux with Node 24.22.3 and an Intel Core i5-8259U.
The load generator and HTTP server share a process, so CPU and process memory include the harness and worker.
Indexed request timings include retries during index refreshes. The benchmark ran separately from the browser and unit tests.

| Request | p50 (ms) | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: |
| Compact sync (initial and delta pulls) | 44 | 27,219 | 28,015 |
| Fetch note text | 6 | 202 | 277 |
| Two-word search | 996 | 1,907 | 1,911 |
| Backlinks | 1,313 | 2,055 | 2,055 |
| Task feed (initial and delta pulls) | 1,350 | 9,631 | 9,883 |
| Task operation | 77 | 832 | 914 |
| Query page | 914 | 1,870 | 1,870 |

The cold build, including the snapshot write, took **14,214 ms** wall time and **1,864 ms CPU per 10,000 notes**.
The slowest health request took **164 ms** against the 50 ms probe target. Snapshot restore and replay of one subsequent edit
took **6,211 ms**. The encrypted snapshot occupied **55.1 MB** on disk.

After the load, the index estimate was **249 MiB**, process RSS was **2,529 MiB**, and the main V8 heap used **774 MiB**.
That is **252.9 MiB RSS** and **77.4 MiB heap per 10,000 notes**. The mixed request load used **105,673 ms** of process CPU in
**45,757 ms** wall time, or **10,567 ms CPU per 10,000 notes**. Snapshot restore and main-process heap exceeded the
roadmap targets of 1 second and 400 MB, respectively.

## Not done

- No full-vault Web Worker: with the incremental indexes and the dedicated `autoLink.worker.ts`, the remaining work per
  keystroke is a few milliseconds, which does not justify moving the whole vault to a worker and syncing state across.
- Folder trees and note lists (`Shell.tsx`, `NoteList.tsx`) are now virtualized; task lists and Kanban columns still
  paginate at 100 rows.
