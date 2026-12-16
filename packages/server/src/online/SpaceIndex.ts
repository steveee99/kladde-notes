import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Worker } from 'worker_threads';
import {
  LinkIndex,
  MAX_SEARCH_RESULTS,
  SYSTEM_PREFIX,
  ZETTEL_ID_PATTERN,
  buildAhoCorasick,
  dailyDueResolver,
  extractMeta,
  extractOnlineTaskNote,
  findAhoCorasickMatches,
  isExcalidrawNote,
  isHiddenPath,
  normalizeText,
  pageQueryResult,
  parseFrontmatter,
  parseQuery,
  pdfNoteOf,
  relatedNotes,
  runQuery,
  searchSnippet,
  semanticSearch,
  splitPath,
  type AhoCorasickAutomaton,
  type AutoLinkCandidate,
  type DailySettings,
  type GraphEdge,
  type GraphNode,
  type LinkNote,
  type NoteLinkHints,
  type OnlineBuildingResponse,
  type OnlineGraph,
  type OnlineGraphNode,
  type OnlineSearchHit,
  type OnlineTaskNote,
  type OnlineTasks,
  type OnlineTaskTuple,
  type QueryNote,
  type QueryResult,
  type SyncedNote,
} from '@kladde/shared';
import type { DataCipher } from '../crypto.js';
import type { NoteChangeEvent, NoteStore } from '../NoteStore.js';
import { InvertedIndex, StringInterner, decodeSearchCursor } from './InvertedIndex.js';
import { SNAPSHOT_VERSION, SnapshotStore, type SnapshotNoteTuple, type SpaceSnapshot } from './SnapshotStore.js';
import type { WorkerBuildRequest, WorkerInitData, WorkerResponse } from './spaceWorker.js';

/**
 * Online mode (KLADDE_MODE=online): devices hold only a catalog of the notes, so the server answers what needs every
 * text: search, backlinks, tasks, graph, and queries. It keeps one index per space (a user's own notes, or a group's),
 * shared by everybody who sees the space: a group of 100,000 notes is held once, however many members work in it.
 *
 * Phase 2:
 * - Cold builds and refreshes can run in a `node:worker_threads` worker (`spaceWorker.ts`) without blocking the event loop.
 * - Full-text search uses a per-space `InvertedIndex` instead of linear scans or duplicate `hay` strings.
 * - Memory is bounded by `ONLINE_INDEX_MAX_MB` with LRU eviction (in addition to `IDLE_MS`).
 * - Finished space indexes are saved as `DataCipher`-encrypted snapshots in `data/online-index/<hmac>.bin` with `seq` replay.
 */

export const DEFAULT_ONLINE_INDEX_MAX_MB = 512;

export function onlineIndexMaxMbFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.ONLINE_INDEX_MAX_MB);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_ONLINE_INDEX_MAX_MB;
}

interface IndexedNote extends LinkNote {
  content: string;
  createdAt: number;
  updatedAt: number;
  seq: number;
  /** Compact task tuples (undefined when note has no tasks) */
  tasks?: OnlineTaskTuple[];
  tasksDay?: string;
  /** Frontmatter title when `tasks` is non-empty */
  taskTitle?: string;
  /** The kept copy of a synced remote note's document: searched with the note */
  remoteText?: string;
  /** Type (0 note, 1 PDF, 2 drawing) for the graph */
  kind?: 0 | 1 | 2;
  /** Interned tags for the graph (omitted when empty) */
  tags?: string[];
  /** Estimated in-memory size in bytes for metrics/LRU */
  bytes?: number;
}

function estimateNoteBytes(n: IndexedNote): number {
  return (
    2 * (n.path.length + n.content.length + (n.remoteText?.length ?? 0)) +
    160 +
    (n.tasks ? n.tasks.length * 64 : 0) +
    (n.tags ? n.tags.length * 16 : 0)
  );
}

/** A space nobody asked about for this long is dropped (and built again on the next question) */
const IDLE_MS = 12 * 60 * 60_000;
const MAX_MENTIONS = 100;
const MAX_QUERY_CACHE = 32;

function internTaskTuples(tuples: OnlineTaskTuple[], interner: StringInterner): OnlineTaskTuple[] {
  return tuples.map((t) => {
    const out = [...t] as OnlineTaskTuple;
    if (typeof out[3] === 'string') out[3] = interner.intern(out[3]);
    if (typeof out[4] === 'string') out[4] = interner.intern(out[4]);
    if (typeof out[7] === 'string') out[7] = interner.intern(out[7]);
    return out;
  });
}

/** A note's tasks as compact tuples (see `OnlineTaskTuple`), with its frontmatter title */
function tasksOf(n: IndexedNote, day: string, interner: StringInterner): OnlineTaskNote {
  // "due:heute" resolves to a date: parsed again on the next day
  if (n.tasks !== undefined && n.tasksDay === day) {
    return n.taskTitle ? { id: n.id, title: n.taskTitle, tasks: n.tasks } : { id: n.id, tasks: n.tasks };
  }
  n.tasksDay = day;
  const extracted = extractOnlineTaskNote(n.id, n.content);
  if (!extracted.tasks.length) {
    n.tasks = undefined;
    n.taskTitle = undefined;
    return { id: n.id, tasks: [] };
  }
  const tasks = internTaskTuples(extracted.tasks, interner);
  n.tasks = tasks;
  n.taskTitle = extracted.title ? interner.intern(extracted.title) : undefined;
  return n.taskTitle ? { id: n.id, title: n.taskTitle, tasks } : { id: n.id, tasks };
}

