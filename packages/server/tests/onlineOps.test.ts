import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import type { CatalogDeltaEvent, NoteDeltaEvent, OnlineOpResult, TaskDeltaEvent } from '@kladde/shared';
import { createKladdeApp } from '../src/app';
import { openDatabase } from '../src/db';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-online-ops-'));
const dbPath = path.join(dataDir, 'kladde.sqlite');

function makeApp(online = true) {
  return createKladdeApp({
    db: openDatabase(online ? dbPath : ':memory:'),
    dataDir: online ? dataDir : fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-offline-ops-')),
    env: {
      DATA_KEY: crypto.randomBytes(32).toString('base64'),
      ...(online ? { KLADDE_MODE: 'online' } : {}),
    },
    standalone: false,
    isProduction: false,
    publicUrl: null,
    trustProxy: false,
    dbPath: online ? dbPath : ':memory:',
  });
}

interface SseEvent {
  event: string;
  data: unknown;
}

async function openSse(base: string, cookie: string, clientId: string) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/events?client=${encodeURIComponent(clientId)}`, {
    headers: { Cookie: cookie },
    signal: ctrl.signal,
  });
  expect(res.status).toBe(200);
  const events: SseEvent[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (;;) {
          const sep = buf.indexOf('\n\n');
          if (sep < 0) break;
          const chunk = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let ev = 'message';
          const dataLines: string[] = [];
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length) {
            try {
              events.push({ event: ev, data: JSON.parse(dataLines.join('\n')) });
            } catch {
              // ignore non-json
            }
          }
        }
      }
    } catch {
      // aborted on close
    }
  })();

  const waitFor = async <T = unknown>(name: string, pred: (data: T) => boolean = () => true, timeoutMs = 2000): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const hit = events.find((e) => e.event === name && pred(e.data as T));
      if (hit) return hit.data as T;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for SSE ${name}. Got: ${events.map((e) => e.event).join(', ')}`);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  await waitFor('hello');
  return {
    events,
    waitFor,
    close: () => {
      ctrl.abort();
      void pump;
    },
  };
}

