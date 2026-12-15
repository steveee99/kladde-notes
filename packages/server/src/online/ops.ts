import { validateOnlineOp, type OnlineOp, type OnlineOpResult } from '@kladde/shared';
import type { NoteStore } from '../NoteStore.js';

export const MAX_ONLINE_OPS = 100;

/** Parses either `{ ops: OnlineOp[] }` (batch) or a single `OnlineOp` body */
export function parseOnlineOpsRequest(body: unknown): { ops: OnlineOp[]; single: boolean } | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  if ('ops' in raw) {
    if (!Array.isArray(raw.ops) || raw.ops.length === 0 || raw.ops.length > MAX_ONLINE_OPS) return null;
    const ops: OnlineOp[] = [];
    for (const item of raw.ops) {
      const op = validateOnlineOp(item);
      if (!op) return null;
      ops.push(op);
    }
    return { ops, single: false };
  }
  const single = validateOnlineOp(raw);
  return single ? { ops: [single], single: true } : null;
}

/** Executes validated online operations in order for `userId` */
export function executeOnlineOps(notes: NoteStore, userId: string, ops: OnlineOp[], today = new Date()): OnlineOpResult[] {
  return ops.map((op) => {
    if (op.kind === 'tag.rename') {
      const { changed, seq, deltas } = notes.renameTagWithDeltas(userId, op.from, op.to);
      return { status: 'ok', kind: 'tag.rename', changed, seq, deltas };
    }
    return notes.applyOnlineOp(userId, op, today);
  });
}