/** Type (0 note, 1 PDF, 2 drawing) and interned tags of a note for the graph */
function graphOf(n: IndexedNote, interner: StringInterner): { kind: 0 | 1 | 2; tags: string[] } {
  if (n.kind === undefined) {
    n.kind = isExcalidrawNote(n.content) ? 2 : pdfNoteOf(n.content) ? 1 : 0;
    const rawTags = extractMeta(n.path, n.content).tags;
    n.tags = rawTags.length ? rawTags.map((t) => interner.intern(t)) : undefined;
  }
  return { kind: n.kind, tags: n.tags ?? [] };
}

/** Text and, for a synced remote note, the kept copy of its document */
const searchText = (n: IndexedNote): string => (n.remoteText ? `${n.content}\n${n.remoteText}` : n.content);

/** Cheap fingerprint of what auto-links depend on in a note: its path and its frontmatter block */
function titleKeyOf(n: { path: string; content: string }): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---/.exec(n.content.slice(0, 4000));
  let h = 0;
  if (m) for (let i = 0; i < m[0].length; i++) h = (Math.imul(h, 31) + m[0].charCodeAt(i)) | 0;
  return `${n.path}\0${h}`;
}

class Space {
  readonly notes = new Map<string, IndexedNote>();
  readonly interner = new StringInterner();
  inverted = new InvertedIndex(this.interner);
  private seq = 0;
  private index: LinkIndex | null = null;
  private automaton: { stamp: number; count: number; value: AhoCorasickAutomaton } | null = null;
  /** Bumped when a note's path or frontmatter changes or notes appear: typing in a body keeps the automaton */
  private titleStamp = 0;
  private readonly titleKeys = new Map<string, string>();
  private stale = true;
  usedAt = Date.now();

  /** System notes of the space (settings, folders): counted, not indexed */
  readonly system = new Set<string>();
  private byteSize = 0;

  constructor(
    private readonly store: NoteStore,
    readonly ownerId: string,
    private readonly snapshots: SnapshotStore | null
  ) {}

  private putNote(n: IndexedNote): void {
    const prev = this.notes.get(n.id);
    if (prev) this.byteSize -= prev.bytes ?? 0;
    n.bytes = estimateNoteBytes(n);
    const key = titleKeyOf(n);
    if (this.titleKeys.get(n.id) !== key) {
      this.titleKeys.set(n.id, key);
      this.titleStamp++;
    }
    this.byteSize += n.bytes;
    this.notes.set(n.id, n);
  }

  private deleteNote(id: string): void {
    const prev = this.notes.get(id);
    if (prev) {
      this.byteSize -= prev.bytes ?? 0;
      this.notes.delete(id);
      // A replacement puts the note back right away (`putNote` compares); the count check covers real removals
    }
  }

  get totalCount(): number {
    return this.notes.size + this.system.size;
  }

  bytes(): number {
    return this.byteSize + this.inverted.bytes() + (this.index ? this.notes.size * 96 : 0);
  }

  private noteFromTuple(t: SnapshotNoteTuple): IndexedNote {
    const [id, notePath, content, remoteText, createdAt, updatedAt, seq, kind, tags, tasks, tasksDay, taskTitle] = t;
    return {
      id: this.interner.intern(id),
      path: notePath,
      content,
      ...(remoteText ? { remoteText } : {}),
      createdAt,
      updatedAt,
      seq,
      ...(kind !== undefined ? { kind } : {}),
      ...(tags?.length ? { tags: tags.map((tag) => this.interner.intern(tag)) } : {}),
      ...(tasks?.length ? { tasks: internTaskTuples(tasks, this.interner), tasksDay, ...(taskTitle ? { taskTitle: this.interner.intern(taskTitle) } : {}) } : {}),
    };
  }

  private toSnapshot(): SpaceSnapshot {
    const notes: SnapshotNoteTuple[] = [];
    for (const n of this.notes.values()) {
      notes.push([
        n.id,
        n.path,
        n.content,
        n.remoteText,
        n.createdAt,
        n.updatedAt,
        n.seq,
        n.kind,
        n.tags,
        n.tasks,
        n.tasksDay,
        n.taskTitle,
      ]);
    }
    return {
      version: SNAPSHOT_VERSION,
      ownerId: this.ownerId,
      seq: this.seq,
      systemIds: [...this.system],
      notes,
      inverted: this.inverted.serialize(),
    };
  }

