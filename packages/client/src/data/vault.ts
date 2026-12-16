import { useSyncExternalStore } from 'react';
import type {
  ActivityNews,
  CatalogDeltaEvent,
  CatalogMeta,
  DbProperty,
  DbValue,
  FetchNotesResponse,
  GroupDetails,
  IndexStampEvent,
  Me,
  NoteDeltaEvent,
  NoteLinkHints,
  NotePerson,
  NotificationItem,
  NotificationList,
  OnlineOp,
  OnlineOpResult,
  SpaceMode,
  TagRenameOp,
  TaskDeltaEvent,
  TicketSetField,
} from '@kladde/shared';
import { variablesOfFolder } from './variables';
import {
  HUMAN_ACTOR,
  NoteMemo,
  noteMeta,
  createDailyDateExtractor,
  decodeCompactCatalog,
  actorId,
  addVerification,
  adoptedContent,
  applyMemoryFields,
  fromOkfBundle,
  isMemoryPath,
  isReservedMemoryNote,
  isoNow,
  memoryChangeKind,
  memoryUpkeep,
  setMemoryStatus,
  stampGenerated,
  toOkfBundle,
  zipStore,
  type BundleFile,
  type MemoryLogRequest,
  DEFAULT_PARA_FOLDERS,
  DEFAULT_ZETTEL_FOLDER,
  FEATURES_SETTING,
  FOLDERS_NOTE_PATH,
  FeatureDefaults,
  FeatureSettings,
  GroupInfo,
  GroupMoveResult,
  INBOX_FOLDER,
  PROJECT_HOME_NAME,
  PullResponse,
  PushChange,
  PushResponse,
  RoleFolderMap,
  SharedFolder,
  LinkIndex,
  SYSTEM_PREFIX,
  SyncedNote,
  Template,
  ZettelType,
  archiveTarget,
  excerpt,
  fillTemplate,
  expandInlineVariables,
  hasInlineVariables,
  isFolderProjectHome,
  isHabitsPath,
  isHiddenPath,
  isSingleProjectFile,
  initialFeatures,
  normalizeFeatures,
  normalizeTemplates,
  parseDate,
  parseFrontmatter,
  projectTitleOf,
  projectTitleOfMeta,
  resolveDailyNote,
  resolvePeriodicNote,
  fillPeriodicTemplate,
  defaultPeriodicTemplate,
  WEEKLY_TEMPLATE_SETTING,
  MONTHLY_TEMPLATE_SETTING,
  type PeriodKind,
  templateUsesZettelId,
  TEMPLATES_SETTING,
  DAILY_TEMPLATE_SETTING,
  normalizeDailyTemplate,
  joinPath,
  linkFirstMention,
  renameWikiLinks,
  renameTag,
  normalizeTag,
  isValidTag,
  notesByTag,
  restoreTarget,
  setFrontmatter,
  cleanIcon,
  dropFolderIcons,
  folderIconKey,
  FOLDER_ICONS_SETTING,
  ICON_KEY,
  normalizeFolderIcons,
  renameFolderIcons,
  dailyDueResolver,
  toDateString,
  zettelId,
  keepRemoteBody,
  normalizeDueWords,
  splitPath,
  type TaskStatus,
  parseTasks,
  extractOnlineTaskNote,
  takeTaskBlock,
  appendTaskLines,
  setTaskMeta,
  applyOnlineOpContent,
  merge3,
  newTicketContent,
  setTicketFields,
  setCell,
  checklistOf,
  parseProject,
  type Database,
  canWriteInGroup,
  type NoteReleaseInfo,
  type ReleaseBump,
  findDatabaseNote,
  isDatabasePath,
  isSchemaPath,
  isNoteTypePath,
  isTicketContent,
  isVariablesPath,
  parseNoteType,
  customTypeOf,
  setCustomType,
  findNoteType,
  applyTypeDefaults,
  noteTypeKey,
  type NoteType,
  newDatabaseNoteContent,
  parseDatabase,
  MILESTONE_FOLDER,
  buildCatalogLinkLookup,
  resolveCatalogLink,
  type CatalogLinkLookup,
} from '@kladde/shared';
import { api, ApiError, restoreTrash, restoreTrashBatch, setAccountOnlineMode, setGroupOnlineMode } from '../lib/api';
import { changeTask } from '../lib/taskChange';
import { compareText, getLang, locale, t } from '../lib/i18n';
import { effectiveMaxCached, getCompleteParents } from '../lib/prefs';
import { isReadOnly } from '../lib/readOnly';
import { HOME_LAYOUT_SETTING, normalizeHomeLayout, type HomeLayout } from '../lib/homeLayout';
import { clientId, presence } from '../lib/presence';
import { tabIds } from '../lib/tabs';
import { showToast } from '../lib/toast';
import { LocalDb, LocalNote, CatalogNote, openLocalDb, type PersistedCatalog, type QueuedOp } from './db';
import { onlineTasks } from './onlineTasks';
import { onlineGraph } from './onlineGraph';
import { onlineQueries } from './onlineQueries';
import { welcomeNotes } from './welcome';

/** Notes fetched with their text per request */
const CATALOG_KEY_PREFIX = 'n:';
const FETCH_BATCH = 500;
/** In-memory cap for speculatively prefetched note bodies (never written to IndexedDB `notes` store) */
const MAX_PREFETCHED = 60;
const PREFETCH_BATCH = 50;

/** Window event with the server's version (from the live stream's `hello`), heard by `lib/update.ts` */
export const SERVER_VERSION_EVENT = 'kladde-server-version';

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error';

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Synced setting with the ordered list of favorite note ids */
const FAVORITES_SETTING = 'favorites';
/** Synced setting with the saved searches (#78), in the user's order */
const SAVED_SEARCHES_SETTING = 'savedSearches';

/** A saved search (#78): a query for the search overlay, or a view of the task page with its filters */
export interface SavedSearch {
  id: string;
  name: string;
  /** The query as typed (search overlay) */
  q: string;
  kind: 'notes' | 'tasks';
  /** Task page filters (`kind: 'tasks'`), as the page stores them */
  filters?: Record<string, unknown>;
}

/** Synced setting with favorite group folders (#58): "<group id>/<folder>", the folder empty for the group itself */
const FAVORITE_GROUP_FOLDERS_SETTING = 'favoriteGroupFolders';

/**
 * The local copy of the user's space (offline first). Every edit lands in IndexedDB right away and is
 * pushed in the background; the server is asked for "everything after cursor N" on start, when coming
 * back online, on a live ping from another device and every minute.
 */
/** Notifications loaded at a time (the panel and the list page load more on request) */
export const NOTIFICATION_PAGE = 10;

/** What a folder deletion put into the trash: the notes and their trash batch (#131: undo) */
export interface DeletedNotes {
  ids: string[];
  batch: string;
}

const catalogMetaMemo = new NoteMemo<CatalogMeta, LocalNote>((n) => noteMeta(n.path, n.content, { updatedAt: n.updatedAt }));

export function isLocalNote(n: CatalogNote | LocalNote): n is LocalNote {
  return !n.partial && typeof (n as LocalNote).content === 'string';
}

function withMeta(n: LocalNote): LocalNote {
  return { ...n, meta: catalogMetaMemo.get(n, String(n.updatedAt)) };
}

function fromSynced(s: SyncedNote, extra?: Partial<LocalNote>): LocalNote {
  const base: LocalNote = { ...s, dirty: false, meta: s.meta ?? noteMeta(s.path, s.content, { updatedAt: s.updatedAt }), ...extra };
  return withMeta(base);
}

function catalogFromSynced(s: SyncedNote): CatalogNote {
  const { content: _c, remoteSnapshot: _r, ...rest } = s;
  return {
    ...rest,
    partial: true,
    dirty: false,
    meta: s.meta ?? { title: splitPath(s.path).name, updatedAt: s.updatedAt },
  };
}

