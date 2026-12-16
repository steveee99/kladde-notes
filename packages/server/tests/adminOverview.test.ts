import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { AdminOverview, AdminServiceStats, PushChange } from '@kladde/shared';
import { apiRouter, LiveUpdates } from '../src/api';
import { adminRouter } from '../src/admin/adminRouter';
import { JobLog } from '../src/admin/JobLog';
import { ServiceStats } from '../src/admin/ServiceStats';
import { overviewBuilder } from '../src/admin/overview';
import { AuditLog } from '../src/security/AuditLog';
import { DataCipher } from '../src/crypto';
import { openDatabase } from '../src/db';
import { FileStore } from '../src/FileStore';
import { GroupStore } from '../src/GroupStore';
import { NoteStore } from '../src/NoteStore';
import { StorageStore } from '../src/StorageStore';
import { UserStore } from '../src/UserStore';

let tmpDir = '';
let server: Server;
let base = '';
const db = openDatabase(':memory:');
const cipher = new DataCipher(crypto.randomBytes(32));
const users = new UserStore(db);
const notes = new NoteStore(db, cipher);
const groups = new GroupStore(db);
const jobs = new JobLog();
const live = new LiveUpdates();
const services = new ServiceStats();
// The first account becomes admin on its own
const root = users.createUser('root');
const ben = users.createUser('ben');
const rootCookie = `kladde_session=${users.createSession(root.id)}`;
const benCookie = `kladde_session=${users.createSession(ben.id)}`;

const ids = { n1: crypto.randomUUID(), n2: crypto.randomUUID(), db1: crypto.randomUUID() };
const change = (id: string, p: string, content = '# x'): PushChange => ({ id, baseVersion: 0, path: p, content, deleted: false, createdAt: 1, updatedAt: 1 });
const get = (cookie: string) => fetch(`${base}/api/admin/overview`, { headers: { Cookie: cookie } });

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-overview-test-'));
  const files = new FileStore(db, cipher, tmpDir);
  const overview = overviewBuilder({
    db,
    dbPath: null,
    dataDir: tmpDir,
    startedAt: Date.now() - 1000,
    jobs,
    online: () => live.online(),
    connections: () => live.connections,
    httpConnections: () => 4,
    services,
    databases: () => notes.countDatabases(),
    lastBackupAt: () => null,
  });
  const app = express();
  app.use('/api', express.json({ limit: '1mb' }));
  app.use('/api/admin', adminRouter({ users, storage: new StorageStore(db), audit: new AuditLog(db), status: () => ({ version: 't', startedAt: 0, users: 0, notes: 0, shares: 0, connections: 0 }), overview, services: (range) => services.series(range) }));
  app.use('/api', apiRouter(users, notes, files, live, { groups, jobs }));
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('admin dashboard', () => {
  it('is for admins only', async () => {
    expect((await get(benCookie)).status).toBe(403);
  });

  it('counts notes once, databases and groups, and lists device syncs as jobs', async () => {
    groups.create(root.id, 'Team');
    const res = await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { Cookie: rootCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ changes: [change(ids.n1, 'A.md'), change(ids.n2, 'Books/B.md'), change(ids.db1, 'Books/_database.md', '---\ntype: database\n---\n')] }),
    });
    expect(res.status).toBe(200);
    // A share does not make a note count twice
    notes.share(root.id, ids.n1, ben.id, false);

    const o = (await (await get(rootCookie)).json()) as AdminOverview;
    expect(o.counts).toMatchObject({ users: 2, groups: 1, notes: 3, databases: 1, shares: 1 });
    expect(o.jobs[0]).toMatchObject({ kind: 'sync', user: 'root', count: 3, ok: true });
    expect(o.system.memory.total).toBeGreaterThan(0);
    expect(o.system.cpu.cores).toBeGreaterThan(0);
    expect(o.system.disk?.total).toBeGreaterThan(0);
    expect(o.online).toEqual({ connections: 0, users: [] });
  });

  it('shows open connections and the GitLab requests of the last 10 minutes', async () => {
    services.record('gitlab', 'ok', 120);
    services.record('gitlab', 'rejected', 40);
    services.record('gitlab', 'ok', 30, Date.now() - 11 * 60_000);
    const end = services.begin('confluence');
    const o = (await (await get(rootCookie)).json()) as AdminOverview;
    end('ok');
    expect(o.connections).toEqual({ http: 4, streams: 0, outgoing: 1 });
    const gitlab = o.services.find((s) => s.service === 'gitlab')!;
    expect(gitlab.last10m).toMatchObject({ total: 2, ok: 1, rejected: 1, failed: 0, avgMs: 80, maxMs: 120 });
    expect(o.services.find((s) => s.service === 'confluence')?.running).toBe(1);
  });

  it('serves the time line of the services for a range', async () => {
    const res = await fetch(`${base}/api/admin/services?range=3h`, { headers: { Cookie: rootCookie } });
    const t = (await res.json()) as AdminServiceStats;
    expect(t.range).toBe('3h');
    expect(t.bucketMs).toBe(5 * 60_000);
    const gitlab = t.services.find((s) => s.service === 'gitlab')!;
    expect(gitlab.buckets).toHaveLength(36);
    expect(gitlab.totals.total).toBe(3);
    // An unknown range falls back to the last hour; not for other accounts
    expect(((await (await fetch(`${base}/api/admin/services?range=99h`, { headers: { Cookie: rootCookie } })).json()) as AdminServiceStats).range).toBe('1h');
    expect((await fetch(`${base}/api/admin/services`, { headers: { Cookie: benCookie } })).status).toBe(403);
  });

  it('keeps the latest jobs only', () => {
    const log = new JobLog();
    for (let i = 0; i < 80; i++) log.add({ kind: 'sync', at: i, durationMs: 1, ok: true });
    expect(log.list(100)).toHaveLength(50);
    expect(log.list(1)[0].at).toBe(79);
  });

  it('includes onlineIndex stats only when an onlineIndex source is provided', () => {
    const offline = overviewBuilder({
      db,
      dbPath: null,
      dataDir: tmpDir,
      startedAt: Date.now(),
      jobs: new JobLog(),
      online: () => new Map(),
      connections: () => 0,
      services: new ServiceStats(),
      databases: () => 0,
      lastBackupAt: () => null,
    });
    expect(offline().onlineIndex).toBeNull();

    const online = overviewBuilder({
      db,
      dbPath: null,
      dataDir: tmpDir,
      startedAt: Date.now(),
      jobs: new JobLog(),
      online: () => new Map(),
      connections: () => 0,
      services: new ServiceStats(),
      databases: () => 0,
      lastBackupAt: () => null,
      onlineIndex: () => ({ spacesLoaded: 2, spaceBytes: 4096, notesIndexed: 15, builds: { count: 3, avgMs: 12 } }),
    });
    expect(online().onlineIndex).toEqual({ spacesLoaded: 2, spaceBytes: 4096, notesIndexed: 15, builds: { count: 3, avgMs: 12 } });
  });
});