describe('POST /api/online/ops & delta SSE', () => {
  const ctx = makeApp(true);
  let server: Server;
  let base = '';
  let annaId = '';
  let benId = '';
  let carlId = '';
  let annaCookie = '';
  let benCookie = '';
  let carlCookie = '';

  const req = (method: string, cookie: string, urlPath: string, body: unknown) =>
    fetch(`${base}${urlPath}`, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(body),
    });

  const post = (cookie: string, urlPath: string, body: unknown) => req('POST', cookie, urlPath, body);
  const put = (cookie: string, urlPath: string, body: unknown) => req('PUT', cookie, urlPath, body);

  beforeAll(async () => {
    server = ctx.app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const anna = ctx.users.createUser('anna');
    const ben = ctx.users.createUser('ben');
    const carl = ctx.users.createUser('carl');
    annaId = anna.id;
    benId = ben.id;
    carlId = carl.id;
    annaCookie = `kladde_session=${ctx.users.createSession(annaId)}`;
    benCookie = `kladde_session=${ctx.users.createSession(benId)}`;
    carlCookie = `kladde_session=${ctx.users.createSession(carlId)}`;
  });

  afterAll(async () => {
    await ctx.spaces?.close();
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('still accepts queued operations when no space is online, but never for unknown notes', async () => {
    const off = makeApp(false);
    const offSrv = off.app.listen(0);
    await new Promise((r) => offSrv.once('listening', r));
    const offBase = `http://127.0.0.1:${(offSrv.address() as AddressInfo).port}`;
    const u = off.users.createUser('offuser');
    const c = `kladde_session=${off.users.createSession(u.id)}`;
    const headers = { Cookie: c, 'Content-Type': 'application/json', Origin: offBase };
    const operation = () => fetch(`${offBase}/api/online/ops`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'task.toggle', noteId: 'note-1234', line: 0, text: 'x' }),
    });
    try {
      const replay = await operation();
      expect(replay.status).toBe(200);
      expect((await replay.json()).status).not.toBe('ok');
      const mode = await fetch(`${offBase}/api/me/online-mode`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ mode: 'online' }),
      });
      expect(mode.status).toBe(200);
      expect((await operation()).status).toBe(200);
    } finally {
      await off.spaces?.close();
      offSrv.close();
    }
  });

  it('handles task.toggle with line-shift fallback and conflict detection', async () => {
    const now = Date.now();
    await post(annaCookie, '/api/sync', {
      changes: [
        {
          id: 'note-tasks-1',
          baseVersion: 0,
          path: 'Inbox/Tasks.md',
          content: '# Tasks\n\n- [ ] First task\n- [ ] Second task\n',
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    // Exact match
    const r1 = await post(annaCookie, '/api/online/ops', {
      kind: 'task.toggle',
      noteId: 'note-tasks-1',
      line: 2,
      text: 'First task',
    });
    expect(r1.status).toBe(200);
    const d1 = (await r1.json()) as OnlineOpResult & { results: OnlineOpResult[] };
    expect(d1.status).toBe('ok');
    if (d1.status === 'ok' && d1.kind !== 'tag.rename') {
      expect(d1.version).toBe(2);
      expect(d1.tasks?.[0][1]).toBe('done');
    }

    // Concurrent edit inserts two lines above Second task (line 3 -> line 5)
    await post(annaCookie, '/api/sync', {
      changes: [
        {
          id: 'note-tasks-1',
          baseVersion: 2,
          path: 'Inbox/Tasks.md',
          content: '# Tasks\nExtra 1\nExtra 2\n\n- [x] First task\n- [ ] Second task\n',
          deleted: false,
          createdAt: now,
          updatedAt: now + 10,
        },
      ],
    });

    const r2 = await post(annaCookie, '/api/online/ops', {
      kind: 'task.toggle',
      noteId: 'note-tasks-1',
      line: 3,
      text: 'Second task',
    });
    const d2 = (await r2.json()) as OnlineOpResult;
    expect(d2.status).toBe('ok');
    if (d2.status === 'ok' && d2.kind !== 'tag.rename') {
      expect(d2.version).toBe(4);
      expect(d2.tasks?.find((t) => t[2] === 'Second task')?.[1]).toBe('done');
    }

    // Conflict when task text does not exist
    const r3 = await post(annaCookie, '/api/online/ops', {
      kind: 'task.toggle',
      noteId: 'note-tasks-1',
      line: 3,
      text: 'Deleted task',
    });
    const d3 = (await r3.json()) as OnlineOpResult;
    expect(d3.status).toBe('conflict');
    if (d3.status === 'conflict') {
      expect(d3.serverVersion).toBe(4);
    }
  });

  it('enforces workflow transitions on ticket.set and resolves schema types on db.setCell', async () => {
    const now = Date.now();
    await post(annaCookie, '/api/sync', {
      changes: [
        {
          id: 'proj-db-1',
          baseVersion: 0,
          path: 'Work/_database-11111111.md',
          content: [
            '---',
            'type: database',
            'properties:',
            '  - name: Pages',
            '    type: number',
            'project:',
            '  key: WORK',
            '  workflow: [open, doing, done]',
            '  transitions:',
            '    - from: open',
            '      to: [doing]',
            '    - from: doing',
            '      to: [done]',
            '---',
          ].join('\n'),
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'ticket-1',
          baseVersion: 0,
          path: 'Work/WORK-1.md',
          content: '---\ntype: ticket\nid: WORK-1\nstatus: open\nPages: 10\n---\nDetails\n',
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    // Disallowed transition open -> done is undone by applyWorkflow
    const bad = await post(annaCookie, '/api/online/ops', {
      kind: 'ticket.set',
      noteId: 'ticket-1',
      fields: { status: 'done' },
    });
    const badRes = (await bad.json()) as OnlineOpResult;
    expect(badRes.status).toBe('ok');
    if (badRes.status === 'ok' && badRes.kind !== 'tag.rename') {
      expect(badRes.rejectedStatus).toBe('done');
      expect(badRes.content).toContain('status: open');
    }

    // Allowed transition open -> doing
    const good = await post(annaCookie, '/api/online/ops', {
      kind: 'ticket.set',
      noteId: 'ticket-1',
      fields: { status: 'doing' },
    });
    const goodRes = (await good.json()) as OnlineOpResult;
    expect(goodRes.status).toBe('ok');
    if (goodRes.status === 'ok' && goodRes.kind !== 'tag.rename') {
      expect(goodRes.rejectedStatus).toBeUndefined();
      expect(goodRes.meta.status).toBe('doing');
    }

    // db.setCell uses number type from _database schema
    const cell = await post(annaCookie, '/api/online/ops', {
      kind: 'db.setCell',
      noteId: 'ticket-1',
      property: 'Pages',
      value: 250,
    });
    const cellRes = (await cell.json()) as OnlineOpResult;
    expect(cellRes.status).toBe('ok');

    // frontmatter.set and tag.rename
    const fm = await post(annaCookie, '/api/online/ops', {
      kind: 'frontmatter.set',
      noteId: 'ticket-1',
      updates: { tags: 'oldtag' },
    });
    expect(((await fm.json()) as OnlineOpResult).status).toBe('ok');

    const tagRes = await post(annaCookie, '/api/online/ops', {
      kind: 'tag.rename',
      from: 'oldtag',
      to: 'newtag',
    });
    const tagData = (await tagRes.json()) as OnlineOpResult;
    expect(tagData.status).toBe('ok');
    if (tagData.status === 'ok' && tagData.kind === 'tag.rename') {
      expect(tagData.changed).toBe(1);
      expect(tagData.deltas[0].id).toBe('ticket-1');
    }
  });

  it('enforces accessOf and emits access-filtered delta SSE events', async () => {
    const now = Date.now();
    await post(annaCookie, '/api/sync', {
      changes: [
        {
          id: 'shared-note-1',
          baseVersion: 0,
          path: 'Shared/Live.md',
          content: '# Released\n\n- [ ] Published task\n',
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    // Enable release versioning and publish v1.0.0
    expect((await put(annaCookie, '/api/notes/shared-note-1/versioning', { enabled: true })).ok).toBe(true);
    expect((await post(annaCookie, '/api/notes/shared-note-1/releases', { bump: 'major', note: 'v1', baseVersion: 1 })).ok).toBe(true);
    // Share read-only with Ben
    expect((await put(annaCookie, '/api/notes/shared-note-1/shares', { username: 'ben', canWrite: false })).ok).toBe(true);

    // Ben cannot mutate via ops
    const forbidden = await post(benCookie, '/api/online/ops', {
      kind: 'task.toggle',
      noteId: 'shared-note-1',
      line: 2,
      text: 'Published task',
    });
    expect(((await forbidden.json()) as OnlineOpResult).status).toBe('forbidden');

    // Open SSE for Anna (viewing shared-note-1), Ben (viewing shared-note-1), and Carl (unrelated)
    const sseAnna = await openSse(base, annaCookie, 'anna_client_1');
    const sseBen = await openSse(base, benCookie, 'ben_client_1');
    const sseCarl = await openSse(base, carlCookie, 'carl_client_1');
    try {
      expect((await post(annaCookie, '/api/presence', { clientId: 'anna_client_1', noteId: 'shared-note-1' })).ok).toBe(true);
      expect((await post(benCookie, '/api/presence', { clientId: 'ben_client_1', noteId: 'shared-note-1' })).ok).toBe(true);

      // Anna toggles task in draft -> Ben's read-only view must NOT receive the draft text
      const toggle = await post(annaCookie, '/api/online/ops', {
        kind: 'task.toggle',
        noteId: 'shared-note-1',
        line: 2,
        text: 'Published task',
      });
      expect(((await toggle.json()) as OnlineOpResult).status).toBe('ok');

      const annaNoteDelta = await sseAnna.waitFor<NoteDeltaEvent>('note-delta', (d) => d.note.id === 'shared-note-1');
      expect(annaNoteDelta.note.content).toContain('- [x] Published task');

      const annaCatDelta = await sseAnna.waitFor<CatalogDeltaEvent>('catalog-delta', (d) => d.notes.some((n) => n.id === 'shared-note-1'));
      expect(annaCatDelta.notes[0].id).toBe('shared-note-1');

      const annaTaskDelta = await sseAnna.waitFor<TaskDeltaEvent>('task-delta', (d) => d.notes.some((n) => n.id === 'shared-note-1'));
      expect(annaTaskDelta.notes[0].tasks[0][1]).toBe('done');

      const benNoteDelta = await sseBen.waitFor<NoteDeltaEvent>('note-delta', (d) => d.note.id === 'shared-note-1');
      expect(benNoteDelta.note.content).toContain('- [ ] Published task');
      expect(benNoteDelta.note.content).not.toContain('- [x] Published task');

      const benTaskDelta = await sseBen.waitFor<TaskDeltaEvent>('task-delta', (d) => d.notes.some((n) => n.id === 'shared-note-1'));
      expect(benTaskDelta.notes[0].tasks[0][1]).toBe('open');

      // Carl must not receive anything for Anna's note
      await new Promise((r) => setTimeout(r, 80));
      expect(sseCarl.events.some((e) => e.event === 'catalog-delta' || e.event === 'note-delta' || e.event === 'task-delta')).toBe(false);
    } finally {
      sseAnna.close();
      sseBen.close();
      sseCarl.close();
    }
  });
});