class Vault {
  notes = new Map<string, CatalogNote | LocalNote>();
  state: SyncState = 'idle';
  message = '';
  lastSync: number | null = null;
  ready = false;
  /** Running against local standalone desktop server (always reachable even when navigator.onLine is false) */
  standalone = false;
  /**
   * Online mode (`KLADDE_MODE=online` or per-space override, from /auth/me): true when at least one visible space
   * (own account or a group) runs in online mode; set before `open`
   */
  online = false;
  /** Effective online mode of the user's own account space (false when own account is set to offline copy) */
  ownOnline = false;
  /** Server-configured default mode (`KLADDE_MODE === 'online'`) */
  defaultOnline = false;
  /** Server-configured default feature overrides (`DEFAULT_FEATURES` from /auth/me) */
  defaultFeatures: FeatureDefaults = {};
  /** The plugins the account may use (`Me.plugins`); undefined: every plugin of the build */
  allowedPlugins: string[] | undefined = undefined;
  /** Folders other users share with this user (from the last pull) */
  sharedFolders: SharedFolder[] = [];
  /** Groups the user is a member of (#58, from the last pull) */
  groups: GroupInfo[] = [];
  private userId = '';
  private db: LocalDb | null = null;
  private version = 0;
  private listeners = new Set<() => void>();
  private syncing: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private events: EventSource | null = null;
  private spaceSig: string | null = null;
  private fullIds = new Set<string>();
  private notesStamp = 0;
  private fullNotesStamp = 0;
  private readonly dirtyIds = new Set<string>();
  private prefetched = new Map<string, LocalNote>();
  private prefetchQueue = new Set<string>();
  private prefetchTimer: ReturnType<typeof setTimeout> | null = null;
  private linkHintsMap = new Map<string, { version: number; hints: NoteLinkHints }>();
  private revalidating = new Map<string, Promise<void>>();
  private titleMetaStamp = 0;
  private linkLookupCache: {
    pathStamp: number;
    metaStamp: number;
    lookup: CatalogLinkLookup;
  } | null = null;
  private recentCache: { version: number; includeMemory: boolean; limit: number; items: CatalogNote[] } | null = null;
  private pendingOps: QueuedOp[] = [];
  private opOrder = 0;
  private flushingOps: Promise<void> | null = null;
  private flushOpsAgain = false;
  private rejectedOps = 0;
  /** >0 while a mode switch runs: pushes (also ones already in flight) keep rejected changes dirty */
  private keepRejections = 0;
  private sseOpened = false;
  private catalogSaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Catalog entries changed or removed since the last write: only these records go to IndexedDB (#180) */
  private catalogDirtyIds = new Set<string>();
  /** The stored catalog is in the older one-record format or unknown: the next write replaces all records */
  private catalogRewrite = false;
  private indexStamp = 0;
  private indexStampListeners = new Set<() => void>();
  private pinnedSet = new Set<string>();
  onUnauthorized: () => void = () => {};
  onBeforeFlush: () => void = () => {};
  onModeInfo: (mode: Pick<Me, 'online' | 'ownOnline' | 'onlineMode' | 'defaultOnline'>) => void = () => {};

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  subscribeIndexStamp = (l: () => void) => {
    this.indexStampListeners.add(l);
    return () => this.indexStampListeners.delete(l);
  };

  getIndexStamp = () => this.indexStamp;

  getVersion = () => this.version;

  /** Changes whenever a note's path, existence or access changed (caches of the folder tree key on it) */
  getPathStamp = () => this.pathStamp;

  /** The open local database and its account (the upload queue shares it) */
  localDb(): { db: LocalDb; userId: string } | null {
    return this.db && this.ready ? { db: this.db, userId: this.userId } : null;
  }

  /** Replaces a text in every note this user may edit (pending upload links once uploaded); returns how many notes had it */
  async replaceEverywhere(search: string, replacement: string): Promise<number> {
    let n = 0;
    for (const note of [...this.notes.values()]) {
      if (note.deleted || !isLocalNote(note) || !note.content.includes(search)) continue;
      n++;
      if (note.access === 'read') continue;
      await this.put({ ...note, content: note.content.split(search).join(replacement), updatedAt: Date.now(), dirty: true });
    }
    if (n) this.schedule(250);
    return n;
  }

  /** True when some note (also one shared read-only) contains the text */
  mentions(search: string): boolean {
    for (const note of this.notes.values()) if (!note.deleted && isLocalNote(note) && note.content.includes(search)) return true;
    return false;
  }

  /** Re-renders the views after data that lives beside the notes changed (online mode: tasks from the server) */
  refreshViews(): void {
    this.emit();
  }

  private emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  private opening: Promise<void> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;

  open(userId: string): Promise<void> {
    if (this.userId === userId && this.opening) return this.opening;
    this.close();
    this.userId = userId;
    this.opening = this.load(userId);
    return this.opening;
  }

  private setEntry(note: CatalogNote | LocalNote): void {
    const prev = this.notes.get(note.id);
    this.notes.set(note.id, note);
    this.notesStamp++;
    if (!prev || prev.path !== note.path || prev.deleted !== note.deleted || prev.access !== note.access || prev.group !== note.group) this.placeStamp++;
    if (this.online && this.ready) this.catalogDirtyIds.add(note.id);
    if (note.dirty) this.dirtyIds.add(note.id);
    else this.dirtyIds.delete(note.id);
    if (!note.deleted && isLocalNote(note)) {
      if (!this.fullIds.has(note.id)) this.fullNotesStamp++;
      this.fullIds.add(note.id);
      this.prefetched.delete(note.id);
    } else if (this.fullIds.delete(note.id)) {
      this.fullNotesStamp++;
    }
    if (
      !prev ||
      prev.path !== note.path ||
      prev.deleted !== note.deleted ||
      prev.meta.title !== note.meta.title ||
      prev.meta.titled !== note.meta.titled ||
      prev.meta.id !== note.meta.id ||
      prev.meta.aliases?.length !== note.meta.aliases?.length ||
      (prev.meta.aliases && note.meta.aliases && prev.meta.aliases.some((a, i) => a !== note.meta.aliases![i]))
    ) {
      this.titleMetaStamp++;
    }
  }

  private deleteEntry(id: string): void {
    if (this.online && this.ready) this.catalogDirtyIds.add(id);
    if (this.notes.delete(id)) {
      this.titleMetaStamp++;
      this.notesStamp++;
      this.placeStamp++;
    }
    this.dirtyIds.delete(id);
    if (this.fullIds.delete(id)) this.fullNotesStamp++;
    this.prefetched.delete(id);
  }

  private async load(userId: string): Promise<void> {
    const generation = this.generation;
    const db = await openLocalDb(userId, this.online);
    if (generation !== this.generation) {
      db.close();
      return;
    }
    this.db = db;
    const [storedNotes, snapshot, storedShared, storedGroups, storedCursor, storedSpaceSig, storedOps, storedPinned] = await Promise.all([
      this.db.getAll('notes'),
      this.online ? this.db.get('catalog', 'snapshot') : Promise.resolve(undefined),
      this.db.get('meta', 'sharedFolders'),
      this.db.get('meta', 'groups'),
      this.online ? this.db.get('meta', 'cursor') : Promise.resolve(undefined),
      this.online ? this.db.get('meta', 'spaceSig') : Promise.resolve(undefined),
      this.online ? this.db.getAll('ops') : Promise.resolve([] as QueuedOp[]),
      this.db.get('meta', 'pinnedFolders'),
    ]);
    if (generation !== this.generation) return;
    this.pinnedSet = new Set(Array.isArray(storedPinned) ? (storedPinned as string[]) : []);
    this.pendingOps = [...storedOps].sort((a, b) => a.order - b.order);
    this.opOrder = this.pendingOps.reduce((m, o) => Math.max(m, o.order), 0);
    if (snapshot?.catalog) {
      // Older format: read it, and write the per-note records on the next save
      for (const s of decodeCompactCatalog(snapshot.catalog)) {
        if (!s.deleted) this.setEntry(catalogFromSynced(s));
      }
      this.catalogRewrite = true;
    } else if (this.online && snapshot) {
      const records = await this.db.getAll('catalog', IDBKeyRange.bound(CATALOG_KEY_PREFIX, `${CATALOG_KEY_PREFIX}\uffff`));
      if (generation !== this.generation) return;
      for (const s of records as unknown as SyncedNote[]) {
        if (!s.deleted) this.setEntry(catalogFromSynced(s));
      }
    }
    for (const n of storedNotes) {
      this.setEntry(n.meta ? n : withMeta(n));
    }
    this.sharedFolders = (storedShared as SharedFolder[] | undefined) ?? snapshot?.sharedFolders ?? [];
    this.groups = (storedGroups as GroupInfo[] | undefined) ?? snapshot?.groups ?? [];
    if (this.online) {
      const c = typeof storedCursor === 'number' ? storedCursor : snapshot?.cursor;
      this.memCursor = typeof c === 'number' ? c : null;
      this.spaceSig = typeof storedSpaceSig === 'string' ? storedSpaceSig : snapshot?.spaceSig ?? null;
    }
    // Together with the emit below: a render in between would keep an empty folder list for this stamp
    this.pathStamp++;
    this.ready = true;
    this.emit();
    window.addEventListener('online', this.kick);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('beforeunload', this.onPageHide);
    document.addEventListener('visibilitychange', this.onVisible);
    this.interval = setInterval(() => document.visibilityState === 'visible' && this.kick(), 60_000);
    this.connectEvents();
    await this.sync();
  }

  private generation = 0;

  close() {
    this.generation++;
    this.opening = null;
    this.userId = '';
    if (this.interval) clearInterval(this.interval);
    if (this.prefetchTimer) {
      clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.catalogSaveTimer) {
      clearTimeout(this.catalogSaveTimer);
      this.catalogSaveTimer = null;
    }
    this.events?.close();
    this.events = null;
    this.sseOpened = false;
    this.pendingOps = [];
    this.opOrder = 0;
    this.flushingOps = null;
    this.flushOpsAgain = false;
    this.indexStampListeners.clear();
    presence.reset();
    this.notes.clear();
    this.notesStamp++;
    this.placeStamp++;
    this.dirtyIds.clear();
    this.fullIds.clear();
    this.prefetched.clear();
    this.prefetchQueue.clear();
    this.linkHintsMap.clear();
    this.revalidating.clear();
    this.linkLookupCache = null;
    this.recentCache = null;
    this.spaceSig = null;
    this.titleMetaStamp++;
    this.pathStamp++;
    this.memCursor = null;
    this.lastSync = null;
    this.lastSeq = null;
    this.fetching.clear();
    this.relinks = [];
    this.sharedFolders = [];
    this.groups = [];
    this.pinnedSet.clear();
    this.pinnedStamp = -1;
    this.variableStamp = -1;
    this.syncing = null;
    this.again = false;
    this.ready = false;
    this.db?.close();
    this.db = null;
    this.emit();
    window.removeEventListener('online', this.kick);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('beforeunload', this.onPageHide);
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  private lastSyncStart = 0;
  /** Coming back to the app syncs (and hiding with unsaved edits flushes immediately) */
  private onVisible = () => {
    if (document.visibilityState === 'hidden') {
      if (this.standalone || this.pendingCount() > 0) this.flushKeepalive();
      return;
    }
    if (Date.now() - this.lastSyncStart > 15_000) this.kick();
  };
  private onPageHide = () => this.flushKeepalive();
  kick = () => void this.sync();

  /** Flushes dirty notes and queued online ops with keepalive so closing the app window persists edits to SQLite */
  flushKeepalive() {
    try {
      this.onBeforeFlush();
    } catch {
      // ignore editor flush issues during unload
    }
    if (this.catalogSaveTimer) {
      clearTimeout(this.catalogSaveTimer);
      this.catalogSaveTimer = null;
      void this.flushCatalogSave();
    }
    if (this.online && this.pendingOps.length > 0) {
      const opBody = JSON.stringify({ ops: this.pendingOps.map((q) => q.op) });
      if (opBody.length <= 60_000 && typeof fetch === 'function') {
        void fetch('/api/online/ops', {
          method: 'POST',
          keepalive: true,
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: opBody,
        }).catch(() => {});
      } else {
        void this.sync();
      }
    }
    const changes = [...this.notes.values()].filter((n) => n.dirty).map(toChange);
    if (!changes.length) return;
    const body = JSON.stringify({ changes });
    // Fetch keepalive allows up to ~64 KiB; chunk larger payloads cleanly if needed
    if (body.length <= 60_000 && typeof fetch === 'function') {
      void fetch('/api/sync', {
        method: 'POST',
        keepalive: true,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body,
      }).catch(() => {});
    } else {
      void this.sync();
    }
  }

  private connectEvents() {
    if (typeof EventSource === 'undefined') return;
    this.sseOpened = false;
    this.events = new EventSource(`/api/events?client=${clientId}`);
    this.events.addEventListener('changed', this.kick);
    this.events.addEventListener('hello', presence.reconnected);
    // The server's version (lib/update.ts): a deploy restarts the server, the stream reconnects and the app updates at once
    this.events.addEventListener('hello', (e) => {
      try {
        const { version } = JSON.parse((e as MessageEvent<string>).data) as { version?: unknown };
        if (typeof version === 'string') window.dispatchEvent(new CustomEvent(SERVER_VERSION_EVENT, { detail: version }));
      } catch {
        // malformed event: ignore
      }
    });
    this.events.addEventListener('hello', () => {
      const reconnected = this.sseOpened;
      this.sseOpened = true;
      void this.loadNotifications();
      if (reconnected) this.kick();
    });
    this.events.addEventListener('note-delta', (e) => {
      try {
        void this.applyNoteDelta(JSON.parse((e as MessageEvent<string>).data) as NoteDeltaEvent);
      } catch {
        // malformed event: ignore
      }
    });
    this.events.addEventListener('catalog-delta', (e) => {
      try {
        void this.applyCatalogDelta(JSON.parse((e as MessageEvent<string>).data) as CatalogDeltaEvent);
      } catch {
        // malformed event: ignore
      }
    });
    this.events.addEventListener('task-delta', (e) => {
      try {
        onlineTasks.applyDelta(JSON.parse((e as MessageEvent<string>).data) as TaskDeltaEvent);
      } catch {
        // malformed event: ignore
      }
    });
    this.events.addEventListener('index-stamp', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent<string>).data) as IndexStampEvent;
        this.indexStamp++;
        this.indexStampListeners.forEach((l) => l());
        onlineGraph.onIndexStamp(data.graphStamp);
        onlineQueries.onIndexStamp();
      } catch {
        // malformed event: ignore
      }
    });
    this.events.addEventListener('notification', () => void this.loadNotifications());
    this.events.addEventListener('comments', (e) => {
      try {
        const { noteId } = JSON.parse((e as MessageEvent<string>).data) as { noteId: string };
        this.commentListeners.forEach((fn) => fn(noteId));
      } catch {
        // malformed event: ignore
      }
    });
    this.events.addEventListener('presence', (e) => {
      try {
        presence.receive(JSON.parse((e as MessageEvent<string>).data));
      } catch {
        // malformed event: ignore
      }
    });
    this.events.addEventListener('cursor', (e) => {
      try {
        presence.receiveCursor(JSON.parse((e as MessageEvent<string>).data));
      } catch {
        // malformed event: ignore
      }
    });
  }

  private scheduleCatalogSave(): void {
    if (!this.online || !this.db) return;
    if (this.catalogSaveTimer) clearTimeout(this.catalogSaveTimer);
    this.catalogSaveTimer = setTimeout(() => {
      this.catalogSaveTimer = null;
      void this.flushCatalogSave();
    }, 1500);
  }

  /** Records to write for the entries changed since the last write (all of them after a full rewrite) */
  private takeCatalogChanges(): { put: SyncedNote[]; remove: string[]; rewrite: boolean } {
    const rewrite = this.catalogRewrite;
    const ids = rewrite ? this.notes.keys() : this.catalogDirtyIds;
    const put: SyncedNote[] = [];
    const remove: string[] = [];
    for (const id of ids) {
      const n = this.notes.get(id);
      if (!n || n.deleted || n.path.startsWith(SYSTEM_PREFIX)) remove.push(id);
      else put.push(toSyncedCatalog(n));
    }
    this.catalogDirtyIds = new Set();
    this.catalogRewrite = false;
    return { put, remove, rewrite };
  }

  private async flushCatalogSave(): Promise<void> {
    if (!this.online || !this.db || this.memCursor === null) return;
    const { put, remove, rewrite } = this.takeCatalogChanges();
    const header: PersistedCatalog = { cursor: this.memCursor, spaceSig: this.spaceSig, sharedFolders: this.sharedFolders, groups: this.groups };
    try {
      await this.writeCatalogRecords(put, remove, rewrite, header, this.memCursor);
    } catch (e) {
      // Keep what was not written for the next attempt
      for (const s of put) this.catalogDirtyIds.add(s.id);
      for (const id of remove) this.catalogDirtyIds.add(id);
      if (rewrite) this.catalogRewrite = true;
      throw e;
    }
  }

  /** Only changed records, in chunks so a first sync of 100,000 notes does not block the page in one go */
  private async writeCatalogRecords(put: SyncedNote[], remove: string[], rewrite: boolean, header: PersistedCatalog, cursor: number): Promise<void> {
    const db = this.db;
    if (!db) return;
    const CHUNK = 4000;
    const records = put.length + remove.length;
    if (records <= CHUNK && !rewrite) {
      const tx = db.transaction(['catalog', 'meta'], 'readwrite');
      this.putCatalogRecords(tx.objectStore('catalog'), put, remove, header);
      await Promise.all([tx.objectStore('meta').put(cursor, 'cursor'), tx.done]);
      return;
    }
    if (rewrite) {
      const tx = db.transaction('catalog', 'readwrite');
      await Promise.all([tx.store.clear(), tx.done]);
    }
    for (let i = 0; i < put.length; i += CHUNK) {
      const tx = db.transaction('catalog', 'readwrite');
      this.putCatalogRecords(tx.store, put.slice(i, i + CHUNK), [], null);
      await tx.done;
    }
    const tx = db.transaction(['catalog', 'meta'], 'readwrite');
    this.putCatalogRecords(tx.objectStore('catalog'), [], remove, header);
    await Promise.all([tx.objectStore('meta').put(cursor, 'cursor'), tx.done]);
  }

  private putCatalogRecords(store: { put(value: never, key?: string): Promise<unknown>; delete(key: string): Promise<unknown> }, put: SyncedNote[], remove: string[], header: PersistedCatalog | null): void {
    for (const s of put) void store.put(s as never, `${CATALOG_KEY_PREFIX}${s.id}`);
    for (const id of remove) void store.delete(`${CATALOG_KEY_PREFIX}${id}`);
    if (header) void store.put(header as never, 'snapshot');
  }

  private rewriteAllCatalog(): { put: SyncedNote[]; remove: string[]; rewrite: boolean } {
    this.catalogRewrite = true;
    return this.takeCatalogChanges();
  }

  private async applyNoteDelta(delta: NoteDeltaEvent): Promise<void> {
    if (!this.online || !this.ready || !this.db) return;
    const server = delta.note;
    const local = this.notes.get(server.id);
    if (local && local.version > server.version) return;
    if (local && local.version === server.version && !local.dirty) {
      if (
        isLocalNote(local) &&
        local.content === server.content &&
        local.versioning === server.versioning &&
        (local.releases?.length ?? 0) === (server.releases?.length ?? 0)
      ) {
        return;
      }
    }
    if (!local || !local.dirty) {
      const cachedAt = local && isLocalNote(local) ? local.cachedAt : Date.now();
      await this.storeMany([fromSynced(server, cachedAt ? { cachedAt } : {})]);
      return;
    }
    if (isLocalNote(local)) {
      const base = local.base ?? local.content;
      const merged = merge3(base, local.content, server.content);
      if (merged.clean) {
        await this.put(
          fromSynced(server, {
            content: merged.text,
            path: local.path,
            dirty: true,
            base: server.content,
            basePath: server.path,
            ...(local.cachedAt ? { cachedAt: local.cachedAt } : {}),
          })
        );
        this.schedule(250);
      } else {
        await this.resolveConflict(local, server);
      }
    }
  }

  private async applyCatalogDelta(delta: CatalogDeltaEvent): Promise<void> {
    if (!this.online || !this.ready || !this.db) return;
    let pathChanged = false;
    let specialChanged = false;
    const toStore: (CatalogNote | LocalNote)[] = [];
    const toRemove: string[] = [];
    const toRevalidate: string[] = [];

    for (const id of delta.revoked ?? []) {
      if (this.notes.has(id)) {
        this.deleteEntry(id);
        toRemove.push(id);
        pathChanged = true;
      }
    }

    for (const server of delta.notes) {
      const local = this.notes.get(server.id);
      if (server.deleted) {
        if (local && !local.dirty) {
          this.deleteEntry(server.id);
          toRemove.push(server.id);
          pathChanged = true;
        } else if (local?.dirty) {
          await this.resolveConflict(local, server);
        }
        continue;
      }
      if (local && local.version > server.version) continue;
      if (!local || local.path !== server.path) pathChanged = true;
      if (isSchemaPath(server.path) || isVariablesPath(server.path) || isNoteTypePath(server.path) || isHabitsPath(server.path)) {
        specialChanged = true;
      }
      if (local?.dirty) {
        if (local.version < server.version) {
          if (server.partial) toRevalidate.push(server.id);
          else await this.resolveConflict(local, server);
        }
        continue;
      }
      if (server.partial && local && isLocalNote(local)) {
        if (local.version < server.version) toRevalidate.push(server.id);
        continue;
      }
      if (server.partial) {
        this.setEntry(catalogFromSynced(server));
      } else {
        toStore.push(fromSynced(server));
      }
    }

    if (pathChanged) this.pathStamp++;
    if (toStore.length || toRemove.length) {
      await this.storeMany(toStore, toRemove);
    } else if (delta.notes.length || (delta.revoked?.length ?? 0) > 0) {
      this.emit();
    }

    if (delta.cursor > (this.memCursor ?? 0)) {
      this.memCursor = delta.cursor;
      this.lastSeq = delta.cursor;
    }
    this.scheduleCatalogSave();

    for (const id of toRevalidate) void this.revalidate(id);
    if (specialChanged) {
      this.pinnedStamp = -1;
      this.variableStamp = -1;
    }
    if (specialChanged || pathChanged) {
      void this.loadPinnedFolders().catch(() => this.schedule());
      if (specialChanged) void this.loadVariableNotes().catch(() => this.schedule());
    }
  }

  private async applyTagRenameDeltas(res: Extract<OnlineOpResult, { status: 'ok'; kind: 'tag.rename' }>): Promise<void> {
    if (!this.db) return;
    const toStore: LocalNote[] = [];
    const toRevalidate: string[] = [];
    const taskDeltas: { id: string; title?: string; tasks: NonNullable<(typeof res.deltas)[number]['tasks']> }[] = [];
    for (const d of res.deltas) {
      const local = this.notes.get(d.id);
      if (local && !local.dirty) {
        if (isLocalNote(local)) {
          toRevalidate.push(d.id);
        } else {
          this.setEntry({ ...local, version: d.version, updatedAt: d.updatedAt, meta: d.meta });
        }
      }
      if (d.tasks) taskDeltas.push({ id: d.id, ...(d.taskTitle ? { title: d.taskTitle } : {}), tasks: d.tasks });
    }
    if (res.seq > (this.memCursor ?? 0)) {
      this.memCursor = res.seq;
      this.lastSeq = res.seq;
    }
    if (toStore.length) await this.storeMany(toStore);
    else if (res.deltas.length) this.emit();
    if (taskDeltas.length) onlineTasks.applyDelta({ cursor: res.seq, notes: taskDeltas });
    this.scheduleCatalogSave();
    if (toRevalidate.length) await Promise.all(toRevalidate.map((id) => this.revalidate(id)));
  }

  private readonly opPrevTasks = new Map<string, ReturnType<typeof onlineTasks.optimisticToggle>>();

  private async enqueueOnlineOp(op: Exclude<OnlineOp, TagRenameOp>, opts?: { dbProperty?: DbProperty }): Promise<void> {
    if (!this.db || isReadOnly()) return;
    const note = this.notes.get(op.noteId);
    if (!note || note.deleted || note.access === 'read') return;

    const isOffline = !this.standalone && typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isOffline && !isLocalNote(note)) {
      showToast(t('online.offlineUnloaded'), 'warn');
      return;
    }

    let rollback: QueuedOp['rollback'];
    let updatedLocal: LocalNote | null = null;
    let prevTasks: ReturnType<typeof onlineTasks.optimisticToggle>;

    if (isLocalNote(note)) {
      rollback = { noteId: note.id, content: note.content, meta: note.meta, version: note.version, updatedAt: note.updatedAt };
      const applied = applyOnlineOpContent(note.content, op, { dbProperty: opts?.dbProperty });
      if (!applied.ok) {
        showToast(t('online.opConflict'), 'warn');
        return;
      }
      if (applied.content === note.content) return;
      updatedLocal = withMeta({ ...note, content: applied.content, updatedAt: Date.now() });
      this.setEntry(updatedLocal);
      if (op.kind === 'task.toggle') {
        if (onlineTasks.notes.has(note.id)) prevTasks = onlineTasks.optimisticToggle(note.id, op.line, op.text, op.status);
        else onlineTasks.applyDelta({ notes: [extractOnlineTaskNote(note.id, applied.content)] });
      }
    } else {
      rollback = { noteId: note.id, meta: note.meta, version: note.version, updatedAt: note.updatedAt };
      if (op.kind === 'task.toggle') {
        prevTasks = onlineTasks.optimisticToggle(op.noteId, op.line, op.text, op.status);
        const curTask = onlineTasks.notes.get(op.noteId);
        if (curTask) {
          const total = curTask.tasks.length;
          const open = curTask.tasks.filter((tk) => tk[1] !== 'done').length;
          this.setEntry({ ...note, meta: { ...note.meta, tasks: { open, total } } });
        }
      }
    }

    const queued: QueuedOp = { id: newId(), order: ++this.opOrder, op, createdAt: Date.now(), rollback };
    if (prevTasks) this.opPrevTasks.set(queued.id, prevTasks);
    this.pendingOps.push(queued);

    // Persist the op for offline resilience, but do not make the request wait for it (or for the views that
    // re-render on `emit`): at 100,000 notes those cost more than the request itself.
    const storeNames: ('ops' | 'notes')[] = updatedLocal ? ['ops', 'notes'] : ['ops'];
    const tx = this.db.transaction(storeNames, 'readwrite');
    const writes: Promise<unknown>[] = [tx.objectStore('ops').put(queued)];
    if (updatedLocal) writes.push(tx.objectStore('notes').put(updatedLocal));
    writes.push(tx.done);
    const persisted = Promise.all(writes);

    if (isOffline) {
      queueMicrotask(() => this.emit());
      await persisted;
      this.setState('offline');
      return;
    }
    const flushed = this.flushOps();
    queueMicrotask(() => this.emit());
    await persisted;
    await flushed;
  }

  private flushOps(keepRejected = false): Promise<void> {
    if (this.flushingOps) {
      this.flushOpsAgain = true;
      return this.flushingOps;
    }
    this.flushingOps = this.runFlushOps(keepRejected).finally(() => {
      this.flushingOps = null;
      if (this.flushOpsAgain) {
        this.flushOpsAgain = false;
        void this.flushOps();
      }
    });
    return this.flushingOps;
  }

  private async runFlushOps(keepRejected: boolean): Promise<void> {
    while (this.pendingOps.length > 0 && this.db) {
      if (!this.standalone && typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.setState('offline');
        break;
      }
      const batch = this.pendingOps.slice(0, 50);
      try {
        const res = await api<{ results: OnlineOpResult[] }>('/online/ops', {
          method: 'POST',
          json: { ops: batch.map((q) => q.op) },
        });
        const results = res.results ?? [];
        const tx = this.db.transaction(['ops', 'notes'], 'readwrite');
        const opsStore = tx.objectStore('ops');
        const notesStore = tx.objectStore('notes');
        const pendingPromises: Promise<unknown>[] = [];
        let retained = false;

        for (let i = 0; i < batch.length; i++) {
          const q = batch[i];
          const r = results[i];
          if (!r || (keepRejected && r.status !== 'ok')) {
            this.rejectedOps++;
            retained = true;
            continue;
          }
          this.pendingOps = this.pendingOps.filter((item) => item.id !== q.id);
          pendingPromises.push(opsStore.delete(q.id));
          const prevTasks = this.opPrevTasks.get(q.id);
          this.opPrevTasks.delete(q.id);
          if (r.status === 'ok' && r.kind === 'tag.rename') {
            await this.applyTagRenameDeltas(r);
            continue;
          }
          if (r.status === 'ok') {
            const local = this.notes.get(r.noteId);
            if (local) {
              if (isLocalNote(local)) {
                const merged = local.dirty && r.content !== undefined
                  ? merge3(local.base ?? local.content, local.content, r.content)
                  : null;
                // Keep the old base on overlap so the ordinary push conflict path saves a local copy.
                if (!merged || merged.clean) {
                  const updated: LocalNote = withMeta({
                    ...local,
                    content: merged?.text ?? r.content ?? local.content,
                    version: r.version,
                    updatedAt: local.dirty ? local.updatedAt : r.updatedAt,
                    ...(local.dirty && r.content !== undefined ? { base: r.content } : {}),
                  });
                  this.setEntry(updated);
                  pendingPromises.push(notesStore.put(updated));
                }
              } else {
                this.setEntry({ ...local, version: r.version, updatedAt: r.updatedAt, meta: r.meta });
              }
            }
            if (r.tasks !== undefined) {
              onlineTasks.applyDelta({
                cursor: r.seq,
                notes: [{ id: r.noteId, ...(r.taskTitle ? { title: r.taskTitle } : {}), tasks: r.tasks }],
              });
            }
            if (r.seq > (this.memCursor ?? 0)) {
              this.memCursor = r.seq;
              this.lastSeq = r.seq;
            }
          } else {
            this.rejectedOps++;
            if (r.status === 'forbidden') showToast(t('online.opForbidden'), 'warn');
            else if (r.status === 'conflict') showToast(t('online.opConflict'), 'warn');

            const local = this.notes.get(r.noteId);
            if (local?.dirty) continue;
            if (local && r.serverVersion !== undefined && r.serverUpdatedAt !== undefined && r.serverMeta) {
              if (isLocalNote(local) && r.serverContent !== undefined) {
                const restored: LocalNote = withMeta({
                  ...local,
                  content: r.serverContent,
                  version: r.serverVersion,
                  updatedAt: r.serverUpdatedAt,
                  meta: r.serverMeta,
                  dirty: false,
                });
                this.setEntry(restored);
                pendingPromises.push(notesStore.put(restored));
                onlineTasks.applyDelta({ notes: [extractOnlineTaskNote(r.noteId, r.serverContent)] });
              } else if (!isLocalNote(local)) {
                this.setEntry({ ...local, version: r.serverVersion, updatedAt: r.serverUpdatedAt, meta: r.serverMeta });
                if (prevTasks) onlineTasks.restoreNote(r.noteId, prevTasks);
              }
            } else if (local && q.rollback) {
              if (isLocalNote(local) && q.rollback.content !== undefined) {
                const restored: LocalNote = withMeta({
                  ...local,
                  content: q.rollback.content,
                  version: q.rollback.version ?? local.version,
                  updatedAt: q.rollback.updatedAt ?? local.updatedAt,
                  dirty: false,
                });
                this.setEntry(restored);
                pendingPromises.push(notesStore.put(restored));
              } else if (!isLocalNote(local) && q.rollback.meta) {
                this.setEntry({ ...local, meta: q.rollback.meta });
              }
              if (prevTasks) onlineTasks.restoreNote(r.noteId, prevTasks);
            }
          }
        }
        pendingPromises.push(tx.done);
        await Promise.all(pendingPromises);
        this.emit();
        this.scheduleCatalogSave();
        if (retained) break;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          this.setState('error', t('common.signedOutError'));
          this.onUnauthorized();
          break;
        }
        this.setState('offline');
        break;
      }
    }
  }

  // ------------------------------------------------------------------ online mode

  /** Online mode: the sync cursor lives in memory (each start loads the catalog again) */
  private memCursor: number | null = null;
  /** The last sync cursor (`seq`) this device pulled up to, for the status bar; null before the first pull */
  lastSeq: number | null = null;
  private fetching = new Map<string, Promise<LocalNote | undefined>>();
  /** Online mode: renames whose links the server still has to rewrite (sent with the next sync) */
  private relinks: { noteId: string; oldName: string; newName: string }[] = [];

  /** True while only the note's catalog entry is on the device (online mode): its text loads when it opens */
  isPartial(id: string): boolean {
    return !!this.notes.get(id)?.partial;
  }

  /**
   * The note with its text when already loaded in memory (or prefetched); `undefined` when missing, deleted or still
   * a catalog entry. Code that needs `content` must use `full(id)` or `ensureFull(id)` rather than `get(id)`.
   */
  full(id: string): LocalNote | undefined {
    const n = this.notes.get(id);
    if (n && !n.deleted && isLocalNote(n)) return n;
    const pre = this.prefetched.get(id);
    return pre && !pre.deleted ? pre : undefined;
  }

  /** Pre-resolved wikilinks and auto-link hints returned by `POST /api/sync/notes?links=1` */
  linkHints(id: string, version: number): NoteLinkHints | undefined {
    const entry = this.linkHintsMap.get(id);
    return entry && entry.version === version ? entry.hints : undefined;
  }

  /** Changes when a catalog entry gains or loses its locally stored body. */
  getFullNotesStamp(): number {
    return this.fullNotesStamp;
  }

  /** Notes currently held in full on this device (at most `effectiveMaxCached()`) */
  cachedFullNotes(): LocalNote[] {
    const out: LocalNote[] = [];
    for (const id of this.fullIds) {
      const n = this.notes.get(id);
      if (n && !n.deleted && isLocalNote(n)) out.push(n);
    }
    return out;
  }

  /**
   * Notes the browser can search itself: online, only those whose text is loaded (the server answers for the rest);
   * offline, all of them.
   */
  locallySearchable(): CatalogNote[] {
    const all = this.list();
    return this.online ? all.filter((n) => isLocalNote(n) || this.prefetched.has(n.id)) : all;
  }

  /** Top `limit` most recently updated non-hidden notes in O(N) without sorting the entire 100k catalog */
  recentNotes(limit: number, opts?: { includeMemory?: boolean }): CatalogNote[] {
    const includeMemory = !!opts?.includeMemory;
    if (this.recentCache && this.recentCache.version === this.notesStamp && this.recentCache.includeMemory === includeMemory && this.recentCache.limit === limit) {
      return this.recentCache.items;
    }
    const top: CatalogNote[] = [];
    let minTime = -Infinity;
    for (const n of this.notes.values()) {
      if (n.deleted || n.path.startsWith(SYSTEM_PREFIX) || isHiddenPath(n.path)) continue;
      if (!includeMemory && this.isMemoryNote(n)) continue;
      if (top.length >= limit && n.updatedAt <= minTime) continue;
      let pos = top.length;
      while (pos > 0 && top[pos - 1].updatedAt < n.updatedAt) pos--;
      top.splice(pos, 0, n);
      if (top.length > limit) top.pop();
      minTime = top[top.length - 1].updatedAt;
    }
    this.recentCache = { version: this.notesStamp, includeMemory, limit, items: top };
    return top;
  }

  /**
   * The note with its text: fetched from the server when the device has only its catalog entry, then kept (up to
   * `effectiveMaxCached()` notes). Rejects when the server cannot be reached.
   */
  ensureFull(id: string): Promise<LocalNote | undefined> {
    const note = this.notes.get(id);
    if (!note) return Promise.resolve(undefined);
    if (isLocalNote(note)) return Promise.resolve(note);
    const pre = this.prefetched.get(id);
    if (pre && pre.version === note.version) {
      this.prefetched.delete(id);
      const promoted: LocalNote = { ...pre, cachedAt: Date.now() };
      return this.storeMany([promoted]).then(async () => {
        await this.evictCached();
        return this.full(id);
      });
    }
    const running = this.fetching.get(id);
    if (running) return running;
    const p = this.fetchFull([id])
      .then(async () => {
        await this.evictCached();
        return this.full(id);
      })
      .finally(() => this.fetching.delete(id));
    this.fetching.set(id, p);
    return p;
  }

  /**
   * The note for an edit of its text: loaded first in online mode (a table cell, a task on the task page, a status on
   * the board of a note that was never opened); undefined when it is gone or its text cannot be loaded
   */
  private async withText(id: string): Promise<LocalNote | undefined> {
    if (this.notes.get(id)?.partial) await this.ensureFull(id).catch(() => {});
    return this.full(id);
  }

  /**
   * Queues speculative background prefetch of note bodies into an in-memory cache (`this.prefetched`).
   * Never writes unopened notes to IndexedDB `notes` store.
   */
  prefetch(ids: string | string[]): void {
    if (!this.online) return;
    const list = Array.isArray(ids) ? ids : [ids];
    let added = false;
    for (const id of list) {
      const note = this.notes.get(id);
      if (!note || !note.partial || note.deleted) continue;
      const pre = this.prefetched.get(id);
      if (pre && pre.version === note.version) continue;
      if (this.fetching.has(id)) continue;
      this.prefetchQueue.add(id);
      added = true;
    }
    if (added && !this.prefetchTimer) {
      this.prefetchTimer = setTimeout(() => {
        this.prefetchTimer = null;
        void this.flushPrefetch();
      }, 50);
    }
  }

  private async flushPrefetch(): Promise<void> {
    if (!this.online || !this.prefetchQueue.size) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.prefetchQueue.clear();
      return;
    }
    const batch = [...this.prefetchQueue].slice(0, PREFETCH_BATCH);
    for (const id of batch) this.prefetchQueue.delete(id);
    if (this.prefetchQueue.size && !this.prefetchTimer) {
      this.prefetchTimer = setTimeout(() => {
        this.prefetchTimer = null;
        void this.flushPrefetch();
      }, 50);
    }
    try {
      const res = await api<FetchNotesResponse>('/sync/notes?links=1', { method: 'POST', json: { ids: batch } });
      if (res.links) {
        for (const [id, hints] of Object.entries(res.links)) {
          const v = res.notes.find((n) => n.id === id)?.version;
          if (v !== undefined) this.linkHintsMap.set(id, { version: v, hints });
        }
      }
      for (const server of res.notes) {
        const local = this.notes.get(server.id);
        if (!local || !local.partial || local.deleted) continue;
        this.prefetched.delete(server.id);
        this.prefetched.set(server.id, fromSynced(server));
        while (this.prefetched.size > MAX_PREFETCHED) {
          const oldest = this.prefetched.keys().next().value;
          if (oldest === undefined) break;
          this.prefetched.delete(oldest);
        }
      }
    } catch {
      // Speculative prefetch ignores network errors
    }
  }

  /** Prefetches open/pinned tabs, favorite notes, and the latest 7 daily notes after sync */
  private prefetchWarmSet(): void {
    if (!this.online) return;
    const ids = new Set<string>();
    for (const id of tabIds()) ids.add(id);
    for (const id of this.favoriteIds().slice(0, 20)) ids.add(id);
    const dailyCfg = this.features().daily;
    if (dailyCfg.enabled) {
      const extractDate = createDailyDateExtractor(dailyCfg);
      const dailies: { id: string; date: string }[] = [];
      for (const n of this.notes.values()) {
        if (n.deleted || !n.partial) continue;
        const d = extractDate(n.path);
        if (d) dailies.push({ id: n.id, date: d });
      }
      dailies.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      for (const d of dailies.slice(0, 7)) ids.add(d.id);
    }
    if (ids.size) this.prefetch([...ids]);
  }

  /**
   * Stale-while-revalidate for a cached note: checks the server version in the background and merges newer
   * changes via `merge3` (preserving concurrent local edits).
   */
  revalidate(id: string): Promise<void> {
    if (!this.online) return Promise.resolve();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve();
    const existing = this.revalidating.get(id);
    if (existing) return existing;
    const generation = this.generation;
    const p = (async () => {
      try {
        const current = this.notes.get(id);
        if (!current || current.deleted || current.partial || current.version === 0) return;
        const res = await api<FetchNotesResponse>('/sync/notes?links=1', { method: 'POST', json: { ids: [id] } });
        if (generation !== this.generation) return;
        const server = res.notes.find((n) => n.id === id);
        if (!server) return;
        if (res.links?.[id]) this.linkHintsMap.set(id, { version: server.version, hints: res.links[id] });
        const latest = this.notes.get(id);
        if (!latest || latest.deleted || !isLocalNote(latest) || server.version <= latest.version) return;
        if (!latest.dirty) {
          await this.storeMany([fromSynced(server, latest.cachedAt ? { cachedAt: latest.cachedAt } : {})]);
          return;
        }
        const merged = merge3(latest.base ?? latest.content, latest.content, server.content);
        if (merged.clean) {
          await this.put({
            ...latest,
            content: merged.text,
            version: server.version,
            base: server.content,
            basePath: server.path,
            updatedAt: Math.max(latest.updatedAt, server.updatedAt),
          });
        } else {
          await this.resolveConflict(latest, server);
        }
      } catch {
        // Background revalidation ignores transient network failures
      } finally {
        if (generation === this.generation) this.revalidating.delete(id);
      }
    })();
    this.revalidating.set(id, p);
    return p;
  }

  /** Texts from the server, in batches; local edits made meanwhile (a move, a deletion) are kept */
  private async fetchFull(ids: string[], opts: { keep?: boolean } = {}): Promise<void> {
    const generation = this.generation;
    const query = this.online ? '?links=1' : '';
    for (let i = 0; i < ids.length && generation === this.generation; i += FETCH_BATCH) {
      const { notes, links } = await api<FetchNotesResponse>(`/sync/notes${query}`, {
        method: 'POST',
        json: { ids: ids.slice(i, i + FETCH_BATCH) },
      });
      if (generation !== this.generation) return;
      if (links) {
        for (const [id, hints] of Object.entries(links)) {
          const v = notes.find((n) => n.id === id)?.version;
          if (v !== undefined) this.linkHintsMap.set(id, { version: v, hints });
        }
      }
      const now = Date.now();
      const full: LocalNote[] = [];
      for (const server of notes) {
        const local = this.notes.get(server.id);
        if (!local || !local.partial) continue;
        if (local.dirty) {
          // Moved or deleted here before the text came: the text joins the pending change
          const { partial: _p, ...rest } = local;
          full.push(withMeta({ ...rest, content: server.content, version: server.version, base: server.content, basePath: server.path, cachedAt: now }));
        } else full.push(fromSynced(server, opts.keep ? {} : { cachedAt: now }));
      }
      await this.storeMany(full);
    }
  }

  /** Writes many notes to memory and IndexedDB in one transaction with one update (#64); catalog entries stay in memory */
  private async storeMany(list: (CatalogNote | LocalNote)[], removed: string[] = []): Promise<void> {
    if (!list.length && !removed.length) return;
    let pathChanged = removed.length > 0;
    for (const n of list) {
      const previous = this.notes.get(n.id);
      if (!previous || previous.path !== n.path || previous.deleted !== n.deleted || previous.access !== n.access) pathChanged = true;
      this.setEntry(n);
    }
    for (const id of removed) this.deleteEntry(id);
    if (pathChanged) this.pathStamp++;
    this.emit();
    if (!this.db) return;
    const tx = this.db.transaction('notes', 'readwrite');
    await Promise.all([
      ...list.map((n) => (n.partial && !n.dirty ? tx.store.delete(n.id) : tx.store.put(isLocalNote(n) ? n : ({ ...n, content: '' } as LocalNote)))),
      ...removed.map((id) => tx.store.delete(id)),
      tx.done,
    ]);
  }

  /** `pathStamp` of the last look at pinned and database folders (online mode) */
  private pinnedStamp = -1;

  /** Canonical space key for a note (`''` = own, `'g:<id>'` = group, `'u:<owner>'` = shared) */
  private spaceKeyOf(n: CatalogNote): string {
    if (n.group) return `g:${n.group}`;
    if (n.owner) return `u:${n.owner}`;
    return '';
  }

  /** Effective online mode for a space (`''`/`'own'`, `'g:<id>'`, or `'u:<owner>'`) */
  isSpaceOnline(space = ''): boolean {
    if (!this.online) return false;
    if (space === '' || space === 'own') return this.ownOnline;
    if (space.startsWith('g:')) return this.group(space.slice(2))?.online ?? this.online;
    // Only folder shares carry the owner's mode; a directly shared note always arrives in full, so it counts as offline
    if (space.startsWith('u:')) return this.sharedFolders.find((folder) => folder.owner === space.slice(2))?.online ?? false;
    return this.online;
  }

  /** Key in `pinnedSet` for a space + folder */
  private pinKey(folder: string, space = ''): string {
    const clean = cleanFolder(folder);
    const s = space === 'own' ? '' : space;
    return `${s}|${clean}`;
  }

  /** All user-pinned offline folder keys (`<space>|<folder>`) */
  pinnedFolders(): string[] {
    return [...this.pinnedSet];
  }

  /** True when a folder (in own space `''` or `g:<groupId>`) is pinned for offline availability */
  isFolderPinned(folder: string, space = ''): boolean {
    return this.pinnedSet.has(this.pinKey(folder, space));
  }

  private pinLoading = new Set<string>();
  private pinFailed = new Set<string>();

  /** `loading` until the notes of a pinned folder are saved on the device, `failed` when that did not work (retry with `pinFolder`) */
  pinStatus(folder: string, space = ''): 'none' | 'loading' | 'failed' | 'ready' {
    const key = this.pinKey(folder, space);
    if (!this.pinnedSet.has(key)) return 'none';
    if (this.pinLoading.has(key)) return 'loading';
    return this.pinFailed.has(key) ? 'failed' : 'ready';
  }

  /** Menu label of the offline action for a folder, following `pinStatus` */
  pinLabel(folder: string, space = ''): string {
    const status = this.pinStatus(folder, space);
    if (status === 'loading') return t('nav.pinOfflineLoading');
    if (status === 'failed') return t('nav.pinOfflineRetry');
    return status === 'ready' ? t('nav.unpinOffline') : t('nav.pinOffline');
  }

  /** Marks a folder (and its subfolders) as available offline in online mode and fetches its notes; a failed download can be retried */
  async pinFolder(folder: string, space = ''): Promise<void> {
    const key = this.pinKey(folder, space);
    if (this.pinLoading.has(key)) return;
    if (this.pinnedSet.has(key) && !this.pinFailed.has(key)) return;
    this.pinnedSet.add(key);
    this.pinnedStamp = -1;
    if (this.db) await this.db.put('meta', [...this.pinnedSet], 'pinnedFolders');
    if (!this.online) {
      this.emit();
      return;
    }
    this.pinLoading.add(key);
    this.pinFailed.delete(key);
    this.emit();
    try {
      if (!this.standalone && typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('offline');
      await this.loadPinnedFolders();
      if (this.pinnedStamp === -1) throw new Error('incomplete');
    } catch {
      this.pinFailed.add(key);
      showToast(t('nav.pinOfflineFailed'), 'warn', { label: t('nav.pinOfflineRetry'), run: () => this.pinFolder(folder, space) });
    } finally {
      this.pinLoading.delete(key);
      this.emit();
    }
  }

  /** Removes a folder's offline pin and lets normal cache eviction reclaim its non-database notes */
  async unpinFolder(folder: string, space = ''): Promise<void> {
    const key = this.pinKey(folder, space);
    if (!this.pinnedSet.delete(key)) return;
    this.pinFailed.delete(key);
    this.pinnedStamp = -1;
    if (this.db) await this.db.put('meta', [...this.pinnedSet], 'pinnedFolders');
    if (this.online) {
      const now = Date.now();
      const demoted: LocalNote[] = [];
      const databaseFolders = this.databaseFolderSet();
      for (const id of this.fullIds) {
        const n = this.notes.get(id);
        if (n && !n.deleted && isLocalNote(n) && !n.dirty && !n.cachedAt && !this.isProtectedLocal(n, databaseFolders)) {
          demoted.push({ ...n, cachedAt: now });
        }
      }
      if (demoted.length) await this.storeMany(demoted);
      await this.evictCached();
    }
    this.emit();
  }

  /** Toggles offline pinning for a folder and returns the new pinned state */
  async togglePinFolder(folder: string, space = ''): Promise<boolean> {
    if (this.pinStatus(folder, space) === 'failed') {
      await this.pinFolder(folder, space);
      return true;
    }
    if (this.isFolderPinned(folder, space)) {
      await this.unpinFolder(folder, space);
      return false;
    }
    await this.pinFolder(folder, space);
    return true;
  }

  private matchesUserPin(space: string, folder: string): boolean {
    if (!this.pinnedSet.size) return false;
    if (this.pinnedSet.has(`${space}|`)) return true;
    for (let f = folder; f; ) {
      if (this.pinnedSet.has(`${space}|${f}`)) return true;
      const cut = f.lastIndexOf('/');
      f = cut < 0 ? '' : f.slice(0, cut);
    }
    return false;
  }

  private isProtectedLocal(n: CatalogNote, databaseFolders?: ReturnType<Vault['databaseFolderSet']>): boolean {
    if (!this.isSpaceOnline(this.spaceKeyOf(n))) return true;
    if (n.path.startsWith(SYSTEM_PREFIX)) return true;
    if (isVariablesPath(n.path) || isNoteTypePath(n.path) || isHabitsPath(n.path) || isSchemaPath(n.path)) return true;
    const space = this.spaceKeyOf(n);
    const folder = splitPath(n.path).folder;
    if (this.matchesUserPin(space, folder)) return true;
    // Also protect database folder notes
    const dbSpaces = databaseFolders ?? this.databaseFolderSet();
    if (dbSpaces.folders.has(`${space}|${folder}`)) return true;
    if (folder.endsWith(`/${MILESTONE_FOLDER}`) && dbSpaces.folders.has(`${space}|${folder.slice(0, -MILESTONE_FOLDER.length - 1)}`)) return true;
    if (folder !== '' && dbSpaces.deep.size) {
      for (let f = folder; ; ) {
        const cut = f.lastIndexOf('/');
        f = cut < 0 ? '' : f.slice(0, cut);
        if (dbSpaces.deep.has(`${space}|${f}`)) return true;
        if (!f) break;
      }
    }
    return false;
  }

  private databaseFolderSet(): { folders: Set<string>; deep: Set<string> } {
    const folders = new Set<string>();
    const deep = new Set<string>();
    for (const d of this.notes.values()) {
      if (d.deleted || !isSchemaPath(d.path)) continue;
      const space = this.spaceKeyOf(d);
      const folder = splitPath(d.path).folder;
      const key = `${space}|${folder}`;
      folders.add(key);
      if (folder && parseDatabase(this.full(d.id)?.content ?? '')?.subfolders) deep.add(key);
    }
    return { folders, deep };
  }

  /**
   * Online mode: loads and keeps full text for database folders (tables, ticket projects, milestones) and
   * user-pinned offline folders, not counted among the `MAX_CACHED` opened notes. Looked at again when a path or pin changes.
   */
  private async loadPinnedFolders(): Promise<void> {
    const stamp = this.pathStamp;
    if (this.pinnedStamp === stamp) return;
    const databases = [...this.notes.values()].filter((n) => !n.deleted && isSchemaPath(n.path));
    if (!databases.length && !this.pinnedSet.size) {
      this.pinnedStamp = stamp;
      return;
    }
    // The database notes first: whether a table takes in its subfolders is written in them
    const missing = databases.filter((n) => n.partial).map((n) => n.id);
    if (missing.length) await this.fetchFull(missing, { keep: true });
    const { folders, deep } = this.databaseFolderSet();
    /** A folder inside a database that takes in its subfolders */
    const inDeep = (space: string, folder: string) => {
      if (!deep.size) return false;
      for (let f = folder; ; ) {
        const cut = f.lastIndexOf('/');
        f = cut < 0 ? '' : f.slice(0, cut);
        if (deep.has(`${space}|${f}`)) return true;
        if (!f) return false;
      }
    };
    const ids: string[] = [];
    for (const n of this.notes.values()) {
      if (n.deleted || n.path.startsWith(SYSTEM_PREFIX)) continue;
      const folder = splitPath(n.path).folder;
      const space = this.spaceKeyOf(n);
      const inDatabase =
        folders.has(`${space}|${folder}`) ||
        (folder.endsWith(`/${MILESTONE_FOLDER}`) && folders.has(`${space}|${folder.slice(0, -MILESTONE_FOLDER.length - 1)}`)) ||
        (folder !== '' && inDeep(space, folder));
      const inPin = this.matchesUserPin(space, folder);
      if (!inDatabase && !inPin) continue;
      if (n.partial) ids.push(n.id);
      // Opened before: no longer one of the opened notes that make room for others
      else if (n.cachedAt) this.setEntry({ ...n, cachedAt: undefined });
    }
    // Set only once loaded: when the server cannot be reached, the next sync tries again
    if (ids.length) await this.fetchFull(ids, { keep: true });
    this.pinnedStamp = stamp;
    if (this.pinFailed.size) {
      this.pinFailed.clear();
      this.emit();
    }
  }

  /** `pathStamp` of the last look at the variable definitions (online mode) */
  private variableStamp = -1;

  /** Online mode: the notes that define variables and custom types are loaded in full and kept, every note of their space may need them */
  private async loadVariableNotes(): Promise<void> {
    const stamp = this.pathStamp;
    if (this.variableStamp === stamp) return;
    const ids: string[] = [];
    for (const n of this.notes.values()) {
      if (n.deleted || !(isVariablesPath(n.path) || isNoteTypePath(n.path) || isHabitsPath(n.path))) continue;
      if (n.partial) ids.push(n.id);
      else if (n.cachedAt) this.setEntry({ ...n, cachedAt: undefined });
    }
    if (ids.length) await this.fetchFull(ids, { keep: true });
    this.variableStamp = stamp;
  }

  /** Keeps the texts of at most `effectiveMaxCached()` opened notes; the ones opened longest ago become catalog entries again */
  private async evictCached(): Promise<void> {
    const limit = effectiveMaxCached();
    if (this.fullIds.size <= limit) return;
    const candidates: LocalNote[] = [];
    for (const id of this.fullIds) {
      const n = this.notes.get(id);
      if (n && !n.deleted && isLocalNote(n) && n.cachedAt) candidates.push(n);
    }
    if (candidates.length <= limit) return;
    const databaseFolders = this.databaseFolderSet();
    const cached = candidates.filter((n) => !this.isProtectedLocal(n, databaseFolders));
    cached.sort((a, b) => (a.cachedAt ?? 0) - (b.cachedAt ?? 0));
    const slim = cached
      .slice(0, Math.max(0, cached.length - limit))
      .filter((n) => !n.dirty && n.id !== this.viewing)
      .map(toCatalogEntry);
    await this.storeMany(slim);
  }

  /** Re-applies the `MAX_CACHED` limit after the per-device setting changes */
  async applyCacheLimit(): Promise<void> {
    if (this.online) await this.evictCached();
  }

  /** Sends the renames whose links the server rewrites (online mode); kept for the next sync when that fails */
  private async sendRelinks(): Promise<void> {
    while (this.relinks.length) {
      await api('/sync/relink', { method: 'POST', json: this.relinks[0] });
      this.relinks.shift();
    }
  }

  // ------------------------------------------------------------------ queries

  /** Visible notes (no system notes, no deleted ones) */
  list(): CatalogNote[] {
    // Kept until the next change: many views ask on every render (#64). Callers filter or copy before sorting
    if (this.listCache?.version !== this.notesStamp) this.listCache = { version: this.notesStamp, notes: [...this.notes.values()].filter((n) => !n.deleted && !n.path.startsWith(SYSTEM_PREFIX)) };
    return this.listCache.notes;
  }
  private listCache: { version: number; notes: CatalogNote[] } | null = null;

  get(id: string): CatalogNote | undefined {
    const n = this.notes.get(id);
    return n && !n.deleted ? n : undefined;
  }

  pendingCount(): number {
    return this.dirtyIds.size + this.pendingOps.length;
  }

  private foldersNoteId() {
    return `sysfolders-${this.userId}`;
  }

  private foldersCache: { stamp: number; stored: string | undefined; lang: string; folders: string[] } | null = null;

  /** All folders of the own space, sorted; kept until the next change, since every view with a folder list asks (#64) */
  folders(): string[] {
    const lang = getLang();
    // Depends only on the paths and the stored folder list, not on texts: typing keeps it
    const stored = this.full(this.foldersNoteId())?.content;
    const c = this.foldersCache;
    if (c && c.stamp === this.pathStamp && c.stored === stored && c.lang === lang) return c.folders;
    // Shared between callers: frozen, so nobody changes it by accident
    const folders = Object.freeze(this.computeFolders()) as string[];
    this.foldersCache = { stamp: this.pathStamp, stored, lang, folders };
    return folders;
  }

  private computeFolders(): string[] {
    const set = new Set<string>();
    const addWithParents = (folder: string) => {
      const parts = folder.split('/').filter(Boolean);
      for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/'));
    };
    const note = this.full(this.foldersNoteId());
    if (note) {
      try {
        for (const f of JSON.parse(note.content) as string[]) addWithParents(f);
      } catch {
        // broken system note: folders still come from the notes
      }
    }
    for (const n of this.list()) {
      if (n.access !== 'owner') continue;
      addWithParents(splitPath(n.path).folder);
    }
    return [...set].sort((a, b) => compareText(a, b));
  }

  private indexCache: { version: number; index: LinkIndex } | null = null;

  /**
   * Link index over all visible notes, rebuilt lazily after changes. Built from the previous index, so only changed
   * notes are parsed again, and a change that touches no title or link keeps the lookup tables (#64).
   */
  links(): LinkIndex {
    if (!this.indexCache || this.indexCache.version !== this.version) {
      const index = new LinkIndex(this.list(), this.roleConfig(), this.indexCache?.index as LinkIndex<CatalogNote> | undefined);
      this.indexCache = { version: this.version, index };
    }
    return this.indexCache.index;
  }

  /** Bumped when a note is added, removed, moved or renamed */
  private pathStamp = 0;

  /**
   * Bumped in the note map itself whenever a note appears, goes, or changes its path, access or group: what lookups by
   * path and the navigation counts depend on. Ticking a task or typing keeps it, so they skip the scan over every note.
   */
  private placeStamp = 0;
  private byPathCache: { stamp: number; ids: Map<string, string[]> } | null = null;
  private navCountsCache: { stamp: number; counts: { inbox: number; shared: number; own: number } } | null = null;

  /** Ids of the listed notes with this path (lower case) */
  private idsByPath(lowerPath: string): string[] {
    if (this.byPathCache?.stamp !== this.placeStamp) {
      const ids = new Map<string, string[]>();
      for (const n of this.list()) {
        const key = n.path.toLowerCase();
        const list = ids.get(key);
        if (list) list.push(n.id);
        else ids.set(key, [n.id]);
      }
      this.byPathCache = { stamp: this.placeStamp, ids };
    }
    return this.byPathCache.ids.get(lowerPath) ?? [];
  }

  /** How many notes the navigation shows as own, shared with the user and in the own inbox (hidden notes left out) */
  navCounts(): { inbox: number; shared: number; own: number } {
    if (this.navCountsCache?.stamp !== this.placeStamp) {
      const counts = { inbox: 0, shared: 0, own: 0 };
      for (const n of this.list()) {
        if (isHiddenPath(n.path)) continue;
        if (n.access === 'owner') {
          counts.own++;
          if (splitPath(n.path).folder === INBOX_FOLDER) counts.inbox++;
        } else if (!n.group) {
          counts.shared++;
        }
      }
      this.navCountsCache = { stamp: this.placeStamp, counts };
    }
    return this.navCountsCache.counts;
  }

  /**
   * Resolves a wikilink target (`title`, `alias`, `id`, Zettel prefix, or `Folder/Title`) from catalog metadata
   * without building a 100k-note `LinkIndex` on the main thread.
   */
  resolveLink(target: string): string | null {
    const raw = target.trim();
    if (!raw) return null;
    if (!this.linkLookupCache || this.linkLookupCache.pathStamp !== this.pathStamp || this.linkLookupCache.metaStamp !== this.titleMetaStamp) {
      this.linkLookupCache = {
        pathStamp: this.pathStamp,
        metaStamp: this.titleMetaStamp,
        lookup: buildCatalogLinkLookup(this.list(), this.roleConfig()),
      };
    }
    const key = raw.replace(/#.*$/, '').replace(/\|.*$/, '').trim().replace(/\.md$/i, '');
    if (!key) return null;
    return resolveCatalogLink(this.linkLookupCache.lookup, key);
  }

  /** The title a [[link]] to this note shows (file name, or the project/frontmatter title of a project home) */
  linkTitleOf(id: string): string {
    const n = this.get(id);
    if (!n) return '';
    if (!this.online) return this.links().notes.get(id)?.title ?? splitPath(n.path).name;
    return isFolderProjectHome(n.path, this.roleConfig()) ? projectTitleOfMeta(n.path, n.meta, this.roleConfig()) : splitPath(n.path).name;
  }

  /** Number that changes whenever paths, titles or aliases (everything auto-links depend on) change */
  getAutoLinkStamp = () => this.pathStamp + this.titleMetaStamp;

  findByTitle(title: string): CatalogNote | undefined {
    const id = this.online ? this.resolveLink(title) : this.links().resolve(title);
    if (id) return this.get(id);
    const t = title.trim().toLowerCase();
    return this.list().find((n) => splitPath(n.path).name.toLowerCase() === t || n.path.toLowerCase() === `${t}.md`);
  }

  // ------------------------------------------------------------------ edits

  private async put(note: CatalogNote | LocalNote) {
    const previous = this.notes.get(note.id);
    if (isLocalNote(note)) note = withMeta(note);
    if (!previous || previous.path !== note.path || previous.deleted !== note.deleted) this.pathStamp++;
    if (!note.dirty) {
      // Synced: the content itself is the base
      if ('base' in note || note.basePath !== undefined) {
        const { base: _base, basePath: _basePath, ...rest } = note as LocalNote;
        note = isLocalNote(note) ? (rest as LocalNote) : (rest as CatalogNote);
      }
    } else if (note.version > 0 && ((isLocalNote(note) && note.base === undefined) || (!isLocalNote(note) && note.basePath === undefined))) {
      // First local edit since the last sync: remember what it started from (for merging with others' edits)
      const before = this.notes.get(note.id);
      if (before && !before.dirty && before.version === note.version) {
        note = isLocalNote(note) && isLocalNote(before)
          ? { ...note, base: before.content, basePath: before.path }
          : { ...note, basePath: before.path };
      }
    }
    this.setEntry(note);
    this.emit();
    if (note.partial && !note.dirty) await this.db?.delete('notes', note.id);
    else await this.db?.put('notes', isLocalNote(note) ? note : ({ ...note, content: '' } as LocalNote));
  }

  /** A free path for `title` in `folder` of one space (own notes, one other owner's space, or a group) */
  private uniquePath(folder: string, title: string, ignoreId?: string, space = 'own'): string {
    let candidate = joinPath(folder, title);
    const taken = (path: string) => [...this.notes.values()].some((n) => !n.deleted && n.id !== ignoreId && n.path === path && spaceOf(n) === space);
    for (let i = 2; taken(candidate); i++) {
      candidate = joinPath(folder, `${title} ${i}`);
    }
    return candidate;
  }

  /** A note the user creates; blocked in read-only mode */
  async create(folder: string, title: string, content = ''): Promise<LocalNote> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    // A new empty note in a database folder (#76) starts with the properties prefilled
    if (content === '' && folder) {
      const dbEntries = this.list()
        .filter((n) => n.access === 'owner' && !n.group)
        .map((n) => this.full(n.id))
        .filter((n): n is LocalNote => !!n);
      const dbNote = findDatabaseNote(folder, dbEntries);
      const db = dbNote && parseDatabase(dbNote.content);
      if (db && !isDatabasePath(`${folder}/${title}.md`)) content = this.newRowContent(dbNote.content, db, title, this.features().tickets.enabled);
    }
    return this.insert(folder, title, content);
  }

  /** Content of a new empty note in a database folder: a ticket in a project where tickets are on, else the database's properties */
  private newRowContent(dbContent: string, db: Database, title: string, ticketsOn: boolean): string {
    const project = ticketsOn ? parseProject(dbContent) : null;
    return project ? newTicketContent({ key: project.key, status: project.workflow[0], checklist: checklistOf(project) }) : newDatabaseNoteContent(db, title);
  }

  /** A note in a folder another user shares with this user: it belongs to them and lives in their space */
  async createShared(shared: SharedFolder, title: string, content = ''): Promise<LocalNote> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    if (!shared.canCreate) throw new Error(t('vault.sharedNoCreate'));
    const now = Date.now();
    const path = this.uniquePath(shared.folder, title, undefined, `user:${shared.owner}`);
    const note: LocalNote = {
      id: newId(),
      path,
      content,
      version: 0,
      createdAt: now,
      updatedAt: now,
      deleted: false,
      access: 'write',
      owner: shared.owner,
      ...(shared.canDelete ? { canDelete: true } : {}),
      dirty: true,
      meta: noteMeta(path, content, { updatedAt: now }),
    };
    await this.put(note);
    this.schedule();
    return note;
  }

  // ------------------------------------------------------------------ groups (#58)

  group(id: string | undefined): GroupInfo | undefined {
    return id ? this.groups.find((g) => g.id === id) : undefined;
  }

  /** Visible notes of a group */
  groupNotes(groupId: string): CatalogNote[] {
    return this.list().filter((n) => n.group === groupId);
  }

  /** Folders of a group, from the paths of its notes (with their parents) */
  groupFolders(groupId: string): string[] {
    const set = new Set<string>();
    for (const n of this.groupNotes(groupId)) {
      const parts = splitPath(n.path).folder.split('/').filter(Boolean);
      for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/'));
    }
    return [...set].sort((a, b) => compareText(a, b));
  }

  /** Groups the user may create notes in (and move notes into) */
  writableGroups(): GroupInfo[] {
    return this.groups.filter((g) => canWriteInGroup(g.role));
  }

  /** A group note the user may rename, move and delete (owners and editors of the group) */
  managesGroupNote(note: CatalogNote): boolean {
    return !!note.group && note.access === 'write' && canWriteInGroup(this.group(note.group)?.role);
  }

  /** A new note in a group: it belongs to the group, every member sees it */
  async createInGroup(groupId: string, folder: string, title: string, content = ''): Promise<LocalNote> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    const group = this.group(groupId);
    if (!group || !canWriteInGroup(group.role)) throw new Error(t('groups.noWrite'));
    // A new empty note in a group database or project starts with its properties too
    if (content === '' && folder && !isDatabasePath(`${folder}/${title}.md`)) {
      const dbEntries = this.groupNotes(groupId)
        .map((n) => this.full(n.id))
        .filter((n): n is LocalNote => !!n);
      const dbNote = findDatabaseNote(folder, dbEntries);
      const db = dbNote && parseDatabase(dbNote.content);
      if (db) content = this.newRowContent(dbNote.content, db, title, !!group.features?.tickets);
    }
    const now = Date.now();
    const path = this.uniquePath(folder, title, undefined, `group:${group.id}`);
    const note: LocalNote = {
      id: newId(),
      path,
      content,
      version: 0,
      createdAt: now,
      updatedAt: now,
      deleted: false,
      access: 'write',
      owner: group.name,
      group: group.id,
      canDelete: true,
      dirty: true,
      meta: noteMeta(path, content, { updatedAt: now }),
    };
    await this.put(note);
    this.schedule();
    return note;
  }

  /**
   * Copies a note next to itself as "<name> (Copy)" (localized). Works for own notes, group notes the user may
   * write and notes in a shared folder that allows new notes; a frontmatter `id` is left out so links keep
   * resolving to the original.
   */
  async duplicate(id: string): Promise<LocalNote> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    // Online mode: copied with its text
    const note = await this.ensureFull(id);
    if (!note || note.deleted) throw new Error(t('vault.duplicateMissing'));
    const { folder, name } = splitPath(note.path);
    const title = t('note.copyName', { name });
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(note.content)?.[1];
    const content = frontmatter && /^id:/im.test(frontmatter) ? setFrontmatter(note.content, { id: null }) : note.content;
    if (note.group) return this.createInGroup(note.group, folder, title, content);
    if (note.access === 'owner') return this.insert(folder, title, content);
    const shared = this.sharedFolderOf(note);
    if (!shared) throw new Error(t('vault.sharedNoCreate'));
    return this.createShared(shared, title, content);
  }

  /**
   * Moves own notes into a group (online only): a single note lands in `target`, a whole `folder` keeps its name
   * and structure below it. Shares of the notes end; links between them keep working.
   */
  async moveToGroup(groupId: string, noteIds: string[], target: string, folder?: string): Promise<GroupMoveResult> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    await this.sync();
    if (noteIds.some((id) => this.notes.get(id)?.dirty)) throw new Error(t('groups.moveNotSynced'));
    const result = await api<GroupMoveResult>(`/groups/${encodeURIComponent(groupId)}/move`, { method: 'POST', json: { noteIds, target, ...(folder ? { folder } : {}) } });
    if (folder) {
      await this.setFolders(this.storedFolders().filter((f) => f !== folder && !f.startsWith(`${folder}/`)));
      // Folder shares of the moved folder end with it
      void api('/folders/deleted', { method: 'POST', json: { folder } }).catch(() => {});
    }
    await this.sync();
    return result;
  }

  /** Own notes inside `folder` and its subfolders (what moving the folder into a group takes along) */
  notesOfFolder(folder: string): CatalogNote[] {
    return this.notesBelow(folder);
  }

  /** The shared folder (of its owner) a shared note lies in, the innermost one first */
  sharedFolderOf(note: CatalogNote): SharedFolder | undefined {
    if (note.access === 'owner') return undefined;
    return this.sharedFolders
      .filter((f) => f.owner === note.owner && note.path.startsWith(`${f.folder}/`))
      .sort((a, b) => b.folder.length - a.folder.length)[0];
  }

  /** Also used by sync (conflict copies) and the first start, which read-only mode must not stop */
  private async insert(folder: string, title: string, content: string): Promise<LocalNote> {
    const now = Date.now();
    const path = this.uniquePath(folder, title);
    const note: LocalNote = {
      id: newId(),
      path,
      content,
      version: 0,
      createdAt: now,
      updatedAt: now,
      deleted: false,
      access: 'owner',
      dirty: true,
      meta: noteMeta(path, content, { updatedAt: now }),
    };
    await this.put(note);
    this.schedule();
    return note;
  }

  async update(id: string, patch: { content?: string; folder?: string; title?: string }): Promise<void> {
    const note = this.notes.get(id);
    if (!note || note.access === 'read' || isReadOnly()) return;
    let path = note.path;
    if ((note.access === 'owner' || this.managesGroupNote(note)) && (patch.folder !== undefined || patch.title !== undefined)) {
      const cur = splitPath(note.path);
      path = this.uniquePath(patch.folder ?? cur.folder, patch.title ?? cur.name, id, spaceOf(note));
    }
    if (isLocalNote(note)) {
      // A remote note's text is never written: whatever wants to (a task, a mention, an old tab) changes its frontmatter at most
      const content = patch.content !== undefined ? keepRemoteBody(note.content, normalizeDueWords(patch.content)) : note.content;
      if (content === note.content && path === note.path) return;
      await this.put({ ...note, content, path, updatedAt: Date.now(), dirty: true });
    } else {
      if (patch.content !== undefined || path === note.path) return;
      await this.put({ ...note, path, updatedAt: Date.now(), dirty: true });
    }
    const oldName = splitPath(note.path).name;
    const newName = splitPath(path).name;
    if (oldName !== newName) await this.relink(id, oldName, newName);
    // Someone else has the note open: hand the edit over right away
    this.schedule(presence.isLive(id) ? 250 : 1200);
  }

  /** After a rename every [[Old Title]] in notes the user may edit points to the new title */
  private async relink(renamedId: string, oldName: string, newName: string) {
    if (this.online) {
      // The server holds the texts: it rewrites the links, the changed notes come back with the next pull
      this.relinks.push({ noteId: renamedId, oldName, newName });
      return;
    }
    for (const n of [...this.notes.values()]) {
      if (n.deleted || n.id === renamedId || n.access === 'read' || !isLocalNote(n) || !n.content.includes('[[')) continue;
      const content = renameWikiLinks(n.content, oldName, newName);
      if (content !== n.content) await this.put({ ...n, content, updatedAt: Date.now(), dirty: true });
    }
  }

  private tagCache: { version: number; tags: { tag: string; count: number }[] } | null = null;

  /** All tags of the visible notes with their note counts, most used first (tag autocomplete) */
  tagCounts(): { tag: string; count: number }[] {
    if (!this.tagCache || this.tagCache.version !== this.version) {
      const tags = [...notesByTag(this.list())].map(([tag, ids]) => ({ tag, count: ids.length }));
      tags.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
      this.tagCache = { version: this.version, tags };
    }
    return this.tagCache.tags;
  }

  /** Own notes (no system notes, nothing shared by others): the scope of the tag overview */
  ownNotes(): CatalogNote[] {
    return this.list().filter((n) => n.access === 'owner');
  }

  /**
   * Renames a tag (and the tags nested below it) in all own notes; onto an existing tag this merges them.
   * Like `relink`, every changed note is a normal synced edit. Returns the number of changed notes.
   */
  /** New contents for many notes at once: one IndexedDB transaction and one emit (#64); returns how many changed */
  async updateContents(changes: { id: string; content: string }[]): Promise<number> {
    if (isReadOnly()) return 0;
    const now = Date.now();
    const written: LocalNote[] = [];
    for (const c of changes) {
      const before = this.notes.get(c.id);
      // Online mode: a catalog entry's text is not here, so a new text for it was computed from nothing
      if (!before || before.deleted || !isLocalNote(before) || before.access === 'read' || before.content === c.content) continue;
      let note: LocalNote = withMeta({ ...before, content: keepRemoteBody(before.content, c.content), updatedAt: now, dirty: true });
      if (note.base === undefined && note.version > 0 && !before.dirty) note = { ...note, base: before.content, basePath: before.path };
      this.setEntry(note);
      written.push(note);
    }
    if (!written.length) return 0;
    this.emit();
    if (this.db) {
      const tx = this.db.transaction('notes', 'readwrite');
      await Promise.all([...written.map((n) => tx.store.put(n)), tx.done]);
    }
    this.schedule();
    return written.length;
  }

  async renameTag(from: string, to: string): Promise<number> {
    if (isReadOnly()) return 0;
    if (this.online) {
      const cleanFrom = normalizeTag(from);
      const cleanTo = normalizeTag(to);
      if (!cleanFrom || !cleanTo || cleanFrom === cleanTo || !isValidTag(cleanFrom) || !isValidTag(cleanTo)) return 0;
      await this.sync();
      const res = await api<OnlineOpResult & { results?: OnlineOpResult[] }>('/online/ops', {
        method: 'POST',
        json: { kind: 'tag.rename', from: cleanFrom, to: cleanTo },
      });
      if (res.status === 'ok' && res.kind === 'tag.rename') {
        await this.applyTagRenameDeltas(res);
        return res.changed;
      }
      return 0;
    }
    let changed = 0;
    for (const entry of this.ownNotes()) {
      const n = this.full(entry.id);
      if (!n) continue;
      const content = renameTag(n.content, from, to);
      if (content === n.content) continue;
      await this.put({ ...n, content, updatedAt: Date.now(), dirty: true });
      changed++;
    }
    if (changed) this.schedule();
    return changed;
  }

  /** Replaces the first plain mention of the target's title in `noteId` with a link */
  async linkMention(noteId: string, targetId: string) {
    const note = await this.withText(noteId);
    const target = this.get(targetId);
    if (!note || !target) return;
    const full = this.links().notes.get(targetId)?.title ?? splitPath(target.path).name;
    for (const name of this.links().mentionNames(targetId)) {
      const content = linkFirstMention(note.content, name, full);
      if (content !== note.content) return this.update(noteId, { content });
    }
  }

  // ------------------------------------------------------------------ Daily Notes, PARA, Zettelkasten & Features

  private featuresCache: { version: number; features: FeatureSettings } | null = null;

  /** The feature settings; kept until the next change, since many views ask on every render (#64) */
  features(): FeatureSettings {
    if (this.featuresCache?.version !== this.version) this.featuresCache = { version: this.version, features: normalizeFeatures(this.setting(FEATURES_SETTING), this.folders(), this.defaultFeatures) };
    return this.featuresCache.features;
  }

  roleConfig(): RoleFolderMap {
    const f = this.features();
    return {
      inbox: INBOX_FOLDER,
      projects: f.para.enabled ? f.para.folders.projects : null,
      areas: f.para.enabled ? f.para.folders.areas : null,
      resources: f.para.enabled ? f.para.folders.resources : null,
      archive: f.para.enabled ? f.para.folders.archive : null,
      zettel: f.zettel.enabled ? f.zettel.folder : null,
    };
  }

  /** Due date of tasks without their own date: tasks in a daily note belong to its day */
  taskDueResolver(): (path: string) => string | null {
    return dailyDueResolver(this.features().daily);
  }

  findDailyNote(date: Date | string = new Date()): CatalogNote | undefined {
    const { daily } = this.features();
    if (!daily.enabled) return undefined;
    const dateObj = typeof date === 'string' ? parseDate(date) : date;
    const resolved = resolveDailyNote(daily, dateObj, getLang());
    for (const id of this.idsByPath(resolved.path.toLowerCase())) {
      const n = this.get(id);
      if (n && n.access === 'owner' && !n.path.startsWith(SYSTEM_PREFIX)) return n;
    }
    return undefined;
  }

  async openDailyNote(date: Date | string = new Date()): Promise<CatalogNote> {
    const { daily } = this.features();
    const dateObj = typeof date === 'string' ? parseDate(date) : date;
    const resolved = resolveDailyNote(daily, dateObj, getLang());
    const target = resolved.path.toLowerCase();
    const existing = this.list().find((n) => n.access === 'owner' && n.path.toLowerCase() === target);
    if (existing) return existing;
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    // The title already shows the date, so the daily template starts without a heading
    const vars = { title: resolved.name, date: toDateString(dateObj) };
    return this.insert(resolved.folder, resolved.name, inlineValues('own', resolved.folder, this.withTypeDefaults('own', fillTemplate(this.dailyTemplate(), vars), vars)));
  }

  /** Settings of weekly or monthly notes (#73) */
  periodSettings(kind: PeriodKind) {
    const f = this.features();
    return kind === 'week' ? f.weekly : f.monthly;
  }

  /** The weekly or monthly note of the period containing `date`, if it exists */
  findPeriodicNote(kind: PeriodKind, date: Date | string = new Date()): CatalogNote | undefined {
    const settings = this.periodSettings(kind);
    if (!settings.enabled) return undefined;
    const target = resolvePeriodicNote(kind, settings, date, getLang()).path.toLowerCase();
    return this.list().find((n) => n.access === 'owner' && n.path.toLowerCase() === target);
  }

  /** Opens the weekly or monthly note of the period containing `date`, creating it from its template */
  async openPeriodicNote(kind: PeriodKind, date: Date | string = new Date()): Promise<CatalogNote> {
    const existing = this.findPeriodicNote(kind, date);
    if (existing) return existing;
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    const lang = getLang();
    const settings = this.periodSettings(kind);
    const resolved = resolvePeriodicNote(kind, settings, date, lang);
    const { daily, weekly } = this.features();
    const content = fillPeriodicTemplate(kind, this.periodicTemplate(kind), date, {
      title: resolved.name,
      lang,
      // Links to the day's and week's notes, also those not written yet (they open as new notes)
      dayName: daily.enabled ? (d) => resolveDailyNote(daily, parseDate(d), lang).name : undefined,
      weekName: weekly.enabled ? (w) => resolvePeriodicNote('week', weekly, w, lang).name : undefined,
    });
    if (settings.folder && !this.storedFolders().includes(settings.folder)) await this.setFolders([...this.storedFolders(), settings.folder]);
    return this.insert(resolved.folder, resolved.name, inlineValues('own', resolved.folder, this.withTypeDefaults('own', content, { title: resolved.name, date: toDateString(typeof date === 'string' ? parseDate(date) : date) })));
  }

  periodicTemplate(kind: PeriodKind): string {
    const stored = this.setting(kind === 'week' ? WEEKLY_TEMPLATE_SETTING : MONTHLY_TEMPLATE_SETTING);
    return typeof stored === 'string' ? stored : defaultPeriodicTemplate(kind, getLang());
  }

  async savePeriodicTemplate(kind: PeriodKind, content: string): Promise<void> {
    await this.setSetting(kind === 'week' ? WEEKLY_TEMPLATE_SETTING : MONTHLY_TEMPLATE_SETTING, content);
  }

  async updateFeatures(next: FeatureSettings): Promise<FeatureSettings> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    const prev = this.features();
    const clean = normalizeFeatures(next, this.folders(), this.defaultFeatures);
    await this.setSetting(FEATURES_SETTING, clean);
    const needed: string[] = [];
    if (clean.para.enabled) {
      needed.push(clean.para.folders.projects, clean.para.folders.areas, clean.para.folders.resources, clean.para.folders.archive);
    }
    if (clean.zettel.enabled) needed.push(clean.zettel.folder);
    if (clean.recipe.enabled) needed.push(clean.recipe.folder);
    if (clean.daily.enabled && clean.daily.folder && (!prev.daily.enabled || clean.daily.folder !== prev.daily.folder)) {
      needed.push(clean.daily.folder);
    }
    const existing = new Set(this.storedFolders());
    const missing = needed.map((f) => cleanFolder(f)).filter((f) => f && !existing.has(f));
    if (missing.length) await this.setFolders([...this.storedFolders(), ...missing]);
    return clean;
  }

  async setFrontmatter(id: string, updates: Record<string, string | null>) {
    if (this.online) {
      const note = this.notes.get(id);
      if (note && !note.dirty && note.version > 0) {
        return this.enqueueOnlineOp({ kind: 'frontmatter.set', noteId: id, updates, baseVersion: note.version });
      }
    }
    const note = await this.withText(id);
    if (note) await this.update(id, { content: setFrontmatter(note.content, updates) });
  }

  async setDbCell(id: string, prop: DbProperty, value: DbValue): Promise<void> {
    if (this.online) {
      const note = this.notes.get(id);
      if (note && !note.dirty && note.version > 0) {
        return this.enqueueOnlineOp(
          { kind: 'db.setCell', noteId: id, property: prop.name, propertyType: prop.type, value, baseVersion: note.version },
          { dbProperty: prop }
        );
      }
    }
    const note = await this.withText(id);
    if (note) await this.update(id, { content: setCell(note.content, prop, value) });
  }

  async setTicketFields(
    id: string,
    fields: Partial<Record<TicketSetField, string | number | string[] | null>>
  ): Promise<void> {
    if (this.online) {
      const note = this.notes.get(id);
      if (note && !note.dirty && note.version > 0) {
        return this.enqueueOnlineOp({ kind: 'ticket.set', noteId: id, fields, baseVersion: note.version });
      }
    }
    const note = await this.withText(id);
    if (note) await this.update(id, { content: setTicketFields(note.content, fields) });
  }

  /** Converts a single-file project (`<projects>/<Name>.md`) into a folder project (`<projects>/<Name>/Home.md`) */
  async convertProjectToFolder(id: string): Promise<boolean> {
    const note = this.get(id);
    const rc = this.roleConfig();
    if (!note || note.access !== 'owner' || isReadOnly() || !rc.projects) return false;
    if (!isSingleProjectFile(note.path, rc)) return false;
    const { folder, name } = splitPath(note.path);
    let targetFolder = `${folder}/${name}`;
    for (
      let i = 2;
      [...this.notes.values()].some(
        (n) => !n.deleted && n.id !== id && n.path.toLowerCase() === `${targetFolder}/${PROJECT_HOME_NAME}.md`.toLowerCase()
      );
      i++
    ) {
      targetFolder = `${folder}/${name} ${i}`;
    }
    const targetPath = this.uniquePath(targetFolder, PROJECT_HOME_NAME, id);
    await this.put({ ...note, path: targetPath, updatedAt: Date.now(), dirty: true });
    const existingFolders = new Set(this.storedFolders());
    if (!existingFolders.has(targetFolder)) await this.setFolders([...existingFolders, targetFolder]);
    const leaf = targetFolder.split('/').pop()!;
    if (leaf !== name) await this.relink(id, name, leaf);
    this.schedule();
    return true;
  }

  /** Renames a project note; for folder projects (`Home.md`), renames its folder so the project name and subnotes stay together */
  async renameProject(id: string, nextTitle: string): Promise<void> {
    const note = this.get(id);
    const rc = this.roleConfig();
    if (!note || note.access !== 'owner' || isReadOnly()) return;
    const cleanLeaf = nextTitle.trim().replace(/[\\/]/g, '-');
    if (!cleanLeaf) return;
    if (!isFolderProjectHome(note.path, rc)) {
      await this.update(id, { title: cleanLeaf });
      return;
    }
    const { folder } = splitPath(note.path);
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
    const fullNote = await this.withText(id);
    const oldTitle = fullNote ? projectTitleOf(note.path, fullNote.content, rc) : note.meta.title;
    const desiredBase = parent ? `${parent}/${cleanLeaf}` : cleanLeaf;
    let targetFolder = desiredBase;
    if (targetFolder !== folder) {
      for (let i = 2; this.notesBelow(targetFolder).length > 0; i++) {
        targetFolder = `${desiredBase} ${i}`;
      }
      await this.renameFolder(folder, targetFolder);
    }
    const finalLeaf = targetFolder.split('/').pop()!;
    const updatedNote = this.full(id);
    if (updatedNote && parseFrontmatter(updatedNote.content).data.title !== undefined) {
      await this.update(id, { content: setFrontmatter(updatedNote.content, { title: finalLeaf }) });
    }
    if (oldTitle.toLowerCase() !== finalLeaf.toLowerCase()) {
      await this.relink(id, oldTitle, finalLeaf);
    }
    this.schedule();
  }

  /** Completes a project and moves it to the archive (including subnotes for folder projects) */
  async archiveProject(id: string) {
    const note = this.get(id);
    const { para } = this.features();
    const rc = this.roleConfig();
    if (!note || note.access !== 'owner' || !para.enabled) return;
    if (isFolderProjectHome(note.path, rc)) {
      await this.setFrontmatter(id, { status: 'fertig', abgeschlossen: toDateString(new Date()) });
      await this.archiveFolder(splitPath(note.path).folder);
      return;
    }
    await this.archiveNote(id, true);
  }

  /** Moves a note to "<archive>/<folder>"; a project is marked as done on the way */
  async archiveNote(id: string, complete = false) {
    const note = this.get(id);
    const { para } = this.features();
    if (!note || note.access !== 'owner' || !para.enabled) return;
    const archive = para.folders.archive;
    if (complete) await this.setFrontmatter(id, { status: 'fertig', abgeschlossen: toDateString(new Date()) });
    const { folder } = splitPath(note.path);
    if (!restoreTarget(folder, archive) && folder !== archive) {
      await this.update(id, { folder: archiveTarget(folder, archive) });
    }
  }

  async restoreNote(id: string) {
    const note = this.get(id);
    const { para } = this.features();
    if (!note || !para.enabled) return;
    const { folder, name } = splitPath(note.path);
    const target = restoreTarget(folder, para.folders.archive);
    if (target === null) return;
    const fullNote = await this.withText(id);
    if (fullNote && /^status:\s*fertig/m.test(fullNote.content)) await this.setFrontmatter(id, { status: 'aktiv', abgeschlossen: null });
    if (isFolderProjectHome(joinPath(target, name), this.roleConfig())) {
      await this.restoreFolder(folder);
      return;
    }
    await this.update(id, { folder: target });
  }

  async archiveFolder(folder: string) {
    const { para } = this.features();
    if (!para.enabled) return;
    const archive = para.folders.archive;
    if (!restoreTarget(folder, archive) && folder !== archive) {
      await this.renameFolder(folder, archiveTarget(folder, archive));
    }
  }

  async restoreFolder(folder: string) {
    const { para } = this.features();
    if (!para.enabled) return;
    const target = restoreTarget(folder, para.folders.archive);
    if (target) await this.renameFolder(folder, target);
  }

  /** Inbox item becomes a fleeting Zettel: id in front of the title and in the frontmatter */
  async toZettel(id: string) {
    const note = await this.withText(id);
    const { zettel } = this.features();
    if (!note || !zettel.enabled) return;
    const zid = zettelId(new Date(note.createdAt));
    const { name } = splitPath(note.path);
    await this.update(id, {
      content: setFrontmatter(note.content, { id: zid, typ: 'flüchtig' }),
      folder: zettel.folder,
      title: /^\d{12}/.test(name) ? name : `${zid} ${name}`,
    });
  }

  async createZettel(title: string, type: ZettelType, source: string): Promise<LocalNote> {
    const { zettel } = this.features();
    const zid = zettelId();
    const fm = setFrontmatter('', { id: zid, typ: type, ...(type === 'literatur' ? { quelle: source } : {}) });
    const body = type === 'literatur' ? `# ${title}\n\n> ${t('vault.sourceLabel')}: ${source}\n\n## ${t('vault.inOwnWords')}\n\n` : `# ${title}\n\n`;
    return this.create(zettel.folder, `${zid} ${title}`.trim(), fm + body);
  }

  /** A note from a template (or a blank one); with `shared` it goes into that shared folder, with `group` into `folder` of that group; `type` makes a blank one a note of that custom type */
  async createFromTemplate(template: Template | null, title: string, folder: string, shared?: SharedFolder, group?: string, type?: string): Promise<LocalNote> {
    const make = (name: string, content: string) =>
      group ? this.createInGroup(group, folder, name, content) : shared ? this.createShared(shared, name, content) : this.create(folder, name, content);
    const space = group ? `group:${group}` : shared ? `user:${shared.owner}` : 'own';
    if (!template) {
      const note = await make(title, '');
      if (type) await this.setNoteType(note.id, type);
      return this.full(note.id) ?? note;
    }
    const zid = zettelId();
    const content = inlineValues(space, shared ? shared.folder : folder, this.withTypeDefaults(space, fillTemplate(template.content, { title, zid }), { title, zid }));
    return make(templateUsesZettelId(template.content) ? `${zid} ${title}` : title, content);
  }

  // ------------------------------------------------------------------ custom note types (shared/noteTypes.ts)

  private typeNotes: { stamp: number; ids: string[] } = { stamp: -1, ids: [] };
  /** Parsed definitions by note id, until their text changes */
  private parsedTypes = new Map<string, { content: string; type: NoteType | null }>();

  /** The definition notes of every space; the list depends on the paths only (#64) */
  private typeDefinitionNotes(): LocalNote[] {
    if (this.typeNotes.stamp !== this.pathStamp) {
      this.typeNotes = { stamp: this.pathStamp, ids: [...this.notes.values()].filter((n) => isNoteTypePath(n.path)).sort((a, b) => (a.path < b.path ? -1 : 1)).map((n) => n.id) };
    }
    return this.typeNotes.ids.map((id) => this.full(id)).filter((n): n is LocalNote => !!n);
  }

  /** Online mode: some definitions have no text yet */
  noteTypesLoading(): boolean {
    if (this.typeNotes.stamp !== this.pathStamp) {
      this.typeNotes = { stamp: this.pathStamp, ids: [...this.notes.values()].filter((n) => isNoteTypePath(n.path)).sort((a, b) => (a.path < b.path ? -1 : 1)).map((n) => n.id) };
    }
    return this.typeNotes.ids.some((id) => this.notes.get(id)?.partial);
  }

  /** The types defined in a space, each with its definition note */
  noteTypeDefinitions(space: string): { note: LocalNote; type: NoteType }[] {
    const out: { note: LocalNote; type: NoteType }[] = [];
    for (const note of this.typeDefinitionNotes()) {
      if (note.partial || spaceOf(note) !== space) continue;
      let parsed = this.parsedTypes.get(note.id);
      if (parsed?.content !== note.content) this.parsedTypes.set(note.id, (parsed = { content: note.content, type: parseNoteType(note.content) }));
      if (parsed.type) out.push({ note, type: parsed.type });
    }
    return out;
  }

  /** The types notes of a space can have: its own, and in other spaces also the user's own ones it does not define */
  noteTypes(space: string): NoteType[] {
    const out: NoteType[] = [];
    for (const { type } of [...this.noteTypeDefinitions(space), ...(space === 'own' ? [] : this.noteTypeDefinitions('own'))]) {
      if (!out.some((x) => noteTypeKey(x.name) === noteTypeKey(type.name))) out.push(type);
    }
    return out;
  }

  /** The text of a new note with the defaults of its custom type, if it has one */
  private withTypeDefaults(space: string, content: string, vars: { title: string; date?: string; zid?: string }): string {
    const name = customTypeOf(content);
    const type = name === null ? null : findNoteType(this.noteTypes(space), name);
    return type ? applyTypeDefaults(content, type, vars) : content;
  }

  /** Gives a note a custom type (with its defaults), or takes it away (its values stay) */
  async setNoteType(id: string, name: string | null): Promise<void> {
    const note = await this.ensureFull(id);
    // A ticket is a ticket because of its own frontmatter
    if (!note || isTicketContent(note.content)) return;
    const content = setCustomType(note.content, name);
    await this.update(id, { content: name === null ? content : this.withTypeDefaults(spaceOf(note), content, { title: splitPath(note.path).name }) });
  }

  /** Own templates, kept in the synced settings (none at first) */
  templates(): Template[] {
    return normalizeTemplates(this.setting(TEMPLATES_SETTING));
  }

  async saveTemplate(template: Template): Promise<void> {
    const list = this.templates();
    const i = list.findIndex((t) => t.id === template.id);
    if (i >= 0) list[i] = template;
    else list.push(template);
    await this.setSetting(TEMPLATES_SETTING, list);
  }

  /** Content for new daily notes (synced setting, shown as a fixed entry under templates) */
  dailyTemplate(): string {
    return normalizeDailyTemplate(this.setting(DAILY_TEMPLATE_SETTING));
  }

  async saveDailyTemplate(content: string): Promise<void> {
    await this.setSetting(DAILY_TEMPLATE_SETTING, content);
  }

  async removeTemplate(id: string): Promise<void> {
    await this.setSetting(TEMPLATES_SETTING, this.templates().filter((t) => t.id !== id));
  }

  // ------------------------------------------------------------------ home screen layout (synced setting)

  homeLayout(): HomeLayout {
    return normalizeHomeLayout(this.setting<unknown>(HOME_LAYOUT_SETTING));
  }

  async setHomeLayout(next: HomeLayout): Promise<void> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    await this.setSetting(HOME_LAYOUT_SETTING, normalizeHomeLayout(next));
  }

  // ------------------------------------------------------------------ saved searches (#78, synced setting)

  savedSearches(): SavedSearch[] {
    const raw = this.setting<unknown>(SAVED_SEARCHES_SETTING);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (x): x is SavedSearch => !!x && typeof x === 'object' && typeof (x as SavedSearch).id === 'string' && typeof (x as SavedSearch).name === 'string' && typeof (x as SavedSearch).q === 'string'
    ).map((x) => ({ ...x, kind: x.kind === 'tasks' ? 'tasks' : 'notes' }));
  }

  private async writeSavedSearches(list: SavedSearch[]): Promise<void> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    await this.setSetting(SAVED_SEARCHES_SETTING, list);
  }

  async saveSearch(entry: Omit<SavedSearch, 'id'>): Promise<SavedSearch> {
    const saved: SavedSearch = { ...entry, name: entry.name.trim().slice(0, 80) || entry.q.slice(0, 80), id: newId().slice(0, 12) };
    await this.writeSavedSearches([...this.savedSearches(), saved]);
    return saved;
  }

  async renameSavedSearch(id: string, name: string): Promise<void> {
    const clean = name.trim().slice(0, 80);
    if (!clean) return;
    await this.writeSavedSearches(this.savedSearches().map((x) => (x.id === id ? { ...x, name: clean } : x)));
  }

  async removeSavedSearch(id: string): Promise<void> {
    await this.writeSavedSearches(this.savedSearches().filter((x) => x.id !== id));
  }

  /** Moves a saved search one place up (-1) or down (1) */
  async moveSavedSearch(id: string, dir: -1 | 1): Promise<void> {
    const list = this.savedSearches();
    const i = list.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    await this.writeSavedSearches(list);
  }

  // ------------------------------------------------------------------ favorites (synced setting)

  /** Favorite note ids in the user's order; ids of deleted or unknown notes are skipped */
  favoriteIds(): string[] {
    const raw = this.setting<unknown>(FAVORITES_SETTING);
    if (!Array.isArray(raw)) return [];
    return raw.filter((id): id is string => typeof id === 'string' && !!this.get(id));
  }

  isFavorite(id: string): boolean {
    return this.favoriteIds().includes(id);
  }

  /** Makes all `ids` favorites in one write (#132: bulk actions); returns how many were added */
  async addFavorites(ids: string[]): Promise<number> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    const list = this.favoriteIds();
    const added = ids.filter((id) => !list.includes(id));
    if (added.length) await this.setSetting(FAVORITES_SETTING, [...list, ...added]);
    return added.length;
  }

  /** Adds `tag` to the note's frontmatter `tags` (kept when it already has it); returns whether the note changed */
  async addTag(id: string, tag: string): Promise<boolean> {
    const clean = tag.trim().replace(/^#/, '').replace(/\s+/g, '-');
    if (!clean) return false;
    const note = await this.withText(id);
    if (!note || isReadOnly()) return false;
    const { data } = parseFrontmatter(note.content);
    const existing = (data.tags ?? '').replace(/[[\]]/g, '').split(',').map((x) => x.trim().replace(/^#/, '')).filter(Boolean);
    if (existing.some((x) => x.toLowerCase() === clean.toLowerCase())) return false;
    await this.update(id, { content: setFrontmatter(note.content, { tags: [...existing, clean].join(', ') }) });
    return true;
  }

  /** Adds or removes a note from the favorites; returns whether it is a favorite afterwards */
  async toggleFavorite(id: string): Promise<boolean> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    const list = this.favoriteIds();
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    await this.setSetting(FAVORITES_SETTING, next);
    return next.includes(id);
  }

  /** Favorite group folders (#58) in the user's order; groups the user left and folders without notes are skipped */
  favoriteGroupFolders(): { group: GroupInfo; folder: string }[] {
    const raw = this.setting<unknown>(FAVORITE_GROUP_FOLDERS_SETTING);
    if (!Array.isArray(raw)) return [];
    const out: { group: GroupInfo; folder: string }[] = [];
    for (const key of raw) {
      if (typeof key !== 'string') continue;
      const i = key.indexOf('/');
      const group = this.group(i < 0 ? key : key.slice(0, i));
      const folder = i < 0 ? '' : key.slice(i + 1);
      if (group && (!folder || this.groupFolders(group.id).includes(folder))) out.push({ group, folder });
    }
    return out;
  }

  isFavoriteGroupFolder(groupId: string, folder: string): boolean {
    return this.favoriteGroupFolders().some((f) => f.group.id === groupId && f.folder === folder);
  }

  /** Adds or removes a group folder (or the group itself, `folder` empty) from the favorites */
  async toggleFavoriteGroupFolder(groupId: string, folder: string): Promise<boolean> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    const key = `${groupId}/${folder}`;
    const list = this.favoriteGroupFolders().map((f) => `${f.group.id}/${f.folder}`);
    const next = list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
    await this.setSetting(FAVORITE_GROUP_FOLDERS_SETTING, next);
    return next.includes(key);
  }

  // ------------------------------------------------------------------ icons (opt-in feature)

  private iconCache: { version: number; icons: Record<string, string> } | null = null;

  /** Folder icons from the synced settings: folder path (group folders `g:<group id>/<folder>`) → emoji */
  folderIcons(): Record<string, string> {
    if (!this.iconCache || this.iconCache.version !== this.version) {
      this.iconCache = { version: this.version, icons: normalizeFolderIcons(this.setting(FOLDER_ICONS_SETTING)) };
    }
    return this.iconCache.icons;
  }

  /** The icon of an own folder, or with `groupId` of a group folder; null without one or with icons turned off */
  folderIcon(folder: string, groupId?: string): string | null {
    if (!this.features().icons.enabled) return null;
    return this.folderIcons()[folderIconKey(folder, groupId)] ?? null;
  }

  /** Sets (or with null removes) a folder icon */
  async setFolderIcon(folder: string, icon: string | null, groupId?: string): Promise<void> {
    if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
    const key = folderIconKey(folder, groupId);
    const next = { ...this.folderIcons() };
    const clean = cleanIcon(icon);
    if (clean) next[key] = clean;
    else delete next[key];
    await this.setSetting(FOLDER_ICONS_SETTING, next);
  }

  /** The icon a note sets in its frontmatter; null without one or with icons turned off */
  noteIcon(note: Pick<CatalogNote, 'meta'>): string | null {
    return this.features().icons.enabled ? (note.meta.icon ?? null) : null;
  }

  /** Writes (or with null removes) the `icon` frontmatter key of a note the user may edit */
  async setNoteIcon(id: string, icon: string | null): Promise<void> {
    const note = await this.withText(id);
    if (!note) return;
    await this.update(id, { content: setFrontmatter(note.content, { [ICON_KEY]: cleanIcon(icon) }) });
  }

  // ------------------------------------------------------------------ synced settings (system note)

  private settingsId() {
    return `syssettings-${this.userId}`;
  }

  setting<T>(key: string): T | undefined {
    const n = this.full(this.settingsId());
    return n ? (safeObject(n.content)[key] as T | undefined) : undefined;
  }

  async setSetting(key: string, value: unknown) {
    const id = this.settingsId();
    const current = this.full(id);
    const content = JSON.stringify({ ...(current ? safeObject(current.content) : {}), [key]: value });
    const now = Date.now();
    if (current) await this.put({ ...current, content, updatedAt: now, dirty: true });
    else {
      const path = `${SYSTEM_PREFIX}settings.json`;
      await this.put({ id, path, content, version: 0, createdAt: now, updatedAt: now, deleted: false, access: 'owner', dirty: true, meta: noteMeta(path, content, { updatedAt: now }) });
    }
    this.schedule();
  }

  async remove(id: string): Promise<void> {
    const note = this.notes.get(id);
    if (!note || !this.canDelete(note) || isReadOnly()) return;
    await this.put({ ...note, deleted: true, updatedAt: Date.now(), dirty: true });
    // The memory's index drops the entry (#94)
    if (this.isMemoryNote(note)) await this.memoryUpkeep(note.path, null);
    this.schedule(0);
  }

  /**
   * Brings notes back right after they were deleted (#131: "Undo" in the toast). A deletion that is still
   * waiting on this device (offline) is simply taken back; one the server already has goes through the trash,
   * at the old path. `batch` restores a folder deleted with its notes. Returns how many notes came back.
   */
  async undoDelete(ids: string[], batch?: string): Promise<number> {
    if (isReadOnly()) return 0;
    // Let a push that is underway finish first, so the server and this device agree on what is deleted
    if (!this.standalone && navigator.onLine) await this.sync().catch(() => {});
    const now = Date.now();
    let back = 0;
    const onServer: string[] = [];
    for (const id of ids) {
      const local = this.notes.get(id);
      if (local?.deleted && local.dirty) {
        const { trashBatch: _b, trashFolder: _f, ...rest } = local;
        await this.put({ ...rest, deleted: false, updatedAt: now, dirty: true });
        back++;
      } else if (!local || local.deleted) onServer.push(id);
    }
    if (onServer.length) {
      if (batch) back += (await restoreTrashBatch(batch)).restored.length;
      else for (const id of onServer) back += (await restoreTrash(id)).restored.length;
    }
    this.schedule(0);
    if (onServer.length) await this.sync().catch(() => {});
    return back;
  }

  // ------------------------------------------------------------------ AI memory (#94)

  /** The signed-in user's name: their actor id (`human:<name>`) in the AI memory */
  actorName = '';

  /** The memory folder when the AI memory is on, else null */
  memoryFolder(): string | null {
    const memory = this.features().memory;
    return memory.enabled ? memory.folder : null;
  }

  /** An own note inside the memory folder (index and log included) */
  isMemoryNote(note: CatalogNote): boolean {
    const folder = this.memoryFolder();
    return !!folder && spaceOf(note) === 'own' && isMemoryPath(note.path, folder);
  }

  humanActor(): string {
    return `${HUMAN_ACTOR}${actorId(this.actorName || 'user')}`;
  }

  private ownSpaceNotes(): CatalogNote[] {
    return this.list().filter((n) => spaceOf(n) === 'own');
  }

  /** Brings the indexes (and with `log` the log) of the memory up to date after `path` changed */
  async memoryUpkeep(path: string, log: MemoryLogRequest | null): Promise<void> {
    const folder = this.memoryFolder();
    if (!folder || isReadOnly()) return;
    const own = this.ownSpaceNotes().map((n) => this.full(n.id)).filter((n): n is LocalNote => !!n);
    const index = new LinkIndex(own, this.roleConfig());
    for (const w of memoryUpkeep(own, folder, path, (t) => index.resolve(t), log)) {
      if (w.id) await this.update(w.id, { content: w.content });
      else {
        const { folder: dir, name } = splitPath(w.path);
        await this.insert(dir, name, w.content);
      }
    }
  }

  private memoryLog(kind: MemoryLogRequest['kind']): MemoryLogRequest {
    return { kind, actor: this.humanActor(), date: isoNow().slice(0, 10) };
  }

  /**
   * After the user edited a memory note (called when they leave it): `generated` names them, index and log follow.
   * `before` is the content when the note was opened ('' for a new note).
   */
  async finishMemoryEdit(id: string, before: string): Promise<void> {
    const note = this.full(id);
    if (!note || !this.isMemoryNote(note) || isReservedMemoryNote(note.path) || note.content === before || isReadOnly()) return;
    const content = stampGenerated(note.content, this.humanActor());
    await this.update(id, { content });
    await this.memoryUpkeep(note.path, this.memoryLog(memoryChangeKind(before.trim() ? before : null, content)));
  }

  /** The user confirms a memory note (`verified: human:<name>`) */
  async verifyMemoryNote(id: string): Promise<void> {
    const note = await this.withText(id);
    if (!note || !this.isMemoryNote(note)) return;
    await this.update(id, { content: addVerification(note.content, this.humanActor()) });
  }

  /** draft / stable / deprecated; deprecating is logged */
  async setMemoryNoteStatus(id: string, status: string): Promise<void> {
    const note = await this.withText(id);
    if (!note || !this.isMemoryNote(note)) return;
    const content = stampGenerated(setMemoryStatus(note.content, status), this.humanActor());
    await this.update(id, { content });
    await this.memoryUpkeep(note.path, this.memoryLog(memoryChangeKind(note.content, content)));
  }

  /** Sets the required `type` (quick fix for notes the user created in the memory) */
  async setMemoryNoteType(id: string, type: string): Promise<void> {
    const note = await this.withText(id);
    if (!note || !this.isMemoryNote(note)) return;
    await this.update(id, { content: applyMemoryFields(note.content, { type }) });
  }

  /** Copies a memory note into the user's own notes, without agent metadata and with a link back */
  async adoptMemoryNote(id: string, folder: string): Promise<LocalNote | null> {
    const note = await this.withText(id);
    if (!note) return null;
    const name = splitPath(note.path).name;
    const target = this.links().resolve(name) === id ? name : note.path.replace(/\.md$/, '');
    return this.create(folder, name, adoptedContent(note.content, target));
  }

  /** The memory as an OKF bundle (ZIP) */
  memoryBundle(): Uint8Array | null {
    const folder = this.memoryFolder();
    if (!folder) return null;
    const index = this.links();
    const ownFull = this.ownSpaceNotes().map((n) => this.full(n.id)).filter((n): n is LocalNote => !!n);
    return zipStore(toOkfBundle(ownFull, folder, (t) => index.resolve(t)));
  }

  /** Imports the Markdown files of an OKF bundle into the memory; existing paths are left alone */
  async importMemoryBundle(files: BundleFile[]): Promise<{ created: number; skipped: number }> {
    const folder = this.memoryFolder();
    if (!folder || isReadOnly()) return { created: 0, skipped: 0 };
    const taken = new Set(this.ownSpaceNotes().map((n) => n.path.toLowerCase()));
    let created = 0;
    let skipped = 0;
    for (const f of fromOkfBundle(files, folder)) {
      if (taken.has(f.path.toLowerCase())) {
        skipped++;
        continue;
      }
      const { folder: dir, name } = splitPath(f.path);
      await this.insert(dir, name, f.content);
      created++;
    }
    return { created, skipped };
  }

  /** Own notes, and shared ones from a folder share that allows deleting */
  canDelete(note: CatalogNote): boolean {
    return note.access === 'owner' || (note.access === 'write' && !!note.canDelete);
  }

  // Free tasks (not tied to a note) live in a hidden system note and are merged with the tasks of all notes on the home screen
  freeTasksId() {
    return `sysfreetasks-${this.userId}`;
  }

  async addFreeTask(text: string): Promise<void> {
    if (isReadOnly()) return;
    const id = this.freeTasksId();
    const line = `- [ ] ${text}`;
    const current = this.full(id);
    if (current) await this.update(id, { content: `${current.content.replace(/\n*$/, '')}\n${line}\n` });
    else {
      const now = Date.now();
      const path = `${SYSTEM_PREFIX}tasks.md`;
      const content = `${line}\n`;
      await this.put({ id, path, content, version: this.notes.get(id)?.version ?? 0, createdAt: now, updatedAt: now, deleted: false, access: 'owner', dirty: true, meta: noteMeta(path, content, { updatedAt: now }) });
      this.schedule();
    }
  }

  freeTasksNote(): LocalNote | undefined {
    return this.full(this.freeTasksId());
  }

  async setTaskMeta(id: string, line: number, meta: { due?: string | null; repeat?: string | null }): Promise<void> {
    const note = await this.withText(id);
    if (note) await this.update(id, { content: setTaskMeta(note.content, line, meta) });
  }

  async toggleTask(id: string, line: number, text?: string): Promise<void> {
    if (this.online) {
      const note = this.notes.get(id);
      if (note && !note.dirty && note.version > 0) {
        const taskText = text ?? (isLocalNote(note) ? parseTasks(note.content).find((t) => t.line === line)?.text : undefined);
        if (taskText !== undefined) {
          return this.enqueueOnlineOp({
            kind: 'task.toggle',
            noteId: id,
            line,
            text: taskText,
            completeParents: getCompleteParents(),
            baseVersion: note.version,
          });
        }
      }
    }
    const note = await this.withText(id);
    if (note) await this.update(id, { content: changeTask(note.content, line) });
  }

  async setTaskStatus(id: string, line: number, status: TaskStatus, text?: string): Promise<void> {
    if (this.online) {
      const note = this.notes.get(id);
      if (note && !note.dirty && note.version > 0) {
        const taskText = text ?? (isLocalNote(note) ? parseTasks(note.content).find((t) => t.line === line)?.text : undefined);
        if (taskText !== undefined) {
          return this.enqueueOnlineOp({
            kind: 'task.toggle',
            noteId: id,
            line,
            text: taskText,
            status,
            completeParents: getCompleteParents(),
            baseVersion: note.version,
          });
        }
      }
    }
    const note = await this.withText(id);
    if (note) await this.update(id, { content: changeTask(note.content, line, status) });
  }

  /**
   * Moves open tasks (with their subtasks) from other notes to the end of `targetId`, e.g. from
   * earlier daily notes into today's. Items are taken in the given order.
   */
  async carryOverTasks(targetId: string, items: { noteId: string; line: number }[]): Promise<void> {
    const target = await this.withText(targetId);
    if (!target || isReadOnly()) return;
    const moved = new Map<string, string[]>();
    const byNote = new Map<string, number[]>();
    for (const it of items) if (it.noteId !== targetId) byNote.set(it.noteId, [...(byNote.get(it.noteId) ?? []), it.line]);
    for (const [noteId, lines] of byNote) {
      const note = await this.withText(noteId);
      if (!note || note.access === 'read') continue;
      let content = note.content;
      // From the bottom up, so the line numbers above stay valid
      for (const line of [...lines].sort((a, b) => b - a)) {
        const taken = takeTaskBlock(content, line);
        if (!taken) continue;
        content = taken.content;
        moved.set(`${noteId}:${line}`, taken.block);
      }
      if (content !== note.content) await this.update(noteId, { content });
    }
    const lines = items.flatMap((it) => moved.get(`${it.noteId}:${it.line}`) ?? []);
    if (lines.length) await this.update(targetId, { content: appendTaskLines(this.full(targetId)!.content, lines) });
  }

  private storedFolders(): string[] {
    const note = this.full(this.foldersNoteId());
    return note && !note.deleted ? safeList(note.content) : [];
  }

  private async setFolders(list: string[]): Promise<void> {
    const id = this.foldersNoteId();
    const current = this.full(id);
    const content = JSON.stringify([...new Set(list)].sort());
    if (current?.content === content) return;
    const now = Date.now();
    if (current) await this.put({ ...current, content, deleted: false, updatedAt: now, dirty: true });
    else await this.put({ id, path: FOLDERS_NOTE_PATH, content, version: 0, createdAt: now, updatedAt: now, deleted: false, access: 'owner', dirty: true, meta: noteMeta(FOLDERS_NOTE_PATH, content, { updatedAt: now }) });
    this.schedule();
  }

  async addFolder(path: string): Promise<string | null> {
    const clean = cleanFolder(path);
    if (!clean || isReadOnly()) return null;
    await this.setFolders([...this.storedFolders(), clean]);
    return clean;
  }

  /** Notes of the user inside `folder` or one of its subfolders */
  private notesBelow(folder: string): CatalogNote[] {
    return [...this.notes.values()].filter((n) => {
      if (n.deleted || n.access !== 'owner' || n.path.startsWith(SYSTEM_PREFIX)) return false;
      const f = splitPath(n.path).folder;
      return f === folder || f.startsWith(`${folder}/`);
    });
  }

  /** False when `target` is the folder itself or lies inside it */
  canMoveFolder(from: string, target: string): boolean {
    return target !== from && !target.startsWith(`${from}/`);
  }

  async moveNote(id: string, folder: string): Promise<void> {
    const note = this.get(id);
    if (note && splitPath(note.path).folder !== folder) await this.update(id, { folder });
  }

  /** Moves `from` (with all subfolders and notes) below `parent` ('' = top level) */
  async moveFolder(from: string, parent: string): Promise<void> {
    const name = from.split('/').pop()!;
    await this.renameFolder(from, parent ? `${parent}/${name}` : name);
  }

  /** Renames or moves a folder: every note and subfolder below it follows */
  async renameFolder(from: string, to: string): Promise<void> {
    const target = cleanFolder(to);
    if (!target || !this.canMoveFolder(from, target) || isReadOnly()) return;
    const swap = (f: string) => (f === from || f.startsWith(`${from}/`) ? target + f.slice(from.length) : f);
    for (const note of this.notesBelow(from)) {
      const { folder, name } = splitPath(note.path);
      await this.put({ ...note, path: this.uniquePath(swap(folder), name, note.id), updatedAt: Date.now(), dirty: true });
    }
    await this.setFolders([...this.storedFolders().map(swap), target]);
    const icons = this.folderIcons();
    if (Object.keys(icons).some((k) => k === from || k.startsWith(`${from}/`))) await this.setSetting(FOLDER_ICONS_SETTING, renameFolderIcons(icons, from, target));
    await this.remapPinnedFolder(from, target);
    this.schedule();
    // Folder shares follow the folder (best effort: offline, the notes leave the share until it is set again)
    if (!this.standalone) void api('/folders/renamed', { method: 'POST', json: { from, to: target } }).catch(() => {});
  }

  isFolderEmpty(folder: string): boolean {
    return !this.folderCounts().has(folder);
  }

  /** Only empty folders (with empty subfolders) can be deleted */
  async deleteFolder(folder: string): Promise<boolean> {
    if (!this.isFolderEmpty(folder) || isReadOnly()) return false;
    await this.setFolders(this.storedFolders().filter((f) => f !== folder && !f.startsWith(`${folder}/`)));
    await this.forgetFolderIcons(folder);
    await this.dropPinnedFolder(folder);
    if (!this.standalone) void api('/folders/deleted', { method: 'POST', json: { folder } }).catch(() => {});
    return true;
  }

  /** A deleted folder takes its icons along, so a new folder with the same name starts without one */
  private async forgetFolderIcons(folder: string) {
    const icons = this.folderIcons();
    const next = dropFolderIcons(icons, folder);
    if (Object.keys(next).length !== Object.keys(icons).length) await this.setSetting(FOLDER_ICONS_SETTING, next);
  }

  /** Number of own notes inside `folder` and its subfolders */
  notesInFolder(folder: string): number {
    return this.folderCounts().get(folder) ?? 0;
  }

  private countsCache: { stamp: number; counts: Map<string, number> } | null = null;

  /** Own notes per folder, its subfolders included; once per change instead of once per folder row (#64) */
  private folderCounts(): Map<string, number> {
    if (this.countsCache?.stamp === this.pathStamp) return this.countsCache.counts;
    const counts = new Map<string, number>();
    for (const n of this.notes.values()) {
      if (n.deleted || n.access !== 'owner' || n.path.startsWith(SYSTEM_PREFIX)) continue;
      let f = splitPath(n.path).folder;
      while (f) {
        counts.set(f, (counts.get(f) ?? 0) + 1);
        const cut = f.lastIndexOf('/');
        f = cut < 0 ? '' : f.slice(0, cut);
      }
    }
    this.countsCache = { stamp: this.pathStamp, counts };
    return counts;
  }

  /** Deletes a folder with every note and subfolder below it */
  async deleteFolderWithNotes(folder: string): Promise<false | DeletedNotes> {
    if (!folder || isReadOnly()) return false;
    const now = Date.now();
    const trashBatch = newId();
    const below = this.notesBelow(folder);
    for (const note of below) await this.put({ ...note, deleted: true, updatedAt: now, dirty: true, trashBatch, trashFolder: folder });
    await this.setFolders(this.storedFolders().filter((f) => f !== folder && !f.startsWith(`${folder}/`)));
    await this.forgetFolderIcons(folder);
    await this.dropPinnedFolder(folder);
    this.schedule(0);
    if (!this.standalone) void api('/folders/deleted', { method: 'POST', json: { folder } }).catch(() => {});
    return { ids: below.map((n) => n.id), batch: trashBatch };
  }

  /** Deletes a group folder with every note in it (to the group's trash); owners and editors of the group only */
  async deleteGroupFolder(groupId: string, folder: string): Promise<false | DeletedNotes> {
    if (!folder || isReadOnly() || !canWriteInGroup(this.group(groupId)?.role)) return false;
    const now = Date.now();
    const trashBatch = newId();
    const below = this.groupNotes(groupId).filter((n) => {
      const f = splitPath(n.path).folder;
      return !n.deleted && (f === folder || f.startsWith(`${folder}/`)) && this.managesGroupNote(n);
    });
    for (const note of below) await this.put({ ...note, deleted: true, updatedAt: now, dirty: true, trashBatch, trashFolder: folder });
    this.schedule(0);
    return { ids: below.map((n) => n.id), batch: trashBatch };
  }

  /**
   * Quick capture: tasks are collected in "0 Inbox/Eingang", every thought becomes its own inbox note.
   * With a `title` (shared from another app) the whole text becomes the content of a note with that title.
   */
  async capture(text: string, asTask: boolean, title?: string): Promise<LocalNote | undefined> {
    if (!asTask && title?.trim()) return this.create(INBOX_FOLDER, title.trim(), `${text}\n`);
    if (!asTask) {
      const firstLine = text.split('\n')[0];
      const title = excerpt(firstLine, 50).replace(/[\\/:#[\]|]/g, ' ').trim() || t('home.welcomeDefaultNoteName');
      return this.create(INBOX_FOLDER, title, text.includes('\n') || text.length > 50 ? `${text}\n` : '');
    }
    const line = `- [ ] ${text}`;
    const inboxEntry = this.list().find((n) => n.path === joinPath(INBOX_FOLDER, 'Eingang'));
    const inbox = inboxEntry ? await this.withText(inboxEntry.id) : undefined;
    if (inbox) await this.update(inbox.id, { content: `${inbox.content.replace(/\n*$/, '')}\n${line}\n` });
    else return this.create(INBOX_FOLDER, 'Eingang', `# ${t('home.inboxTaskHeading')}\n\n${line}\n`);
    return inbox;
  }

  // ------------------------------------------------------------------ release versioning (#53)

  /** Turns release versioning of an own note on or off (online only; releases are kept when turned off) */
  async setVersioning(id: string, enabled: boolean): Promise<void> {
    const server = await api<SyncedNote>(`/notes/${id}/versioning`, { method: 'PUT', json: { enabled } });
    const local = this.notes.get(id);
    if (local) await this.put(withReleaseState(local, server));
    this.emit();
  }

  /**
   * Releases the note's current text as the next version. Local edits are pushed first: the server releases
   * exactly the version this device has, and refuses when someone changed the note in the meantime.
   */
  async release(id: string, bump: ReleaseBump, note: string): Promise<NoteReleaseInfo> {
    await this.sync();
    const local = this.notes.get(id);
    if (!local || local.dirty || local.version === 0) throw new Error(t('release.notSynced'));
    const res = await api<{ release: NoteReleaseInfo }>(`/notes/${id}/releases`, { method: 'POST', json: { bump, note, baseVersion: local.version } });
    await this.sync();
    return res.release;
  }

  // ------------------------------------------------------------------ sync

  /** Pushes soon after the last edit (typing produces many) */
  schedule(delay = 1200) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.kick(), delay);
  }

  sync(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.syncing) {
      this.again = true;
      return this.syncing;
    }
    this.syncing = this.runSync().finally(() => {
      this.syncing = null;
      if (this.again) {
        this.again = false;
        void this.sync();
      }
    });
    return this.syncing;
  }

  private async runSync(): Promise<void> {
    if (!this.db) return;
    this.lastSyncStart = Date.now();
    if (!this.standalone && !navigator.onLine) {
      this.setState('offline');
      return;
    }
    this.setState('syncing');
    try {
      if (this.online && this.pendingOps.length > 0) await this.flushOps();
      await this.push();
      const firstPull = this.online ? this.memCursor === null && this.notes.size === 0 : (await this.db.get('meta', 'cursor')) === undefined;
      if (!(await this.pull())) return;
      if (this.relinks.length) await this.sendRelinks();
      if (this.online) await this.loadPinnedFolders();
      if (this.online) await this.loadVariableNotes();
      if (firstPull && !this.notes.has(this.foldersNoteId())) await this.seed();
      else if (this.notes.has(this.foldersNoteId()) && this.setting(FEATURES_SETTING) === undefined && !isReadOnly()) {
        await this.setSetting(FEATURES_SETTING, this.features());
      }
      if (this.pendingCount() > 0) await this.push();
      this.lastSync = Date.now();
      this.setState('idle');
      if (this.online) this.prefetchWarmSet();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        this.setState('error', t('common.signedOutError'));
        this.onUnauthorized();
      } else if (err instanceof ApiError) this.setState('error', err.message);
      else this.setState('offline');
    }
  }

  private setState(state: SyncState, message = '') {
    this.state = state;
    this.message = message;
    this.emit();
  }

  /** First start of a new space: Inbox and the folders of the active standard features (PARA, Zettelkasten), default features (with server overrides), and welcome notes */
  private async seed() {
    const features = initialFeatures(this.defaultFeatures);
    await this.setFolders([
      ...this.storedFolders(),
      INBOX_FOLDER,
      ...(features.para.enabled ? Object.values(DEFAULT_PARA_FOLDERS) : []),
      ...(features.zettel.enabled ? [DEFAULT_ZETTEL_FOLDER] : []),
    ]);
    await this.setSetting(FEATURES_SETTING, features);
    for (const w of welcomeNotes(getLang())) await this.insert(w.folder, w.title, w.content);
    if (features.cockpit.enabled && !this.standalone) {
      await import('./cockpit').then((m) => m.ensureDefaultDashboard(getLang()));
      await import('./processes').then((m) => m.ensureExampleProcesses(getLang()));
    }
  }

  private async push(preserveRejected = false) {
    const dirty = [...this.dirtyIds].slice(0, 500).map((id) => this.notes.get(id)!);
    if (!dirty.length) return;
    const { results } = await api<PushResponse>('/sync', { method: 'POST', json: { changes: dirty.map(toChange) } });
    const pushed = new Map(dirty.map((n) => [n.id, n]));
    for (const r of results) {
      const sent = pushed.get(r.id);
      const current = this.notes.get(r.id);
      if (!sent || !current) continue;
      if (r.status === 'ok') {
        const unchanged = current.updatedAt === sent.updatedAt;
        if (current.deleted && unchanged) {
          this.deleteEntry(r.id);
          this.pathStamp++;
          await this.db!.delete('notes', r.id);
        } else if (unchanged) await this.put({ ...current, version: r.version, dirty: false, ...(r.content !== undefined && isLocalNote(current) ? { content: r.content } : {}) });
        // Edited again while the push was underway: the pushed state is the new base (with what the server changed)
        else if (r.content !== undefined && isLocalNote(current) && isLocalNote(sent)) await this.put({ ...current, content: merge3(sent.content, current.content, r.content).text, version: r.version, dirty: true, base: r.content, basePath: sent.path });
        else if (isLocalNote(current) && isLocalNote(sent)) await this.put({ ...current, version: r.version, dirty: true, base: sent.content, basePath: sent.path });
        else await this.put({ ...current, version: r.version, dirty: true, basePath: sent.path });
      } else if (r.status === 'conflict') {
        await this.resolveConflict(current, r.server);
      } else if (preserveRejected || this.keepRejections > 0) {
        this.rejectedOps++;
        continue;
      } else if (current.version === 0 && current.access !== 'owner' && !current.deleted) {
        // Creating in a shared folder or group is no longer allowed: the text stays, as an own note in the inbox
        const { owner: _owner, canDelete: _canDelete, group: _group, ...rest } = current;
        await this.put({ ...rest, access: 'owner', path: this.uniquePath(INBOX_FOLDER, splitPath(current.path).name, current.id), dirty: true });
      } else if (current.deleted && current.access !== 'owner') {
        // Deleting is not (or no longer) allowed: the note comes back
        await this.put({ ...current, deleted: false, canDelete: false, dirty: false });
      } else {
        // Not allowed (e.g. read-only share): drop the local change
        await this.put({ ...current, dirty: false });
      }
    }
  }

  // ------------------------------------------------------------------ mentions and notifications (#69)

  /** People who can see a note (the ones a mention reaches), by note id */
  private people = new Map<string, NotePerson[]>();
  private peopleLoading = new Set<string>();

  /** People who can see the note; loads them the first time (an empty list until then, or offline) */
  peopleOf(noteId: string): NotePerson[] {
    const known = this.people.get(noteId);
    if (known) return known;
    if (!this.standalone && !this.peopleLoading.has(noteId) && this.notes.get(noteId)?.version) {
      this.peopleLoading.add(noteId);
      void api<NotePerson[]>(`/notes/${encodeURIComponent(noteId)}/people`)
        .then((list) => {
          this.people.set(noteId, list);
          this.emit();
        })
        .catch(() => {})
        .finally(() => this.peopleLoading.delete(noteId));
    }
    return [];
  }

  /** Asks again who can see the note (after sharing it) */
  refreshPeople(noteId: string) {
    this.people.delete(noteId);
    this.peopleOf(noteId);
  }

  /** The newest notifications, as many pages as were asked for */
  notifications: NotificationItem[] = [];
  unreadNotifications = 0;
  /** Cursor of older notifications; null when all are loaded */
  notificationsNext: string | null = null;
  private notificationsMore: Promise<void> | null = null;

  /** Loads the newest notifications again: one page, or as many as are loaded already */
  async loadNotifications(): Promise<void> {
    if (this.standalone) return;
    try {
      const limit = Math.max(NOTIFICATION_PAGE, Math.min(100, this.notifications.length));
      const list = await api<NotificationList>(`/notifications?limit=${limit}`);
      this.notifications = list.items;
      this.unreadNotifications = list.unread;
      this.notificationsNext = list.next ?? null;
      this.emit();
    } catch {
      // offline or an old server: keep what is there
    }
  }

  /** The next page of older notifications */
  loadMoreNotifications(): Promise<void> {
    const before = this.notificationsNext;
    if (!before || this.standalone) return Promise.resolve();
    this.notificationsMore ??= api<NotificationList>(`/notifications?limit=${NOTIFICATION_PAGE}&before=${encodeURIComponent(before)}`)
      .then((list) => {
        const known = new Set(this.notifications.map((n) => n.id));
        this.notifications = [...this.notifications, ...list.items.filter((n) => !known.has(n.id))];
        this.unreadNotifications = list.unread;
        this.notificationsNext = list.next ?? null;
        this.emit();
      })
      .catch(() => {})
      .finally(() => {
        this.notificationsMore = null;
      });
    return this.notificationsMore;
  }

  /** Marks notifications read: some by id, those of a note, or all */
  async readNotifications(opts: { ids?: string[]; noteId?: string } = {}): Promise<void> {
    const affected = this.notifications.filter((n) => !n.read && (opts.ids ? opts.ids.includes(n.id) : opts.noteId ? n.noteId === opts.noteId : true));
    if (!affected.length) return;
    for (const n of affected) n.read = true;
    this.unreadNotifications = Math.max(0, this.unreadNotifications - affected.length);
    this.emit();
    try {
      const res = await api<{ unread: number }>('/notifications/read', { method: 'POST', json: opts.ids ? { ids: opts.ids } : opts.noteId ? { noteId: opts.noteId } : {} });
      this.unreadNotifications = res.unread;
      this.emit();
    } catch {
      // read again on the next load
    }
  }

  /** Comment threads changed on a note (#68): listeners load them again */
  readonly commentListeners = new Set<(noteId: string) => void>();

  /** Notes someone else changed since the user last opened them (#70), by id */
  private news = new Map<string, { at: number; by: string | null }>();
  private newsTimer: ReturnType<typeof setTimeout> | null = null;
  /** The note open in the editor: changes to it are seen as they come in */
  viewing: string | null = null;

  /** Fetches the "new since your last visit" marks again, shortly after the last pull */
  private refreshNews() {
    if (this.standalone) return;
    if (this.newsTimer) clearTimeout(this.newsTimer);
    this.newsTimer = setTimeout(() => {
      this.newsTimer = null;
      void api<ActivityNews>('/activity/news')
        .then((r) => {
          const next = new Map(r.notes.filter((n) => n.id !== this.viewing).map((n) => [n.id, { at: n.at, by: n.by }]));
          if (next.size === 0 && this.news.size === 0) return;
          this.news = next;
          this.emit();
        })
        .catch(() => {});
    }, 400);
  }

  /** Who changed the note since the user last opened it, if somebody did */
  newsOf(id: string): { at: number; by: string | null } | undefined {
    return this.news.get(id);
  }

  /** The user opened (or left) the note: it is no longer new to them, on every device */
  markSeen(id: string) {
    if (this.news.delete(id)) this.emit();
    if (!this.standalone) void api('/activity/seen', { method: 'POST', json: { noteId: id } }).catch(() => {});
  }

  private async pull(): Promise<boolean> {
    const since = this.online ? (this.memCursor ?? 0) : (((await this.db!.get('meta', 'cursor')) as number | undefined) ?? 0);
    const res = await api<PullResponse>(`/sync?since=${since}&perSpace=1&compact=1${this.online ? '&light=1' : ''}`);
    const previousOwnOnline = this.ownOnline;
    const previousGroups = this.groups;
    const previousShared = this.sharedFolders;
    if (res.ownOnline !== undefined) this.ownOnline = res.ownOnline;
    if (res.online !== undefined && Boolean(res.online) !== this.online) {
      if (this.relinks.length) await this.sendRelinks();
      if (this.pendingCount() === 0) {
        const nextOnline = Boolean(res.online);
        setTimeout(() => {
          if (this.pendingCount() === 0) void this.rebuildForMode(nextOnline).catch(() => this.schedule());
        }, 0);
      }
      return false;
    }
    if (this.online && since > 0 && this.spaceSig !== null && res.spaceSig && res.spaceSig !== this.spaceSig) {
      // Visible spaces changed (group/share added or removed, or per-space mode changed): reload from 0
      this.memCursor = null;
      this.spaceSig = null;
      this.ownOnline = previousOwnOnline;
      return this.pull();
    }
    if (res.online !== undefined) {
      this.onModeInfo({ online: res.online, ownOnline: res.ownOnline, onlineMode: res.ownOnlineMode, defaultOnline: res.defaultOnline });
    }
    const incoming = res.compact ? [...res.notes, ...decodeCompactCatalog(res.compact)] : res.notes;
    // Online mode: notes whose text is on the device and changed on the server get their new text
    const wanted: string[] = [];
    // Notes taken as they are go into memory right away and to IndexedDB in one transaction with one update of the
    // UI at the end: a first sync of thousands of notes would otherwise write and re-render once per note (#64)
    const stored: LocalNote[] = [];
    const removed: string[] = [];
    // Online mode: catalog entries that replace a note stored with its text (only those are in IndexedDB)
    if (res.groups) this.groups = res.groups;
    if (res.sharedFolders) this.sharedFolders = res.sharedFolders;
    const databaseFolders = since === 0 && this.fullIds.size ? this.databaseFolderSet() : undefined;
    for (const server of incoming) {
      const local = this.notes.get(server.id);
      if (server.partial && local && isLocalNote(local)) {
        const wasOffline = local.group
          ? previousGroups.find((group) => group.id === local.group)?.online === false
          : local.owner
            ? !(previousShared.find((folder) => folder.owner === local.owner)?.online ?? !!local.cachedAt)
            : !previousOwnOnline;
        if (since === 0 && wasOffline && !local.dirty && local.id !== this.viewing && !this.isProtectedLocal(local, databaseFolders)) {
          this.setEntry(catalogFromSynced(server));
          removed.push(server.id);
        } else if (local.version < server.version) wanted.push(server.id);
        else if (local.dirty || local.version === server.version) {
          // The text on the device is current: take only the catalog's news (release state, access)
          if (local.version === server.version && !local.dirty) {
            const note: LocalNote = { ...withReleaseState(local, server), access: server.access };
            this.setEntry(note);
            stored.push(note);
          }
        }
        continue;
      }
      if (local?.dirty && local.version < server.version) await this.resolveConflict(local, server);
      else if (local?.dirty) {
        // Same version, only the release state changed (#53): keep the local edits, take the new state
        if (local.version === server.version && isLocalNote(local)) await this.put(withReleaseState(local, server));
        continue;
      } else if (server.deleted) {
        this.deleteEntry(server.id);
        this.pathStamp++;
        removed.push(server.id);
      } else if (server.partial) {
        // Online mode: catalog entries stay in memory + persistent catalog store
        this.setEntry(catalogFromSynced(server));
      } else {
        const note = fromSynced(server);
        this.setEntry(note);
        stored.push(note);
      }
    }
    for (const id of res.revoked) {
      this.deleteEntry(id);
      this.pathStamp++;
      removed.push(id);
    }
    if (this.online && since === 0) {
      // Reconcile against full reload so any non-dirty cached full notes from revoked shares/groups are also removed from IDB
      const incomingIds = new Set(incoming.map((s) => s.id));
      for (const [id, n] of [...this.notes]) {
        if (!n.dirty && !incomingIds.has(id)) {
          this.deleteEntry(id);
          this.pathStamp++;
          removed.push(id);
        }
      }
    }
    if (wanted.length) {
      for (let i = 0; i < wanted.length; i += FETCH_BATCH) {
        const { notes } = await api<{ notes: SyncedNote[] }>('/sync/notes', { method: 'POST', json: { ids: wanted.slice(i, i + FETCH_BATCH) } });
        for (const server of notes) {
          const local = this.notes.get(server.id);
          if (local?.dirty) await this.resolveConflict(local, server);
          else {
            const note = fromSynced(server, local?.cachedAt ? { cachedAt: local.cachedAt } : {});
            this.setEntry(note);
            stored.push(note);
          }
        }
      }
    }
    const nextSpaceSig = res.spaceSig ?? this.spaceSig;
    const catalogDirty =
      this.online &&
      (incoming.length > 0 ||
        removed.length > 0 ||
        res.revoked.length > 0 ||
        res.cursor !== since ||
        nextSpaceSig !== this.spaceSig);

    const storeNames: ('notes' | 'catalog' | 'meta')[] = [];
    if (stored.length || removed.length) storeNames.push('notes');
    if (catalogDirty) storeNames.push('catalog');
    if (res.sharedFolders || res.groups || this.online || res.cursor !== since) storeNames.push('meta');

    if (storeNames.length) {
      const tx = this.db!.transaction(storeNames, 'readwrite');
      const ops: Promise<unknown>[] = [];
      if (stored.length || removed.length) {
        const notesStore = tx.objectStore('notes');
        for (const n of stored) ops.push(notesStore.put(n));
        for (const id of removed) ops.push(notesStore.delete(id));
      }
      if (catalogDirty) {
        // Only the entries this pull changed; a full reload (since 0) replaces them all
        const changes = this.takeCatalogChanges();
        const rewrite = changes.rewrite || since === 0;
        const header: PersistedCatalog = { cursor: res.cursor, spaceSig: nextSpaceSig, sharedFolders: this.sharedFolders, groups: this.groups };
        const catalogStore = tx.objectStore('catalog');
        if (rewrite) {
          const all = changes.rewrite ? changes : this.rewriteAllCatalog();
          void catalogStore.clear();
          this.putCatalogRecords(catalogStore, all.put, [], header);
        } else {
          this.putCatalogRecords(catalogStore, changes.put, changes.remove, header);
        }
      }
      if (storeNames.includes('meta')) {
        const metaStore = tx.objectStore('meta');
        if (res.sharedFolders) ops.push(metaStore.put(res.sharedFolders, 'sharedFolders'));
        if (res.groups) ops.push(metaStore.put(res.groups, 'groups'));
        ops.push(metaStore.put(res.cursor, 'cursor'));
        if (this.online && nextSpaceSig !== null) ops.push(metaStore.put(nextSpaceSig, 'spaceSig'));
      }
      ops.push(tx.done);
      await Promise.all(ops);
    }

    if (incoming.length || res.revoked.length) this.pathStamp++;
    if (this.online) {
      this.memCursor = res.cursor;
      this.spaceSig = nextSpaceSig;
    }
    this.lastSeq = res.cursor;
    this.emit();
    if (incoming.length || since === 0 || !this.newsLoaded) {
      this.newsLoaded = true;
      this.refreshNews();
    }
    return true;
  }
  private newsLoaded = false;

  private async accept(server: SyncedNote) {
    if (server.deleted) {
      this.deleteEntry(server.id);
      this.pathStamp++;
      await this.db!.delete('notes', server.id);
    } else if (server.partial) {
      await this.put(catalogFromSynced(server));
    } else {
      await this.put(fromSynced(server));
    }
  }

  /** Both sides changed the note: the server's version wins, the local text survives as a copy */
  private async resolveConflict(local: CatalogNote | LocalNote, server: SyncedNote) {
    if (local.id === this.foldersNoteId() && isLocalNote(local)) {
      const merged = new Set<string>([...safeList(local.content), ...safeList(server.content)]);
      await this.put(fromSynced({ ...server, content: JSON.stringify([...merged].sort()) }, { dirty: true }));
      return;
    }
    if (local.id === this.settingsId() && isLocalNote(local)) {
      await this.put(fromSynced({ ...server, content: JSON.stringify({ ...safeObject(server.content), ...safeObject(local.content) }) }, { dirty: true }));
      return;
    }
    // Online mode: moved or deleted here without the text, changed elsewhere: the move or deletion goes out again
    if (!isLocalNote(local)) {
      if (server.deleted) return this.accept(server);
      const renamedHere = local.basePath !== undefined && local.path !== local.basePath && server.path === local.basePath;
      const path = renamedHere && server.access === 'owner' ? local.path : server.path;
      if (server.partial) {
        await this.put({ ...catalogFromSynced(server), path, deleted: local.deleted, dirty: true });
      } else {
        await this.put(fromSynced(server, { path, deleted: local.deleted, dirty: true, base: server.content, basePath: server.path }));
      }
      this.schedule(250);
      return;
    }
    // Both changed the text: apply both sides' edits (the result is pushed as a new version)
    if (!local.deleted && !server.deleted && local.base !== undefined && local.content !== server.content) {
      const merged = merge3(local.base, local.content, server.content);
      if (merged.clean) {
        const renamedHere = local.basePath !== undefined && local.path !== local.basePath && server.path === local.basePath;
        const path = renamedHere && server.access === 'owner' ? local.path : server.path;
        await this.put(fromSynced(server, { content: merged.text, path, dirty: true, base: server.content, basePath: server.path }));
        this.schedule(250);
        return;
      }
    }
    await this.accept(server);
    if (local.deleted || local.content === server.content) return;
    const { folder, name } = splitPath(server.deleted ? local.path : server.path);
    const stamp = new Date().toLocaleString(locale(getLang()), { dateStyle: 'short', timeStyle: 'short' }).replace(/[/:]/g, '-');
    await this.insert(server.access === 'owner' ? folder : INBOX_FOLDER, t('vault.conflictCopy', { name, stamp }), local.content);
  }

  private async remapPinnedFolder(from: string, to: string, space = ''): Promise<void> {
    if (!this.pinnedSet.size) return;
    const prefix = `${space}|`;
    let changed = false;
    const next = new Set<string>();
    for (const k of this.pinnedSet) {
      if (!k.startsWith(prefix)) {
        next.add(k);
        continue;
      }
      const f = k.slice(prefix.length);
      if (f === from || f.startsWith(`${from}/`)) {
        next.add(`${prefix}${to}${f.slice(from.length)}`);
        changed = true;
      } else {
        next.add(k);
      }
    }
    if (!changed) return;
    this.pinnedSet = next;
    this.pinnedStamp = -1;
    if (this.db) await this.db.put('meta', [...this.pinnedSet], 'pinnedFolders');
  }

  private async dropPinnedFolder(folder: string, space = ''): Promise<void> {
    if (!this.pinnedSet.size) return;
    const prefix = `${space}|`;
    let changed = false;
    for (const k of [...this.pinnedSet]) {
      if (!k.startsWith(prefix)) continue;
      const f = k.slice(prefix.length);
      if (f === folder || f.startsWith(`${folder}/`)) {
        this.pinnedSet.delete(k);
        changed = true;
      }
    }
    if (!changed) return;
    this.pinnedStamp = -1;
    if (this.db) await this.db.put('meta', [...this.pinnedSet], 'pinnedFolders');
  }

  /** Pushes all dirty notes, queued online ops, and pending relinks before a mode switch; throws if offline or incomplete */
  async flushBeforeModeSwitch(): Promise<void> {
    this.onBeforeFlush();
    if (!this.standalone && typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error(t('settings.spaceModeSwitchOfflineError'));
    }
    const rejectedOps = this.rejectedOps;
    this.keepRejections++;
    try {
      while (this.syncing) await this.syncing;
      if (this.flushingOps) await this.flushingOps;
      for (let round = 0; round < 2 && (this.pendingCount() > 0 || this.relinks.length > 0); round++) {
        if (this.online && this.pendingOps.length > 0) await this.flushOps(true);
        if (this.pendingCount() > this.pendingOps.length) await this.push(true);
        if (this.relinks.length) await this.sendRelinks();
      }
      if (this.pendingCount() > 0 || this.relinks.length > 0 || rejectedOps !== this.rejectedOps) {
        throw new Error(t('settings.spaceModePendingError'));
      }
    } finally {
      this.keepRejections--;
    }
  }

  /** Closes the vault, clears cached local stores (keeping uploads and pinnedFolders), and re-opens in `nextOnline` mode */
  private rebuildingMode: Promise<void> | null = null;

  rebuildForMode(nextOnline: boolean): Promise<void> {
    this.rebuildingMode ??= this.reopenForMode(nextOnline).finally(() => {
      this.rebuildingMode = null;
    });
    return this.rebuildingMode;
  }

  private async reopenForMode(nextOnline: boolean): Promise<void> {
    const userId = this.userId;
    if (!userId) {
      this.online = nextOnline;
      return;
    }
    while (this.syncing) await this.syncing;
    this.onBeforeFlush();
    if (this.pendingCount() || this.relinks.length) throw new Error(t('settings.spaceModePendingError'));
    const preservedPins = [...this.pinnedSet];
    const previousOnline = this.online;
    this.close();
    const generation = this.generation;
    if (previousOnline !== nextOnline) {
      const source = await openLocalDb(userId, previousOnline);
      try {
        const queuedUploads = await source.getAll('uploads');
        if (queuedUploads.length) {
          const target = await openLocalDb(userId, nextOnline);
          try {
            const tx = target.transaction('uploads', 'readwrite');
            await Promise.all([...queuedUploads.map((upload) => tx.store.put(upload)), tx.done]);
          } finally {
            target.close();
          }
          const tx = source.transaction('uploads', 'readwrite');
          await Promise.all([...queuedUploads.map((upload) => tx.store.delete(upload.id)), tx.done]);
        }
      } finally {
        source.close();
      }
    }
    if (this.generation !== generation) return;
    onlineTasks.reset();
    onlineGraph.reset();
    onlineQueries.reset();
    const clearDb = async (dbOnline: boolean) => {
      const db = await openLocalDb(userId, dbOnline);
      try {
        const tx = db.transaction(['notes', 'catalog', 'ops', 'meta'], 'readwrite');
        const [notes, queued] = await Promise.all([tx.objectStore('notes').getAll(), tx.objectStore('ops').count()]);
        if (queued || notes.some((note) => note.dirty)) {
          await tx.done;
          return;
        }
        await Promise.all([
          tx.objectStore('notes').clear(),
          tx.objectStore('catalog').clear(),
          tx.objectStore('ops').clear(),
          tx.objectStore('meta').delete('cursor'),
          tx.objectStore('meta').delete('spaceSig'),
          tx.objectStore('meta').delete('sharedFolders'),
          tx.objectStore('meta').delete('groups'),
          tx.objectStore('meta').put(preservedPins, 'pinnedFolders'),
          tx.done,
        ]);
      } finally {
        db.close();
      }
    };
    await clearDb(false);
    await clearDb(true);
    if (this.generation !== generation) return;
    this.online = nextOnline;
    await this.open(userId);
  }

  /** Switches the user's own account sync mode after pushing all pending edits/ops, then rebuilds IndexedDB */
  async switchAccountMode(mode: SpaceMode | null, onMe?: (me: Me) => void): Promise<Me> {
    await this.flushBeforeModeSwitch();
    const updated = await setAccountOnlineMode(mode);
    this.ownOnline = updated.ownOnline ?? !!updated.online;
    await this.rebuildForMode(!!updated.online);
    onMe?.(updated);
    return updated;
  }

  /** Switches a group's sync mode (owner only) after pushing all pending edits/ops, then rebuilds IndexedDB */
  async switchGroupMode(groupId: string, mode: SpaceMode | null, onMe?: (me: Me) => void): Promise<GroupDetails> {
    await this.flushBeforeModeSwitch();
    const details = await setGroupOnlineMode(groupId, mode);
    const freshMe = await api<Me>('/auth/me');
    this.ownOnline = freshMe.ownOnline ?? !!freshMe.online;
    await this.rebuildForMode(!!freshMe.online);
    onMe?.(freshMe);
    return details;
  }
}

