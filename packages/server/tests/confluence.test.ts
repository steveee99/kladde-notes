import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { ConfluenceLinkTarget, ConfluenceNoteState, ConfluenceOverview, ConfluencePreview } from '@kladde/shared';
import { DataCipher } from '../src/crypto';
import { openDatabase } from '../src/db';
import { FileStore } from '../src/FileStore';
import { NoteStore } from '../src/NoteStore';
import { UserStore } from '../src/UserStore';
import { AuditLog } from '../src/security/AuditLog';
import { ConfluenceStore } from '../src/confluence/ConfluenceStore';
import { ConfluenceSync } from '../src/confluence/ConfluenceSync';
import { confluenceRouter } from '../src/confluence/router';
import { normalizeConfluenceUrl, type HttpRequest, type HttpResponse } from '../src/confluence/ConfluenceClient';

interface FakePage {
  id: string;
  title: string;
  space: string;
  version: number;
  parent: string | null;
  body: string;
  status: 'current' | 'trashed';
  labels: string[];
  attachments: Record<string, number>;
}

/** Answers like the Confluence REST API v1 (only what the sync uses) */
class FakeConfluence {
  pages = new Map<string, FakePage>();
  requests: string[] = [];
  token = 'secret-token';
  spaces = [
    { key: 'DOC', name: 'Dokumentation' },
    { key: 'TEAM', name: 'Team' },
    { key: 'ARCH', name: 'Architektur und Betrieb' },
  ];
  private next = 1000;

  handle = async (req: HttpRequest): Promise<HttpResponse> => {
    const path = req.url.pathname.replace(/^\/wiki\/rest\/api/, '');
    this.requests.push(`${req.method} ${path}`);
    const json = (status: number, body: unknown): HttpResponse => ({ status, body: Buffer.from(JSON.stringify(body)) });
    if (req.headers.Authorization !== `Basic ${Buffer.from(`anna@example.org:${this.token}`).toString('base64')}`) return json(401, { message: 'Unauthorized' });
    const input = req.body && req.headers['Content-Type'] === 'application/json' ? JSON.parse(req.body.toString('utf8')) : null;
    const withBody = (req.url.searchParams.get('expand') ?? '').includes('body.storage');
    const raw = (p: FakePage) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      version: { number: p.version },
      space: { key: p.space },
      ancestors: p.parent ? [{ id: p.parent }] : [],
      ...(withBody ? { body: { storage: { value: p.body } } } : {}),
    });
    const below = (id: string): FakePage[] => [...this.pages.values()].filter((p) => p.status === 'current' && p.parent === id).flatMap((p) => [p, ...below(p.id)]);
    const clash = (space: string, title: string, self?: string) => [...this.pages.values()].some((p) => p.status === 'current' && p.space === space && p.title === title && p.id !== self);

    if (path === '/user/current') return json(200, { displayName: 'Anna Atlassian', type: 'known' });
    if (path === '/space') {
      // Two pages of spaces, like a large instance
      const start = Number(req.url.searchParams.get('start') ?? 0);
      return json(200, start === 0 ? { results: this.spaces.slice(0, 2), _links: { next: '/rest/api/space?start=2' } } : { results: this.spaces.slice(2) });
    }
    const sm = /^\/space\/([^/]+)$/.exec(path);
    if (sm) {
      const space = this.spaces.find((s) => s.key === decodeURIComponent(sm![1]));
      return space ? json(200, space) : json(404, { message: 'No space with key' });
    }
    if (path === '/search') {
      const word = /title~"([^"*]+)\*"/.exec(req.url.searchParams.get('cql') ?? '')?.[1].toLowerCase() ?? '';
      const hits = this.spaces.filter((s) => s.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(word)));
      return json(200, { results: hits.map((s) => ({ title: s.name, space: s })) });
    }
    if (path === '/content' && req.method === 'GET') {
      const title = req.url.searchParams.get('title');
      const space = req.url.searchParams.get('spaceKey');
      return json(200, { results: [...this.pages.values()].filter((p) => p.status === 'current' && p.title === title && p.space === space).map(raw) });
    }
    if (path === '/content/search') {
      const ancestor = /ancestor=(\d+)/.exec(req.url.searchParams.get('cql') ?? '')?.[1];
      return json(200, { results: (ancestor ? below(ancestor) : [...this.pages.values()].filter((p) => p.status === 'current')).map(raw) });
    }
    const cm = /^\/content\/(\d+)\/child\/page$/.exec(path);
    if (cm) return json(200, { results: [...this.pages.values()].filter((p) => p.status === 'current' && p.parent === cm[1]).map(raw) });
    let m = /^\/content\/(\d+)$/.exec(path);
    if (m) {
      const page = this.pages.get(m[1]);
      if (!page || (req.method !== 'GET' && page.status !== 'current')) return json(404, { message: 'No content found' });
      if (req.method === 'GET') return json(200, raw(page));
      if (req.method === 'DELETE') {
        page.status = 'trashed';
        return { status: 204, body: Buffer.alloc(0) };
      }
      if (input.version.number !== page.version + 1) return json(409, { message: 'Version must be incremented' });
      if (clash(page.space, input.title, page.id)) return json(400, { message: 'A page with this title already exists' });
      Object.assign(page, { title: input.title, version: input.version.number, body: input.body.storage.value, parent: input.ancestors?.[0]?.id ?? page.parent });
      return json(200, raw(page));
    }
    if (path === '/content' && req.method === 'POST') {
      if (clash(input.space.key, input.title)) return json(400, { message: 'A page with this title already exists' });
      const page: FakePage = { id: String(this.next++), title: input.title, space: input.space.key, version: 1, parent: input.ancestors?.[0]?.id ?? null, body: input.body.storage.value, status: 'current', labels: [], attachments: {} };
      this.pages.set(page.id, page);
      return json(200, raw(page));
    }
    m = /^\/content\/(\d+)\/label$/.exec(path);
    if (m) {
      this.pages.get(m[1])!.labels.push(...(input as { name: string }[]).map((l) => l.name));
      return json(200, {});
    }
    m = /^\/content\/(\d+)\/child\/attachment$/.exec(path);
    if (m) {
      const name = /filename="([^"]+)"/.exec(req.body!.toString('latin1'))![1];
      this.pages.get(m[1])!.attachments[name] = req.body!.length;
      return json(200, { results: [] });
    }
    return json(404, { message: `unknown ${req.method} ${path}` });
  };

  byTitle(title: string): FakePage | undefined {
    return [...this.pages.values()].find((p) => p.title === title && p.status === 'current');
  }
}

