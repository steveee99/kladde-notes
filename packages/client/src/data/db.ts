import { openDB, DBSchema, IDBPDatabase } from 'idb';
import type { CatalogMeta, GroupInfo, OnlineCompactCatalog, OnlineOp, RemoteSnapshot, SharedFolder, SyncedNote } from '@kladde/shared';

/**
 * A note as seen in the catalog (online mode or offline): holds path, version, access and compact `meta`,
 * but never `content`. Code that needs the full text must call `vault.full(id)` / `vault.ensureFull(id)`.
 */
export interface CatalogNote extends Omit<SyncedNote, 'content' | 'remoteSnapshot' | 'meta'> {
  dirty: boolean;
  basePath?: string;
  trashBatch?: string;
  trashFolder?: string;
  /** Online mode: when the text of this note was loaded (the oldest ones are dropped again) */
  cachedAt?: number;
  meta: CatalogMeta;
}

/** A note on this device with its full text: the last synced state plus local edits not yet pushed */
export interface LocalNote extends CatalogNote {
  content: string;
  /** Only while dirty: content and path of the synced `version` the local edits started from (three-way merge base) */
  base?: string;
  remoteSnapshot?: RemoteSnapshot;
}

/** An attachment added while offline (#28): kept on this device until it is uploaded */
export interface PendingUpload {
  id: string;
  name: string;
  mime: string;
  size: number;
  blob: Blob;
  createdAt: number;
  /** Why the server refused it (too large, …); such uploads wait for retry or discard */
  error?: string;
}

export interface PersistedCatalog {
  /** Older format: the whole catalog in one record. Now one record `n:<id>` per note, the header has none */
  catalog?: OnlineCompactCatalog;
  cursor: number;
  spaceSig: string | null;
  sharedFolders: SharedFolder[];
  groups: GroupInfo[];
}

export interface QueuedOp {
  id: string;
  order: number;
  op: OnlineOp;
  createdAt: number;
  rollback?: {
    noteId: string;
    content?: string;
    meta?: CatalogMeta;
    version?: number;
    updatedAt?: number;
  };
}

interface Schema extends DBSchema {
  notes: { key: string; value: LocalNote };
  meta: { key: string; value: unknown };
  uploads: { key: string; value: PendingUpload };
  catalog: { key: string; value: PersistedCatalog };
  ops: { key: string; value: QueuedOp };
}

let dbPromise: Promise<IDBPDatabase<Schema>> | null = null;

/**
 * One database per account, so two accounts on one device never mix. In online mode a separate one, which holds only
 * the notes the device has the text of (opened ones, unsaved edits) plus a compact `catalog` snapshot.
 */
export function openLocalDb(userId: string, online = false): Promise<IDBPDatabase<Schema>> {
  dbPromise = openDB<Schema>(online ? `kladde-online-${userId}` : `kladde-${userId}`, 4, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore('notes', { keyPath: 'id' });
        db.createObjectStore('meta');
      }
      // 2: attachments waiting for a connection
      if (oldVersion < 2) db.createObjectStore('uploads', { keyPath: 'id' });
      // 3: persistent compact catalog snapshot for instant warm start in online mode
      if (oldVersion < 3) db.createObjectStore('catalog');
      // 4: queued online operations for optimistic immediate UI and offline support
      if (oldVersion < 4) db.createObjectStore('ops', { keyPath: 'id' });
    },
  });
  return dbPromise;
}

export type LocalDb = IDBPDatabase<Schema>;