  applyWorkerResult(msg: Extract<WorkerResponse, { type: 'done' }>): void {
    this.usedAt = Date.now();
    if (msg.mode === 'full') {
      this.notes.clear();
      this.titleKeys.clear();
      this.system.clear();
      this.byteSize = 0;
      for (const id of msg.systemIds) this.system.add(this.interner.intern(id));
      for (const t of msg.notes) this.putNote(this.noteFromTuple(t));
      this.inverted = msg.inverted ? InvertedIndex.deserialize(msg.inverted, this.interner) : new InvertedIndex(this.interner);
      this.seq = msg.seq;
      this.index = null;
      this.automaton = null;
      this.stale = true;
      return;
    }

    // Incremental delta
    this.seq = Math.max(this.seq, msg.seq);
    for (const id of msg.deletedIds) {
      this.deleteNote(id);
      this.titleKeys.delete(id);
      this.system.delete(id);
      this.inverted.remove(id);
    }
    for (const id of msg.systemIds) {
      this.deleteNote(id);
      this.inverted.remove(id);
      this.system.add(this.interner.intern(id));
    }
    for (const t of msg.notes) {
      const n = this.noteFromTuple(t);
      this.system.delete(n.id);
      this.putNote(n);
      this.inverted.upsert({ id: n.id, path: n.path, content: n.content, remoteText: n.remoteText, updatedAt: n.updatedAt });
    }
    if (msg.liveIds) {
      const live = new Set(msg.liveIds);
      for (const id of [...this.notes.keys()]) {
        if (!live.has(id)) {
          this.deleteNote(id);
          this.inverted.remove(id);
          this.stale = true;
        }
      }
      for (const id of [...this.system]) {
        if (!live.has(id)) {
          this.system.delete(id);
          this.stale = true;
        }
      }
    }
    if (msg.changed > 0) this.stale = true;
  }

  refresh(): { changed: number; seconds: number; cold: boolean } {
    const start = process.hrtime.bigint();
    this.usedAt = Date.now();
    const cold = this.seq === 0 && this.notes.size === 0 && this.system.size === 0;
    let changed = 0;
    let loadedFromSnap = false;
    const state = this.store.spaceState(this.ownerId);

    if (cold && this.snapshots) {
      const snap = this.snapshots.load(this.ownerId);
      if (snap && snap.seq <= state.maxSeq) {
        this.seq = snap.seq;
        for (const id of snap.systemIds) this.system.add(this.interner.intern(id));
        for (const t of snap.notes) this.putNote(this.noteFromTuple(t));
        this.inverted = InvertedIndex.deserialize(snap.inverted, this.interner);
        loadedFromSnap = true;
        this.stale = true;
      }
    }

    if (state.maxSeq > this.seq) {
      const changes = this.store.spaceChanges(this.ownerId, this.seq);
      for (const n of changes) {
        this.seq = Math.max(this.seq, n.seq);
        this.deleteNote(n.id);
        this.system.delete(n.id);
        if (!cold || loadedFromSnap) this.inverted.remove(n.id);
        changed++;
        if (n.deleted) continue;
        if (n.path.startsWith(SYSTEM_PREFIX)) this.system.add(this.interner.intern(n.id));
        else {
          const item: IndexedNote = {
            id: this.interner.intern(n.id),
            path: n.path,
            content: n.content,
            ...(n.remoteText ? { remoteText: n.remoteText } : {}),
            createdAt: n.createdAt,
            updatedAt: n.updatedAt,
            seq: n.seq,
          };
          this.putNote(item);
          if (!cold || loadedFromSnap) {
            this.inverted.upsert({ id: item.id, path: item.path, content: item.content, remoteText: item.remoteText, updatedAt: item.updatedAt });
          }
        }
      }
      if (cold && !loadedFromSnap) {
        this.inverted.buildFrom(this.notes.values());
      }
      this.stale = true;
    }

    // A note that moved to another space (a group) leaves this one without a new seq here
    if (state.count !== this.notes.size + this.system.size) {
      const live = new Set(this.store.spaceIds(this.ownerId));
      for (const id of [...this.notes.keys(), ...this.system]) {
        if (live.has(id)) continue;
        this.deleteNote(id);
        this.system.delete(id);
        this.inverted.remove(id);
        changed++;
        this.stale = true;
      }
    }

    if (this.snapshots && ((cold && !loadedFromSnap) || changed > 0)) {
      this.snapshots.save(this.ownerId, this.toSnapshot());
    }

    return { changed, seconds: Number(process.hrtime.bigint() - start) / 1e9, cold };
  }

  /** Highest seq the space has taken in */
  get cursor(): number {
    return this.seq;
  }

  links(): LinkIndex {
    if (!this.index || this.stale) {
      // Built from the previous index: only changed notes are parsed again
      this.index = new LinkIndex([...this.notes.values()], undefined, this.index);
      this.stale = false;
    }
    return this.index;
  }

  autoLinkAutomaton(): AhoCorasickAutomaton {
    if (this.automaton && this.automaton.stamp === this.titleStamp && this.automaton.count === this.notes.size) {
      return this.automaton.value;
    }
    const candidates: AutoLinkCandidate[] = [];
    for (const n of this.notes.values()) {
      if (isHiddenPath(n.path)) continue;
      const { name } = splitPath(n.path);
      const fmTitle = parseFrontmatter(n.content).data.title;
      const title = typeof fmTitle === 'string' && fmTitle.trim() ? fmTitle.trim() : name;
      if (title.length >= 2) {
        candidates.push({ noteId: n.id, name: title, target: title });
      }
      const zettel = ZETTEL_ID_PATTERN.exec(name)?.[1];
      if (zettel && zettel !== title) {
        candidates.push({ noteId: n.id, name: zettel, target: title });
      }
    }
    const value = buildAhoCorasick(candidates);
    this.automaton = { stamp: this.titleStamp, count: this.notes.size, value };
    return value;
  }
}

