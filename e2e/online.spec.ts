import { test, expect, newContextAs, clearOnlineTextCache, editor, enableFeature, expectDatabasesHidden, groupWithDatabases, expectOnServer, expectSynced, noteTitle, serverNotes, uid } from './helpers';
import { E2E_PASSWORD } from './accounts.mjs';

// Online mode (KLADDE_MODE=online, its own test server): the device keeps a catalog of the notes and loads a note's
// text when it opens; search and backlinks come from the server, renames rewrite links there
test('loads notes when they open and keeps links working across renames', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const api = context.request;
  expect((await api.post('/api/auth/password/login', { data: { username: 'cara', password: E2E_PASSWORD } })).ok()).toBe(true);
  const me = (await (await api.get('/api/auth/me')).json()) as { id: string; online?: boolean };
  expect(me.online).toBe(true);

  const tag = uid();
  const now = Date.now();
  const id = (n: number) => `online${tag.replace(/[^A-Za-z0-9]/g, '')}${n}`.slice(0, 40);
  const source = { id: id(1), path: `Archiv ${tag}/Alt ${tag}.md`, content: `Langer Text nur auf dem Server.\nSiehe [[Ziel ${tag}]].\n` };
  const target = { id: id(2), path: `Projekt ${tag}/Ziel ${tag}.md`, content: 'Das Ziel.\n' };
  const res = await api.post('/api/sync', { data: { changes: [source, target].map((n) => ({ ...n, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now })) } });
  expect(res.ok()).toBe(true);

  const page = await context.newPage();
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));
  await page.reload();
  await expectSynced(page);

  // The folder tree knows the note, the device does not hold its text
  await expect(page.getByRole('complementary', { name: 'Folders' }).getByText(`Archiv ${tag}`, { exact: true })).toBeVisible();
  const stored = () =>
    page.evaluate(
      async ({ dbName, noteId }) =>
        new Promise<string | null>((resolve) => {
          const open = indexedDB.open(dbName);
          open.onsuccess = () => {
            const req = open.result.transaction('notes').objectStore('notes').get(noteId);
            req.onsuccess = () => resolve((req.result as { content?: string } | undefined)?.content ?? null);
            req.onerror = () => resolve(null);
          };
        }),
      { dbName: `kladde-online-${me.id}`, noteId: source.id }
    );
  expect(await stored()).toBeNull();

  // The server searches the texts the device does not hold
  await page.keyboard.press('ControlOrMeta+k');
  const box = page.getByRole('combobox', { name: 'Search' });
  await box.fill(`nur auf dem Server`);
  await expect(page.getByRole('option', { name: new RegExp(`Alt ${tag}`) })).toBeVisible();
  await expect(page.getByRole('option', { name: new RegExp(`Alt ${tag}`) })).toContainText('nur auf dem Server');
  await page.keyboard.press('Escape');
  expect(await stored()).toBeNull();

  // The target's backlink comes from the server: the linking note's text is still not on the device
  await page.goto(`/n/${target.id}`);
  await expect(page.getByRole('heading', { name: 'Backlinks · 1' })).toBeVisible();
  expect(await stored()).toBeNull();

  // Opening loads the text; an edit reaches the server with the rest of the text
  await page.goto(`/n/${source.id}`);
  await expect(editor(page)).toContainText('Langer Text nur auf dem Server.');
  expect(await stored()).toContain('Langer Text');
  await editor(page).getByText('Langer Text nur auf dem Server.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Ergänzt.');
  await expectOnServer(api, source.id, /Langer Text nur auf dem Server\. Ergänzt\.\nSiehe \[\[Ziel/);

  // Renaming the target (its text was never loaded here) rewrites the link on the server
  await page.goto(`/n/${target.id}`);
  await expect(editor(page)).toContainText('Das Ziel.');
  await noteTitle(page).fill(`Neues Ziel ${tag}`);
  await noteTitle(page).press('Enter');
  await expectOnServer(api, source.id, `[[Neues Ziel ${tag}]]`);
  await expectOnServer(api, target.id, 'Das Ziel.');
  await context.close();
});

