# Online Mode

Kladde supports two sync modes: **offline copy** (`offline`, the default) and **online mode** (`online`, experimental: the 100k-note SLO targets in `docs/PERFORMANCE.md` are not all met yet). In online mode, the server is the source of truth and keeps an in-memory index per space (`SpaceIndex`), while devices store only a compact persistent catalog (`kladde-online-<user>`) and load note bodies on demand.

## How it works

1. **Compact persistent catalog:** `GET /api/sync?since=...&light=1&compact=1&perSpace=1` delivers catalog entries (`NoteMeta`: title, aliases, id, tags, type/kind, status, due, excerpt, task counts, updatedAt) encoded as compact tuples with a prefix tree. The client persists the catalog in IndexedDB (`catalog` store) for instant warm starts and delta-only pulls.
2. **On-demand loading & prefetching:** Opening a note fetches its body via `POST /api/sync/notes?links=1` (with link hints for every already-warm space, whatever its size; cold spaces fall back to the client's asynchronous link lookup). Recently opened notes are cached up to the device limit (`MAX_CACHED`, configurable under **Settings → Sync & storage**), refreshed stale-while-revalidate via `merge3`, and evicted LRU.
3. **Server-side features:** Search (`GET /api/online/search`), semantic search (`GET /api/online/semantic`), backlinks/mentions (`GET /api/online/backlinks/:id`), tasks (`GET /api/online/tasks`), knowledge graph (`GET /api/online/graph`), tag renames (`POST /api/online/tags/rename`), and paged query blocks (`POST /api/online/query`) all run on the server across all visible notes.
4. **Typed operations & live deltas:** Small edits (`task.toggle`, `ticket.set`, `db.setCell`, `frontmatter.set`, `tag.rename`) go through `POST /api/online/ops` with optimistic UI and an IndexedDB `ops` queue for offline edits. Server changes arrive over SSE as `catalog-delta`, `task-delta`, `note-delta`, and `index-stamp`.
5. **Background worker & encrypted snapshots:** `SpaceIndex` builds in a `node:worker_threads` worker so the HTTP event loop stays responsive. Finished indexes are saved as `DataCipher`-encrypted snapshots in `data/online-index/<hmac>.bin` and replayed by `seq` on restart or sign-in.

## Configuration

| Variable / Setting | Default | Description |
| --- | --- | --- |
| `KLADDE_MODE` | `offline` | Server-wide default mode (`offline` or `online`). `npm run dev:online` starts local dev in `online` mode. |
| `ONLINE_INDEX_MAX_MB` | `512` | Approximate memory budget for loaded `SpaceIndex` instances before LRU eviction. |
| Account Settings → Sync mode | `Default` | Per-account override (`Default`, `Offline copy`, `Online`) via `PUT /api/me/online-mode`. |
| Group Settings → Group sync mode | `Default` | Per-group override (owners only) via `PUT /api/groups/:id/online-mode`. |

Mixed-mode accounts are supported: for example, a user can keep their personal account in `Offline copy` while participating in a large team group set to `Online`.

## Pinned offline folders

In online mode, users can pin folders and their subfolders (own, group or shared folders) via the folder context menu (**Make available offline**). Pinned folders—along with database folders, variable definitions, custom note types, and habits—are fetched in full (`loadPinnedFolders`), protected from cache eviction, and remain readable offline. Pinned folders can be unpinned from the folder menu or **Settings → Sync & storage**.

## Lossless mode switching

When switching an account or group between `Online` and `Offline copy`, the client:
1. Flushes any open editor buffer, queued online operations, dirty notes, and pending relinks (`flushBeforeModeSwitch`). If the device is offline or any pending change fails to sync, the switch is aborted without data loss.
2. Updates the server setting (`PUT /api/me/online-mode` or `PUT /api/groups/:id/online-mode`).
3. Clears cached local stores (preserving pending `uploads` and `pinnedFolders`) and rebuilds the active IndexedDB (`kladde-<user>` or `kladde-online-<user>`) from `since=0`.

## Resource planning & limits

Kladde runs as a single Node.js server process. The online index limit applies to the estimated size of loaded
indexes. Allow extra RAM for SQLite, request encoding, the index worker, and rebuilding large spaces. Keep working
sets within the available memory because larger sets will need more frequent reloads.

In the 100,000-note group run with ten concurrent users, the in-process benchmark measured 252.9 MiB RSS and
77.4 MiB main V8 heap per 10,000 notes after the request load. The cold build used 1,864 ms of process CPU per
10,000 notes. The measurements include the HTTP harness. The mixed request load used 10,567 ms of process CPU per 10,000 notes. The harness shares one process with the server, so real figures are somewhat lower.

**Sizing recommendation (per 10,000 notes in one server process):** plan about 80 MiB of V8 heap and 250 MiB RSS, and about 2 s of CPU for a cold index build. Under mixed load plan about one CPU core per 10,000 active notes. Examples: 10,000 notes need 1 GB RAM and 1 core; 50,000 notes need 4 GB and 2 cores; 100,000 notes need at least 4 GB (set `--max-old-space-size=2048` or higher, since the default heap limit is smaller than the ~775 MiB index heap plus working memory) and 4 cores. Set `ONLINE_INDEX_MAX_MB` to the heap you can spare for indexes (about 80 per 10,000 notes of the busiest spaces); the default `512` fits roughly 60,000 notes at once and is evicted LRU beyond that. At 100,000 notes the recorded SLOs are not yet met (see `PERFORMANCE.md`).
[Benchmark details](PERFORMANCE.md)

## Prometheus metrics

When `/metrics` is enabled (`METRICS_TOKEN` or `METRICS_PORT`), online mode exports:
- `kladde_online_space_build_seconds`
- `kladde_online_space_bytes`
- `kladde_online_spaces_loaded`
- `kladde_online_request_seconds{route}`

No user IDs, note titles, or paths are ever included in metric labels.

## Security guarantees

- **Encrypted `notes.meta`:** Catalog metadata is encrypted with `DataCipher` (`note-meta:<id>` AAD) and cleared (`NULL`) when a note is soft-deleted. Restoring a note recomputes its metadata.
- **Encrypted snapshots:** `data/online-index/<hmac>.bin` files are encrypted with `DataCipher` (`online-index:<ownerId>` AAD), written atomically with `0o600` file / `0o700` directory permissions, excluded from `BackupService`, and deleted when a group is deleted. The decryption key is passed only in memory to `worker_threads` and is absent from snapshot files.
- **Operations endpoint (`POST /api/online/ops`):** Strictly authenticated (`requireUser`), schema-validated (`validateOnlineOp`, max 100 ops / 64 KB body, CR/LF rejected in frontmatter values), and enforces `accessOf` (`owner`/`write` only) plus `applyWorkflow`. Operations use typed Markdown transformations without code evaluation.
- **Per-space mode & SSE deltas:** `PUT /api/me/online-mode` updates the authenticated account and is disabled in standalone mode. `PUT /api/groups/:id/online-mode` is restricted to group `owner`s (`403` for editors/readers). SSE `catalog-delta`, `task-delta`, and `note-delta` events are filtered per recipient via `deltaFor` (respecting revocations and released-only views for versioned read-only recipients).