let tmpDir = '';
let server: Server;
let base = '';
const db = openDatabase(':memory:');
const cipher = new DataCipher(crypto.randomBytes(32));
const users = new UserStore(db);
const audit = new AuditLog(db);
const fake = new FakeConfluence();
let sync: ConfluenceSync;
let notes: NoteStore;
let files: FileStore;

const anna = users.createUser('anna');
const ben = users.createUser('ben');
const annaCookie = `kladde_session=${users.createSession(anna.id)}`;
const benCookie = `kladde_session=${users.createSession(ben.id)}`;

const versions = new Map<string, number>();
function put(userId: string, id: string, notePath: string, content: string, deleted = false) {
  const [r] = notes.push(userId, [{ id, baseVersion: versions.get(id) ?? 0, path: notePath, content, deleted, createdAt: 1, updatedAt: Date.now() }]);
  if (r.status !== 'ok') throw new Error(`push ${id}: ${r.status}`);
  versions.set(id, r.version!);
}

async function call<T>(method: string, url: string, body?: unknown, cookie = annaCookie): Promise<{ status: number; data: T }> {
  const res = await fetch(`${base}/api/confluence${url}`, {
    method,
    headers: { cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json()) as T };
}

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-confluence-test-'));
  notes = new NoteStore(db, cipher, (e) => sync?.onNoteChange(e));
  files = new FileStore(db, cipher, tmpDir);
  sync = new ConfluenceSync(new ConfluenceStore(db, cipher), notes, files, { transport: fake.handle, debounceMs: 10 });
  const app = express();
  app.use('/api', express.json({ limit: '256kb' }));
  app.use('/api/confluence', confluenceRouter({ users, sync, audit, allowPrivate: false }));
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await sync.idle();
  server?.close();
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Confluence URL check', () => {
  it('only allows https, adds /wiki for Atlassian Cloud and cuts browser paths', () => {
    expect(normalizeConfluenceUrl('https://firma.atlassian.net/wiki/spaces/DOC/overview', 'cloud', false)).toBe('https://firma.atlassian.net/wiki');
    expect(normalizeConfluenceUrl('https://firma.atlassian.net', 'cloud', false)).toBe('https://firma.atlassian.net/wiki');
    expect(normalizeConfluenceUrl('https://wiki.firma.de/confluence/display/DOC/Start', 'datacenter', false)).toBe('https://wiki.firma.de/confluence');
    expect(() => normalizeConfluenceUrl('http://wiki.firma.de', 'datacenter', false)).toThrow(/https/);
    expect(() => normalizeConfluenceUrl('https://192.168.1.10', 'datacenter', false)).toThrow(/Private/);
    expect(() => normalizeConfluenceUrl('https://confluence.local', 'datacenter', false)).toThrow(/Private/);
    expect(normalizeConfluenceUrl('https://192.168.1.10:8443/', 'datacenter', true)).toBe('https://192.168.1.10:8443');
  });
});