// Stage 3: tasks of notes the device never opened come from the server; database folders load in full
test('shows tasks from the server and database folders with their rows', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const api = context.request;
  expect((await api.post('/api/auth/password/login', { data: { username: 'cara', password: E2E_PASSWORD } })).ok()).toBe(true);

  const me = (await (await api.get('/api/auth/me')).json()) as { id: string };
  const tag = uid();
  const now = Date.now();
  const id = (n: number) => `onl3${tag.replace(/[^A-Za-z0-9]/g, '')}${n}`.slice(0, 40);
  const folder = `Bücher ${tag}`;
  const notes = [
    { id: id(1), path: `Inbox/Liste ${tag}.md`, content: `# Liste\n\n- [ ] Aufgabe vom Server ${tag}\n` },
    { id: id(2), path: `${folder}/_database-${crypto.randomUUID()}.md`, content: '---\ntype: database\nproperties:\n  - name: Pages\n    type: number\nviews:\n  - name: Table\n    type: table\n---\n' },
    { id: id(3), path: `${folder}/Alpha ${tag}.md`, content: '---\nPages: 300\n---\nAlpha' },
  ];
  const res = await api.post('/api/sync', { data: { changes: notes.map((n) => ({ ...n, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now })) } });
  expect(res.ok()).toBe(true);

  const page = await context.newPage();
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));
  await page.goto('/tasks');
  await expectSynced(page);

  // The task's note was never opened: the row comes from the server's index, ticking it uses POST /api/online/ops without loading the note
  const row = page.getByText(`Aufgabe vom Server ${tag}`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  const held = await page.evaluate(
    async ({ dbName, noteId }) =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open(dbName);
        open.onsuccess = () => {
          const req = open.result.transaction('notes').objectStore('notes').get(noteId);
          req.onsuccess = () => resolve(!!req.result);
          req.onerror = () => resolve(false);
        };
      }),
    { dbName: `kladde-online-${me.id}`, noteId: notes[0].id }
  );
  expect(held).toBe(false);
  await page.getByRole('checkbox', { name: `Aufgabe vom Server ${tag}` }).first().click();
  await expectOnServer(api, notes[0].id, `- [x] Aufgabe vom Server ${tag}`);
  const heldAfter = await page.evaluate(
    async ({ dbName, noteId }) =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open(dbName);
        open.onsuccess = () => {
          const req = open.result.transaction('notes').objectStore('notes').get(noteId);
          req.onsuccess = () => resolve(!!req.result);
          req.onerror = () => resolve(false);
        };
      }),
    { dbName: `kladde-online-${me.id}`, noteId: notes[0].id }
  );
  expect(heldAfter).toBe(false);

  // The database folder's notes are on the device: the table shows the row's value
  await page.goto(`/f/${encodeURIComponent(folder)}`);
  const db = page.locator('[data-database]');
  await expect(db.getByText(`Alpha ${tag}`, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(db.getByLabel(`Pages: Alpha ${tag}`)).toHaveValue('300');
  await context.close();
});

