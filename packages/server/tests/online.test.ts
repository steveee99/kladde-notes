import { describe, expect, it, vi } from 'vitest';
import { decodeCompactCatalog, SYSTEM_PREFIX } from '@kladde/shared';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { openDatabase } from '../src/db';
import { DataCipher } from '../src/crypto';
import { UserStore } from '../src/UserStore';
import { GroupStore } from '../src/GroupStore';
import { createKladdeApp } from '../src/app';
import { NoteStore } from '../src/NoteStore';
import { SpaceIndexes } from '../src/online/SpaceIndex';
import { InvertedIndex } from '../src/online/InvertedIndex';
import { SNAPSHOT_VERSION, SnapshotStore } from '../src/online/SnapshotStore';

// Online mode: the server's indexes per space answer search and backlinks for devices that hold only a catalog

function setup() {
  const db = openDatabase(':memory:');
  const cipher = new DataCipher(crypto.randomBytes(32));
  const users = new UserStore(db);
  const notes = new NoteStore(db, cipher, () => {});
  const groups = new GroupStore(db);
  return { db, cipher, notes, groups, spaces: new SpaceIndexes(notes), anna: users.createUser('anna'), ben: users.createUser('ben'), cleo: users.createUser('cleo') };
}

const note = (id: string, path: string, content: string, baseVersion = 0, extra: { group?: string; deleted?: boolean } = {}) => ({
  id,
  baseVersion,
  path,
  content,
  deleted: !!extra.deleted,
  createdAt: 1,
  updatedAt: Date.now(),
  ...(extra.group ? { group: extra.group } : {}),
});