export type { OnlineSearchHit };

export interface SpaceIndexesOptions {
  onBuild?: (seconds: number) => void;
  onSpaceUpdated?: (ownerId: string, seq: number) => void;
  cipher?: DataCipher;
  dataDir?: string;
  dbPath?: string;
  worker?: boolean;
  maxBytes?: number;
  maxMb?: number;
}

interface WorkerJob {
  jobId: number;
  ownerId: string;
  progress: number;
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
}

export class SpaceIndexes {
  private spaces = new Map<string, Space>();
  private readonly snapshots: SnapshotStore | null;
  private readonly useWorker: boolean;
  private readonly maxBytes: number;
  private worker: Worker | null = null;
  private nextJobId = 1;
  private jobsByOwner = new Map<string, WorkerJob>();
  private jobsById = new Map<number, WorkerJob>();
  private queryCache = new Map<string, QueryResult>();
  private closed = false;

  constructor(
    private readonly store: NoteStore,
    private readonly opts?: SpaceIndexesOptions
  ) {
    const snapshotDir = opts?.dataDir ? path.join(opts.dataDir, 'online-index') : undefined;
    this.snapshots = opts?.cipher && snapshotDir ? new SnapshotStore(snapshotDir, opts.cipher) : null;
    this.useWorker = Boolean(opts?.worker && opts?.cipher && this.resolveWorkerEntry());
    this.maxBytes = opts?.maxBytes ?? Math.round((opts?.maxMb ?? DEFAULT_ONLINE_INDEX_MAX_MB) * 1024 * 1024);
  }

  private resolveWorkerEntry(): { url: URL; isJs: boolean } | null {
    try {
      const jsUrl = new URL('./spaceWorker.js', import.meta.url);
      if (jsUrl.protocol === 'file:' && fs.existsSync(fileURLToPath(jsUrl))) return { url: jsUrl, isJs: true };
      const tsUrl = new URL('./spaceWorker.ts', import.meta.url);
      if (tsUrl.protocol === 'file:' && fs.existsSync(fileURLToPath(tsUrl))) return { url: tsUrl, isJs: false };
    } catch {
      // Non-file module URL (e.g. jsdom test environment)
    }
    return null;
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const entry = this.resolveWorkerEntry();
    if (!entry) throw new Error('Space worker entry not found');
    const initData: WorkerInitData = {
      key: this.opts!.cipher!.exportKey(),
      dbPath: this.opts?.dbPath,
      snapshotDir: this.snapshots?.dir,
    };
    const w = entry.isJs
      ? new Worker(entry.url, { workerData: initData })
      : new Worker(entry.url, { workerData: initData, execArgv: ['--import', 'tsx'] });

    w.on('message', (msg: WorkerResponse) => {
      const job = this.jobsById.get(msg.jobId);
      if (!job) return;
      if (msg.type === 'progress') {
        job.progress = Math.max(0, Math.min(1, msg.progress));
        return;
      }
      this.jobsById.delete(msg.jobId);
      if (this.jobsByOwner.get(msg.ownerId)?.jobId !== msg.jobId) {
        this.snapshots?.drop(msg.ownerId);
        if (this.jobsById.size === 0) w.unref();
        job.resolve();
        return;
      }
      this.jobsByOwner.delete(msg.ownerId);

      if (msg.type === 'error') {
        job.reject(new Error(msg.error));
        return;
      }

      let s = this.spaces.get(msg.ownerId);
      const cold = !s;
      if (!s) {
        s = new Space(this.store, msg.ownerId, this.snapshots);
      }
      s.applyWorkerResult(msg);
      this.touchSpace(msg.ownerId, s);
      if (cold || msg.changed > 0) this.opts?.onBuild?.(msg.seconds);
      if (msg.changed > 0) this.opts?.onSpaceUpdated?.(msg.ownerId, s.cursor);
      this.evict(msg.ownerId);
      if (this.jobsById.size === 0) this.worker?.unref();
      job.resolve();
    });

    w.on('error', (err) => {
      for (const job of this.jobsById.values()) job.reject(err instanceof Error ? err : new Error(String(err)));
      this.jobsById.clear();
      this.jobsByOwner.clear();
      this.worker = null;
    });

    w.on('exit', () => {
      for (const job of this.jobsById.values()) job.reject(new Error('Space worker exited'));
      this.jobsById.clear();
      this.jobsByOwner.clear();
      if (this.worker === w) this.worker = null;
    });

    this.worker = w;
    return w;
  }

  private scheduleWorkerBuild(ownerId: string): WorkerJob {
    const existing = this.jobsByOwner.get(ownerId);
    if (existing) return existing;

    const current = this.spaces.get(ownerId);
    const sinceSeq = current?.cursor ?? 0;
    const state = this.store.spaceState(ownerId);
    const jobId = this.nextJobId++;
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Prevent unhandled rejection if nobody awaits the warm-up promise directly
    promise.catch(() => {});

    const job: WorkerJob = { jobId, ownerId, progress: 0, promise, resolve, reject };
    this.jobsByOwner.set(ownerId, job);
    this.jobsById.set(jobId, job);

    const w = this.getWorker();
    w.ref();
    const useInlineDb = !this.opts?.dbPath || this.opts.dbPath === ':memory:';
    const req: WorkerBuildRequest = {
      type: 'build',
      jobId,
      ownerId,
      day: new Date().toDateString(),
      sinceSeq,
      maxSeq: state.maxSeq,
      liveCount: state.count,
      ...(useInlineDb
        ? {
            encryptedRows: this.store.spaceEncryptedChanges(ownerId, sinceSeq),
            liveIds: this.store.spaceIds(ownerId),
          }
        : {}),
    };
    w.postMessage(req);
    return job;
  }

