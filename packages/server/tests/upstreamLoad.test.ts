import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import { rateLimit } from '../src/http';
import { RemoteFetcher } from '../src/remote/RemoteFetcher';
import type { RemoteInstance, RemoteInstances } from '../src/remote/RemoteInstances';

/** An instance that answers after a moment and counts how many requests it holds at once */
let active = 0;
let peak = 0;
const upstream = http.createServer((_req, res) => {
  active++;
  peak = Math.max(peak, active);
  setTimeout(() => {
    active--;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  }, 40);
});
let instance: RemoteInstance;

beforeAll(async () => {
  upstream.listen(0, '127.0.0.1');
  await new Promise((r) => upstream.once('listening', r));
  const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  instance = { id: 'gl', kind: 'gitlab', url, apiBase: `${url}/api/v4`, token: 't', anonymous: false, allowedPaths: [], fromEnv: false } as RemoteInstance;
});
afterAll(() => {
  upstream.closeAllConnections();
  upstream.close();
});

describe('load from many people', () => {
  it('asks an instance at most a few times at once; the rest wait their turn and still get an answer', async () => {
    const fetcher = new RemoteFetcher({} as RemoteInstances, { perHost: 3, timeoutMs: 5_000 });
    peak = 0;
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => fetcher.apiJson(instance, `/projects/${i}`)));
    expect(answers).toHaveLength(10);
    expect(peak).toBe(3);
    expect(fetcher.pending(new URL(instance.url).origin)).toEqual({ active: 0, waiting: 0 });
  });

  it('gives up on a request that waited longer than its timeout', async () => {
    const fetcher = new RemoteFetcher({} as RemoteInstances, { perHost: 1, timeoutMs: 60 });
    const results = await Promise.all(Array.from({ length: 4 }, () => fetcher.test(instance)));
    expect(results.map((r) => r.state)).toContain('unreachable');
    await new Promise((r) => setTimeout(r, 100));
    expect(fetcher.pending(new URL(instance.url).origin)).toEqual({ active: 0, waiting: 0 });
  });

  it('counts the limit per signed-in person, not per IP', async () => {
    const app = express();
    app.use((req, _res, next) => {
      const who = req.headers['x-user'];
      if (typeof who === 'string') req.user = { id: who } as never;
      next();
    });
    app.get('/x', rateLimit(2, 60_000), (_req, res) => res.json({ ok: true }));
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
    const hit = (user?: string) => fetch(at, { headers: user ? { 'x-user': user } : {} }).then((r) => r.status);
    try {
      // Same IP for everyone: each person still has their own two
      expect([await hit('a'), await hit('a'), await hit('a')]).toEqual([200, 200, 429]);
      expect([await hit('b'), await hit('b')]).toEqual([200, 200]);
      // Without a person it is the IP's bucket
      expect([await hit(), await hit(), await hit()]).toEqual([200, 200, 429]);
    } finally {
      server.close();
    }
  });
});