function cleanFolder(path: string): string {
  const cleaned = path
    .split('/')
    .map((p) => p.trim().replace(/[\\]/g, '-'))
    .filter((p) => p && p !== '.' && p !== '..')
    .join('/');
  return cleaned === '.kladde' || cleaned.toLowerCase().startsWith('.kladde/') ? '' : cleaned;
}

/** Which space a note lives in: own notes, another user's space (shares) or a group (#58) */
/** A note made from a template gets the values of its `!{{…}}` (shared/variables.ts) put in once */
function inlineValues(space: string, folder: string, content: string): string {
  return hasInlineVariables(content) ? expandInlineVariables(content, variablesOfFolder(space, folder)) : content;
}

export function spaceOf(n: CatalogNote): string {
  if (n.group) return `group:${n.group}`;
  return n.access === 'owner' ? 'own' : `user:${n.owner ?? ''}`;
}

/** A local note as a pushed change; catalog entries (online mode) move, rename and delete without the text */
function toChange(n: CatalogNote | LocalNote): PushChange {
  const full = isLocalNote(n);
  return {
    id: n.id,
    baseVersion: n.version,
    path: n.path,
    content: full ? n.content : '',
    deleted: n.deleted,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    ...(!full ? { keepContent: true } : {}),
    // New note in a folder someone shares with us or in a group: it is created in their space
    ...newNoteSpace(n),
    // Deleted with a folder: the trash restores the whole folder as one unit
    ...(n.deleted && n.trashBatch ? { trashBatch: n.trashBatch, trashFolder: n.trashFolder } : {}),
  };
}