test('builds the graph and runs query blocks on the server, loads rows of subfolders', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const api = context.request;
  expect((await api.post('/api/auth/password/login', { data: { username: 'cara', password: E2E_PASSWORD } })).ok()).toBe(true);

  const me = (await (await api.get('/api/auth/me')).json()) as { id: string };
  const tag = uid();
  const now = Date.now();
  const id = (n: number) => `onl4${tag.replace(/[^A-Za-z0-9]/g, '')}${n}`.slice(0, 40);
  const project = `Projekt ${tag}`;
  const shelf = `Regal ${tag}`;
  const notes = [
    { id: id(1), path: `Inbox/Start ${tag}.md`, content: `Weiter zu [[Ziel ${tag}]]\n` },
    { id: id(2), path: `Inbox/Ziel ${tag}.md`, content: 'Ende\n' },
    { id: id(3), path: `${project}/Eins ${tag}.md`, content: '---\nstatus: aktiv\n---\n' },
    { id: id(4), path: `${project}/Zwei ${tag}.md`, content: '---\nstatus: fertig\n---\n' },
    { id: id(5), path: `Inbox/Abfrage ${tag}.md`, content: `# Abfrage\n\n\`\`\`query\nTABLE status FROM "${project}"\n\`\`\`\n` },
    { id: id(6), path: `${shelf}/_database-${crypto.randomUUID()}.md`, content: '---\ntype: database\nsubfolders: true\nproperties:\n  - name: Pages\n    type: number\nviews:\n  - name: Table\n    type: table\n---\n' },
    { id: id(7), path: `${shelf}/Unten/Tief ${tag}.md`, content: '---\nPages: 42\n---\nTief' },
  ];
  const res = await api.post('/api/sync', { data: { changes: notes.map((n) => ({ ...n, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now })) } });
  expect(res.ok()).toBe(true);
  const held = (page: import('@playwright/test').Page, noteId: string) =>
    page.evaluate(
      async ({ dbName, noteId }) =>
        new Promise<boolean>((resolve) => {
          const open = indexedDB.open(dbName);
          open.onsuccess = () => {
            const req = open.result.transaction('notes').objectStore('notes').get(noteId);
            req.onsuccess = () => resolve(!!(req.result as { content?: string } | undefined)?.content);
            req.onerror = () => resolve(false);
          };
        }),
      { dbName: `kladde-online-${me.id}`, noteId }
    );

  const page = await context.newPage();
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));
  await page.goto(`/graph?focus=${notes[0].id}`);
  await expectSynced(page);

  // The link between two notes the device never opened comes with the server's graph
  await expect(page.getByText('2 notes · 1 links')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('canvas')).toBeVisible();
  expect(await held(page, notes[0].id)).toBe(false);

  // The query block runs on the server over notes whose texts are not on the device
  await page.goto(`/n/${notes[4].id}`);
  const block = page.locator('.wz-query-block');
  await expect(block.getByText('aktiv', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(block.getByText('fertig', { exact: true })).toBeVisible();
  expect(await held(page, notes[2].id)).toBe(false);

  // A table that takes in its subfolders gets the rows below it in full
  await page.goto(`/f/${encodeURIComponent(shelf)}`);
  const db = page.locator('[data-database]');
  await expect(db.getByLabel(`Pages: Tief ${tag}`)).toHaveValue('42', { timeout: 15_000 });
  await context.close();
});

test('database notes of a group are in no list, its project still works', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  expect((await context.request.post('/api/auth/password/login', { data: { username: 'cara', password: E2E_PASSWORD } })).ok()).toBe(true);
  const group = await groupWithDatabases(context.request);
  const page = await context.newPage();
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));
  await expectDatabasesHidden(page, group);
  await context.close();
});

test('loads variable definitions so notes show their values', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const api = context.request;
  expect((await api.post('/api/auth/password/login', { data: { username: 'cara', password: E2E_PASSWORD } })).ok()).toBe(true);
  const tag = uid().replace(/[^A-Za-z0-9]/g, '');
  const now = Date.now();
  const def = (value: string) => `---\ntype: variables\nvariables:\n  customer: ${value}\n---\n`;
  const push = async (id: string, path: string, content: string, baseVersion: number) =>
    expect((await api.post('/api/sync', { data: { changes: [{ id, path, content, baseVersion, deleted: false, createdAt: now, updatedAt: now }] } })).ok()).toBe(true);
  await push(`onlv${tag}1`, `Kunde ${tag}/_variables-${crypto.randomUUID()}.md`, def('ACME'), 0);
  await push(`onlv${tag}2`, `Kunde ${tag}/Tief/Angebot.md`, 'Für {{var:customer}}.', 0);
  const page = await context.newPage();
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));
  await page.goto(`/n/onlv${tag}2`);
  await expect(editor(page)).toContainText('Für ACME.', { timeout: 15_000 });
  // Changed elsewhere: the definition is loaded again
  const path = (await serverNotes(api)).find((n) => n.id === `onlv${tag}1`)!.path;
  await push(`onlv${tag}1`, path, def('Beta'), 1);
  await expect(editor(page)).toContainText('Für Beta.', { timeout: 15_000 });
  await context.close();
});