describe('Confluence connection (#48)', () => {
  it('tests and saves a connection per user, keeps the token encrypted and never sends it back', async () => {
    const wrong = await call<{ error: string }>('POST', '/connection/test', { url: 'https://firma.atlassian.net', kind: 'cloud', email: 'anna@example.org', token: 'falsch' });
    expect(wrong.status).toBe(502);
    expect(wrong.data.error).toMatch(/Token/);

    const test = await call<{ accountName: string }>('POST', '/connection/test', { url: 'https://firma.atlassian.net', kind: 'cloud', email: 'anna@example.org', token: fake.token });
    expect(test.data.accountName).toBe('Anna Atlassian');

    const saved = await call<ConfluenceOverview>('PUT', '/connection', { url: 'https://firma.atlassian.net/wiki/home', kind: 'cloud', email: 'anna@example.org', token: fake.token });
    expect(saved.status).toBe(200);
    expect(saved.data.connection).toMatchObject({ url: 'https://firma.atlassian.net/wiki', kind: 'cloud', email: 'anna@example.org', accountName: 'Anna Atlassian' });
    expect(JSON.stringify(saved.data)).not.toContain(fake.token);
    const row = db.prepare('SELECT data FROM confluence_accounts WHERE user_id = ?').get(anna.id) as { data: Uint8Array };
    expect(Buffer.from(row.data).toString('latin1')).not.toContain(fake.token);
    expect(audit.recent(5, 'confluence_connected')[0]).toMatchObject({ userId: anna.id });

    // Changing other fields keeps the saved token
    const again = await call<ConfluenceOverview>('PUT', '/connection', { url: 'https://firma.atlassian.net', kind: 'cloud', email: 'anna@example.org' });
    expect(again.status).toBe(200);
    // Other users see nothing of it
    expect((await call<ConfluenceOverview>('GET', '/', undefined, benCookie)).data.connection).toBeNull();
  });

  it('searches all spaces, not only the first page', async () => {
    expect((await call<{ key: string }[]>('GET', '/spaces?q=dok')).data.map((s) => s.key)).toEqual(['DOC']);
    // Only on the second page of /space, found by the title search
    expect((await call<{ key: string }[]>('GET', '/spaces?q=betrieb')).data.map((s) => s.key)).toEqual(['ARCH']);
    // By key
    expect((await call<{ key: string }[]>('GET', '/spaces?q=ARCH')).data.map((s) => s.key)).toEqual(['ARCH']);
    // In the middle of a word: goes through all pages of spaces
    expect((await call<{ key: string }[]>('GET', '/spaces?q=tektur')).data.map((s) => s.key)).toEqual(['ARCH']);
  });

  it('resolves a pasted link to its space and page, only for the connected instance', async () => {
    const page = { id: '555', title: 'Handbuch', space: 'ARCH', version: 1, parent: null, body: '', status: 'current' as const, labels: [], attachments: {} };
    fake.pages.set(page.id, page);
    try {
      const byId = await call<ConfluenceLinkTarget>('GET', `/resolve?url=${encodeURIComponent('https://firma.atlassian.net/wiki/spaces/ARCH/pages/555/Handbuch')}`);
      expect(byId.data).toEqual({ space: { key: 'ARCH', name: 'Architektur und Betrieb' }, page: { id: '555', title: 'Handbuch', spaceKey: 'ARCH', url: 'https://firma.atlassian.net/wiki/pages/viewpage.action?pageId=555' } });
      const byTitle = await call<ConfluenceLinkTarget>('GET', `/resolve?url=${encodeURIComponent('https://firma.atlassian.net/wiki/display/ARCH/Handbuch')}`);
      expect(byTitle.data.page?.id).toBe('555');
      const spaceOnly = await call<ConfluenceLinkTarget>('GET', `/resolve?url=${encodeURIComponent('https://firma.atlassian.net/wiki/spaces/TEAM/overview')}`);
      expect(spaceOnly.data).toEqual({ space: { key: 'TEAM', name: 'Team' }, page: null });
      const missing = await call<{ error: string }>('GET', `/resolve?url=${encodeURIComponent('https://firma.atlassian.net/wiki/spaces/ARCH/pages/999/Weg')}`);
      expect(missing.status).toBe(404);
      const other = await call<{ error: string }>('GET', `/resolve?url=${encodeURIComponent('https://andere.atlassian.net/wiki/spaces/ARCH/pages/555')}`);
      expect(other.status).toBe(400);
      expect(other.data.error).toMatch(/verbundenen/);
    } finally {
      fake.pages.delete(page.id);
    }
  });
});