/** An opened note as a catalog entry again (online mode): the text is dropped from the device */
function toCatalogEntry(n: LocalNote): CatalogNote {
  const { cachedAt: _c, base: _b, basePath: _bp, content: _ct, remoteSnapshot: _rs, ...rest } = n;
  return { ...rest, partial: true };
}

function toSyncedCatalog(n: CatalogNote | LocalNote): SyncedNote {
  return {
    id: n.id,
    path: n.path,
    content: '',
    version: n.version,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    deleted: n.deleted,
    access: n.access,
    ...(n.owner !== undefined ? { owner: n.owner } : {}),
    ...(n.ownerAvatar !== undefined ? { ownerAvatar: n.ownerAvatar } : {}),
    ...(n.canDelete ? { canDelete: true } : {}),
    ...(n.group !== undefined ? { group: n.group } : {}),
    ...(n.versioning ? { versioning: true } : {}),
    partial: true,
    meta: n.meta,
  };
}

/** What a new note tells the server about where it belongs: a group, or a folder another user shares */
function newNoteSpace(n: CatalogNote): { group?: string; owner?: string } {
  if (n.version !== 0) return {};
  if (n.group) return { group: n.group };
  return n.access !== 'owner' && n.owner ? { owner: n.owner } : {};
}

const safeObject = (s: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

const safeList = (s: string): string[] => {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
};

export const vault = new Vault();

/** Re-renders on every change of the vault; read the data from `vault` afterwards */
export function useVault(): number {
  return useSyncExternalStore(vault.subscribe, vault.getVersion);
}

// Development: a hot reload of this module would leave the old instance running (listeners, SSE,
// timers) next to a new, unopened one – close it and reload the page instead
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    vault.close();
    location.reload();
  });
}

/** `local` with the release state (#53) of `server`: versioning, releases, release fingerprint */
function withReleaseState<T extends CatalogNote | LocalNote>(local: T, server: SyncedNote): T {
  const { versioning: _v, releases: _r, releaseHash: _h, showsRelease: _s, remoteSnapshot: _rs, ...rest } = local as LocalNote;
  return {
    ...rest,
    // A synced remote note's copy changes the same way (a new seq, no new version)
    ...(server.remoteSnapshot && isLocalNote(local) ? { remoteSnapshot: server.remoteSnapshot } : {}),
    ...(server.versioning ? { versioning: true, releases: server.releases ?? [] } : {}),
    ...(server.releaseHash ? { releaseHash: server.releaseHash } : {}),
    ...(server.showsRelease ? { showsRelease: server.showsRelease } : {}),
  } as T;
}