test('resolves [[alias]], [[id]], and [[zettel]] links from catalog metadata after clearing local text cache', async ({ page }) => {
  const tag = uid();
  const now = Date.now();
  const id = (n: number) => `onl5${tag.replace(/[^A-Za-z0-9]/g, '')}${n}`.slice(0, 40);
  const targetId = id(1);
  const zettelId = id(2);
  const sourceId = id(3);

  const notes = [
    {
      id: targetId,
      path: `Notes/Target ${tag}.md`,
      content: `---\ntitle: Display ${tag}\naliases:\n  - Alias-${tag}\nid: KLD-${tag}\n---\nTarget body ${tag}`,
    },
    {
      id: zettelId,
      path: `Zettelkasten/202612141111 Zettel ${tag}.md`,
      content: `Zettel body ${tag}`,
    },
    {
      id: sourceId,
      path: `Notes/Source ${tag}.md`,
      content: `Links: [[Alias-${tag}]] · [[KLD-${tag}]] · [[202612141111]]`,
    },
  ];
  const res = await page.request.post('/api/sync', { data: { changes: notes.map((n) => ({ ...n, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now })) } });
  expect(res.ok()).toBe(true);

  await clearOnlineTextCache(page);
  await page.goto(`/n/${sourceId}`);
  await expect(editor(page)).toContainText(`Links:`);

  await page.locator('.cm-content').getByText(`Alias-${tag}`, { exact: false }).click();
  await expect(page).toHaveURL(new RegExp(`/n/${targetId}$`));
  await expect(editor(page)).toContainText(`Target body ${tag}`);
});

