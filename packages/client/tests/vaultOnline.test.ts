// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSyncServer } from './support/syncServer';

// Online mode (KLADDE_MODE=online): the device holds a catalog of the notes without their texts, loads a text when a
// note opens, sends moves and deletions without the text and lets the server rewrite links. The rule that matters
// most: a text computed from a catalog entry must never replace the real one (AGENTS.md, `put`)

let s: Awaited<ReturnType<typeof startSyncServer>>;
beforeEach(async () => {
  s = await startSyncServer({ online: true });
});
afterEach(() => s.stop());

const id = () => crypto.randomBytes(16).toString('hex');

describe('vault in online mode', () => {
  it('starts with a catalog and loads a text once, when the note opens', async () => {
    const note = id();
    s.serverPush([{ id: note, path: 'Archiv/Bericht.md', content: '# Bericht\nLanger Text' }]);
    const a = await s.device();

    const entry = a.vault.get(note)!;
    expect(entry.path).toBe('Archiv/Bericht.md');
    expect(entry.partial).toBe(true);
    expect('content' in entry).toBe(false);
    expect(a.vault.full(note)).toBeUndefined();
    expect(a.vault.isPartial(note)).toBe(true);
    expect(s.requests).toContain('GET /api/sync');

    const before = s.requests.filter((r) => r === 'POST /api/sync/notes').length;
    const [full, same] = await Promise.all([a.vault.ensureFull(note), a.vault.ensureFull(note)]);
    expect(full?.content).toBe('# Bericht\nLanger Text');
    expect(same).toBe(full);
    expect(a.vault.isPartial(note)).toBe(false);
    // Asked twice at once, loaded once; afterwards it is on the device
    await a.vault.ensureFull(note);
    expect(s.requests.filter((r) => r === 'POST /api/sync/notes').length).toBe(before + 1);
  });

  it('never writes a text computed from a catalog entry', async () => {
    const note = id();
    s.serverPush([{ id: note, path: 'Wichtig.md', content: 'Darf nicht verloren gehen' }]);
    const a = await s.device();

    expect(await a.vault.updateContents([{ id: note, content: 'aus dem Nichts berechnet' }])).toBe(0);
    await a.vault.sync();
    expect(s.serverNote(note)?.content).toBe('Darf nicht verloren gehen');
  });

  it('moves and deletes notes without their text, and the server keeps the text', async () => {
    const moved = id();
    const deleted = id();
    s.serverPush([
      { id: moved, path: 'Eingang/Idee.md', content: 'Text der Idee' },
      { id: deleted, path: 'Eingang/Alt.md', content: 'Text im Papierkorb' },
    ]);
    const a = await s.device();

    await a.vault.update(moved, { folder: 'Projekte' });
    await a.vault.remove(deleted);
    expect(a.vault.isPartial(moved)).toBe(true);
    await a.vault.sync();

    expect(s.serverNote(moved)).toMatchObject({ path: 'Projekte/Idee.md', content: 'Text der Idee' });
    // Devices learn about the deletion from a tombstone; the text lives on in the trash
    expect(s.serverNote(deleted)).toMatchObject({ deleted: true });
    const trashed = s.ctx.notes.trash(s.user.id).find((e) => e.id === deleted);
    expect(trashed?.size).toBe(new TextEncoder().encode('Text im Papierkorb').length);
    expect(a.vault.get(deleted)).toBeUndefined();
    expect(a.vault.pendingCount()).toBe(0);
  });

  it('keeps a move made here when another device changed the text meanwhile', async () => {
    const note = id();
    s.serverPush([{ id: note, path: 'Eingang/Protokoll.md', content: 'Version 1' }]);
    const a = await s.device();

    s.setOffline(true);
    await a.vault.update(note, { folder: 'Besprechungen' });
    await a.vault.sync();
    s.serverPush([{ id: note, path: 'Eingang/Protokoll.md', content: 'Version 2 vom Laptop' }]);
    s.setOffline(false);
    await a.vault.sync();
    await a.vault.sync();

    expect(s.serverNote(note)).toMatchObject({ path: 'Besprechungen/Protokoll.md', content: 'Version 2 vom Laptop' });
    expect(a.vault.get(note)?.path).toBe('Besprechungen/Protokoll.md');
    expect(a.vault.pendingCount()).toBe(0);
  });

  it('lets the server rewrite links after a rename, also in notes the device never loaded', async () => {
    const target = id();
    const opened = id();
    const unopened = id();
    s.serverPush([
      { id: target, path: 'Alter Name.md', content: 'Ziel' },
      { id: opened, path: 'Geöffnet.md', content: 'Siehe [[Alter Name]]' },
      { id: unopened, path: 'Nie geöffnet.md', content: 'Auch [[Alter Name]]' },
    ]);
    const a = await s.device();
    await a.vault.ensureFull(opened);

    await a.vault.update(target, { title: 'Neuer Name' });
    await a.vault.sync();
    expect(s.requests).toContain('POST /api/sync/relink');
    expect(s.serverNote(opened)?.content).toBe('Siehe [[Neuer Name]]');
    expect(s.serverNote(unopened)?.content).toBe('Auch [[Neuer Name]]');

    // The opened note gets the new text with the next sync, the other one stays a catalog entry
    await a.vault.sync();
    expect(a.vault.full(opened)?.content).toBe('Siehe [[Neuer Name]]');
    expect(a.vault.isPartial(unopened)).toBe(true);
  });

  it('keeps a relink that could not be sent for the next sync', async () => {
    const target = id();
    const linking = id();
    s.serverPush([
      { id: target, path: 'Thema.md', content: 'x' },
      { id: linking, path: 'Index.md', content: '[[Thema]]' },
    ]);
    const a = await s.device();
    s.setOffline(true);
    await a.vault.update(target, { title: 'Hauptthema' });
    await a.vault.sync();
    s.setOffline(false);
    await a.vault.sync();
    expect(s.serverNote(linking)?.content).toBe('[[Hauptthema]]');
  });

  it('updates an opened note when it changed elsewhere and merges with local edits', async () => {
    const note = id();
    s.serverPush([{ id: note, path: 'Liste.md', content: 'eins\nzwei\ndrei' }]);
    const a = await s.device();
    await a.vault.ensureFull(note);

    await a.vault.update(note, { content: 'EINS\nzwei\ndrei' });
    s.serverPush([{ id: note, path: 'Liste.md', content: 'eins\nzwei\nDREI' }]);
    await a.vault.sync();
    await a.vault.sync();
    expect(s.serverNote(note)?.content).toBe('EINS\nzwei\nDREI');
    expect(a.vault.full(note)?.content).toBe('EINS\nzwei\nDREI');
  });

  it('loads the notes of database folders in full', async () => {
    const database = id();
    const row = id();
    const outside = id();
    s.serverPush([
      { id: database, path: 'Bücher/_database-0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0.md', content: '---\ntype: database\nproperties:\n  - name: autor\n    type: text\n---\n' },
      { id: row, path: 'Bücher/Dune.md', content: '---\nautor: Frank Herbert\n---\n# Dune' },
      { id: outside, path: 'Sonstiges/Notiz.md', content: 'nicht nötig' },
    ]);
    const a = await s.device();

    expect(a.vault.isPartial(database)).toBe(false);
    expect(a.vault.full(row)?.content).toContain('Frank Herbert');
    expect(a.vault.isPartial(outside)).toBe(true);
  });

  it('persists compact catalog across a restart without storing unloaded note texts', async () => {
    const opened = id();
    const other = id();
    s.serverPush([
      { id: opened, path: 'Offen.md', content: 'bleibt auf dem Gerät' },
      { id: other, path: 'Zu.md', content: 'nur im Katalog' },
    ]);
    const a = await s.device();
    await a.vault.ensureFull(opened);
    a.vault.close();

    s.setOffline(true);
    const again = await s.device(a.idb);
    expect(again.vault.full(opened)?.content).toBe('bleibt auf dem Gerät');
    expect(again.vault.get(other)).toMatchObject({ path: 'Zu.md', partial: true });
    expect(again.vault.full(other)).toBeUndefined();
    await expect(again.vault.ensureFull(opened)).resolves.toMatchObject({ content: 'bleibt auf dem Gerät' });
  });

  it('resolves frontmatter title, aliases, id, and Zettel prefix for unloaded catalog entries', async () => {
    const fmNote = id();
    const zettelNote = id();
    const ticketNote = id();
    s.serverPush([
      { id: fmNote, path: 'Notes/Target.md', content: '---\ntitle: Custom Title\naliases: [Short Alias]\n---\nBody' },
      { id: zettelNote, path: 'Zettelkasten/202612140930 My Zettel.md', content: 'Zettel body' },
      { id: ticketNote, path: 'Issues/Bug.md', content: '---\nid: KLD-77\n---\nTicket' },
    ]);
    const a = await s.device();

    expect(a.vault.isPartial(fmNote)).toBe(true);
    expect(a.vault.isPartial(zettelNote)).toBe(true);
    expect(a.vault.isPartial(ticketNote)).toBe(true);

    const links = a.vault.links();
    expect(links.resolve('Custom Title')).toBe(fmNote);
    expect(links.resolve('Short Alias')).toBe(fmNote);
    expect(links.resolve('202612140930')).toBe(zettelNote);
    expect(links.resolve('KLD-77')).toBe(ticketNote);
  });

  it('renames tags via POST /api/online/tags/rename and refreshes catalog meta and cached text', async () => {
    const cachedId = id();
    const unloadedId = id();
    s.serverPush([
      { id: cachedId, path: 'Notes/Cached.md', content: 'Cached #oldtag' },
      { id: unloadedId, path: 'Notes/Unloaded.md', content: 'Unloaded #oldtag/child' },
    ]);
    const a = await s.device();
    await a.vault.ensureFull(cachedId);
    expect(a.vault.isPartial(unloadedId)).toBe(true);

    const changed = await a.vault.renameTag('oldtag', 'newtag');
    expect(changed).toBe(2);
    expect(a.vault.full(cachedId)?.content).toBe('Cached #newtag');
    expect(a.vault.get(unloadedId)?.meta.tags).toEqual(['newtag/child']);
  });

  it('revalidates cached notes with merge3 and prefetches into memory without writing IndexedDB', async () => {
    const cachedId = id();
    const prefetchedId = id();
    s.serverPush([
      { id: cachedId, path: 'Reval.md', content: 'line1\nline2\nline3' },
      { id: prefetchedId, path: 'Prefetch.md', content: 'Spekulativ geladen' },
    ]);
    const a = await s.device();
    await a.vault.ensureFull(cachedId);
    // Local dirty edit on line 1 while server edits line 3
    await a.vault.update(cachedId, { content: 'LINE1\nline2\nline3' });
    s.serverPush([{ id: cachedId, path: 'Reval.md', content: 'line1\nline2\nLINE3' }]);

    await a.vault.revalidate(cachedId);
    expect(a.vault.full(cachedId)?.content).toBe('LINE1\nline2\nLINE3');
    expect(a.vault.get(cachedId)?.dirty).toBe(true);

    // Prefetch loads into memory (`full()`), without writing to IndexedDB `notes` store
    a.vault.prefetch(prefetchedId);
    await new Promise((r) => setTimeout(r, 120));
    expect(a.vault.full(prefetchedId)?.content).toBe('Spekulativ geladen');
    expect(a.vault.isPartial(prefetchedId)).toBe(true);

    // Promoting via ensureFull does not issue an extra network request
    const before = s.requests.filter((r) => r === 'POST /api/sync/notes').length;
    await a.vault.ensureFull(prefetchedId);
    expect(s.requests.filter((r) => r === 'POST /api/sync/notes').length).toBe(before);
    expect(a.vault.isPartial(prefetchedId)).toBe(false);
  });

  it('resolves links via lightweight resolveLink without building LinkIndex', async () => {
    const targetId = id();
    s.serverPush([{ id: targetId, path: '1 Projekte/Alpha/Plan.md', content: '---\ntitle: Project Alpha\naliases: [PA]\n---\n' }]);
    const a = await s.device();
    expect(a.vault.resolveLink('Project Alpha')).toBe(targetId);
    expect(a.vault.resolveLink('PA')).toBe(targetId);
    expect(a.vault.resolveLink('1 Projekte/Alpha/Plan')).toBe(targetId);
    expect(a.vault.findByTitle('Project Alpha')?.id).toBe(targetId);
  });

  it('resolves ids, Zettel prefixes and ties like the LinkIndex and tracks the auto-link stamp', async () => {
    const zid = id();
    const idNote = id();
    s.serverPush([
      { id: zid, path: 'Notes/202401011200 Idee.md', content: 'x' },
      { id: idNote, path: 'Notes/Other.md', content: '---\nid: KL-7\n---\n' },
    ]);
    const a = await s.device();
    expect(a.vault.resolveLink('202401011200')).toBe(zid);
    expect(a.vault.resolveLink('kl-7')).toBe(idNote);
    expect(a.vault.resolveLink('Other#Heading|Alias')).toBe(idNote);
    expect(a.vault.resolveLink('missing')).toBeNull();
    const stamp = a.vault.getAutoLinkStamp();
    await a.vault.ensureFull(idNote);
    await a.vault.update(idNote, { title: 'Renamed' });
    expect(a.vault.getAutoLinkStamp()).not.toBe(stamp);
    expect(a.vault.resolveLink('Renamed')).toBe(idNote);
  });

  it('prunes revoked cached full notes from IndexedDB when spaceSig changes', async () => {
    const bob = s.ctx.users.createUser('bob');
    const sharedId = id();
    s.ctx.notes.push(bob.id, [
      { id: sharedId, path: 'Shared/Secret.md', content: 'Geheim', baseVersion: 0, deleted: false, createdAt: Date.now(), updatedAt: Date.now() },
    ]);
    s.ctx.notes.shareFolder(bob.id, 'Shared', s.user.id, { canWrite: false });

    const a = await s.device();
    await a.vault.ensureFull(sharedId);
    expect(a.vault.full(sharedId)?.content).toBe('Geheim');

    // Revoke folder share so spaceSig changes on next incremental pull
    s.ctx.notes.unshareFolder(bob.id, 'Shared', s.user.id);
    await a.vault.sync();
    expect(a.vault.get(sharedId)).toBeUndefined();
    expect(a.vault.full(sharedId)).toBeUndefined();

    // Warm restart offline: revoked note must not be reloaded from IndexedDB `notes` store
    a.vault.close();
    s.setOffline(true);
    const restarted = await s.device(a.idb);
    expect(restarted.vault.get(sharedId)).toBeUndefined();
    expect(restarted.vault.full(sharedId)).toBeUndefined();
  });

  it('toggles unloaded tasks optimistically via POST /api/online/ops without loading note text', async () => {
    const taskNoteId = id();
    s.serverPush([{ id: taskNoteId, path: 'Inbox/Todo.md', content: '# Todo\n\n- [ ] Ship Phase 4\n' }]);
    const a = await s.device();
    const { onlineTasks } = await import('../src/data/onlineTasks');
    onlineTasks.want();
    await new Promise((r) => setTimeout(r, 80));
    expect(a.vault.isPartial(taskNoteId)).toBe(true);
    expect(onlineTasks.notes.get(taskNoteId)?.tasks[0][1]).toBe('open');

    const beforeFetch = s.requests.filter((r) => r === 'POST /api/sync/notes').length;
    const p = a.vault.toggleTask(taskNoteId, 2, 'Ship Phase 4');
    // Optimistic immediate update before network response
    expect(onlineTasks.notes.get(taskNoteId)?.tasks[0][1]).toBe('done');
    await p;

    expect(s.requests.filter((r) => r === 'POST /api/sync/notes').length).toBe(beforeFetch);
    expect(s.requests).toContain('POST /api/online/ops');
    expect(a.vault.isPartial(taskNoteId)).toBe(true);
    expect(s.serverNote(taskNoteId)?.content).toContain('- [x] Ship Phase 4');
  });

  it('queues ops on opened notes while offline across reload and flushes on reconnect', async () => {
    const noteId = id();
    s.serverPush([{ id: noteId, path: 'Work/Note.md', content: '---\nPages: 10\nstatus: open\n---\n- [ ] Offline task\n' }]);
    const a = await s.device();
    await a.vault.ensureFull(noteId);

    s.setOffline(true);
    await a.vault.toggleTask(noteId, 4, 'Offline task');
    await a.vault.setDbCell(noteId, { name: 'Pages', type: 'number', options: [], default: '' }, 42);
    expect(a.vault.full(noteId)?.content).toContain('- [x] Offline task');
    expect(a.vault.full(noteId)?.content).toContain('Pages: 42');
    expect(a.vault.pendingCount()).toBe(2);

    // Reload while still offline: queued ops survive in IndexedDB v4 `ops` store
    a.vault.close();
    const restarted = await s.device(a.idb);
    expect(restarted.vault.full(noteId)?.content).toContain('- [x] Offline task');
    expect(restarted.vault.full(noteId)?.content).toContain('Pages: 42');
    expect(restarted.vault.pendingCount()).toBe(2);

    // Reconnect and sync: ops flush FIFO
    s.setOffline(false);
    await restarted.vault.sync();
    expect(restarted.vault.pendingCount()).toBe(0);
    expect(s.serverNote(noteId)?.content).toContain('- [x] Offline task');
    expect(s.serverNote(noteId)?.content).toContain('Pages: 42');
  });

  it('reconciles conflicted offline ops cleanly on reconnect', async () => {
    const noteId = id();
    s.serverPush([{ id: noteId, path: 'Work/Conflict.md', content: '# Conflict\n\n- [ ] Removed on server\n' }]);
    const a = await s.device();
    await a.vault.ensureFull(noteId);

    s.setOffline(true);
    await a.vault.toggleTask(noteId, 2, 'Removed on server');
    expect(a.vault.full(noteId)?.content).toContain('- [x] Removed on server');

    // Server removes the task in the meantime
    s.serverPush([{ id: noteId, path: 'Work/Conflict.md', content: '# Conflict\n\nAll done.\n' }]);
    s.setOffline(false);
    await a.vault.sync();

    expect(a.vault.pendingCount()).toBe(0);
    expect(a.vault.full(noteId)?.content).toBe('# Conflict\n\nAll done.\n');
  });

  it('pins and unpins folders for offline availability and protects pinned notes from eviction', async () => {
    const pinned1 = id();
    const pinnedSub = id();
    const unpinned = id();
    s.serverPush([
      { id: pinned1, path: 'Daily/2026-12-15.md', content: '# Today\nPinned body' },
      { id: pinnedSub, path: 'Daily/Sub/Log.md', content: '# Sub\nSubfolder body' },
      { id: unpinned, path: 'Archive/Old.md', content: '# Old\nUnpinned body' },
    ]);
    const a = await s.device();
    expect(a.vault.isPartial(pinned1)).toBe(true);
    expect(a.vault.isPartial(pinnedSub)).toBe(true);
    expect(a.vault.isPartial(unpinned)).toBe(true);

    await a.vault.pinFolder('Daily');
    expect(a.vault.isFolderPinned('Daily')).toBe(true);
    expect(a.vault.full(pinned1)?.content).toBe('# Today\nPinned body');
    expect(a.vault.full(pinnedSub)?.content).toBe('# Sub\nSubfolder body');
    expect(a.vault.isPartial(unpinned)).toBe(true);

    // Survives restart while offline
    a.vault.close();
    s.setOffline(true);
    const restarted = await s.device(a.idb);
    expect(restarted.vault.isFolderPinned('Daily')).toBe(true);
    expect(restarted.vault.full(pinned1)?.content).toBe('# Today\nPinned body');
    expect(restarted.vault.full(pinnedSub)?.content).toBe('# Sub\nSubfolder body');

    s.setOffline(false);
    await restarted.vault.unpinFolder('Daily');
    expect(restarted.vault.isFolderPinned('Daily')).toBe(false);
  });

  it('keeps a full offline copy of own notes when a group uses online mode', async () => {
    const ownId = id();
    const groupId = id();
    s.ctx.users.setOnlineMode(s.user.id, 'offline');
    s.serverPush([{ id: ownId, path: 'Own/Copy.md', content: 'Full offline body' }]);
    const created = await fetch('/api/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Online team' }),
    });
    expect(created.ok).toBe(true);
    const group: { id: string } = await created.json();
    const now = Date.now();
    s.ctx.notes.push(s.user.id, [{
      id: groupId, group: group.id, path: 'Team/Catalog.md', content: 'On demand body',
      baseVersion: 0, deleted: false, createdAt: now, updatedAt: now,
    }]);

    const a = await s.device();
    expect(a.vault.online).toBe(true);
    expect(a.vault.isSpaceOnline('own')).toBe(false);
    expect(a.vault.isSpaceOnline(`g:${group.id}`)).toBe(true);
    expect(a.vault.full(ownId)?.content).toBe('Full offline body');
    expect(a.vault.isPartial(groupId)).toBe(true);
    await a.vault.pinFolder('Team', `g:${group.id}`);
    expect(a.vault.full(groupId)?.content).toBe('On demand body');
  });

  it('keeps a rejected operation queued when a mode switch aborts', async () => {
    const noteId = id();
    s.serverPush([{ id: noteId, path: 'Notes/Tasks.md', content: '- [ ] Review the draft\n' }]);
    const a = await s.device();
    await a.vault.ensureFull(noteId);
    s.setOffline(true);
    await a.vault.toggleTask(noteId, 0, 'Review the draft');
    s.serverPush([{ id: noteId, path: 'Notes/Tasks.md', content: 'The task was removed on the server.\n' }]);
    s.setOffline(false);

    await expect(a.vault.switchAccountMode('offline')).rejects.toThrow();
    expect(a.vault.online).toBe(true);
    expect(a.vault.pendingCount()).toBe(1);
    expect(s.ctx.users.getUser(s.user.id)?.onlineMode).toBeNull();
  });

  it('pushes pending edits before switching between online and offline mode without data loss', async () => {
    const noteId = id();
    s.serverPush([{ id: noteId, path: 'Notes/Switch.md', content: 'Initial text' }]);
    const a = await s.device();
    await a.vault.pinFolder('Notes');
    await a.vault.ensureFull(noteId);
    const upload = { id: id(), name: 'draft.txt', blob: new Blob(['Draft']), mime: 'text/plain', size: 5, createdAt: Date.now() };
    await a.vault.localDb()!.db.put('uploads', upload);

    // Offline edit while in online mode
    s.setOffline(true);
    await a.vault.update(noteId, { content: 'Edited while offline' });
    await expect(a.vault.switchAccountMode('offline')).rejects.toThrow();
    expect(a.vault.online).toBe(true);

    // Reconnect and switch online -> offline: pending edit is pushed first and all notes are loaded in full
    s.setOffline(false);
    const meOff = await a.vault.switchAccountMode('offline');
    expect(!!meOff.online).toBe(false);
    expect(a.vault.online).toBe(false);
    expect(s.serverNote(noteId)?.content).toBe('Edited while offline');
    expect(a.vault.full(noteId)?.content).toBe('Edited while offline');
    expect((await a.vault.localDb()!.db.get('uploads', upload.id))?.name).toBe(upload.name);

    // Edit in offline mode, then switch back offline -> online: edit is pushed and pinned folder survives
    await a.vault.update(noteId, { content: 'Edited in offline mode' });
    const meOn = await a.vault.switchAccountMode('online');
    expect(meOn.online).toBe(true);
    expect(a.vault.online).toBe(true);
    expect(s.serverNote(noteId)?.content).toBe('Edited in offline mode');
    expect(a.vault.isFolderPinned('Notes')).toBe(true);
    expect(a.vault.full(noteId)?.content).toBe('Edited in offline mode');
    expect((await a.vault.localDb()!.db.get('uploads', upload.id))?.name).toBe(upload.name);
  });

  it('replays operations queued on a device after another device switched the account to offline mode', async () => {
    const noteId = id();
    s.serverPush([{ id: noteId, path: 'Notes/Replay.md', content: '- [ ] Replay me\n' }]);
    const a = await s.device();
    await a.vault.ensureFull(noteId);
    s.setOffline(true);
    await a.vault.toggleTask(noteId, 0, 'Replay me');
    expect(a.vault.pendingCount()).toBe(1);

    // Another device changes the mode while the first one is disconnected
    s.setOffline(false);
    const b = await s.device();
    await b.vault.switchAccountMode('offline');
    expect(s.ctx.users.getUser(s.user.id)?.onlineMode).toBe('offline');

    await a.vault.sync();
    expect(a.vault.pendingCount()).toBe(0);
    expect(s.serverNote(noteId)?.content).toContain('- [x] Replay me');
  });

  it('never loses a local edit when a mode switch starts while a sync is in flight', async () => {
    const noteId = id();
    s.serverPush([{ id: noteId, path: 'Notes/Race.md', content: 'Base' }]);
    const a = await s.device();
    await a.vault.ensureFull(noteId);
    await a.vault.update(noteId, { content: 'Local edit' });
    const sync = a.vault.sync();
    const switching = a.vault.switchAccountMode('offline');
    await sync.catch(() => {});
    await switching.catch(() => {});
    // Either the change reached the server or the switch refused; local edit is never silently lost
    const server = s.serverNote(noteId)?.content;
    expect(server === 'Local edit' || a.vault.pendingCount() > 0 || a.vault.full(noteId)?.content === 'Local edit').toBe(true);
  });
});