  /** Updates LRU order (`Map` insertion order: oldest first, most recently used last) */
  private touchSpace(ownerId: string, s: Space): void {
    s.usedAt = Date.now();
    this.spaces.delete(ownerId);
    this.spaces.set(ownerId, s);
  }

  private space(ownerId: string): Space {
    let s = this.spaces.get(ownerId);
    const cold = !s;
    if (!s) {
      s = new Space(this.store, ownerId, this.snapshots);
      this.spaces.set(ownerId, s);
    }
    const { changed, seconds } = s.refresh();
    this.touchSpace(ownerId, s);
    if (cold || changed > 0) this.opts?.onBuild?.(seconds);
    this.evict(ownerId);
    return s;
  }

  /**
   * Non-blocking check in worker mode: ensures every visible space of `userId` is loaded and up to date.
   * Returns `{ building: true, progress }` while any space is still building in `spaceWorker.ts`, or `null` when ready.
   */
  prepare(userId: string): OnlineBuildingResponse | null {
    if (!this.useWorker || this.closed) return null;
    const active: WorkerJob[] = [];
    for (const v of this.store.visibleSpaces(userId)) {
      const job = this.jobsByOwner.get(v.ownerId);
      if (job) {
        active.push(job);
        continue;
      }
      const s = this.spaces.get(v.ownerId);
      if (!s) {
        active.push(this.scheduleWorkerBuild(v.ownerId));
        continue;
      }
      const state = this.store.spaceState(v.ownerId);
      if (state.maxSeq > s.cursor || state.count !== s.totalCount) {
        active.push(this.scheduleWorkerBuild(v.ownerId));
      }
    }
    if (!active.length) return null;
    const progress = active.reduce((sum, j) => sum + j.progress, 0) / active.length;
    return { building: true, progress: Math.round(progress * 100) / 100 };
  }

  /** Non-blocking check for `/online/backlinks/:id`: returns null when note is invisible or index is ready. */
  prepareForNote(userId: string, noteId: string): OnlineBuildingResponse | null {
    if (!this.useWorker || this.closed) return null;
    if (!this.store.spaceOf(userId, noteId)) return null;
    return this.prepare(userId);
  }

  /** Keeps already-loaded spaces fresh in the background when a note changes. */
  onNoteChange(event: NoteChangeEvent): void {
    if (!this.useWorker || this.closed) return;
    if (this.spaces.has(event.ownerId) || this.jobsByOwner.has(event.ownerId)) {
      this.scheduleWorkerBuild(event.ownerId);
    }
  }

  stats(): { spacesLoaded: number; spaceBytes: number; notesIndexed: number } {
    let spaceBytes = 0;
    let notesIndexed = 0;
    for (const s of this.spaces.values()) {
      spaceBytes += s.bytes();
      notesIndexed += s.notes.size;
    }
    return { spacesLoaded: this.spaces.size, spaceBytes, notesIndexed };
  }

  private evict(keepOwnerId?: string): void {
    const now = Date.now();
    for (const [id, s] of this.spaces) {
      if (id !== keepOwnerId && now - s.usedAt > IDLE_MS) this.spaces.delete(id);
    }
    if (this.maxBytes <= 0) return;
    let total = 0;
    for (const s of this.spaces.values()) total += s.bytes();
    if (total <= this.maxBytes) return;
    for (const [id, s] of this.spaces) {
      if (total <= this.maxBytes) break;
      if (id === keepOwnerId) continue;
      total -= s.bytes();
      this.spaces.delete(id);
    }
  }

  /**
   * Builds the user's spaces ahead of the first question (after sign-in or catalog load),
   * non-blockingly via worker when enabled, or synchronously in unit tests.
   */
  async warm(userId: string): Promise<void> {
    if (this.closed) return;
    if (this.useWorker) {
      const jobs: Promise<void>[] = [];
      for (const v of this.store.visibleSpaces(userId)) {
        const s = this.spaces.get(v.ownerId);
        if (!s) {
          jobs.push(this.scheduleWorkerBuild(v.ownerId).promise);
        } else {
          const state = this.store.spaceState(v.ownerId);
          if (state.maxSeq > s.cursor || state.count !== s.totalCount) {
            jobs.push(this.scheduleWorkerBuild(v.ownerId).promise);
          }
        }
      }
      await Promise.allSettled(jobs);
      return;
    }

    for (const { space } of this.visible(userId)) {
      space.links();
      const day = new Date().toDateString();
      for (const n of space.notes.values()) {
        tasksOf(n, day, space.interner);
        graphOf(n, space.interner);
      }
    }
  }