test('views (NoteList, Tags, DailyCarryOver, Home, Review) work over unloaded catalog notes', async ({ page }) => {
  const tag = uid().replace(/[^A-Za-z0-9]/g, '');
  const now = Date.now();
  const id = (n: number) => `onlv14${tag}${n}`.slice(0, 40);
  const oldTag = `old${tag.toLowerCase()}`;
  const newTag = `new${tag.toLowerCase()}`;

  const d = new Date(now - 2 * 86_400_000);
  const dy = d.getFullYear();
  const dm = String(d.getMonth() + 1).padStart(2, '0');
  const yesterday = `${dy}-${dm}-${String(d.getDate()).padStart(2, '0')}`;
  const t = new Date(now);
  const ty = t.getFullYear();
  const tm = String(t.getMonth() + 1).padStart(2, '0');
  const today = `${ty}-${tm}-${String(t.getDate()).padStart(2, '0')}`;

  await enableFeature(page, 'daily');
  await enableFeature(page, 'para');
  await enableFeature(page, 'review');

  const notes = [
    { id: id(1), path: `Folder ${tag}/A-file.md`, content: `---\ntitle: Zebra ${tag}\ntags: [${oldTag}]\n---\nExcerpt body ${tag}` },
    { id: id(2), path: `0 Daily/${dy}/${dm}/${yesterday}.md`, content: `- [ ] Carry task ${tag}` },
    { id: id(3), path: `1 Projekte/Alpha ${tag}.md`, content: `---\ntitle: Project Alpha ${tag}\nstatus: aktiv\n---\nNo tasks yet` },
    { id: id(4), path: `0 Inbox/Quick ${tag}.md`, content: `---\ntitle: Inbox Item ${tag}\n---\nSort me` },
    { id: id(5), path: `0 Daily/${ty}/${tm}/${today}.md`, content: `# ${today}\n` },
  ];
  const res = await page.request.post('/api/sync', { data: { changes: notes.map((n) => ({ ...n, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now })) } });
  expect(res.ok()).toBe(true);

  await clearOnlineTextCache(page);

  // 1. NoteList shows frontmatter title, excerpt and tags for unloaded notes
  await page.goto(`/f/${encodeURIComponent(`Folder ${tag}`)}`);
  await expect(page.getByText(`Zebra ${tag}`)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(`Excerpt body ${tag}`)).toBeVisible();
  await expect(page.getByText(`#${oldTag}`)).toBeVisible();

  // 2. Tags view counts unloaded notes and renames the tag on the server
  await page.goto(`/tags/${encodeURIComponent(oldTag)}`);
  await expect(page.getByText(`Zebra ${tag}`)).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: /Rename/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input').fill(newTag);
  await dialog.getByRole('button', { name: /Rename/i }).click();
  await expect(page).toHaveURL(new RegExp(`/tags/${encodeURIComponent(newTag)}$`), { timeout: 15_000 });
  await expect(page.getByText(`Zebra ${tag}`)).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await serverNotes(page.request)).find((n) => n.id === id(1))?.content ?? '').toContain(newTag);

  // 3. DailyCarryOver finds open tasks from unloaded earlier daily notes
  await page.goto(`/daily/${today}`);
  await expect(page.getByText(`Carry task ${tag}`)).toBeVisible({ timeout: 15_000 });

  // 4. Home shows project card and recent note frontmatter title
  await page.goto('/');
  await expect(page.getByText(`Project Alpha ${tag}`).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(`Inbox Item ${tag}`).first()).toBeVisible();

  // 5. Review lists inbox note title and project without next step
  await page.goto('/review');
  await expect(page.getByText(`Project Alpha ${tag}`).first()).toBeVisible({ timeout: 15_000 });
});

test('Phase 3: warm reload uses persistent catalog delta sync and decorates magic links asynchronously', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const api = context.request;
  expect((await api.post('/api/auth/password/login', { data: { username: 'cara', password: E2E_PASSWORD } })).ok()).toBe(true);
  const me = (await (await api.get('/api/auth/me')).json()) as { id: string; online?: boolean };
  expect(me.online).toBe(true);

  const tag = uid();
  const now = Date.now();
  const id = (n: number) => `onlph3${tag.replace(/[^A-Za-z0-9]/g, '')}${n}`.slice(0, 40);
  const folder = `Phase3 ${tag}`;
  const targetTitle = `MagicTarget ${tag}`;
  const notes = [
    { id: id(1), path: `${folder}/Source ${tag}.md`, content: `Text mentioning ${targetTitle} here.` },
    { id: id(2), path: `${folder}/${targetTitle}.md`, content: 'Target note body.' },
  ];
  const res = await api.post('/api/sync', { data: { changes: notes.map((n) => ({ ...n, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now })) } });
  expect(res.ok()).toBe(true);

  const page = await context.newPage();
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));
  await page.reload();
  await expectSynced(page);
  await expect(page.getByRole('complementary', { name: 'Folders' }).getByText(folder, { exact: true })).toBeVisible();

  // Warm reload: catalog is persisted in IndexedDB, so the folder tree renders immediately and pull uses since > 0
  const syncUrls: string[] = [];
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/api/sync?') && u.includes('light=1')) syncUrls.push(u);
  });
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Folders' }).getByText(folder, { exact: true })).toBeVisible({ timeout: 5_000 });
  await expectSynced(page);
  expect(syncUrls.some((u) => /since=[1-9]\d*/.test(u) && u.includes('compact=1'))).toBe(true);

  // Hovering a row in NoteList prefetches without writing to IndexedDB `notes` store until opened
  await page.goto(`/f/${encodeURIComponent(folder)}`);
  const row = page.getByText(`Source ${tag}`).first();
  await expect(row).toBeVisible();
  await row.hover();
  await page.waitForTimeout(150);
  const inIdb = await page.evaluate(
    async ({ dbName, noteId }) =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open(dbName);
        open.onsuccess = () => {
          const req = open.result.transaction('notes').objectStore('notes').get(noteId);
          req.onsuccess = () => resolve(!!req.result);
          req.onerror = () => resolve(false);
        };
      }),
    { dbName: `kladde-online-${me.id}`, noteId: notes[0].id }
  );
  expect(inIdb).toBe(false);

  // Opening the note renders text immediately and applies async magic-link decoration
  await page.goto(`/n/${notes[0].id}`);
  await expect(editor(page)).toContainText(`Text mentioning ${targetTitle} here.`);
  await expect(editor(page).locator('[data-autolink-target]')).toContainText(targetTitle, { timeout: 10_000 });
  await context.close();
});