describe('SpaceIndexes', () => {
  it('searches every note the user may see and nothing else', () => {
    const { notes, groups, spaces, anna, ben, cleo } = setup();
    const g = groups.create(anna.id, 'Team');
    groups.setMember(anna.id, g.id, ben.id, 'reader');
    notes.push(anna.id, [note('note-own-01', 'Inbox/Garten.md', 'Budget für den Garten'), note('note-grp-01', 'Plan.md', 'Garten im Team, Budget offen', 0, { group: g.id })]);
    notes.push(cleo.id, [note('note-clo-01', 'Inbox/Fremd.md', 'Garten Budget von Cleo'), note('note-clo-02', 'Inbox/Geteilt.md', 'Geteilter Garten Budget')]);
    notes.share(cleo.id, 'note-clo-02', ben.id, false);
    expect(spaces.search(anna.id, 'garten budget').map((h) => h.id)).toEqual(expect.arrayContaining(['note-own-01', 'note-grp-01']));
    expect(spaces.search(anna.id, 'garten budget')).toHaveLength(2);
    // Ben: the group and the one note Cleo shares, not Cleo's other notes
    expect(spaces.search(ben.id, 'garten budget').map((h) => h.id).sort()).toEqual(['note-clo-02', 'note-grp-01']);
    expect(spaces.search(anna.id, 'garten')[0].snippet).toContain('Garten');
  });

  it('finds conceptual matches and related notes among the visible notes (#84)', () => {
    const { notes, spaces, anna, cleo } = setup();
    notes.push(anna.id, [
      note('note-sem-01', 'Inbox/Umzug.md', '# Umzug\nNeue Wohnung, Miete und Kartons packen'),
      note('note-sem-02', 'Inbox/Mietvertrag.md', '# Mietvertrag\nDie Wohnung ab März, Miete zahlen'),
      note('note-sem-03', 'Inbox/Rezept.md', '# Kuchen\nMehl, Zucker und Eier'),
    ]);
    notes.push(cleo.id, [note('note-sem-04', 'Inbox/Fremd.md', 'Wohnung und Miete von Cleo')]);
    const hits = spaces.semantic(anna.id, 'neue Wohnung mieten')!.map((h) => h.id);
    expect(hits).toEqual(expect.arrayContaining(['note-sem-01', 'note-sem-02']));
    expect(hits).not.toContain('note-sem-04');
    expect(hits).not.toContain('note-sem-03');
    const related = spaces.semantic(anna.id, '', { relatedTo: 'note-sem-01' })!.map((h) => h.id);
    expect(related[0]).toBe('note-sem-02');
    expect(related).not.toContain('note-sem-01');
    expect(spaces.semantic(anna.id, '', { relatedTo: 'note-sem-04' })).toBeNull();
  });

  it('follows edits, deletions and notes moved to a group', () => {
    const { notes, groups, spaces, anna } = setup();
    notes.push(anna.id, [note('note-own-01', 'Inbox/A.md', 'alter Text')]);
    expect(spaces.search(anna.id, 'alter')).toHaveLength(1);
    notes.push(anna.id, [note('note-own-01', 'Inbox/A.md', 'neuer Text', 1)]);
    expect(spaces.search(anna.id, 'alter')).toHaveLength(0);
    expect(spaces.search(anna.id, 'neuer')).toHaveLength(1);
    const g = groups.create(anna.id, 'Team');
    notes.moveToGroup(anna.id, g.id, { noteIds: ['note-own-01'], target: '' });
    expect(spaces.search(anna.id, 'neuer').map((h) => h.id)).toEqual(['note-own-01']);
    expect(notes.push(anna.id, [note('note-own-01', 'A.md', '', 3, { deleted: true })])[0].status).toBe('ok');
    expect(spaces.search(anna.id, 'neuer')).toHaveLength(0);
  });

  it('finds backlinks and unlinked mentions, also from another space by name', () => {
    const { notes, groups, spaces, anna, ben } = setup();
    const g = groups.create(anna.id, 'Team');
    notes.push(anna.id, [
      note('note-tgt-01', 'Projekte/Sync.md', 'Ziel'),
      note('note-lnk-01', 'Inbox/A.md', 'Siehe [[Sync]].'),
      note('note-men-01', 'Inbox/B.md', 'Der Sync ist langsam.'),
      note('note-grp-01', 'Doku.md', 'Aus dem Team: [[Sync]]', 0, { group: g.id }),
    ]);
    const r = spaces.backlinks(anna.id, 'note-tgt-01');
    expect(r?.backlinks.sort()).toEqual(['note-grp-01', 'note-lnk-01']);
    expect(r?.mentions).toEqual(['note-men-01']);
    expect(spaces.backlinks(ben.id, 'note-tgt-01')).toBeNull();
  });

  it('sends the tasks of visible notes, then only what changed', () => {
    const { notes, groups, spaces, anna, ben, cleo } = setup();
    const g = groups.create(anna.id, 'Team');
    groups.setMember(anna.id, g.id, ben.id, 'editor');
    notes.push(anna.id, [
      note('note-own-01', 'Inbox/A.md', '---\ntitle: Alpha\n---\n- [ ] eins due:2026-11-20\n  * [x] zwei ✅ 2026-11-19'),
      note('note-own-02', 'Inbox/B.md', 'ohne Aufgaben'),
      note('note-grp-01', 'Plan.md', '- [/] nicht\n- [o] im Team', 0, { group: g.id }),
    ]);
    notes.push(cleo.id, [note('note-clo-01', 'Inbox/C.md', '- [ ] fremd')]);

    const first = spaces.tasks(anna.id, 0, '');
    expect(first.reset).toBe(true);
    const own = first.notes.find((n) => n.id === 'note-own-01');
    expect(own).toEqual({ id: 'note-own-01', title: 'Alpha', tasks: [[3, 'open', 'eins', '2026-11-20'], [4, 'done', 'zwei', null, null, null, '2026-11-19', '  * ']] });
    expect(first.notes.map((n) => n.id).sort()).toEqual(['note-grp-01', 'note-own-01']);
    expect(spaces.tasks(ben.id, 0, '').notes.map((n) => n.id)).toEqual(['note-grp-01']);

    // Nothing changed: nothing comes; a removed task comes as a note without tasks
    expect(spaces.tasks(anna.id, first.cursor, first.sig).notes).toEqual([]);
    notes.push(anna.id, [note('note-own-01', 'Inbox/A.md', 'alles erledigt', 1)]);
    const next = spaces.tasks(anna.id, first.cursor, first.sig);
    expect(next.reset).toBe(false);
    expect(next.notes).toEqual([{ id: 'note-own-01', tasks: [] }]);

    // A note shared with anna changes the visible spaces: everything again
    notes.share(cleo.id, 'note-clo-01', anna.id, false);
    const shared = spaces.tasks(anna.id, next.cursor, next.sig);
    expect(shared.reset).toBe(true);
    expect(shared.notes.map((n) => n.id).sort()).toEqual(['note-clo-01', 'note-grp-01']);
  });

  it('builds the graph of visible notes, with links into other spaces', () => {
    const { notes, groups, spaces, anna, ben, cleo } = setup();
    const g = groups.create(anna.id, 'Team');
    groups.setMember(anna.id, g.id, ben.id, 'editor');
    notes.push(anna.id, [
      note('note-own-01', 'Inbox/Alpha.md', 'Siehe [[Beta]] und [[Plan]] #garten'),
      note('note-own-02', 'Inbox/Beta.md', 'zurück zu [[Alpha]]'),
      note('note-own-03', 'Inbox/Allein.md', 'kein Link'),
    ]);
    notes.push(anna.id, [note('note-grp-01', 'Plan.md', 'Teamplan', 0, { group: g.id })]);
    notes.push(cleo.id, [note('note-clo-01', 'Inbox/Fremd.md', '[[Plan]]')]);

    const graph = spaces.graph(anna.id);
    const ids = graph.nodes!.map((n) => n[0]);
    expect(ids.sort()).toEqual(['note-grp-01', 'note-own-01', 'note-own-02', 'note-own-03']);
    const alpha = graph.nodes!.find((n) => n[0] === 'note-own-01')!;
    expect(alpha).toEqual(['note-own-01', 'Alpha', 0, ['garten']]);
    const edges: string[] = [];
    for (let i = 0; i < graph.edges!.length; i += 2) edges.push(`${graph.nodes![graph.edges![i]][0]}>${graph.nodes![graph.edges![i + 1]][0]}`);
    expect(edges.sort()).toEqual(['note-own-01>note-grp-01', 'note-own-01>note-own-02', 'note-own-02>note-own-01']);
    // Ben sees only the group's note
    expect(spaces.graph(ben.id).nodes!.map((n) => n[0])).toEqual(['note-grp-01']);

    // Unchanged: only the stamp; a change sends the graph again
    expect(spaces.graph(anna.id, graph.stamp)).toEqual({ stamp: graph.stamp, same: true });
    notes.push(anna.id, [note('note-own-03', 'Inbox/Allein.md', 'jetzt mit [[Beta]]', 1)]);
    const next = spaces.graph(anna.id, graph.stamp);
    expect(next.same).toBeUndefined();
    expect(next.edges!.length).toBe(8);
  });

  it('runs query blocks over every visible note', () => {
    const { notes, groups, spaces, anna, ben } = setup();
    const g = groups.create(anna.id, 'Team');
    groups.setMember(anna.id, g.id, ben.id, 'reader');
    notes.push(anna.id, [
      note('note-own-01', 'Projekte/A.md', '---\nstatus: aktiv\n---\n- [ ] eins'),
      note('note-own-02', 'Projekte/B.md', '---\nstatus: fertig\n---\n'),
      note('note-own-03', 'Journal/2026-11-20.md', '- [ ] im Tagebuch'),
    ]);
    notes.push(anna.id, [note('note-grp-01', 'Projekte/C.md', '---\nstatus: aktiv\n---\n', 0, { group: g.id })]);

    const res = spaces.query(anna.id, 'TABLE status FROM "Projekte" WHERE status = "aktiv"', null);
    const result = res.result as { rows: { noteId: string }[] };
    expect(result.rows.map((r) => r.noteId).sort()).toEqual(['note-grp-01', 'note-own-01']);
    expect(spaces.query(ben.id, 'LIST FROM "Projekte"', null).result).toMatchObject({ rows: [{ noteId: 'note-grp-01' }] });
    expect(spaces.query(anna.id, 'TABLE status FROM "Projekte" WHERE status = "aktiv"', null, res.stamp)).toEqual({ stamp: res.stamp, same: true });

    // Daily notes give their tasks the note's day
    const tasks = spaces.query(anna.id, 'TASKS FROM "Journal"', { enabled: true, folder: 'Journal', format: 'YYYY-MM-DD' }).result as { rows: { values: { due: string } }[] };
    expect(tasks.rows[0].values.due).toBe('2026-11-20');
    expect(spaces.query(anna.id, 'LIMIT x', null).result).toHaveProperty('error');
  });

  it('stores encrypted notes.meta on push/restore, backfills legacy rows, and serves light pulls without decrypting payload', async () => {
    const { db, cipher, notes, anna } = setup();
    const noteId = 'note-meta-01';
    notes.push(anna.id, [
      note(noteId, 'Projekte/Alpha.md', '---\ntitle: Alpha Title\naliases: [A1]\nid: KLD-9\ntags: [one]\n---\nBody text\n- [ ] Open'),
    ]);

    const row = db.prepare('SELECT meta FROM notes WHERE id = ?').get(noteId) as { meta: Uint8Array | null };
    expect(row.meta).toBeTruthy();

    // First light pull (cold cache) decrypts only note-meta:<id>, never note:<id>
    const decryptSpy = vi.spyOn(cipher, 'decryptJson');
    const pulled = notes.pull(anna.id, 0, { light: true });
    const entry = pulled.notes.find((n) => n.id === noteId)!;
    expect(entry.partial).toBe(true);
    expect(entry.content).toBe('');
    expect(entry.meta).toMatchObject({ title: 'Alpha Title', titled: true, aliases: ['A1'], id: 'KLD-9', tags: ['one', 'inline/none'].slice(0, 1), tasks: { open: 1, total: 1 } });
    expect(decryptSpy.mock.calls.some(([, aad]) => aad === `note:${noteId}`)).toBe(false);
    expect(decryptSpy.mock.calls.some(([, aad]) => aad === `note-meta:${noteId}`)).toBe(true);
    decryptSpy.mockRestore();

    // Delete clears meta; restore repopulates it
    notes.push(anna.id, [{ id: noteId, baseVersion: 1, path: 'Projekte/Alpha.md', content: '', deleted: true, createdAt: 1, updatedAt: 2 }]);
    expect((db.prepare('SELECT meta FROM notes WHERE id = ?').get(noteId) as { meta: Uint8Array | null }).meta).toBeNull();
    notes.restore(anna.id, [noteId]);
    expect((db.prepare('SELECT meta FROM notes WHERE id = ?').get(noteId) as { meta: Uint8Array | null }).meta).toBeTruthy();

    // Legacy rows with meta IS NULL are populated by backfillMeta()
    db.prepare('UPDATE notes SET meta = NULL WHERE id = ?').run(noteId);
    const updated = await notes.backfillMeta({ batchSize: 10 });
    expect(updated).toBe(1);
    expect((db.prepare('SELECT meta FROM notes WHERE id = ?').get(noteId) as { meta: Uint8Array | null }).meta).toBeTruthy();
  });

  it('renames tags across own and writable group notes, preserves remote bodies, and updates notes.meta', () => {
    const { notes, groups, anna, ben } = setup();
    const editGroup = groups.create(anna.id, 'Editors');
    groups.setMember(anna.id, editGroup.id, ben.id, 'editor');
    const readGroup = groups.create(anna.id, 'Readers');
    groups.setMember(anna.id, readGroup.id, ben.id, 'reader');

    const ownId = 'note-tag-01';
    const grpEditId = 'note-tag-02';
    const grpReadId = 'note-tag-03';
    const sharedId = 'note-tag-04';
    const remoteId = 'note-tag-05';
    const hiddenId = 'note-tag-06';

    notes.push(ben.id, [
      note(ownId, 'Notes/Own.md', '---\ntags: [work, other]\n---\nTask #work/sub'),
      note(grpEditId, 'Notes/Team.md', 'Body #work', 0, { group: editGroup.id }),
    ]);
    notes.push(anna.id, [
      note(grpReadId, 'Notes/Readonly.md', 'Readonly #work', 0, { group: readGroup.id }),
      note(sharedId, 'Notes/Shared.md', 'Shared #work'),
      note(remoteId, 'Notes/Remote.md', '---\ntype: remote\nsource: https://git.example/a/b\ntags: [work]\n---\n'),
      note(hiddenId, '_database-12345678-1234-1234-1234-1234567890ab.md', '---\ntype: database\ntags: [work]\n---\n'),
    ]);
    notes.share(anna.id, sharedId, ben.id, true);

    const changed = notes.renameTag(ben.id, 'work', 'office');
    expect(changed).toBe(2);

    const light = notes.pull(ben.id, 0, { light: true }).notes;
    expect(light.find((n) => n.id === ownId)?.meta?.tags?.slice().sort()).toEqual(['office', 'office/sub', 'other']);
    expect(light.find((n) => n.id === grpEditId)?.meta?.tags).toEqual(['office']);
    expect(light.find((n) => n.id === grpReadId)?.meta?.tags).toEqual(['work']);
    expect(light.find((n) => n.id === sharedId)?.meta?.tags).toEqual(['work']);

    expect(notes.renameTag(anna.id, 'work', 'office')).toBe(3);
    expect(notes.pull(anna.id, 0).notes.find((n) => n.id === hiddenId)?.content).toContain('tags: [work]');
    expect(notes.pull(anna.id, 0).notes.find((n) => n.id === remoteId)?.content).toContain('tags: [office]');
  });

  it('InvertedIndex ranks title before body, supports prefix search, umlauts, and cursor paging', () => {
    const idx = new InvertedIndex();
    idx.buildFrom([
      { id: 'n-body', path: 'Inbox/A.md', content: '---\ntitle: Andere Notiz\n---\nHier geht es um Häuser und Gärten', updatedAt: 500 },
      { id: 'n-title-old', path: 'Inbox/B.md', content: '---\ntitle: Häuser Planung\n---\nText', updatedAt: 100 },
      { id: 'n-title-new', path: 'Inbox/C.md', content: '---\ntitle: Häuser Neubau\n---\nText', updatedAt: 300 },
      { id: 'n-hidden', path: '_database-12345678-1234-1234-1234-1234567890ab.md', content: 'Häuser', updatedAt: 999 },
    ]);

    const p1 = idx.search('haeu', { limit: 2 });
    expect(p1.hits.map((h) => h.id)).toEqual(['n-title-new', 'n-title-old']);
    expect(p1.nextCursor).toBeTruthy();

    const p2 = idx.search('haeu', { limit: 2, cursor: p1.nextCursor });
    expect(p2.hits.map((h) => h.id)).toEqual(['n-body']);
    expect(p2.nextCursor).toBeUndefined();

    expect(idx.docsForStems(['haeus'])).toEqual(new Set(['n-body', 'n-title-old', 'n-title-new']));
    idx.remove('n-title-old');
    expect(idx.search('haeu').hits.map((h) => h.id)).toEqual(['n-title-new', 'n-body']);
  });

  it('SnapshotStore encrypts snapshots with DataCipher and never writes plaintext to disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-snap-'));
    try {
      const cipher = new DataCipher(crypto.randomBytes(32));
      const store = new SnapshotStore(path.join(dir, 'online-index'), cipher);
      const idx = new InvertedIndex();
      idx.buildFrom([{ id: 'n1', path: 'Secret/Note.md', content: 'geheimer Inhalt', updatedAt: 100 }]);
      store.save('user-1', {
        version: SNAPSHOT_VERSION,
        ownerId: 'user-1',
        seq: 42,
        systemIds: [],
        notes: [['n1', 'Secret/Note.md', 'geheimer Inhalt', undefined, 10, 100, 42, 0, undefined, undefined, undefined, undefined]],
        inverted: idx.serialize(),
      });

      const file = store.filePath('user-1');
      expect(file).toContain('online-index');
      const raw = fs.readFileSync(file);
      expect(raw.toString('utf8')).not.toContain('geheimer Inhalt');
      expect(raw.toString('utf8')).not.toContain('Secret/Note.md');

      const loaded = store.load('user-1');
      expect(loaded?.seq).toBe(42);
      expect(loaded?.notes[0][2]).toBe('geheimer Inhalt');
      expect(store.load('wrong-user')).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds in worker without blocking, restores from encrypted snapshot with seq replay, and evicts by maxBytes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-worker-'));
    const dbPath = path.join(dir, 'kladde.sqlite');
    const db = openDatabase(dbPath);
    const cipher = new DataCipher(crypto.randomBytes(32));
    const users = new UserStore(db);
    const notes = new NoteStore(db, cipher, () => {});
    const anna = users.createUser('anna');
    const ben = users.createUser('ben');

    notes.push(anna.id, [note('note-wrk-a1', 'Inbox/Alpha.md', 'Alpha Worker Inhalt')]);
    notes.push(ben.id, [note('note-wrk-b1', 'Inbox/Beta.md', 'Beta Worker Inhalt ' + 'x'.repeat(2000))]);

    const spaces = new SpaceIndexes(notes, { worker: true, cipher, dataDir: dir, dbPath, maxBytes: 4000 });
    try {
      const prep = spaces.prepare(anna.id);
      expect(prep).toMatchObject({ building: true });
      await spaces.warm(anna.id);
      expect(spaces.prepare(anna.id)).toBeNull();
      expect(spaces.search(anna.id, 'alpha').map((h) => h.id)).toEqual(['note-wrk-a1']);

      // Snapshot exists on disk
      const snapStore = new SnapshotStore(path.join(dir, 'online-index'), cipher);
      expect(snapStore.has(anna.id)).toBe(true);

      // Loading ben's larger space triggers LRU eviction of anna
      await spaces.warm(ben.id);
      expect(spaces.stats().spacesLoaded).toBe(1);
      expect(spaces.search(ben.id, 'beta').map((h) => h.id)).toEqual(['note-wrk-b1']);

      // Push a newer note for anna and restart a fresh SpaceIndexes: restores snapshot + replays only newer seq
      notes.push(anna.id, [note('note-wrk-a2', 'Inbox/Gamma.md', 'Gamma Replay Inhalt')]);
      const spaces2 = new SpaceIndexes(notes, { worker: true, cipher, dataDir: dir, dbPath });
      try {
        await spaces2.warmStartup([anna.id]);
        expect(spaces2.search(anna.id, 'alpha').map((h) => h.id)).toEqual(['note-wrk-a1']);
        expect(spaces2.search(anna.id, 'gamma').map((h) => h.id)).toEqual(['note-wrk-a2']);
      } finally {
        await spaces2.close();
      }
    } finally {
      await spaces.close();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('pages query results past 2,000 rows without capping totals', () => {
    const { notes, spaces, anna } = setup();
    const batch = Array.from({ length: 2050 }, (_, i) => note(`n-q-${String(i).padStart(4, '0')}`, `Items/Item ${i}.md`, `---\nprio: ${i}\n---\nBody`));
    for (let i = 0; i < batch.length; i += 500) notes.push(anna.id, batch.slice(i, i + 500));

    const p1 = spaces.query(anna.id, 'TABLE title FROM "Items" SORT prio ASC', null, '', { limit: 500 });
    expect(p1.result && !('error' in p1.result)).toBe(true);
    if (p1.result && !('error' in p1.result)) {
      expect(p1.result.rows).toHaveLength(500);
      expect(p1.result.total).toBe(2050);
      expect(p1.result.nextCursor).toBe('500');

      const p5 = spaces.query(anna.id, 'TABLE title FROM "Items" SORT prio ASC', null, '', { cursor: '2000', limit: 500 });
      if (p5.result && !('error' in p5.result)) {
        expect(p5.result.rows).toHaveLength(50);
        expect(p5.result.nextCursor).toBeUndefined();
      }
    }
  });

  it('searchPaged paginates past 200 hits in a space', () => {
    const { notes, spaces, anna } = setup();
    const batch = Array.from({ length: 205 }, (_, i) =>
      note(`n-s-${String(i).padStart(4, '0')}`, `Search/Doc ${i}.md`, `Keyword paginierungtest in note ${i}`)
    );
    notes.push(anna.id, batch);

    const p1 = spaces.searchPaged(anna.id, 'paginierungtest', null, { limit: 200 });
    expect(p1.hits).toHaveLength(200);
    expect(p1.nextCursor).toBeDefined();

    const p2 = spaces.searchPaged(anna.id, 'paginierungtest', null, { limit: 200, cursor: p1.nextCursor });
    expect(p2.hits).toHaveLength(5);
    expect(p2.nextCursor).toBeUndefined();
    const seen = new Set([...p1.hits, ...p2.hits].map((h) => h.id));
    expect(seen.size).toBe(205);
  });

  it('compact pull encodes catalog with spaceSig and changes spaceSig on share/group changes', () => {
    const { notes, groups, anna, ben } = setup();
    notes.push(anna.id, [
      note('cmp-sys-0001', `${SYSTEM_PREFIX}settings.md`, '{"theme":"dark"}'),
      note('cmp-note-0001', '1 Projekte/Alpha/Plan.md', '---\ntitle: Alpha Plan\ntags: [work]\n---\nBody'),
    ]);
    notes.push(ben.id, [note('cmp-ben-0001', 'Ben/Shared.md', 'Shared body')]);

    const p1 = notes.pull(anna.id, 0, { light: true, compact: true });
    expect(p1.spaceSig).toBeTruthy();
    expect(p1.notes.map((n) => n.id)).toEqual(['cmp-sys-0001']);
    expect(p1.compact).toBeDefined();
    const decoded1 = decodeCompactCatalog(p1.compact!);
    expect(decoded1).toHaveLength(1);
    expect(decoded1[0].id).toBe('cmp-note-0001');
    expect(decoded1[0].meta?.title).toBe('Alpha Plan');
    expect(decoded1[0].partial).toBe(true);

    // Sharing a note with anna changes her spaceSig
    notes.share(ben.id, 'cmp-ben-0001', anna.id, false);
    const p2 = notes.pull(anna.id, p1.cursor, { light: true, compact: true });
    expect(p2.spaceSig).not.toBe(p1.spaceSig);

    // Creating a group with anna changes her spaceSig again
    groups.create(anna.id, 'Team');
    const p3 = notes.pull(anna.id, p2.cursor, { light: true, compact: true });
    expect(p3.spaceSig).not.toBe(p2.spaceSig);
  });

  it('linksForNotes returns resolved links and autoLinks when warm without blocking when cold, and backlinks supports depth', () => {
    const { notes, spaces, anna } = setup();
    notes.push(anna.id, [
      note('lnk-a-0001', 'Alpha.md', 'See [[Beta]] and Gamma here.'),
      note('lnk-b-0002', 'Beta.md', 'Target Beta'),
      note('lnk-c-0003', 'Gamma.md', '---\ntitle: Gamma\n---\nTarget Gamma'),
    ]);

    const fetched = notes.fetchNotes(anna.id, ['lnk-a-0001']);
    // Cold space: linksForNotes returns undefined without blocking
    expect(spaces.linksForNotes(anna.id, fetched)).toBeUndefined();

    // Warm space via backlinks(depth=2)
    const bl = spaces.backlinks(anna.id, 'lnk-b-0002', 2);
    expect(bl?.backlinks).toEqual(['lnk-a-0001']);
    expect(bl?.outgoingCount).toBe(0);
    expect(bl?.localGraph?.nodes.map((n) => n.id).sort()).toEqual(['lnk-a-0001', 'lnk-b-0002']);

    const hints = spaces.linksForNotes(anna.id, fetched);
    expect(hints?.['lnk-a-0001']?.resolved).toEqual({ Beta: 'lnk-b-0002' });
    expect(hints?.['lnk-a-0001']?.autoLinks.some((m) => m.target === 'Gamma')).toBe(true);
  });

  it('linksForNotes never resolves or auto-links another user’s private note', () => {
    const { notes, spaces, anna, ben } = setup();
    notes.push(anna.id, [note('priv-a-1', 'AnnaNote.md', 'See [[SecretBen]] and SecretTitle')]);
    notes.push(ben.id, [
      note('priv-b-1', 'SecretBen.md', 'Ben private'),
      note('priv-b-2', 'SecretTitle.md', 'Ben private 2'),
    ]);

    // Warm both spaces
    spaces.search(anna.id, 'AnnaNote');
    spaces.search(ben.id, 'SecretBen');

    const fetched = notes.fetchNotes(anna.id, ['priv-a-1']);
    const hints = spaces.linksForNotes(anna.id, fetched);
    expect(hints?.['priv-a-1']?.resolved).toEqual({ SecretBen: null });
    expect(hints?.['priv-a-1']?.autoLinks).toEqual([]);

    // Sharing only priv-b-1 with anna allows resolving SecretBen, still not SecretTitle
    notes.share(ben.id, 'priv-b-1', anna.id, 'read');
    const hintsAfterShare = spaces.linksForNotes(anna.id, fetched);
    expect(hintsAfterShare?.['priv-a-1']?.resolved).toEqual({ SecretBen: 'priv-b-1' });
  });

  it('supports per-space online/offline overrides and mixed-mode pulls across own and group spaces', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-perspace-'));
    const dbPath = path.join(dir, 'kladde.sqlite');
    const db = openDatabase(dbPath);
    const key = crypto.randomBytes(32);
    try {
      const ctx = createKladdeApp({
        db,
        dataDir: dir,
        dbPath,
        env: { DATA_KEY: key.toString('base64') }, // KLADDE_MODE defaults to offline
        standalone: false,
        isProduction: false,
        publicUrl: null,
        trustProxy: false,
      });
      const anna = ctx.users.createUser('anna');
      const ben = ctx.users.createUser('ben');
      const annaCookie = `kladde_session=${ctx.users.createSession(anna.id)}`;
      const benCookie = `kladde_session=${ctx.users.createSession(ben.id)}`;

      const srv = ctx.app.listen(0, '127.0.0.1');
      await new Promise((r) => srv.once('listening', r));
      const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
      try {
        const gRes = await fetch(`${base}/api/groups`, {
          method: 'POST',
          headers: { Cookie: annaCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'BigTeam' }),
        });
        expect(gRes.status).toBe(200);
        const g = (await gRes.json()) as { id: string };
        const addMemberRes = await fetch(`${base}/api/groups/${g.id}/members`, {
          method: 'PUT',
          headers: { Cookie: annaCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'ben', role: 'editor' }),
        });
        expect(addMemberRes.status).toBe(200);

        const pushRes = ctx.notes.push(anna.id, [
          note('own-note-01', 'Own/Local.md', 'Own secret text'),
          note('grp-note-01', 'Team/Doc.md', 'Group secret text', 0, { group: g.id }),
        ]);
        expect(pushRes.every((r) => r.status === 'ok')).toBe(true);
        // Initially defaultOffline -> /api/online/search returns 404
        const offSearch = await fetch(`${base}/api/online/search?q=Own`, { headers: { Cookie: annaCookie } });
        expect(offSearch.status).toBe(404);

        // Non-owner (ben) cannot change group online mode
        const forbidGroup = await fetch(`${base}/api/groups/${g.id}/online-mode`, {
          method: 'PUT',
          headers: { Cookie: benCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'online' }),
        });
        expect(forbidGroup.status).toBe(403);

        // Owner (anna) switches only the group to online mode; own account stays offline
        const setGrp = await fetch(`${base}/api/groups/${g.id}/online-mode`, {
          method: 'PUT',
          headers: { Cookie: annaCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'online' }),
        });
        expect(setGrp.status).toBe(200);
        const grpDetails = (await setGrp.json()) as { online?: boolean; onlineMode?: string | null };
        expect(grpDetails.online).toBe(true);
        expect(grpDetails.onlineMode).toBe('online');

        // Pull with perSpace=1&compact=1 gives own note in full and group note as partial catalog entry
        const pullRes = await fetch(`${base}/api/sync?since=0&perSpace=1&compact=1`, { headers: { Cookie: annaCookie } });
        expect(pullRes.status).toBe(200);
        const pull = (await pullRes.json()) as {
          online?: boolean;
          ownOnline?: boolean;
          notes: { id: string; partial?: boolean; content: string }[];
          compact?: Parameters<typeof decodeCompactCatalog>[0];
        };
        expect(pull.online).toBe(true);
        expect(pull.ownOnline).toBe(false);
        expect(pull.notes.find((n) => n.id === 'own-note-01')?.content).toBe('Own secret text');
        expect(pull.notes.find((n) => n.id === 'own-note-01')?.partial).toBeUndefined();
        expect(decodeCompactCatalog(pull.compact!).find((n) => n.id === 'grp-note-01')).toMatchObject({ partial: true, content: '' });

        // Now /api/online/search works because anna has an online group
        const onSearch = await fetch(`${base}/api/online/search?q=Group`, { headers: { Cookie: annaCookie } });
        expect([200, 202]).toContain(onSearch.status);

        // Switching own account mode to online updates Me and spaceSig
        const sigBefore = ctx.notes.pull(anna.id, 0, { perSpace: true }).spaceSig;
        const setMe = await fetch(`${base}/api/me/online-mode`, {
          method: 'PUT',
          headers: { Cookie: annaCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'online' }),
        });
        expect(setMe.status).toBe(200);
        const meJson = (await setMe.json()) as { online?: boolean; ownOnline?: boolean; onlineMode?: string | null };
        expect(meJson.online).toBe(true);
        expect(meJson.ownOnline).toBe(true);
        expect(meJson.onlineMode).toBe('online');
        const sigAfter = ctx.notes.pull(anna.id, 0, { perSpace: true }).spaceSig;
        expect(sigAfter).not.toBe(sigBefore);

        const snapshots = new SnapshotStore(path.join(dir, 'online-index'), new DataCipher(key));
        await ctx.spaces?.warm(anna.id);
        expect(snapshots.has(g.id)).toBe(true);
        const deleted = await fetch(`${base}/api/groups/${g.id}`, {
          method: 'DELETE',
          headers: { Cookie: annaCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: 'BigTeam' }),
        });
        expect(deleted.ok).toBe(true);
        expect(snapshots.has(g.id)).toBe(false);
      } finally {
        await ctx.spaces?.close();
        await new Promise((r) => srv.close(r));
      }
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
