import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import v8 from 'v8';
import zlib from 'zlib';
import type { OnlineTaskTuple } from '@kladde/shared';
import type { DataCipher } from '../crypto.js';
import type { SerializedInvertedIndex } from './InvertedIndex.js';

export const SNAPSHOT_VERSION = 1;

/** Compact note tuple persisted inside an encrypted space snapshot */
export type SnapshotNoteTuple = [
  id: string,
  path: string,
  content: string,
  remoteText: string | undefined,
  createdAt: number,
  updatedAt: number,
  seq: number,
  kind: 0 | 1 | 2 | undefined,
  tags: string[] | undefined,
  tasks: OnlineTaskTuple[] | undefined,
  tasksDay: string | undefined,
  taskTitle: string | undefined,
];

export interface SpaceSnapshot {
  version: number;
  ownerId: string;
  seq: number;
  systemIds: string[];
  notes: SnapshotNoteTuple[];
  inverted: SerializedInvertedIndex;
}

/**
 * Persists `DataCipher`-encrypted space index snapshots to `<dataDir>/online-index/<hmac>.bin`
 * so server restarts and LRU evictions can restore a space and replay only newer `seq` changes.
 * No plaintext note content, path, or encryption key ever touches disk.
 */
export class SnapshotStore {
  constructor(
    readonly dir: string,
    private readonly cipher: DataCipher
  ) {}

  filePath(ownerId: string): string {
    return path.join(this.dir, `${this.cipher.mac(ownerId, 'online-index')}.bin`);
  }

  private aad(ownerId: string): string {
    return `online-index:${ownerId}`;
  }

  has(ownerId: string): boolean {
    return fs.existsSync(this.filePath(ownerId));
  }

  save(ownerId: string, snapshot: SpaceSnapshot): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const raw = v8.serialize(snapshot);
    const compressed = zlib.gzipSync(raw, { level: 1 });
    const encrypted = this.cipher.encrypt(compressed, this.aad(ownerId));
    const target = this.filePath(ownerId);
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
    fs.renameSync(tmp, target);
  }

  load(ownerId: string): SpaceSnapshot | null {
    const target = this.filePath(ownerId);
    if (!fs.existsSync(target)) return null;
    try {
      const encrypted = fs.readFileSync(target);
      const compressed = this.cipher.decrypt(encrypted, this.aad(ownerId));
      const raw = zlib.gunzipSync(compressed);
      const parsed = v8.deserialize(raw) as Partial<SpaceSnapshot> | null;
      if (
        !parsed ||
        parsed.version !== SNAPSHOT_VERSION ||
        parsed.ownerId !== ownerId ||
        typeof parsed.seq !== 'number' ||
        !Array.isArray(parsed.systemIds) ||
        !Array.isArray(parsed.notes) ||
        !parsed.inverted
      ) {
        return null;
      }
      return parsed as SpaceSnapshot;
    } catch {
      return null;
    }
  }

  drop(ownerId: string): void {
    fs.rmSync(this.filePath(ownerId), { force: true });
  }

  listHashes(): string[] {
    try {
      return fs
        .readdirSync(this.dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.bin'))
        .map((e) => e.name.slice(0, -4));
    } catch {
      return [];
    }
  }
}