describe('Note and folder sync', () => {
  let fileId = '';

  beforeEach(() => {
    fake.requests = [];
  });

  it('creates a page for a note with labels and attachments, and pushes edits debounced', async () => {
    fileId = files.save(anna.id, 'plan.png', 'image/png', Buffer.from('png-data')).id;
    put(anna.id, 'note-umzug-0001', 'Projekte/Umzug.md', `---\ntags: [projekt]\n---\n# Umzug\n\n- [ ] Kisten packen\n\n![Plan](/api/files/${fileId})\n`);
    const created = await call<ConfluenceOverview>('POST', '/syncs', { kind: 'note', noteId: 'note-umzug-0001', spaceKey: 'DOC', parentId: null });
    expect(created.status).toBe(200);
    await sync.idle();
    const page = fake.byTitle('Umzug')!;
    expect(page.space).toBe('DOC');
    expect(page.body).toContain('<ac:task-status>incomplete</ac:task-status>');
    expect(page.body).toContain('<ri:attachment ri:filename="plan.png" />');
    expect(page.attachments['plan.png']).toBeGreaterThan(0);
    expect(page.labels).toEqual(['projekt']);
    const state = (await call<{ state: ConfluenceNoteState }>('GET', '/notes/note-umzug-0001')).data.state;
    expect(state).toMatchObject({ status: 'ok', pageId: page.id, pageUrl: `https://firma.atlassian.net/wiki/pages/viewpage.action?pageId=${page.id}` });

    // An edit (also the title) is pushed automatically; the unchanged attachment is not uploaded again
    fake.requests = [];
    put(anna.id, 'note-umzug-0001', 'Projekte/Umzug 2027.md', `# Umzug 2027\n\n- [x] Kisten packen\n\n![Plan](/api/files/${fileId})\n`);
    await sync.idle();
    expect(page.title).toBe('Umzug 2027');
    expect(page.body).toContain('<ac:task-status>complete</ac:task-status>');
    expect(fake.requests.filter((r) => r.includes('/child/attachment'))).toHaveLength(0);
  });

  it('detects edits made in Confluence and asks before overwriting', async () => {
    const page = fake.byTitle('Umzug 2027')!;
    page.version += 1; // someone edited the page in Confluence
    put(anna.id, 'note-umzug-0001', 'Projekte/Umzug 2027.md', '# Umzug 2027\n\nNeuer Text');
    await sync.idle();
    expect(page.body).not.toContain('Neuer Text');
    let state = (await call<{ state: ConfluenceNoteState }>('GET', '/notes/note-umzug-0001')).data.state;
    expect(state.status).toBe('conflict');
    expect((await call<ConfluenceOverview>('GET', '/')).data.notes['note-umzug-0001']).toBe('conflict');

    state = (await call<{ state: ConfluenceNoteState }>('POST', '/notes/note-umzug-0001/run', { force: true })).data.state;
    expect(state.status).toBe('ok');
    expect(page.body).toContain('Neuer Text');
  });

  it('reports a page deleted in Confluence and recreates it on "Sync now"', async () => {
    fake.byTitle('Umzug 2027')!.status = 'trashed';
    put(anna.id, 'note-umzug-0001', 'Projekte/Umzug 2027.md', '# Umzug 2027\n\nNoch neuer');
    await sync.idle();
    let state = (await call<{ state: ConfluenceNoteState }>('GET', '/notes/note-umzug-0001')).data.state;
    expect(state).toMatchObject({ status: 'error' });
    expect(state.error).toMatch(/gelöscht/);
    state = (await call<{ state: ConfluenceNoteState }>('POST', '/notes/note-umzug-0001/run', { force: true })).data.state;
    expect(state.status).toBe('ok');
    expect(fake.byTitle('Umzug 2027')!.body).toContain('Noch neuer');
  });

  it('syncs a folder as a page tree, links synced notes and creates new notes as pages', async () => {
    put(anna.id, 'note-handbuch-01', 'Doku/Handbuch.md', '# Handbuch\n\nSiehe [[Installation]] und [[Umzug 2027]].');
    put(anna.id, 'note-install-001', 'Doku/Technik/Installation.md', '# Installation\n\n```bash\nnpm ci\n```');
    const res = await call<ConfluenceOverview>('POST', '/syncs', { kind: 'folder', folder: 'Doku', spaceKey: 'DOC', parentId: null, trashOnDelete: true });
    expect(res.status).toBe(200);
    const syncId = res.data.syncs.find((s) => s.kind === 'folder')!.id;
    await sync.idle();
    // Links resolve once the target is synced: a second run fills them in
    await call('POST', `/syncs/${syncId}/run`, { force: true });

    const root = fake.byTitle('Doku')!;
    const technik = fake.byTitle('Technik')!;
    const install = fake.byTitle('Installation')!;
    const handbuch = fake.byTitle('Handbuch')!;
    expect(root.body).toContain('ac:name="children"');
    expect(technik.parent).toBe(root.id);
    expect(install.parent).toBe(technik.id);
    expect(handbuch.parent).toBe(root.id);
    expect(install.body).toContain('<ac:parameter ac:name="language">bash</ac:parameter>');
    expect(handbuch.body).toContain('ri:content-title="Installation"');
    // The single-note sync from before is linked as well (same user, synced)
    expect(handbuch.body).toContain('ri:content-title="Umzug 2027"');

    put(anna.id, 'note-faq-000001', 'Doku/FAQ.md', '# FAQ');
    await sync.idle();
    expect(fake.byTitle('FAQ')?.parent).toBe(root.id);

    const overview = (await call<ConfluenceOverview>('GET', '/')).data;
    expect(overview.syncs.find((s) => s.id === syncId)).toMatchObject({ label: 'Doku', notes: 3, errors: 0 });
  });

  it('a title clash gets the folder name as a suffix', async () => {
    put(anna.id, 'note-umzug-doku1', 'Doku/Umzug 2027.md', '# Umzug 2027\n\nDoppelt');
    await sync.idle();
    expect(fake.byTitle('Umzug 2027 (Doku)')?.body).toContain('Doppelt');
  });

  it('moves the page to the trash when a note is deleted or moved out (option), and stops on request', async () => {
    const faq = fake.byTitle('FAQ')!;
    put(anna.id, 'note-faq-000001', 'Doku/FAQ.md', '', true);
    await sync.idle();
    expect(faq.status).toBe('trashed');

    const install = fake.byTitle('Installation')!;
    put(anna.id, 'note-install-001', 'Archiv/Installation.md', '# Installation');
    await sync.idle();
    expect(install.status).toBe('trashed');

    // Stop syncing one note of the folder: its page stays and later edits are not pushed
    const handbuch = fake.byTitle('Handbuch')!;
    expect((await call('POST', '/notes/note-handbuch-01/stop')).status).toBe(200);
    put(anna.id, 'note-handbuch-01', 'Doku/Handbuch.md', '# Handbuch\n\nNach dem Stopp');
    await sync.idle();
    expect(handbuch.status).toBe('current');
    expect(handbuch.body).not.toContain('Nach dem Stopp');
    expect((await call<{ state: unknown }>('GET', '/notes/note-handbuch-01')).data.state).toBeNull();
  });

  it('only owners set up a sync; shared notes are not synced on behalf of others', async () => {
    put(ben.id, 'note-ben-000001', 'Ben/Geheim.md', '# Geheim');
    await call('PUT', '/connection', { url: 'https://firma.atlassian.net', kind: 'cloud', email: 'anna@example.org', token: fake.token }, benCookie);
    notes.share(ben.id, 'note-ben-000001', anna.id, true);
    const res = await call<{ error: string }>('POST', '/syncs', { kind: 'note', noteId: 'note-ben-000001', spaceKey: 'DOC' });
    expect(res.status).toBe(404);
    expect(fake.byTitle('Geheim')).toBeUndefined();
  });

  it('removing the connection drops the syncs but leaves the pages', async () => {
    const before = fake.pages.size;
    const res = await call<ConfluenceOverview>('DELETE', '/connection');
    expect(res.data).toMatchObject({ connection: null, syncs: [] });
    expect(fake.pages.size).toBe(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM confluence_pages WHERE user_id = ?').get(anna.id)).toEqual({ n: 0 });
    expect(audit.recent(5, 'confluence_disconnected')[0]).toMatchObject({ userId: anna.id });
  });
});

describe('Two-way sync with existing pages', () => {
  let clock = Date.now();
  const later = () => (clock += 10 * 60_000);
  const content = (id: string) => notes.fetchNotes(anna.id, [id])[0];
  const edit = (page: FakePage, body: string, title = page.title) => Object.assign(page, { body, title, version: page.version + 1 });
  const newPage = (id: string, title: string, parent: string | null, body: string) => {
    const page: FakePage = { id, title, space: 'TEAM', version: 3, parent, body, status: 'current', labels: [], attachments: {} };
    fake.pages.set(id, page);
    return page;
  };

  beforeAll(async () => {
    await call('PUT', '/connection', { url: 'https://firma.atlassian.net', kind: 'cloud', email: 'anna@example.org', token: fake.token });
  });

  it('links a note to an existing page, takes its text first and then merges edits from both sides', async () => {
    const page = newPage('7001', 'Team-Regeln', null, '<p>Regel eins</p><p>Hallo <ac:link><ri:user ri:account-id="u1" /></ac:link></p><p>Regel drei</p>');
    put(anna.id, 'note-regeln-0001', 'Team/Regeln.md', '---\ntags: [team]\n---\n# Regeln\n\nalter Entwurf\n');
    const res = await call<ConfluenceOverview>('POST', '/syncs', { kind: 'note', noteId: 'note-regeln-0001', spaceKey: 'TEAM', parentId: '7001', parentTitle: 'Team-Regeln', mode: 'page', twoWay: true, initial: 'confluence' });
    expect(res.status).toBe(200);
    expect(res.data.syncs.find((s) => s.noteId === 'note-regeln-0001')).toMatchObject({ twoWay: true, mode: 'page' });
    await sync.idle();
    let note = content('note-regeln-0001');
    // Frontmatter and the title heading stay, the mention is kept as storage
    expect(note.content).toMatch(/^---\ntags: \[team\]\n---\n# Regeln\n\nRegel eins\n\n```confluence\n<p>Hallo <ac:link><ri:user ri:account-id="u1" \/><\/ac:link><\/p>\n```\n\nRegel drei\n$/);
    expect(page.version).toBe(3);

    // Kladde edits the first rule, Confluence the third: both arrive on both sides
    versions.set('note-regeln-0001', note.version);
    put(anna.id, 'note-regeln-0001', 'Team/Regeln.md', note.content.replace('Regel eins', 'Regel eins (Kladde)'));
    edit(page, page.body.replace('Regel drei', 'Regel drei (Wiki)'));
    await sync.tick(later());
    await sync.idle();
    note = content('note-regeln-0001');
    expect(note.content).toContain('Regel eins (Kladde)');
    expect(note.content).toContain('Regel drei (Wiki)');
    expect(page.body).toContain('Regel eins (Kladde)');
    expect(page.body).toContain('<ri:user ri:account-id="u1" />');
    // The page keeps its own title and place
    expect(page.title).toBe('Team-Regeln');
    expect(page.parent).toBeNull();

    // Only Confluence changes: the note follows without a push back
    const v = page.version;
    edit(page, page.body.replace('Regel eins (Kladde)', 'Regel 1'));
    await sync.tick(later());
    await sync.idle();
    expect(content('note-regeln-0001').content).toContain('Regel 1');
    expect(page.version).toBe(v + 1);

    // Both change the same words: a conflict, solved by taking the page
    note = content('note-regeln-0001');
    versions.set('note-regeln-0001', note.version);
    put(anna.id, 'note-regeln-0001', 'Team/Regeln.md', note.content.replace('Regel 1', 'Regel A'));
    edit(page, page.body.replace('Regel 1', 'Regel B'));
    await sync.tick(later());
    await sync.idle();
    expect((await call<{ state: ConfluenceNoteState }>('GET', '/notes/note-regeln-0001')).data.state.status).toBe('conflict');
    const taken = await call<{ state: ConfluenceNoteState }>('POST', '/notes/note-regeln-0001/run', { take: 'confluence' });
    expect(taken.data.state.status).toBe('ok');
    expect(content('note-regeln-0001').content).toContain('Regel B');
    expect(content('note-regeln-0001').content).not.toContain('Regel A');
  });

  it('shows the pages of an existing folder page before the sync and then takes them over without losing any', async () => {
    const root = newPage('7100', 'Wissen', null, '<p>Startseite des Bereichs</p>');
    newPage('7101', 'Glossar', '7100', '<p>Begriffe aus dem Wiki</p>');
    newPage('7102', 'Prozesse', '7100', '<p>Wie wir arbeiten</p>');
    newPage('7103', 'Onboarding', '7102', '<ul><li>Laptop</li><li>Zugänge</li></ul>');
    newPage('7104', 'Aus: Archiv', '7100', '<p>Alt</p>');
    newPage('7105', 'Technik', '7100', '<p>Technikordner</p>');
    put(anna.id, 'note-glossar-001', 'Wissen/Glossar.md', '# Glossar\n\nBegriffe aus Kladde');
    put(anna.id, 'note-aus-archiv1', 'Wissen/Aus- Archiv.md', '# Etwas anderes');
    put(anna.id, 'note-server-0001', 'Wissen/Technik/Server.md', '# Server');
    put(anna.id, 'note-neu-000001', 'Wissen/Neu.md', '# Neu\n\nNur in Kladde');

    const input = { kind: 'folder', folder: 'Wissen', spaceKey: 'TEAM', parentId: '7100', parentTitle: 'Wissen', mode: 'page', twoWay: true, initial: 'confluence' };
    const preview = (await call<ConfluencePreview>('POST', '/preview', input)).data;
    expect(preview.root).toMatchObject({ id: '7100', title: 'Wissen' });
    expect(preview.pages.map((p) => [p.title, p.depth, p.action, p.note])).toEqual([
      ['Aus: Archiv', 0, 'import', 'Wissen/Aus- Archiv 2.md'],
      ['Glossar', 0, 'link', 'Wissen/Glossar.md'],
      ['Prozesse', 0, 'import', 'Wissen/Prozesse.md'],
      ['Onboarding', 1, 'import', 'Wissen/Prozesse/Onboarding.md'],
      ['Technik', 0, 'link', 'Wissen/Technik/'],
    ]);
    expect(preview.newPages).toBe(3);
    // One-way: the pages without a note stay as they are
    const oneWay = (await call<ConfluencePreview>('POST', '/preview', { ...input, twoWay: false })).data;
    expect(oneWay.pages.filter((p) => p.action === 'keep').map((p) => p.title)).toEqual(['Aus: Archiv', 'Prozesse', 'Onboarding']);

    expect((await call('POST', '/syncs', input)).status).toBe(200);
    await sync.idle();
    const paths = notes.ownedNotes(anna.id).filter((n) => n.path.startsWith('Wissen/')).map((n) => n.path).sort();
    expect(paths).toEqual(['Wissen/Aus- Archiv 2.md', 'Wissen/Aus- Archiv.md', 'Wissen/Glossar.md', 'Wissen/Neu.md', 'Wissen/Prozesse.md', 'Wissen/Prozesse/Onboarding.md', 'Wissen/Technik/Server.md']);
    const byPath = (p: string) => notes.ownedNotes(anna.id).find((n) => n.path === p)!;
    // The page's text won for the note that met it
    expect(byPath('Wissen/Glossar.md').content).toBe('# Glossar\n\nBegriffe aus dem Wiki\n');
    expect(byPath('Wissen/Aus- Archiv 2.md').content).toBe('Alt\n');
    expect(byPath('Wissen/Prozesse/Onboarding.md').content).toBe('- Laptop\n- Zugänge\n');
    // The existing pages stay where they are and keep their text; no twins
    expect(fake.pages.get('7101')!.body).toContain('Begriffe aus dem Wiki');
    expect(fake.pages.get('7105')!.body).toBe('<p>Technikordner</p>');
    expect(root.body).toBe('<p>Startseite des Bereichs</p>');
    expect(fake.byTitle('Server')?.parent).toBe('7105');
    expect(fake.byTitle('Neu')?.parent).toBe('7100');
    expect(fake.byTitle('Aus- Archiv')?.parent).toBe('7100');
    // Pages whose title a file name cannot hold, and twins, keep their title
    expect(fake.pages.get('7104')!.title).toBe('Aus: Archiv');
    expect([...fake.pages.values()].filter((p) => p.status === 'current' && p.title.startsWith('Glossar'))).toHaveLength(1);

    // A page added later in Confluence arrives with the next look
    newPage('7106', 'FAQ Team', '7102', '<p>Fragen</p>');
    await sync.tick(later());
    await sync.idle();
    expect(byPath('Wissen/Prozesse/FAQ Team.md').content).toBe('Fragen\n');
  });

  it('a new note meets a page of its title below the folder instead of creating a twin', async () => {
    newPage('7200', 'Rezepte', null, '<p>Sammlung</p>');
    newPage('7201', 'Kuchen', '7200', '<p>Aus dem Wiki</p>');
    const res = await call<ConfluenceOverview>('POST', '/syncs', { kind: 'folder', folder: 'Rezepte', spaceKey: 'TEAM', parentId: null, twoWay: false, initial: 'kladde' });
    expect(res.status).toBe(200);
    await sync.idle();
    // The folder page of that name at the top of the space was taken over
    expect(res.data.syncs.length).toBeGreaterThan(0);
    put(anna.id, 'note-kuchen-0001', 'Rezepte/Kuchen.md', '# Kuchen\n\nAus Kladde');
    await sync.idle();
    expect(fake.pages.get('7201')!.body).toContain('Aus Kladde');
    expect([...fake.pages.values()].filter((p) => p.status === 'current' && p.title.startsWith('Kuchen'))).toHaveLength(1);
    expect(fake.pages.get('7200')!.body).toBe('<p>Sammlung</p>');
  });
});