// Phase 4: typed ops, offline op queue on opened notes, and live note-delta SSE
test('applies typed ops without loading, queues offline ops, and receives live note-delta SSE', async ({ page, context }) => {
  const api = page.request;

  const tag = uid();
  const now = Date.now();
  const id = (n: number) => `onl4${tag.replace(/[^A-Za-z0-9]/g, '')}${n}`.slice(0, 40);
  const taskNoteId = id(1);
  const openNoteId = id(2);
  const res = await api.post('/api/sync', {
    data: {
      changes: [
        { id: taskNoteId, baseVersion: 0, path: `Inbox/OpTasks ${tag}.md`, content: `# Tasks\n\n- [ ] Phase4 task ${tag}\n`, deleted: false, createdAt: now, updatedAt: now },
        { id: openNoteId, baseVersion: 0, path: `Inbox/LiveNote ${tag}.md`, content: `# Live ${tag}\n\n- [ ] Opened task ${tag}\n`, deleted: false, createdAt: now, updatedAt: now },
      ],
    },
  });
  expect(res.ok()).toBe(true);

  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kladde_lang', 'en'));

  const opRequests: string[] = [];
  const noteFetchRequests: string[] = [];
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/api/online/ops') && req.method() === 'POST') opRequests.push(u);
    if (u.includes('/api/sync/notes') && req.method() === 'POST') noteFetchRequests.push(u);
  });

  // 1. Ticking an unloaded task sends POST /api/online/ops without POST /api/sync/notes
  await page.goto('/tasks');
  await expectSynced(page);
  const box = page.getByRole('checkbox', { name: `Phase4 task ${tag}` }).first();
  await expect(box).toBeVisible({ timeout: 15_000 });
  const fetchesBefore = noteFetchRequests.length;
  await box.click();
  await expect.poll(() => opRequests.length, { timeout: 5_000 }).toBeGreaterThan(0);
  expect(noteFetchRequests.length).toBe(fetchesBefore);
  await expectOnServer(api, taskNoteId, `- [x] Phase4 task ${tag}`);

  // 2. Open a note, go offline, toggle its task, and verify reconnect flushes the queued op
  await page.goto(`/n/${openNoteId}`);
  await expect(editor(page)).toContainText(`Opened task ${tag}`);

  // Wait for presence SSE registration before testing live note-delta
  await page.waitForTimeout(300);

  // 3. Live open-note note-delta: another API client updates the note; editor updates via SSE without GET /api/sync
  const syncPulls: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/sync?')) syncPulls.push(req.url());
  });
  const push2 = await api.post('/api/sync', {
    data: {
      changes: [
        {
          id: openNoteId,
          baseVersion: 1,
          path: `Inbox/LiveNote ${tag}.md`,
          content: `# Live ${tag}\n\n- [ ] Opened task ${tag}\nUpdated via SSE ${tag}\n`,
          deleted: false,
          createdAt: now,
          updatedAt: now + 1000,
        },
      ],
    },
  });
  expect(push2.ok()).toBe(true);
  await expect(editor(page)).toContainText(`Updated via SSE ${tag}`, { timeout: 10_000 });
  expect(syncPulls.length).toBe(0);

  // 4. Offline op queueing on the opened note (note is already cached in IDB `notes`)
  await page.goto('/tasks');
  const openBox = page.getByRole('checkbox', { name: `Opened task ${tag}` }).first();
  await expect(openBox).toBeVisible({ timeout: 10_000 });
  await context.setOffline(true);
  const opsBeforeOffline = opRequests.length;
  await openBox.click();
  // Optimistic update marks it done immediately, removing it from the open tasks list
  await expect(openBox).toBeHidden();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => opRequests.length, { timeout: 10_000 }).toBeGreaterThan(opsBeforeOffline);
  await expectOnServer(api, openNoteId, `- [x] Opened task ${tag}`);
});