  /** Targeted startup warm-up from snapshots for active users, bounded by 80% of `ONLINE_INDEX_MAX_MB`. */
  async warmStartup(userIds: string[]): Promise<void> {
    for (const userId of userIds) {
      if (this.closed) break;
      if (this.maxBytes > 0 && this.stats().spaceBytes >= this.maxBytes * 0.8) break;
      await this.warm(userId);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const w = this.worker;
    this.worker = null;
    if (!w) return;
    try {
      w.postMessage({ type: 'close' });
    } catch {
      // ignore
    }
    await w.terminate();
  }

  /** The notes a user may see, space by space (shared notes only with their ids) */
  private *visible(userId: string): Generator<{ space: Space; only?: Set<string> }> {
    for (const v of this.store.visibleSpaces(userId)) yield { space: this.space(v.ownerId), only: v.only };
  }

  /**
   * The search overlay's search over every note the user may see, powered by `InvertedIndex`.
   */
  searchPaged(
    userId: string,
    query: string,
    skipFolder?: string | null,
    opts?: { cursor?: string; limit?: number }
  ): { hits: OnlineSearchHit[]; nextCursor?: string } {
    const terms = normalizeText(query).match(/[a-z0-9]+/g) ?? [];
    if (!terms.length) return { hits: [] };

    const limit = Math.max(1, Math.min(opts?.limit ?? MAX_SEARCH_RESULTS, 200));
    const merged: { n: IndexedNote; inTitle: boolean; updatedAt: number }[] = [];
    let hasMoreInSpaces = false;
    for (const { space, only } of this.visible(userId)) {
      const own = !only && space === this.spaces.get(userId);
      const res = space.inverted.search(query, {
        limit,
        cursor: opts?.cursor,
        filter: (id) => {
          if (only && !only.has(id)) return false;
          const n = space.notes.get(id);
          if (!n || isHiddenPath(n.path)) return false;
          if (own && skipFolder && (n.path.startsWith(`${skipFolder}/`) || splitPath(n.path).folder === skipFolder)) return false;
          return true;
        },
      });
      if (res.nextCursor) hasMoreInSpaces = true;
      for (const h of res.hits) {
        const n = space.notes.get(h.id);
        if (n) merged.push({ n, inTitle: h.inTitle, updatedAt: h.updatedAt });
      }
    }

    merged.sort((a, b) => {
      if (a.inTitle !== b.inTitle) return a.inTitle ? -1 : 1;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
      return a.n.id < b.n.id ? -1 : a.n.id > b.n.id ? 1 : 0;
    });

    let filtered = merged;
    if (opts?.cursor) {
      const cur = decodeSearchCursor(opts.cursor);
      if (cur) {
        filtered = merged.filter((m) => {
          const t = m.inTitle ? 1 : 0;
          if (t !== cur.t) return t < cur.t;
          if (m.updatedAt !== cur.u) return m.updatedAt < cur.u;
          return m.n.id > cur.id;
        });
      }
    }

    const page = filtered.slice(0, limit);
    const hits = page.map(({ n }) => ({ id: n.id, snippet: searchSnippet(searchText(n), terms) }));
    const nextCursor =
      (filtered.length > limit || hasMoreInSpaces) && page.length > 0
        ? Buffer.from(JSON.stringify({ t: page[page.length - 1].inTitle ? 1 : 0, u: page[page.length - 1].updatedAt, id: page[page.length - 1].n.id })).toString('base64url')
        : undefined;
    return { hits, ...(nextCursor ? { nextCursor } : {}) };
  }

  search(userId: string, query: string, skipFolder?: string | null): OnlineSearchHit[] {
    return this.searchPaged(userId, query, skipFolder).hits;
  }

  /**
   * Conceptual matches (#84) among every note the user may see: for a query (the search overlay's "Similar matches")
   * or, with `relatedTo`, for a note ("Related notes", the note itself left out)
   */
  semantic(userId: string, query: string, opts: { relatedTo?: string; skipFolder?: string | null } = {}): OnlineSearchHit[] | null {
    const visible = [...this.visible(userId)];
    const pool: IndexedNote[] = [];
    let target: IndexedNote | undefined;
    for (const { space, only } of visible) {
      const own = !only && space === this.spaces.get(userId);
      for (const n of space.notes.values()) {
        if (only && !only.has(n.id)) continue;
        if (n.id === opts.relatedTo) target = n;
        if (isHiddenPath(n.path)) continue;
        if (own && opts.skipFolder && (n.path.startsWith(`${opts.skipFolder}/`) || splitPath(n.path).folder === opts.skipFolder)) continue;
        pool.push(n);
      }
    }
    if (opts.relatedTo && !target) return null;
    const linkIndex = visible.length === 1 && !visible[0].only && !opts.skipFolder ? visible[0].space.links() : undefined;
    const hits = target
      ? relatedNotes(target, pool, { limit: 6, corpusKey: `online:${userId}`, linkIndex })
      : semanticSearch(query, pool, { limit: 8, minScore: 0.08, corpusKey: `online:${userId}`, linkIndex });
    return hits.map((h) => ({ id: h.note.id, snippet: h.snippet }));
  }

  /** Notes linking to `noteId` and notes mentioning its title without a link, among the notes the user may see */
  backlinks(
    userId: string,
    noteId: string,
    depth = 0
  ): {
    backlinks: string[];
    mentions: string[];
    outgoingCount: number;
    localGraph?: { nodes: GraphNode[]; edges: GraphEdge[] };
  } | null {
    const home = this.store.spaceOf(userId, noteId);
    if (!home) return null;
    const visible = [...this.visible(userId)];
    const allowed = (only: Set<string> | undefined, id: string) => !only || only.has(id);
    const homeEntry = visible.find((v) => v.space === this.spaces.get(home)) ?? { space: this.space(home), only: new Set([noteId]) };
    const index = homeEntry.space.links();
    const backlinks = index.backlinks(noteId).filter((id) => allowed(homeEntry.only, id));
    const outgoingCount = index.outgoing(noteId).filter((id) => allowed(homeEntry.only, id)).length;
    const mentions = index
      .unlinkedMentions(noteId)
      .filter((id) => allowed(homeEntry.only, id))
      .slice(0, MAX_MENTIONS);
    // Links from other spaces: by the note's name or title, when that space has no note of that name itself
    const target = index.notes.get(noteId);
    if (target) {
      const names = new Set([splitPath(target.path).name.toLowerCase(), target.title.toLowerCase()]);
      for (const { space, only } of visible) {
        if (space === homeEntry.space) continue;
        const other = space.links();
        for (const n of other.notes.values()) {
          if (!allowed(only, n.id) || isHiddenPath(n.path)) continue;
          if (n.links.some((l) => names.has(l.toLowerCase()) && !other.resolve(l))) backlinks.push(n.id);
        }
      }
    }
    let localGraph: { nodes: GraphNode[]; edges: GraphEdge[] } | undefined;
    if (depth > 0) {
      const raw = index.localGraph(noteId, Math.min(3, Math.max(1, depth)));
      const nodes = raw.nodes.filter((n) => allowed(homeEntry.only, n.id));
      const keep = new Set(nodes.map((n) => n.id));
      const edges = raw.edges.filter((e) => keep.has(e.source) && keep.has(e.target));
      localGraph = { nodes, edges };
    }
    return { backlinks: [...new Set(backlinks)], mentions, outgoingCount, ...(localGraph ? { localGraph } : {}) };
  }

  /**
   * Non-blocking link hints (`resolved` wikilink targets + `autoLinks`) for fetched notes.
   * Only inspects already-warm `Space`s so `POST /api/sync/notes?links=1` never stalls on a cold build.
   */
  linksForNotes(userId: string, notes: SyncedNote[]): Record<string, NoteLinkHints> | undefined {
    if (!notes.length) return undefined;
    // Only inspect already-warm spaces the user can actually see, so cold builds never stall
    // `POST /api/sync/notes?links=1` and private notes of other users are never leaked.
    const warmVisible: { space: Space; only?: Set<string> }[] = [];
    for (const v of this.store.visibleSpaces(userId)) {
      const space = this.spaces.get(v.ownerId);
      if (space && space.notes.size > 0) warmVisible.push({ space, only: v.only });
    }
    if (!warmVisible.length) return undefined;

    const out: Record<string, NoteLinkHints> = {};
    for (const note of notes) {
      if (note.deleted || note.path.startsWith(SYSTEM_PREFIX)) continue;
      const homeId = this.store.spaceOf(userId, note.id);
      const homeEntry = homeId ? warmVisible.find((v) => v.space.ownerId === homeId) : undefined;
      if (!homeEntry) continue;
      const homeSpace = homeEntry.space;

      const homeIndex = homeSpace.links();
      const rawLinks = extractMeta(note.path, note.content).links;
      const resolved: Record<string, string | null> = {};
      for (const target of rawLinks) {
        if (target in resolved) continue;
        let hit = homeIndex.resolve(target) ?? null;
        if (hit && homeEntry.only && !homeEntry.only.has(hit)) hit = null;
        if (!hit) {
          for (const other of warmVisible) {
            if (other.space === homeSpace) continue;
            const cand = other.space.links().resolve(target) ?? null;
            if (cand && (!other.only || other.only.has(cand))) {
              hit = cand;
              break;
            }
          }
        }
        resolved[target] = hit;
      }

      const rawAutoLinks = findAhoCorasickMatches(homeSpace.autoLinkAutomaton(), note.content, note.id);
      const autoLinks = homeEntry.only
        ? rawAutoLinks.filter((m) => {
            const id = homeIndex.resolve(m.target);
            return !!id && homeEntry.only!.has(id);
          })
        : rawAutoLinks;
      out[note.id] = { resolved, autoLinks };
    }
    return Object.keys(out).length ? out : undefined;
  }

  hasLoaded(ownerId: string): boolean {
    return this.spaces.has(ownerId) || this.jobsByOwner.has(ownerId);
  }

  /** Removes a space from memory and deletes its encrypted snapshot file (e.g. when a group is deleted) */
  drop(ownerId: string): void {
    this.jobsByOwner.delete(ownerId);
    this.spaces.delete(ownerId);
    this.snapshots?.drop(ownerId);
  }

  /** Returns the current graph stamp when every visible space of `userId` is already loaded and up to date */
  graphStampIfWarm(userId: string): string | null {
    const visible: { space: Space; only?: Set<string> }[] = [];
    for (const v of this.store.visibleSpaces(userId)) {
      const s = this.spaces.get(v.ownerId);
      if (!s) return null;
      const state = this.store.spaceState(v.ownerId);
      if (state.maxSeq > s.cursor || state.count !== s.totalCount) return null;
      visible.push({ space: s, only: v.only });
    }
    return this.stampOf(visible, 'graph');
  }

  /** A stamp of what the user sees: changes when a visible space takes a change or the visible notes change */
  private stampOf(visible: { space: Space; only?: Set<string> }[], extra = ''): string {
    const key = visible
      .map((v) => `${v.space.ownerId}@${v.space.cursor}/${v.space.notes.size}:${v.only ? [...v.only].sort().join(',') : '*'}`)
      .sort()
      .join('|');
    return crypto.createHash('sha256').update(`${extra}|${key}`).digest('base64url').slice(0, 16);
  }

  /**
   * The knowledge graph over every note the user may see: nodes with title, type and tags, edges as index pairs.
   */
  graph(userId: string, have = ''): OnlineGraph {
    const visible = [...this.visible(userId)];
    const stamp = this.stampOf(visible, 'graph');
    if (have && have === stamp) return { stamp, same: true };
    const nodes: OnlineGraphNode[] = [];
    const at = new Map<string, number>();
    const indexes = visible.map((v) => ({ ...v, index: v.space.links() }));
    for (const { space, only, index } of indexes) {
      for (const n of index.notes.values()) {
        if ((only && !only.has(n.id)) || at.has(n.id) || isHiddenPath(n.path)) continue;
        const own = space.notes.get(n.id);
        if (!own) continue;
        const g = graphOf(own, space.interner);
        at.set(n.id, nodes.length);
        nodes.push(g.tags.length ? [n.id, n.title, g.kind, g.tags] : [n.id, n.title, g.kind]);
      }
    }
    const edges: number[] = [];
    for (const { index } of indexes) {
      for (const n of index.notes.values()) {
        const from = at.get(n.id);
        if (from === undefined) continue;
        const seen = new Set<number>();
        const add = (id: string | null) => {
          const to = id ? at.get(id) : undefined;
          if (to === undefined || to === from || seen.has(to)) return;
          seen.add(to);
          edges.push(from, to);
        };
        for (const target of index.outgoing(n.id)) add(target);
        if (indexes.length < 2) continue;
        for (const link of n.links) {
          if (index.resolve(link)) continue;
          for (const other of indexes) {
            if (other.index === index) continue;
            const id = other.index.resolve(link);
            if (id && at.has(id)) {
              add(id);
              break;
            }
          }
        }
      }
    }
    return { stamp, nodes, edges };
  }

  /**
   * A query block (```query```) over every note the user may see, paged via `cursor`/`limit`.
   */
  query(
    userId: string,
    src: string,
    daily: DailySettings | null,
    have = '',
    opts?: { cursor?: string; limit?: number }
  ): { stamp: string; same?: boolean; result?: QueryResult | { error: string } } {
    const visible = [...this.visible(userId)];
    const day = new Date().toDateString();
    const stamp = this.stampOf(visible, `query|${day}|${JSON.stringify(daily)}|${src}`);
    if (!opts?.cursor && have && have === stamp) return { stamp, same: true };

    let full = this.queryCache.get(stamp);
    if (full) {
      // Refresh LRU order
      this.queryCache.delete(stamp);
      this.queryCache.set(stamp, full);
    } else {
      const notes: QueryNote[] = [];
      for (const { space, only } of visible) {
        for (const n of space.notes.values()) if (!only || only.has(n.id)) notes.push(n);
      }
      try {
        const parsed = parseQuery(src);
        full = runQuery(parsed, notes, new Date(), { defaultDue: daily ? dailyDueResolver(daily) : undefined });
        this.queryCache.set(stamp, full);
        if (this.queryCache.size > MAX_QUERY_CACHE) {
          this.queryCache.delete(this.queryCache.keys().next().value!);
        }
      } catch (e) {
        return { stamp, result: { error: (e as Error).message } };
      }
    }

    try {
      return { stamp, result: pageQueryResult(full, opts?.cursor, opts?.limit) };
    } catch (e) {
      return { stamp, result: { error: (e as Error).message } };
    }
  }

  /**
   * The tasks of every note the user may see, for the task page, home and the badge of a device that holds only a
   * catalog.
   */
  tasks(userId: string, since: number, sig: string): OnlineTasks {
    const visible = [...this.visible(userId)];
    const key = visible
      .map((v) => `${v.space.ownerId}:${v.only ? [...v.only].sort().join(',') : '*'}`)
      .sort()
      .join('|');
    const day = new Date().toDateString();
    const current = crypto.createHash('sha256').update(`${day}|${key}`).digest('base64url').slice(0, 16);
    const reset = since <= 0 || sig !== current;
    const notes: OnlineTaskNote[] = [];
    let cursor = 0;
    for (const { space, only } of visible) {
      cursor = Math.max(cursor, space.cursor);
      for (const n of space.notes.values()) {
        if (only && !only.has(n.id)) continue;
        if (!reset && n.seq <= since) continue;
        const entry = tasksOf(n, day, space.interner);
        if (entry.tasks.length || !reset) notes.push(entry);
      }
    }
    return { cursor, sig: current, reset, notes };
  }
}
