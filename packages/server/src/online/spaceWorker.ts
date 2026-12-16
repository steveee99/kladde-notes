import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import {
  SYSTEM_PREFIX,
  currentSnapshot,
  extractMeta,
  isExcalidrawNote,
  parseFrontmatter,
  parseTasks,
  pdfNoteOf,
  remoteNoteOf,
  type OnlineTaskTuple,
  type RemoteSnapshot,
} from '@kladde/shared';
import { DataCipher } from '../crypto.js';
import { InvertedIndex, StringInterner, type SerializedInvertedIndex } from './InvertedIndex.js';
import { SNAPSHOT_VERSION, SnapshotStore, type SnapshotNoteTuple, type SpaceSnapshot } from './SnapshotStore.js';

export interface WorkerInitData {
  key: Uint8Array;
  dbPath?: string;
  snapshotDir?: string;
}

export interface EncryptedChangeRow {
  id: string;
  createdAt: number;
  updatedAt: number;
  seq: number;
  deleted: boolean;
  payload: Uint8Array;
  remotePayload: Uint8Array | null;
}

export interface WorkerBuildRequest {
  type: 'build';
  jobId: number;
  ownerId: string;
  day: string;
  sinceSeq: number;
  maxSeq: number;
  liveCount: number;
  liveIds?: string[];
  encryptedRows?: EncryptedChangeRow[];
}

export type WorkerRequest = WorkerBuildRequest | { type: 'close' };

export type WorkerResponse =
  | { type: 'progress'; jobId: number; ownerId: string; progress: number }
  | {
      type: 'done';
      jobId: number;
      ownerId: string;
      mode: 'full' | 'delta';
      seq: number;
      systemIds: string[];
      liveIds?: string[];
      notes: SnapshotNoteTuple[];
      deletedIds: string[];
      inverted?: SerializedInvertedIndex;
      changed: number;
      seconds: number;
    }
  | { type: 'error'; jobId: number; ownerId: string; error: string };

function compactTasks(content: string): { tasks?: OnlineTaskTuple[]; taskTitle?: string } {
  const parsed = parseTasks(content);
  if (!parsed.length) return {};
  const tasks: OnlineTaskTuple[] = parsed.map((t) => {
    const tuple: OnlineTaskTuple = [
      t.line,
      t.status,
      t.text,
      t.due,
      t.repeat,
      t.time,
      t.doneDate,
      t.indent,
      t.id ?? null,
      t.after?.join(',') ?? null,
    ];
    while (tuple.length > 3 && (tuple[tuple.length - 1] === null || (tuple.length === 8 && tuple[7] === '- '))) {
      tuple.pop();
    }
    return tuple;
  });
  const title = parseFrontmatter(content).data.title;
  return {
    tasks,
    taskTitle: typeof title === 'string' && title ? title : undefined,
  };
}

function noteTupleFromRow(
  row: EncryptedChangeRow,
  cipher: DataCipher,
  day: string
): { system: boolean; tuple?: SnapshotNoteTuple } {
  const p = cipher.decryptJson<{ path: string; content: string }>(row.payload, `note:${row.id}`);
  if (p.path.startsWith(SYSTEM_PREFIX)) return { system: true };

  let remoteText: string | undefined;
  const src = remoteNoteOf(p.content);
  if (src?.sync && row.remotePayload) {
    try {
      const snap = cipher.decryptJson<RemoteSnapshot>(row.remotePayload, `remote_snapshot:${row.id}`);
      remoteText = currentSnapshot(src, snap)?.text;
    } catch {
      // Ignore corrupt remote snapshot
    }
  }

  const kind: 0 | 1 | 2 = isExcalidrawNote(p.content) ? 2 : pdfNoteOf(p.content) ? 1 : 0;
  const tags = extractMeta(p.path, p.content).tags;
  const { tasks, taskTitle } = compactTasks(p.content);

  return {
    system: false,
    tuple: [
      row.id,
      p.path,
      p.content,
      remoteText,
      row.createdAt,
      row.updatedAt,
      row.seq,
      kind,
      tags.length ? tags : undefined,
      tasks,
      tasks ? day : undefined,
      taskTitle,
    ],
  };
}

function readChangesFromDb(db: DatabaseSync, ownerId: string, sinceSeq: number): EncryptedChangeRow[] {
  const rows = db
    .prepare(
      `SELECT notes.id, notes.created_at, notes.updated_at, notes.seq, notes.deleted, notes.payload, remote_snapshots.payload AS remote_payload
       FROM notes
       LEFT JOIN remote_snapshots ON remote_snapshots.note_id = notes.id
       WHERE notes.owner_id = ? AND notes.seq > ?
       ORDER BY notes.seq`
    )
    .all(ownerId, sinceSeq) as {
    id: string;
    created_at: number;
    updated_at: number;
    seq: number;
    deleted: number;
    payload: Uint8Array;
    remote_payload: Uint8Array | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    seq: r.seq,
    deleted: Boolean(r.deleted),
    payload: r.payload,
    remotePayload: r.remote_payload ?? null,
  }));
}

function readLiveIdsFromDb(db: DatabaseSync, ownerId: string): string[] {
  return (db.prepare('SELECT id FROM notes WHERE owner_id = ? AND deleted = 0').all(ownerId) as { id: string }[]).map((r) => r.id);
}

