import {
  LinkIndex,
  SYSTEM_PREFIX,
  confluenceFolderBody,
  confluenceToMarkdown,
  extractMeta,
  merge3,
  hasVariables,
  isNoteTypePath,
  isVariablesPath,
  markdownToConfluence,
  remoteNoteOf,
  runQuery,
  type ConfluenceNoteState,
  type ConfluenceOverview,
  type ConfluencePreview,
  type ConfluencePreviewPage,
  type ConfluenceSyncInfo,
  type ConfluenceSyncMode,
  type ConfluenceSyncInput,
  type SyncedNote,
} from '@kladde/shared';
import type { NoteChangeEvent, NoteStore } from '../NoteStore.js';
import type { FileStore } from '../FileStore.js';
import { taskDueOf } from '../mcp/tools.js';
import crypto from 'crypto';
import { ConfluenceClient, ConfluenceError, type HttpTransport, type PageInfo } from './ConfluenceClient.js';
import { ConfluencePageRecord, ConfluenceStore, ConfluenceSyncRecord } from './ConfluenceStore.js';

/** Edits are pushed this long after the last change of a note */
export const DEFAULT_DEBOUNCE_MS = 30_000;
const FILE_ID_RE = /^\/api\/files\/([A-Za-z0-9_-]{22})(?:[?#].*)?$/;

export interface ConfluenceSyncOptions {
  transport: HttpTransport;
  /** Optional per-URL transport (e.g. allowing admin-configured private Atlassian instances) */
  transportForUrl?: (url: string) => HttpTransport;
  debounceMs?: number;
}

/** Two-way syncs look for changes in Confluence this often */
export const PULL_MS = 5 * 60_000;
/** Syncs looked at per tick (one after another) */
const PULL_BATCH = 10;
/** Pages below a synced folder that are read at most */
const MAX_TREE = 1000;

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const lastSegment = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
const baseName = (path: string) => lastSegment(path).replace(/\.md$/i, '');
const FRONTMATTER = /^---\n[\s\S]*?\n---\n?/;
/** A page title as a file name (characters a path cannot hold become a dash) */
const fileName = (title: string) => title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+/, '').trim().slice(0, 120) || 'Seite';

/** What a page below a synced folder is to Kladde */
type TreeStep =
  | { kind: 'known'; noteId: string; changed: boolean }
  | { kind: 'folder'; rel: string }
  | { kind: 'link'; noteId: string; path: string }
  | { kind: 'import'; rel: string; path: string }
  | { kind: 'skip' };

/**
 * Sync of notes and folders with Confluence (#48). Edits are pushed debounced in the background, "Sync now" runs
 * right away. One-way (the default of older syncs): Kladde is the source and a page changed in Confluence is not
 * overwritten without `force` (the note shows a conflict). Two-way: every PULL_MS the pages are read back; a page that
 * changed is turned into Markdown (`confluenceToMarkdown`) and merged into the note against the Markdown of the last
 * exchange (`merge3`), so Kladde-only parts (frontmatter, queries, embeds) stay; only overlapping edits are a conflict.
 * Pages that exist already are taken over instead of duplicated: a note meets the page of its title below the same
 * parent, a folder may be an existing page, and new pages below a synced folder become notes (two-way).
 */
export class ConfluenceSync {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Jobs run one after another per user (a folder sync and a note edit must not race) */
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly debounceMs: number;

  constructor(
    readonly store: ConfluenceStore,
    private readonly notes: NoteStore,
    private readonly files: FileStore,
    private readonly opts: ConfluenceSyncOptions
  ) {
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  get transport(): HttpTransport {
    return this.opts.transport;
  }

  transportFor(url: string): HttpTransport {
    return this.opts.transportForUrl ? this.opts.transportForUrl(url) : this.opts.transport;
  }

  client(userId: string): ConfluenceClient | null {
    const account = this.store.account(userId);
    return account ? new ConfluenceClient(account, this.transportFor(account.url)) : null;
  }

  private ownNotes(userId: string): SyncedNote[] {
    return this.notes.publishedNotes(userId).filter((n) => !n.path.startsWith(SYSTEM_PREFIX) && !isVariablesPath(n.path) && !isNoteTypePath(n.path));
  }

  private inFolder(sync: ConfluenceSyncRecord, note: { id: string; path: string }): boolean {
    return sync.kind === 'folder' && !!sync.folder && note.path.startsWith(`${sync.folder}/`) && !sync.excluded.includes(note.id);
  }

  /** The sync a note belongs to: its mapping, else a folder sync that contains it */
  private syncFor(userId: string, note: { id: string; path: string }, record: ConfluencePageRecord | null): ConfluenceSyncRecord | null {
    if (record) return this.store.sync(userId, record.syncId);
    return this.store.syncs(userId).find((s) => (s.kind === 'note' && s.noteId === note.id) || this.inFolder(s, note)) ?? null;
  }

  // ---------------------------------------------------------------- jobs

  private enqueue<T>(userId: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(userId) ?? Promise.resolve();
    const next = prev.then(job, job);
    const tail = next.catch(() => undefined);
    this.chains.set(userId, tail);
    void tail.then(() => this.chains.get(userId) === tail && this.chains.delete(userId));
    return next;
  }

  /** Resolves when no job and no debounced push is waiting (tests) */
  async idle(): Promise<void> {
    while (this.chains.size || this.timers.size) {
      if (this.timers.size) {
        for (const [key, timer] of this.timers) {
          clearTimeout(timer);
          this.timers.delete(key);
          const [userId, noteId] = key.split('\n');
          void this.enqueue(userId, () => this.syncNoteById(userId, noteId, false));
        }
      }
      await Promise.all([...this.chains.values()]);
    }
  }

  private schedule(userId: string, noteId: string): void {
    const key = `${userId}\n${noteId}`;
    const prev = this.timers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.enqueue(userId, () => this.syncNoteById(userId, noteId, false)).catch((err) => console.error('Confluence sync failed:', err));
    }, this.debounceMs);
    timer.unref();
    this.timers.set(key, timer);
  }

  /** Called for every accepted note change (NoteStore listener) */
  onNoteChange(event: NoteChangeEvent): void {
    if (event.path.startsWith(SYSTEM_PREFIX) || !this.store.hasAccount(event.ownerId)) return;
    if (isVariablesPath(event.path) || (event.previousPath && isVariablesPath(event.previousPath))) this.variablesChanged(event.ownerId);
    const record = this.store.page(event.noteId);
    if (event.deleted) {
      if (!record) return;
      const sync = this.store.sync(event.ownerId, record.syncId);
      if (sync?.trashOnDelete) void this.enqueue(event.ownerId, () => this.dropPage(event.ownerId, record, true)).catch(() => undefined);
      return;
    }
    if (record || this.syncFor(event.ownerId, { id: event.noteId, path: event.path }, null)) this.schedule(event.ownerId, event.noteId);
  }

  /** A folder's variables changed: pages of notes that use variables are written again */
  private variablesChanged(userId: string): void {
    const notes = new Map(this.ownNotes(userId).map((n) => [n.id, n]));
    for (const page of this.store.pages(userId)) {
      if (page.status !== 'ok' || !hasVariables(notes.get(page.noteId)?.content ?? '')) continue;
      this.store.savePage({ ...page, noteVersion: 0 });
      this.schedule(userId, page.noteId);
    }
  }

  // ---------------------------------------------------------------- API

  createSync(userId: string, input: ConfluenceSyncInput): ConfluenceSyncRecord {
    const spaceKey = String(input.spaceKey ?? '').trim();
    if (!/^[A-Za-z0-9~_-]{1,255}$/.test(spaceKey)) throw new ConfluenceError('Bitte einen Bereich (Space) wählen.');
    const parentId = input.parentId ? String(input.parentId) : null;
    if (parentId && !/^\d{1,30}$/.test(parentId)) throw new ConfluenceError('Ungültige übergeordnete Seite.');
    const mode: ConfluenceSyncMode = input.mode === 'page' ? 'page' : 'child';
    if (mode === 'page' && !parentId) throw new ConfluenceError('Bitte die Seite wählen, die verbunden werden soll.');
    if (mode === 'page' && this.pageTaken(userId, parentId!)) throw new ConfluenceError('Diese Seite wird schon synchronisiert.', 409);
    const own = this.ownNotes(userId);
    const base = {
      spaceKey,
      // An existing page keeps its place: with `page` the sync has no parent of its own
      parentId: mode === 'page' ? null : parentId,
      parentTitle: input.parentTitle ? String(input.parentTitle).slice(0, 255) : null,
      trashOnDelete: input.trashOnDelete === true,
      twoWay: input.twoWay === true,
      mode,
      initial: input.initial === 'kladde' ? ('kladde' as const) : ('confluence' as const),
    };
    if (input.kind === 'note') {
      const note = own.find((n) => n.id === input.noteId);
      // Only the owner sets up a sync: shared notes are never synced on someone else's behalf
      if (!note) throw new ConfluenceError('Nur eigene Notizen lassen sich synchronisieren.', 404);
      const record = this.store.page(note.id);
      if (record) throw new ConfluenceError('Diese Notiz wird schon synchronisiert.', 409);
      const sync = this.store.createSync(userId, { kind: 'note', noteId: note.id, folder: null, ...base });
      if (mode === 'page') {
        // The page keeps its title as long as the note keeps its own
        const noteTitle = extractMeta(note.path, note.content).title.trim();
        this.store.savePage({ ...this.blankRecord(userId, sync.id, note.id), pageId: parentId, title: base.parentTitle ?? '', noteTitle, adopt: base.initial });
      }
      return sync;
    }
    // Split instead of a trimming regex: linear for any input (also collapses double slashes)
    const folder = String(input.folder ?? '').split('/').filter(Boolean).join('/');
    if (!folder || folder.startsWith(SYSTEM_PREFIX.slice(0, -1)) || folder.split('/').some((p) => p === '..' || p === '.')) throw new ConfluenceError('Ungültiger Ordner.');
    if (this.store.syncs(userId).some((s) => s.kind === 'folder' && s.folder === folder)) throw new ConfluenceError('Dieser Ordner wird schon synchronisiert.', 409);
    return this.store.createSync(userId, { kind: 'folder', noteId: null, folder, ...base, folderPages: mode === 'page' ? { '': parentId! } : {} });
  }

  /** A page that is already a note's page or a synced folder's page */
  private pageTaken(userId: string, pageId: string): boolean {
    return !!this.store.pageById(userId, pageId) || this.store.syncs(userId).some((s) => Object.values(s.folderPages).includes(pageId));
  }

  private blankRecord(userId: string, syncId: string, noteId: string): ConfluencePageRecord {
    return { noteId, userId, syncId, pageId: null, title: '', parentId: null, pageVersion: 0, noteVersion: 0, status: 'pending', error: null, lastSyncAt: null, attachments: {}, labels: [] };
  }

  /**
   * What setting up a sync will meet in Confluence: the page that stands for the note or folder, and (folder) the
   * pages below it with what becomes of each, so nothing that is there already goes unnoticed
   */
  async preview(userId: string, input: ConfluenceSyncInput): Promise<ConfluencePreview> {
    const client = this.client(userId);
    if (!client) throw new ConfluenceError('Keine Verbindung zu Confluence eingerichtet.');
    const spaceKey = String(input.spaceKey ?? '').trim();
    if (!/^[A-Za-z0-9~_-]{1,255}$/.test(spaceKey)) throw new ConfluenceError('Bitte einen Bereich (Space) wählen.');
    const parentId = input.parentId && /^\d{1,30}$/.test(String(input.parentId)) ? String(input.parentId) : null;
    const own = this.ownNotes(userId);
    const ref = (p: PageInfo) => ({ id: p.id, title: p.title, spaceKey: p.spaceKey || spaceKey, url: client.pageUrl(p.id) });
    const twoWay = input.twoWay === true;
    if (input.kind === 'note') {
      const note = own.find((n) => n.id === input.noteId);
      if (!note) throw new ConfluenceError('Nur eigene Notizen lassen sich synchronisieren.', 404);
      const title = extractMeta(note.path, note.content).title.trim();
      const root = input.mode === 'page' && parentId ? await client.page(parentId) : await this.existingChild(client, spaceKey, parentId, title);
      return { root: root ? ref(root) : null, pages: [], newPages: root ? 0 : 1, truncated: false };
    }
    const folder = String(input.folder ?? '').split('/').filter(Boolean).join('/');
    const members = own.filter((n) => n.path.startsWith(`${folder}/`));
    const root = input.mode === 'page' && parentId ? await client.page(parentId) : await this.existingChild(client, spaceKey, parentId, lastSegment(folder));
    if (!root) return { root: null, pages: [], newPages: members.length, truncated: false };
    const { pages, truncated } = await client.descendants(root.id, MAX_TREE);
    const folderPages: Record<string, string> = { '': root.id };
    const steps = this.planTree(userId, { id: '', folder, folderPages, twoWay }, root.id, pages, own);
    const met = new Set<string>();
    const depth = new Map<string, number>([[root.id, -1]]);
    const out: ConfluencePreviewPage[] = [];
    for (const p of this.treeOrder(root.id, pages)) {
      const step = steps.get(p.id)!;
      depth.set(p.id, (depth.get(p.parentId ?? '') ?? -1) + 1);
      if (step.kind === 'link') met.add(step.noteId);
      const action = step.kind === 'link' || step.kind === 'known' || step.kind === 'folder' ? 'link' : step.kind === 'import' ? 'import' : 'keep';
      const note = step.kind === 'link' || step.kind === 'import' ? step.path : step.kind === 'folder' ? `${folder}${step.rel ? `/${step.rel}` : ''}/` : null;
      if (out.length < 300) out.push({ id: p.id, title: p.title, depth: depth.get(p.id)!, url: client.pageUrl(p.id), action, note });
    }
    return { root: ref(root), pages: out, newPages: members.filter((n) => !met.has(n.id)).length, truncated: truncated || out.length < pages.length };
  }

  /** A page with this title directly below `parentId` (or at the top of the space) that no sync uses yet */
  private async existingChild(client: ConfluenceClient, spaceKey: string, parentId: string | null, title: string, userId?: string): Promise<PageInfo | null> {
    if (!title) return null;
    const found = parentId ? (await client.children(parentId)).find((p) => p.title === title) : await client.pageByTitle(spaceKey, title).then((p) => (p && !p.parentId ? p : null));
    if (!found || (userId && this.pageTaken(userId, found.id))) return null;
    return found;
  }

  /** Pages parents first, siblings by title */
  private treeOrder(rootId: string, pages: PageInfo[]): PageInfo[] {
    const kids = new Map<string, PageInfo[]>();
    for (const p of pages) {
      const list = kids.get(p.parentId ?? '') ?? [];
      list.push(p);
      kids.set(p.parentId ?? '', list);
    }
    const out: PageInfo[] = [];
    const walk = (id: string, depth: number) => {
      if (depth > 30) return;
      for (const p of (kids.get(id) ?? []).sort((a, b) => a.title.localeCompare(b.title))) {
        out.push(p);
        walk(p.id, depth + 1);
      }
    };
    walk(rootId, 0);
    return out;
  }

  /**
   * What each page below a synced folder is: a known note's page, a Kladde subfolder, a note of the same title it
   * meets, a page to import (two-way) or one that stays as it is. A page with subpages that is a note holds them in a
   * subfolder of the note's name. `folderPages` is completed for subfolders found on the way
   */
  private planTree(
    userId: string,
    sync: Pick<ConfluenceSyncRecord, 'id' | 'folder' | 'folderPages' | 'twoWay'>,
    rootId: string,
    pages: PageInfo[],
    own: SyncedNote[]
  ): Map<string, TreeStep> {
    const folder = sync.folder!;
    const steps = new Map<string, TreeStep>();
    const relOfPage = new Map<string, string>(Object.entries(sync.folderPages).map(([rel, id]) => [id, rel]));
    const records = new Map(this.store.pages(userId).filter((r) => r.pageId).map((r) => [r.pageId!, r]));
    const notes = new Map(own.map((n) => [n.id, n]));
    const taken = new Set(own.map((n) => n.path.toLowerCase()));
    const used = new Set<string>();
    const pathIn = (rel: string) => `${folder}${rel ? `/${rel}` : ''}`;
    const noteRel = (path: string) => path.slice(folder.length + 1).replace(/\.md$/i, '');
    for (const p of this.treeOrder(rootId, pages)) {
      const parentRel = p.parentId === rootId ? '' : relOfPage.get(p.parentId ?? '');
      const parentRecord = p.parentId ? records.get(p.parentId) : undefined;
      // Below a note's page: the subfolder of the note's name
      const rel = parentRel ?? (parentRecord && notes.get(parentRecord.noteId)?.path.startsWith(`${folder}/`) ? noteRel(notes.get(parentRecord.noteId)!.path) : undefined);
      const known = records.get(p.id);
      if (known) {
        steps.set(p.id, known.syncId === sync.id ? { kind: 'known', noteId: known.noteId, changed: p.version > known.pageVersion } : { kind: 'skip' });
        continue;
      }
      if (relOfPage.has(p.id)) {
        steps.set(p.id, { kind: 'folder', rel: relOfPage.get(p.id)! });
        continue;
      }
      if (rel === undefined) {
        steps.set(p.id, { kind: 'skip' });
        continue;
      }
      // The parent is a note's page: it is also the page of the subfolder its subpages go to
      if (!(rel in sync.folderPages)) sync.folderPages[rel] = p.parentId!;
      relOfPage.set(p.parentId!, rel);
      const dir = pathIn(rel);
      const match = own.find(
        (n) =>
          folderOf(n.path) === dir &&
          !used.has(n.id) &&
          !this.store.page(n.id) &&
          (extractMeta(n.path, n.content).title.trim() === p.title || baseName(n.path) === p.title)
      );
      if (match) {
        used.add(match.id);
        steps.set(p.id, { kind: 'link', noteId: match.id, path: match.path });
        continue;
      }
      // A Kladde subfolder of that name: the page becomes its folder page
      const sub = rel ? `${rel}/${p.title}` : p.title;
      if (own.some((n) => n.path.startsWith(`${pathIn(sub)}/`))) {
        sync.folderPages[sub] = p.id;
        relOfPage.set(p.id, sub);
        steps.set(p.id, { kind: 'folder', rel: sub });
        continue;
      }
      if (!sync.twoWay) {
        steps.set(p.id, { kind: 'skip' });
        continue;
      }
      let path = `${dir}/${fileName(p.title)}.md`;
      for (let i = 2; taken.has(path.toLowerCase()); i++) path = `${dir}/${fileName(p.title)} ${i}.md`;
      taken.add(path.toLowerCase());
      steps.set(p.id, { kind: 'import', rel, path });
      // Its subpages land in the subfolder of its name
      relOfPage.set(p.id, noteRel(path));
    }
    return steps;
  }

  /** Sync now: a whole sync (all its notes; two-way and folder syncs look at the pages below the folder first) */
  runSync(userId: string, syncId: string, force = false): Promise<void> {
    return this.enqueue(userId, async () => {
      const sync = this.store.sync(userId, syncId);
      if (!sync) throw new ConfluenceError('Synchronisierung nicht gefunden.', 404);
      let own = this.ownNotes(userId);
      if (sync.kind === 'note') {
        const note = own.find((n) => n.id === sync.noteId);
        if (note) await this.syncNote(userId, sync, note, force, own);
        return;
      }
      const client = this.client(userId);
      if (!client) throw new ConfluenceError('Keine Verbindung zu Confluence eingerichtet.');
      const root = await this.folderPage(client, sync, '');
      if (root && (await this.pullFolder(userId, client, sync, root, own)).created) own = this.ownNotes(userId);
      const members = own.filter((n) => this.inFolder(sync, n)).sort((a, b) => a.path.localeCompare(b.path));
      for (const note of members) await this.syncNote(userId, sync, note, force, own);
      // Notes that left the folder (moved or deleted): their page stays unless the sync trashes it
      const memberIds = new Set(members.map((n) => n.id));
      for (const record of this.store.pages(userId).filter((p) => p.syncId === sync.id && !memberIds.has(p.noteId))) {
        await this.dropPage(userId, record, sync.trashOnDelete);
      }
    });
  }

  /** Sync now / overwrite after a conflict (`force`) / take the page's text (`take: 'confluence'`): one note */
  runNote(userId: string, noteId: string, force = false, take?: 'confluence'): Promise<void> {
    return this.enqueue(userId, async () => {
      const record = this.store.page(noteId);
      if (take === 'confluence') {
        if (!record?.pageId || record.userId !== userId) throw new ConfluenceError('Diese Notiz hat noch keine Seite in Confluence.', 404);
        this.store.savePage({ ...record, adopt: 'confluence' });
      }
      await this.syncNoteById(userId, noteId, force && take !== 'confluence');
    });
  }

  /**
   * Background job (every minute): two-way syncs that are due read their pages back, a few syncs per tick. A page
   * that did not change costs one request (note) or a request per 100 pages (folder)
   */
  async tick(now = Date.now()): Promise<void> {
    let budget = PULL_BATCH;
    for (const userId of this.store.usersWithAccount()) {
      for (const sync of this.store.syncs(userId)) {
        if (!sync.twoWay || now - sync.pulledAt < PULL_MS) continue;
        if (budget-- <= 0) return;
        sync.pulledAt = now;
        this.store.updateSync(sync);
        await this.enqueue(userId, () => this.pull(userId, sync.id)).catch((err) => console.error('Confluence pull failed:', (err as Error).message));
      }
    }
  }

  private async pull(userId: string, syncId: string): Promise<void> {
    const sync = this.store.sync(userId, syncId);
    const client = this.client(userId);
    if (!sync || !client) return;
    let own = this.ownNotes(userId);
    if (sync.kind === 'note') {
      const note = own.find((n) => n.id === sync.noteId);
      if (note) await this.syncNote(userId, sync, note, false, own);
      return;
    }
    const root = sync.folderPages[''];
    if (!root) return;
    const { changed, created } = await this.pullFolder(userId, client, sync, root, own);
    if (created) own = this.ownNotes(userId);
    for (const id of changed) {
      const note = own.find((n) => n.id === id);
      if (note && this.inFolder(sync, note)) await this.syncNote(userId, sync, note, false, own);
    }
  }

  /**
   * Reads the pages below a synced folder: notes of the same title get their page, Kladde subfolders their folder
   * page, new pages become notes (two-way). Returns the notes whose page changed and whether notes were created
   */
  private async pullFolder(userId: string, client: ConfluenceClient, sync: ConfluenceSyncRecord, rootId: string, own: SyncedNote[]): Promise<{ changed: string[]; created: boolean }> {
    const { pages } = await client.descendants(rootId, MAX_TREE);
    const before = JSON.stringify(sync.folderPages);
    const steps = this.planTree(userId, sync, rootId, pages, own);
    const changed: string[] = [];
    let created = false;
    const byId = new Map(pages.map((p) => [p.id, p]));
    for (const [pageId, step] of steps) {
      const page = byId.get(pageId)!;
      if (step.kind === 'known' && step.changed) changed.push(step.noteId);
      else if (step.kind === 'link') {
        // Meets a note of the same title: the first exchange follows the sync's choice
        const met = own.find((n) => n.id === step.noteId);
        this.store.savePage({ ...this.blankRecord(userId, sync.id, step.noteId), pageId, title: page.title, noteTitle: met ? extractMeta(met.path, met.content).title.trim() : undefined, parentId: page.parentId, adopt: sync.initial });
        changed.push(step.noteId);
      } else if (step.kind === 'import') {
        created = (await this.importPage(userId, client, sync, page, step.path)) || created;
      }
    }
    if (JSON.stringify(sync.folderPages) !== before) this.store.updateSync(sync);
    return { changed, created };
  }

  /** A new page below a synced folder becomes a note (with its text as the base of later merges) */
  private async importPage(userId: string, client: ConfluenceClient, sync: ConfluenceSyncRecord, page: PageInfo, path: string): Promise<boolean> {
    const full = await client.pageWithBody(page.id);
    if (!full) return false;
    const id = crypto.randomBytes(16).toString('hex');
    const record: ConfluencePageRecord = { ...this.blankRecord(userId, sync.id, id), pageId: page.id, title: full.title, parentId: full.parentId };
    const md = this.toMarkdown(client, sync, record, full.body);
    const content = md;
    // The page keeps its title even when the file name differs (a title with ':' or a twin's number)
    record.noteTitle = baseName(path);
    // Saved first: the note's change event then finds the page and does not create another one
    this.store.savePage({ ...record, pageVersion: full.version, status: 'pending', base: md });
    const now = Date.now();
    const [result] = this.notes.push(userId, [{ id, baseVersion: 0, path, content, deleted: false, createdAt: now, updatedAt: now }]);
    if (result?.status !== 'ok') {
      this.store.deletePage(id);
      return false;
    }
    this.store.savePage({ ...record, pageVersion: full.version, noteVersion: result.version, status: 'ok', lastSyncAt: now, base: md });
    return true;
  }

  /** Markdown of a page: attachments Kladde uploaded point to the Kladde file, others to Confluence */
  private toMarkdown(client: ConfluenceClient, sync: ConfluenceSyncRecord, record: ConfluencePageRecord, body: string): string {
    const files = new Map(Object.entries(record.attachments).map(([fileId, a]) => [a.filename, fileId]));
    return confluenceToMarkdown(body, {
      spaceKey: sync.spaceKey,
      attachmentUrl: (filename) => (files.has(filename) ? `/api/files/${files.get(filename)}` : client.attachmentUrl(record.pageId!, filename)),
    });
  }

  /** "Stop syncing this note": the page stays in Confluence */
  stopNote(userId: string, noteId: string): boolean {
    const record = this.store.page(noteId);
    if (!record || record.userId !== userId) return false;
    const sync = this.store.sync(userId, record.syncId);
    if (sync?.kind === 'note') this.store.deleteSync(userId, sync.id);
    else {
      if (sync && !sync.excluded.includes(noteId)) this.store.updateSync({ ...sync, excluded: [...sync.excluded, noteId] });
      this.store.deletePage(noteId);
    }
    return true;
  }

  stopSync(userId: string, syncId: string): boolean {
    return this.store.deleteSync(userId, syncId);
  }

  noteState(userId: string, noteId: string): ConfluenceNoteState | null {
    const record = this.store.page(noteId);
    if (record && record.userId === userId) return this.toState(record);
    const note = this.ownNotes(userId).find((n) => n.id === noteId);
    const sync = note ? this.syncFor(userId, note, null) : null;
    return sync ? { noteId, syncId: sync.id, pageId: null, pageUrl: null, status: 'pending', error: null, lastSyncAt: null } : null;
  }

  private toState(record: ConfluencePageRecord): ConfluenceNoteState {
    const client = this.client(record.userId);
    return {
      noteId: record.noteId,
      syncId: record.syncId,
      pageId: record.pageId,
      pageUrl: record.pageId && client ? client.pageUrl(record.pageId) : null,
      status: record.status,
      error: record.error,
      lastSyncAt: record.lastSyncAt,
    };
  }

  overview(userId: string): Omit<ConfluenceOverview, 'connection'> {
    const own = this.ownNotes(userId);
    const titles = new Map(own.map((n) => [n.id, extractMeta(n.path, n.content).title]));
    const pages = this.store.pages(userId);
    const client = this.client(userId);
    const syncs: ConfluenceSyncInfo[] = this.store.syncs(userId).map((s) => {
      const mine = pages.filter((p) => p.syncId === s.id);
      const pageId = s.kind === 'folder' ? (s.folderPages[''] ?? null) : (mine[0]?.pageId ?? null);
      const synced = mine.map((p) => p.lastSyncAt ?? 0).filter(Boolean);
      return {
        id: s.id,
        kind: s.kind,
        label: s.kind === 'folder' ? (s.folder ?? '') : (titles.get(s.noteId ?? '') ?? s.noteId ?? ''),
        noteId: s.noteId,
        folder: s.folder,
        spaceKey: s.spaceKey,
        parentId: s.parentId,
        parentTitle: s.parentTitle,
        trashOnDelete: s.trashOnDelete,
        twoWay: s.twoWay,
        mode: s.mode,
        createdAt: s.createdAt,
        pageUrl: pageId && client ? client.pageUrl(pageId) : null,
        notes: mine.length,
        errors: mine.filter((p) => p.status === 'error').length,
        conflicts: mine.filter((p) => p.status === 'conflict').length,
        lastSyncAt: synced.length ? Math.max(...synced) : null,
      };
    });
    const notes: ConfluenceOverview['notes'] = {};
    for (const s of this.store.syncs(userId)) {
      for (const n of own) if ((s.kind === 'note' && s.noteId === n.id) || this.inFolder(s, n)) notes[n.id] = 'pending';
    }
    for (const p of pages) notes[p.noteId] = p.status;
    return { syncs, notes };
  }

  /** After the start: pushes what changed while the server was down (unchanged notes cost no request) */
  catchUp(): void {
    for (const userId of this.store.usersWithAccount()) {
      for (const sync of this.store.syncs(userId)) void this.runSync(userId, sync.id).catch((err) => console.error('Confluence sync failed:', (err as Error).message));
    }
  }

  // ---------------------------------------------------------------- work

  private async syncNoteById(userId: string, noteId: string, force: boolean): Promise<void> {
    const own = this.ownNotes(userId);
    const note = own.find((n) => n.id === noteId);
    const record = this.store.page(noteId);
    if (!note) return;
    const sync = this.syncFor(userId, note, record);
    if (!sync) return;
    if (sync.kind === 'folder' && !this.inFolder(sync, note)) {
      // Moved out of the synced folder
      if (record) await this.dropPage(userId, record, sync.trashOnDelete);
      return;
    }
    await this.syncNote(userId, sync, note, force, own);
  }

  /** Removes the mapping; with `trash` the page goes to the Confluence trash too */
  private async dropPage(userId: string, record: ConfluencePageRecord, trash: boolean): Promise<void> {
    if (trash && record.pageId) {
      const client = this.client(userId);
      try {
        await client?.trashPage(record.pageId);
      } catch (err) {
        console.error('Confluence: page could not be moved to the trash:', (err as Error).message);
      }
    }
    this.store.deletePage(record.noteId);
  }

  /** Page id of a folder (relative to the synced folder), created on demand with its parents (or taken over when one of its name is there) */
  private async folderPage(client: ConfluenceClient, sync: ConfluenceSyncRecord, rel: string): Promise<string | null> {
    const known = sync.folderPages[rel];
    if (known && (await client.page(known))) return known;
    const parent = rel === '' ? sync.parentId : await this.folderPage(client, sync, folderOf(rel));
    const title = lastSegment(rel === '' ? sync.folder! : rel);
    const existing = await this.existingChild(client, sync.spaceKey, parent, title, sync.userId);
    const page = existing ?? (await this.createUnique(client, { spaceKey: sync.spaceKey, parentId: parent, title, body: confluenceFolderBody() }, lastSegment(sync.folder!)));
    sync.folderPages[rel] = page.id;
    this.store.updateSync(sync);
    return page.id;
  }

  /** Titles are unique per space: on a clash the page gets the synced folder's name as a suffix (and a number) */
  private async createUnique(client: ConfluenceClient, input: { spaceKey: string; parentId: string | null; title: string; body: string }, suffix: string) {
    for (let i = 1; ; i++) {
      const title = i === 1 ? input.title : `${input.title} (${suffix}${i > 2 ? ` ${i - 1}` : ''})`;
      try {
        return await client.createPage({ ...input, title });
      } catch (err) {
        if (!(err instanceof ConfluenceError) || err.status !== 400 || !/title/i.test(err.message) || !suffix || i >= 6) throw err;
      }
    }
  }

  private async syncNote(userId: string, sync: ConfluenceSyncRecord, note: SyncedNote, force: boolean, own: SyncedNote[]): Promise<void> {
    const existing = this.store.page(note.id);
    if (existing && existing.syncId !== sync.id) return;
    const record: ConfluencePageRecord = existing ?? this.blankRecord(userId, sync.id, note.id);
    const client = this.client(userId);
    if (!client) return;
    try {
      const parentId =
        sync.kind === 'folder' ? await this.folderPage(client, sync, note.path.slice(sync.folder!.length + 1).includes('/') ? folderOf(note.path.slice(sync.folder!.length + 1)) : '') : sync.parentId;
      // Two-way works on the note's live text; a note with release versioning only sends its released text
      const live = sync.twoWay ? this.notes.fetchNotes(userId, [note.id])[0] : undefined;
      const pullable = !!live && live.content === note.content;
      let remote = record.pageId ? await client.page(record.pageId) : null;
      if (record.pageId && !remote && !force) {
        this.store.savePage({ ...record, status: 'error', error: 'Die Seite wurde in Confluence gelöscht. „Jetzt synchronisieren“ legt sie neu an.' });
        return;
      }

      // ---- what came from Confluence
      if (remote && record.adopt === 'confluence') {
        const full = await client.pageWithBody(remote.id);
        if (full) {
          const md = this.toMarkdown(client, sync, record, full.body);
          // Frontmatter and a heading that repeats the note's title (Confluence shows the title itself) stay
          const fm = FRONTMATTER.exec(note.content)?.[0] ?? '';
          const noteTitle = extractMeta(note.path, note.content).title.trim();
          const h1 = /^# (.+)\n*/.exec(note.content.slice(fm.length));
          const heading = h1 && h1[1].trim() === noteTitle ? `# ${noteTitle}\n\n` : '';
          const version = this.writeNote(userId, note, fm + heading + md);
          if (version === null) throw new ConfluenceError('Die Notiz konnte nicht aktualisiert werden.');
          this.store.savePage({ ...record, adopt: undefined, title: full.title, noteTitle, parentId: full.parentId, pageVersion: full.version, noteVersion: version, status: 'ok', error: null, lastSyncAt: Date.now(), base: md });
          return;
        }
      }
      if (remote && record.adopt === 'kladde') {
        // The note wins the first time: the page's text stays in its Confluence history
        record.adopt = undefined;
        record.pageVersion = remote.version;
        force = true;
      }
      if (remote && remote.version > record.pageVersion && !force) {
        if (!pullable || record.base === undefined) {
          this.store.savePage({ ...record, status: 'conflict', error: 'Die Seite wurde in Confluence geändert. Überschreiben oder die Synchronisierung beenden?' });
          return;
        }
        const full = await client.pageWithBody(remote.id);
        if (!full) return;
        const theirs = this.toMarkdown(client, sync, record, full.body);
        const merged = merge3(record.base, note.content, theirs);
        if (!merged.clean) {
          this.store.savePage({ ...record, status: 'conflict', error: 'Die Notiz wurde in Kladde und in Confluence an derselben Stelle geändert. Kladde-Version behalten oder die Confluence-Version übernehmen?' });
          return;
        }
        const noteChanged = record.noteVersion !== note.version;
        const text = merged.text;
        if (text !== note.content) {
          const version = this.writeNote(userId, note, text);
          if (version === null) throw new ConfluenceError('Die Notiz konnte nicht aktualisiert werden.');
          note = { ...note, content: text, version };
        }
        Object.assign(record, { title: full.title, pageVersion: full.version, base: theirs, noteVersion: noteChanged ? record.noteVersion : note.version, status: 'ok', error: null, lastSyncAt: Date.now() });
        remote = full;
        // Only Confluence changed: both sides hold the same now
        if (!noteChanged) {
          this.store.savePage(record);
          return;
        }
      }
      if (!force && record.status === 'ok' && record.noteVersion === note.version && record.parentId === parentId) return;

      // ---- what goes to Confluence
      const page = this.convert(userId, sync, note, own, record, client);
      const suffix = sync.folder ? lastSegment(sync.folder) : '';
      // Keep a title that got a suffix because of a clash, as long as the note's title did not change
      let title = record.title && record.title !== page.title && record.title.startsWith(`${page.title} (`) ? record.title : page.title;
      // A page keeps its own title (taken over, imported, renamed in Confluence) until the note is renamed in Kladde
      if (record.title && record.noteTitle === page.title) title = record.title;
      if (!remote) {
        // A page of that title below the same parent is taken over instead of getting a twin
        const twin = await this.existingChild(client, sync.spaceKey, parentId, page.title, userId);
        if (twin && !record.pageId) {
          this.store.savePage({ ...record, pageId: twin.id, title: twin.title, noteTitle: page.title, parentId, adopt: sync.initial, status: 'pending' });
          return this.syncNote(userId, sync, note, false, own);
        }
        const created = await this.createUnique(client, { spaceKey: sync.spaceKey, parentId, title: page.title, body: page.body }, suffix);
        record.pageId = created.id;
        record.attachments = {};
        record.labels = [];
        remote = created;
        title = created.title || title;
        // A new page needs its attachments, so the body is written again below
      }
      for (const att of page.attachments) {
        const file = this.files.load(att.fileId);
        if (!file) continue;
        const known = record.attachments[att.fileId];
        if (known && known.filename === att.filename && known.size === file.data.length) continue;
        await client.putAttachment(record.pageId!, att.filename, file.mime, file.data);
        record.attachments[att.fileId] = { filename: att.filename, size: file.data.length };
      }
      const current = (await client.page(record.pageId!)) ?? remote;
      // An existing page linked to a note keeps its place (no ancestors: Confluence leaves the parent as it is)
      const placed = sync.kind === 'note' && sync.mode === 'page' ? null : parentId;
      const update = (t: string) => client.updatePage(record.pageId!, { spaceKey: sync.spaceKey, parentId: placed, title: t, body: page.body, version: current.version + 1 });
      let updated;
      try {
        updated = await update(title);
      } catch (err) {
        // Renamed onto a title that exists in the space
        if (!(err instanceof ConfluenceError) || err.status !== 400 || !/title/i.test(err.message) || !suffix || title !== page.title) throw err;
        updated = await update(`${page.title} (${suffix})`);
      }
      const newLabels = page.labels.filter((l) => !record.labels.includes(l));
      if (newLabels.length) await client.addLabels(record.pageId!, newLabels);
      // Two-way: the base of the next merge is the page as Confluence stored it
      const stored = sync.twoWay ? await client.pageWithBody(record.pageId!) : null;
      this.store.savePage({
        ...record,
        adopt: undefined,
        title: updated.title || page.title,
        noteTitle: page.title,
        parentId,
        pageVersion: stored?.version ?? updated.version,
        noteVersion: note.version,
        status: 'ok',
        error: null,
        lastSyncAt: Date.now(),
        labels: [...new Set([...record.labels, ...page.labels])],
        ...(stored ? { base: this.toMarkdown(client, sync, record, stored.body) } : {}),
      });
    } catch (err) {
      const message = err instanceof ConfluenceError ? err.message : `Synchronisierung fehlgeschlagen (${(err as Error).message}).`;
      this.store.savePage({ ...record, status: 'error', error: message });
    }
  }

  /** Saves a new text of an own note; the new version, or null when it changed in between */
  private writeNote(userId: string, note: SyncedNote, content: string): number | null {
    if (content === note.content) return note.version;
    const [result] = this.notes.push(userId, [{ id: note.id, baseVersion: note.version, path: note.path, content, deleted: false, createdAt: note.createdAt, updatedAt: Date.now() }]);
    return result?.status === 'ok' ? result.version : null;
  }

  private convert(userId: string, sync: ConfluenceSyncRecord, note: SyncedNote, own: SyncedNote[], record: ConfluencePageRecord, client: ConfluenceClient) {
    const ownFiles = record.pageId ? client.attachmentUrl(record.pageId, '') : null;
    const index = new LinkIndex(own);
    const names = new Map<string, string>();
    const used = new Set<string>();
    const dueOf = taskDueOf(this.notes, userId);
    // A remote note's document stays behind the access it is read with: the page only says what the note is
    const content = remoteNoteOf(note.content) ? 'Diese Notiz zeigt ein Dokument aus GitLab/GitHub. / This note shows a document from GitLab/GitHub.\n' : note.content;
    return markdownToConfluence(note.path, content, {
      spaceKey: sync.spaceKey,
      variables: this.notes.variablesOf(userId, folderOf(note.path)),
      pageAttachment: (url) => {
        if (!ownFiles || !url.startsWith(ownFiles)) return null;
        try {
          return decodeURIComponent(url.slice(ownFiles.length)) || null;
        } catch {
          return null;
        }
      },
      linkTitle: (target) => {
        const id = index.resolve(target);
        if (!id || id === note.id) return id === note.id ? record.title || null : null;
        const target_ = this.store.page(id);
        return target_?.pageId && target_.userId === userId && target_.status !== 'error' ? target_.title : null;
      },
      attachment: (url) => {
        const m = FILE_ID_RE.exec(url);
        const meta = m ? this.files.meta(m[1]) : null;
        if (!meta || !/^(image\/|application\/pdf$|audio\/)/.test(meta.mime)) return null;
        let filename = names.get(meta.id);
        if (!filename) {
          filename = meta.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim() || `datei-${meta.id.slice(0, 6)}`;
          if (used.has(filename.toLowerCase())) {
            const dot = filename.lastIndexOf('.');
            filename = dot > 0 ? `${filename.slice(0, dot)}-${meta.id.slice(0, 6)}${filename.slice(dot)}` : `${filename}-${meta.id.slice(0, 6)}`;
          }
          used.add(filename.toLowerCase());
          names.set(meta.id, filename);
        }
        return { fileId: meta.id, filename, mime: meta.mime };
      },
      query: (src) => runQuery(src, own, new Date(), { defaultDue: dueOf }),
    });
  }
}
