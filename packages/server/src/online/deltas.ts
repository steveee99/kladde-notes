import { extractOnlineTaskNote, hasTaskLineHint, isHiddenPath, SYSTEM_PREFIX } from '@kladde/shared';
import type { LiveUpdates } from '../api.js';
import type { NoteChangeEvent, NoteStore } from '../NoteStore.js';
import type { SpaceIndexes } from './SpaceIndex.js';

/** Emits access-filtered `note-delta`, `catalog-delta`, `task-delta`, and `index-stamp` SSE events for a note change */
export function emitOnlineNoteDeltas(
  live: LiveUpdates,
  notes: NoteStore,
  spaces: SpaceIndexes | undefined,
  event: NoteChangeEvent
): void {
  for (const uid of new Set(event.audience)) {
    if (!live.hasUser(uid)) continue;
    if (!notes.hasOnlineSpace(uid)) {
      live.send([uid], 'changed', {});
      continue;
    }
    const d = notes.deltaFor(uid, event.noteId);
    if (!d) continue;
    if (d.kind === 'revoked') {
      live.send([uid], 'catalog-delta', { cursor: d.seq, notes: [], revoked: [d.noteId] });
      live.send([uid], 'task-delta', { cursor: d.seq, notes: [{ id: d.noteId, tasks: [] }] });
      continue;
    }
    if (d.kind === 'deleted') {
      live.send([uid], 'catalog-delta', { cursor: d.seq, notes: [d.catalog] });
      live.send([uid], 'task-delta', { cursor: d.seq, notes: [{ id: d.noteId, tasks: [] }] });
      continue;
    }
    const viewers = live.viewingClients(uid, event.noteId);
    if (viewers.length > 0 && !event.path.startsWith(SYSTEM_PREFIX)) {
      live.sendToClients(uid, viewers, 'note-delta', { seq: d.seq, note: d.full });
    }
    live.send([uid], 'catalog-delta', { cursor: d.seq, notes: [notes.isSpaceOnline(event.ownerId) ? d.catalog : d.full] });
    if (
      !event.path.startsWith(SYSTEM_PREFIX) &&
      !isHiddenPath(event.path) &&
      (event.action === 'restored' || hasTaskLineHint(event.previousContent ?? '') || hasTaskLineHint(d.visibleContent))
    ) {
      live.send([uid], 'task-delta', { cursor: d.seq, notes: [extractOnlineTaskNote(event.noteId, d.visibleContent)] });
    }
    if (!spaces || !spaces.hasLoaded(event.ownerId)) {
      live.send([uid], 'index-stamp', { ownerId: event.ownerId, seq: d.seq });
    }
  }
}

/** Emits `index-stamp` SSE events after a space's worker index finishes updating */
export function emitOnlineIndexStamps(
  live: LiveUpdates,
  notes: NoteStore,
  spaces: SpaceIndexes,
  ownerId: string,
  seq: number
): void {
  for (const uid of live.online().keys()) {
    if (!notes.hasOnlineSpace(uid)) continue;
    if (!notes.visibleSpaces(uid).some((v) => v.ownerId === ownerId)) continue;
    const graphStamp = spaces.graphStampIfWarm(uid);
    live.send([uid], 'index-stamp', { ownerId, seq, ...(graphStamp ? { graphStamp } : {}) });
  }
}
