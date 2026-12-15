import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createKladdeApp } from '../src/app';
import { openDatabase } from '../src/db';
import { metricsApp, metricsListenFromEnv, metricsTokenFromEnv, routeGroup } from '../src/metrics';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-metrics-'));
const dbPath = path.join(dataDir, 'kladde.sqlite');
const TOKEN = 'metrics-secret-0123456789';

function app(env: Record<string, string>) {
  return createKladdeApp({
    db: openDatabase(dbPath),
    dataDir,
    env: { DATA_KEY: crypto.randomBytes(32).toString('base64'), ...env },
    standalone: false,
    isProduction: false,
    publicUrl: null,
    trustProxy: false,
    dbPath,
  });
}

const ctx = app({ METRICS_TOKEN: TOKEN });
let server: Server;
let base = '';

beforeAll(async () => {
  server = ctx.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('Prometheus metrics (#92)', () => {
  it('is off without METRICS_TOKEN and refuses short tokens and bad ports', async () => {
    const plain = app({}).app.listen(0);
    await new Promise((r) => plain.once('listening', r));
    const res = await fetch(`http://127.0.0.1:${(plain.address() as AddressInfo).port}/metrics`);
    expect(res.headers.get('content-type')).not.toMatch(/version=0\.0\.4/);
    plain.close();
    expect(metricsTokenFromEnv({ METRICS_TOKEN: 'kurz' })).toBeNull();
    expect(metricsListenFromEnv({ METRICS_PORT: '99999' })).toBeNull();
    expect(metricsListenFromEnv({ METRICS_PORT: '9464' })).toEqual({ port: 9464, host: '127.0.0.1' });
  });

  it('needs the bearer token', async () => {
    expect((await fetch(`${base}/metrics`)).status).toBe(401);
    expect((await fetch(`${base}/metrics`, { headers: { Authorization: 'Bearer falsch' } })).status).toBe(401);
  });

  it('reports requests, sync, connections and sizes without user data in labels', async () => {
    const anna = ctx.users.createUser('anna-geheim');
    const cookie = `kladde_session=${ctx.users.createSession(anna.id)}`;
    const now = Date.now();
    await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ changes: [{ id: 'note-metrics-1', baseVersion: 0, path: 'Geheim/Tagebuch.md', content: 'x', deleted: false, createdAt: now, updatedAt: now }] }),
    });
    await fetch(`${base}/api/sync?since=0`, { headers: { Cookie: cookie } });
    await fetch(`${base}/api/does-not-exist-${'x'.repeat(10)}`);

    const res = await fetch(`${base}/metrics`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('version=0.0.4');
    const text = await res.text();
    expect(text).toMatch(/^kladde_info\{version="[^"]+"\} 1$/m);
    expect(text).toMatch(/^kladde_sync_pushes_total 1$/m);
    expect(text).toMatch(/^kladde_sync_pulls_total 1$/m);
    expect(text).toMatch(/^kladde_sync_changes_total 1$/m);
    expect(text).toMatch(/^kladde_http_requests_total\{method="POST",route="api_sync",status="2xx"\} 1$/m);
    expect(text).toMatch(/route="api_other"/);
    expect(text).toMatch(/^kladde_http_request_duration_seconds_bucket\{route="api_sync",le="\+Inf"\} 2$/m);
    expect(text).toMatch(/^kladde_sse_connections 0$/m);
    expect(text).toMatch(/^kladde_users 1$/m);
    expect(text).toMatch(/^kladde_notes 1$/m);
    expect(text).toMatch(/^kladde_database_bytes [1-9]\d*$/m);
    expect(text).toMatch(/^kladde_push_notifications_total\{outcome="sent"\} \d+$/m);
    expect(text).not.toContain('anna');
    expect(text).not.toContain('Tagebuch');
    expect(text).not.toContain('does-not-exist');
  });

  it('serves the internal port without a token', async () => {
    const internal = metricsApp(ctx.metrics).listen(0);
    await new Promise((r) => internal.once('listening', r));
    const res = await fetch(`http://127.0.0.1:${(internal.address() as AddressInfo).port}/metrics`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('kladde_uptime_seconds');
    internal.close();
  });

  it('groups routes into a fixed set', () => {
    expect(routeGroup('/api/sync')).toBe('api_sync');
    expect(routeGroup('/api/whatever')).toBe('api_other');
    expect(routeGroup('/mcp')).toBe('mcp');
    expect(routeGroup('/n/123')).toBe('static');
  });

  it('exports online-mode metrics with fixed route labels and no user data', async () => {
    const onlineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-online-metrics-'));
    const onlineDbPath = path.join(onlineDir, 'kladde.sqlite');
    const onlineCtx = createKladdeApp({
      db: openDatabase(onlineDbPath),
      dataDir: onlineDir,
      env: { DATA_KEY: crypto.randomBytes(32).toString('base64'), METRICS_TOKEN: TOKEN, KLADDE_MODE: 'online' },
      standalone: false,
      isProduction: false,
      publicUrl: null,
      trustProxy: false,
      dbPath: onlineDbPath,
    });
    const srv = onlineCtx.app.listen(0);
    await new Promise((r) => srv.once('listening', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const user = onlineCtx.users.createUser('anna-online');
      const cookie = `kladde_session=${onlineCtx.users.createSession(user.id)}`;
      const now = Date.now();
      onlineCtx.notes.push(user.id, [
        { id: 'secret-note-id-123', baseVersion: 0, path: 'Private/Secret Note.md', content: 'hello world', deleted: false, createdAt: now, updatedAt: now },
      ]);

      await fetch(`${url}/api/sync?since=0&light=1`, { headers: { Cookie: cookie } });
      await fetch(`${url}/api/sync/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ ids: ['secret-note-id-123'] }),
      });
      const pollReady = async (endpoint: string) => {
        for (let i = 0; i < 40; i++) {
          const r = await fetch(endpoint, { headers: { Cookie: cookie } });
          if (r.status === 200) return r;
          expect(r.status).toBe(202);
          await new Promise((res) => setTimeout(res, 50));
        }
        throw new Error(`Timed out waiting for ${endpoint}`);
      };
      await pollReady(`${url}/api/online/search?q=hello`);
      await pollReady(`${url}/api/online/backlinks/secret-note-id-123`);
      const renameRes = await fetch(`${url}/api/online/tags/rename`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'alpha', to: 'beta' }),
      });
      expect(renameRes.status).toBe(200);
      expect(await renameRes.json()).toEqual({ changed: 0 });
      const badRename = await fetch(`${url}/api/online/tags/rename`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: '!!!', to: 'beta' }),
      });
      expect(badRename.status).toBe(400);

      const opsRes = await fetch(`${url}/api/online/ops`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify({ kind: 'tag.rename', from: 'alpha', to: 'beta' }),
      });
      expect(opsRes.status).toBe(200);

      const res = await fetch(`${url}/metrics`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain('kladde_online_spaces_loaded 1');
      expect(text).toMatch(/kladde_online_space_bytes \d+/);
      expect(text).toContain('kladde_online_space_build_seconds_count 1');
      expect(text).toContain('kladde_online_request_seconds_count{route="sync_light"} 1');
      expect(text).toContain('kladde_online_request_seconds_count{route="sync_notes"} 1');
      expect(text).toMatch(/kladde_online_request_seconds_count\{route="online_search"\} [1-9]\d*/);
      expect(text).toContain('kladde_online_request_seconds_count{route="online_backlinks"} 1');
      expect(text).toContain('kladde_online_request_seconds_count{route="online_tags_rename"} 2');
      expect(text).toContain('kladde_online_request_seconds_count{route="online_ops"} 1');
      expect(text).not.toContain('secret-note-id-123');
      expect(text).not.toContain('Secret Note');
    } finally {
      await onlineCtx.spaces?.close();
      srv.close();
      fs.rmSync(onlineDir, { recursive: true, force: true });
    }
  });
});