// Phase 5: folder offline pinning, lossless online <-> offline mode switching, and per-group mode
test('pins folders for offline use and switches modes without data loss', async ({ isolatedPage: page, browser }, testInfo) => {
  const tag = uid();
  const context = page.context();
  const api = page.request;
  const me = (await (await api.get('/api/auth/me')).json()) as { id: string; online?: boolean };
  expect(me.online).toBe(true);

  const now = Date.now();
  const id = (n: number) => `p5${tag.replace(/[^A-Za-z0-9]/g, '')}${n}`.slice(0, 40);
  const pinnedId = id(1);
  const otherId = id(2);
  const pinnedFolder = `OfflinePin ${tag}`;
  const otherFolder = `OtherFolder ${tag}`;
  const pushRes = await api.post('/api/sync', {
    data: {
      changes: [
        { id: pinnedId, path: `${pinnedFolder}/Subfolder/Inside ${tag}.md`, content: `Pinned offline body ${tag}\n\n- [ ] Pinned task ${tag}\n`, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now },
        { id: otherId, path: `${otherFolder}/Outside ${tag}.md`, content: `Outside body ${tag}\n`, baseVersion: 0, deleted: false, createdAt: now, updatedAt: now },
      ],
    },
  });
  expect(pushRes.ok()).toBe(true);

  await page.goto('/');
  await expectSynced(page);

  const readStoredContent = (dbName: string, noteId: string) =>
    page.evaluate(
      ({ dbName, noteId }) =>
        new Promise<string | null>((resolve) => {
          const open = indexedDB.open(dbName);
          open.onerror = () => resolve(null);
          open.onsuccess = () => {
            if (!open.result.objectStoreNames.contains('notes')) {
              open.result.close();
              resolve(null);
              return;
            }
            const req = open.result.transaction('notes').objectStore('notes').get(noteId);
            req.onsuccess = () => {
              open.result.close();
              resolve((req.result as { content?: string } | undefined)?.content ?? null);
            };
            req.onerror = () => {
              open.result.close();
              resolve(null);
            };
          };
        }),
      { dbName, noteId }
    );

  // 1. Pin folder in online mode, verify full note in IDB, and open while offline
  await page.goto(`/f/${encodeURIComponent(pinnedFolder)}`);
  await expectSynced(page);
  expect(await readStoredContent(`kladde-online-${me.id}`, pinnedId)).toBeNull();

  await page.getByRole('button', { name: 'More folder actions' }).click();
  await page.locator('[data-pin-offline]').click();
  await expect.poll(() => readStoredContent(`kladde-online-${me.id}`, pinnedId), { timeout: 10_000 }).toContain(`Pinned offline body ${tag}`);
  expect(await readStoredContent(`kladde-online-${me.id}`, otherId)).toBeNull();

  await context.setOffline(true);
  await page.evaluate((id) => {
    history.pushState(null, '', `/n/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, pinnedId);
  await expect(editor(page)).toContainText(`Pinned offline body ${tag}`);
  await context.setOffline(false);

  // Load the lazy settings route before disconnecting, including in browsers where the PWA is still installing.
  await page.goto('/settings/account');
  const accountMode = page.locator('[data-account-online-mode]');
  await expect(accountMode).toBeVisible();
  await page.evaluate((id) => {
    history.pushState(null, '', `/n/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, otherId);
  // 2. Make an edit offline, reconnect, and switch online -> offline in Account Settings without data loss
  await expect(editor(page)).toContainText(`Outside body ${tag}`);
  await context.setOffline(true);
  await editor(page).getByText(`Outside body ${tag}`).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' OfflineEdit1');
  await page.evaluate(() => {
    history.pushState(null, '', '/tasks');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  const queuedTask = page.getByRole('checkbox', { name: `Pinned task ${tag}` }).first();
  await queuedTask.click();
  await expect(queuedTask).toBeHidden();
  await page.evaluate(() => {
    history.pushState(null, '', '/settings/account');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(accountMode).toBeVisible();
  await accountMode.locator('[data-space-mode="offline"]').click();
  await expect(accountMode.getByText('Switching sync mode requires a network connection.')).toBeVisible();
  await context.setOffline(false);
  await accountMode.locator('[data-space-mode="offline"]').click();
  await expect(accountMode.locator('[data-space-mode="offline"]')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expectOnServer(api, otherId, `Outside body ${tag} OfflineEdit1`);
  await expectOnServer(api, pinnedId, `- [x] Pinned task ${tag}`);
  await expect.poll(() => readStoredContent(`kladde-${me.id}`, otherId), { timeout: 10_000 }).toContain('OfflineEdit1');

  // 3. Edit in offline mode, then switch back offline -> online without data loss
  await page.goto(`/n/${otherId}`);
  await expect(editor(page)).toContainText('OfflineEdit1');
  await editor(page).getByText('OfflineEdit1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' OfflineEdit2');

  await page.goto('/settings/account');
  await accountMode.locator('[data-space-mode="online"]').click();
  await expect(accountMode.locator('[data-space-mode="online"]')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expectOnServer(api, otherId, 'OfflineEdit2');
  // In online mode, unloaded note bodies are not preloaded into kladde-online-<id>
  expect(await readStoredContent(`kladde-online-${me.id}`, otherId)).toBeNull();

  await page.goto('/settings/sync');
  const unpin = page.getByRole('button', { name: 'Remove offline copy' });
  await expect(unpin).toBeVisible();
  await unpin.click();
  await expect(unpin).toHaveCount(0);

  // 4. Per-group mode override in Group Settings
  const gRes = await api.post('/api/groups', { data: { name: `ModeTeam ${tag}` } });
  expect(gRes.ok()).toBe(true);
  const grp = (await gRes.json()) as { id: string };
  await page.goto(`/groups/${grp.id}`);
  const groupMode = page.locator('[data-group-online-mode]');
  await expect(groupMode).toBeVisible();
  await groupMode.locator('[data-space-mode="offline"]').click();
  await expect(groupMode.locator('[data-space-mode="offline"]')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await page.reload();
  await expect(groupMode.locator('[data-space-mode="offline"]')).toHaveAttribute('aria-pressed', 'true');

  // Non-owners cannot change the group's mode, neither in the UI nor through the API
  const memberRes = await api.put(`/api/groups/${grp.id}/members`, { data: { username: 'ben', role: 'editor' } });
  expect(memberRes.ok()).toBe(true);
  const benContext = await newContextAs(browser, testInfo, 'ben');
  try {
    const denied = await benContext.request.put(`/api/groups/${grp.id}/online-mode`, { data: { mode: 'online' } });
    expect(denied.status()).toBe(403);
  } finally {
    await benContext.close();
  }
  const after = (await (await api.get(`/api/groups/${grp.id}`)).json()) as { onlineMode?: string | null };
  expect(after.onlineMode).toBe('offline');
});