if (parentPort && workerData) {
  const init = workerData as WorkerInitData;
  const cipher = new DataCipher(Buffer.from(init.key));
  const snapshots = init.snapshotDir ? new SnapshotStore(init.snapshotDir, cipher) : null;
  let db: DatabaseSync | null = null;
  if (init.dbPath && init.dbPath !== ':memory:') {
    db = new DatabaseSync(init.dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 2000');
  }

  const post = (msg: WorkerResponse, transfer?: Transferable[]) => {
    parentPort!.postMessage(msg, transfer as never);
  };

  parentPort.on('message', (msg: WorkerRequest) => {
    if (msg.type === 'close') {
      try {
        db?.close();
      } catch {
        // ignore
      }
      process.exit(0);
    }

    const start = process.hrtime.bigint();
    const { jobId, ownerId, day, sinceSeq, maxSeq, liveCount } = msg;

    try {
      const isCold = sinceSeq === 0;
      if (isCold) {
        const interner = new StringInterner();
        let seq = 0;
        let systemIds = new Set<string>();
        const notesMap = new Map<string, SnapshotNoteTuple>();
        let inverted: InvertedIndex | null = null;
        let loadedFromSnap = false;

        if (snapshots) {
          const snap = snapshots.load(ownerId);
          if (snap && snap.seq <= maxSeq) {
            seq = snap.seq;
            systemIds = new Set(snap.systemIds);
            for (const t of snap.notes) notesMap.set(t[0], t);
            inverted = InvertedIndex.deserialize(snap.inverted, interner);
            loadedFromSnap = true;
            post({ type: 'progress', jobId, ownerId, progress: 0.5 });
          }
        }

        const rows = db ? readChangesFromDb(db, ownerId, seq) : (msg.encryptedRows ?? []).filter((r) => r.seq > seq);
        let changed = 0;
        let lastReport = Date.now();
        const total = Math.max(1, rows.length);

        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          seq = Math.max(seq, r.seq);
          notesMap.delete(r.id);
          systemIds.delete(r.id);
          if (inverted) inverted.remove(r.id);
          changed++;
          if (!r.deleted) {
            const res = noteTupleFromRow(r, cipher, day);
            if (res.system) systemIds.add(r.id);
            else if (res.tuple) {
              notesMap.set(r.id, res.tuple);
              if (inverted) {
                inverted.upsert({
                  id: res.tuple[0],
                  path: res.tuple[1],
                  content: res.tuple[2],
                  remoteText: res.tuple[3],
                  updatedAt: res.tuple[5],
                });
              }
            }
          }
          if (i % 200 === 0 && Date.now() - lastReport > 80) {
            lastReport = Date.now();
            const frac = (i + 1) / total;
            post({ type: 'progress', jobId, ownerId, progress: loadedFromSnap ? 0.5 + frac * 0.4 : frac * 0.75 });
          }
        }

        if (liveCount !== notesMap.size + systemIds.size) {
          const liveSet = new Set(db ? readLiveIdsFromDb(db, ownerId) : (msg.liveIds ?? []));
          for (const id of [...notesMap.keys()]) {
            if (!liveSet.has(id)) {
              notesMap.delete(id);
              if (inverted) inverted.remove(id);
              changed++;
            }
          }
          for (const id of [...systemIds]) {
            if (!liveSet.has(id)) {
              systemIds.delete(id);
              changed++;
            }
          }
        }

        if (!inverted) {
          post({ type: 'progress', jobId, ownerId, progress: 0.8 });
          inverted = new InvertedIndex(interner);
          inverted.buildFrom(
            (function* () {
              for (const t of notesMap.values()) {
                yield { id: t[0], path: t[1], content: t[2], remoteText: t[3], updatedAt: t[5] };
              }
            })()
          );
        }

        const serialized = inverted.serialize();
        const notes = [...notesMap.values()];
        const sys = [...systemIds];

        if (snapshots && (!loadedFromSnap || changed > 0)) {
          const snap: SpaceSnapshot = {
            version: SNAPSHOT_VERSION,
            ownerId,
            seq,
            systemIds: sys,
            notes,
            inverted: serialized,
          };
          snapshots.save(ownerId, snap);
        }

        const seconds = Number(process.hrtime.bigint() - start) / 1e9;
        post({ type: 'progress', jobId, ownerId, progress: 1 });
        const transfer: Transferable[] = [
          serialized.updatedAt.buffer,
          serialized.postingLens.buffer,
          serialized.postingData.buffer,
          serialized.stemLens.buffer,
          serialized.stemData.buffer,
        ];
        post(
          {
            type: 'done',
            jobId,
            ownerId,
            mode: 'full',
            seq,
            systemIds: sys,
            notes,
            deletedIds: [],
            inverted: serialized,
            changed,
            seconds,
          },
          transfer
        );
        return;
      }

      // Incremental delta refresh
      const rows = db ? readChangesFromDb(db, ownerId, sinceSeq) : (msg.encryptedRows ?? []).filter((r) => r.seq > sinceSeq);
      let seq = sinceSeq;
      let changed = 0;
      const notes: SnapshotNoteTuple[] = [];
      const deletedIds: string[] = [];
      const systemIds: string[] = [];

      for (const r of rows) {
        seq = Math.max(seq, r.seq);
        changed++;
        if (r.deleted) {
          deletedIds.push(r.id);
          continue;
        }
        const res = noteTupleFromRow(r, cipher, day);
        if (res.system) systemIds.push(r.id);
        else if (res.tuple) notes.push(res.tuple);
      }

      const liveIds = db ? readLiveIdsFromDb(db, ownerId) : msg.liveIds;
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      post({
        type: 'done',
        jobId,
        ownerId,
        mode: 'delta',
        seq,
        systemIds,
        liveIds,
        notes,
        deletedIds,
        changed,
        seconds,
      });
    } catch (err) {
      post({ type: 'error', jobId, ownerId, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
