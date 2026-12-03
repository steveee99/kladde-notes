import { describe, expect, it } from 'vitest';
import { ServiceStats } from '../src/admin/ServiceStats';
import type { HttpTransport } from '../src/confluence/ConfluenceClient';

const MIN = 60_000;

describe('ServiceStats', () => {
  it('counts outcomes and durations per bucket and drops what is older than the range', () => {
    let now = 1_000 * MIN;
    const stats = new ServiceStats(() => now);
    stats.record('gitlab', 'ok', 100, now - 13 * 60 * MIN); // beyond 12 hours
    stats.record('gitlab', 'ok', 100, now - 50 * MIN);
    stats.record('gitlab', 'failed', 300, now - 50 * MIN);
    stats.record('gitlab', 'rejected', 20, now);
    const t = stats.series('1h');
    const g = t.services.find((s) => s.service === 'gitlab')!;
    expect(g.buckets).toHaveLength(30);
    expect(g.totals).toEqual({ total: 3, ok: 1, rejected: 1, failed: 1, avgMs: 140, maxMs: 300 });
    expect(g.buckets.at(-1)).toMatchObject({ total: 1, rejected: 1 });
    expect(g.buckets[g.buckets.length - 1].at + t.bucketMs).toBe(t.to);
    expect(t.services.find((s) => s.service === 'jira')?.totals.total).toBe(0);
    now += 11 * MIN;
    expect(stats.totals('gitlab', 10 * MIN).total).toBe(0);
  });

  it('reuses ring slots once a minute is 12 hours old', () => {
    let now = 5_000 * MIN;
    const stats = new ServiceStats(() => now);
    stats.record('jenkins', 'ok', 1);
    now += 12 * 60 * MIN;
    stats.record('jenkins', 'ok', 1);
    expect(stats.series('12h').services.find((s) => s.service === 'jenkins')!.totals.total).toBe(1);
  });

  it('wraps a transport: open while running, rejected from status 400, failed when it throws', async () => {
    const stats = new ServiceStats();
    let release: (status: number) => void = () => undefined;
    const inner: HttpTransport = () => new Promise((resolve) => (release = (status) => resolve({ status, body: Buffer.alloc(0) })));
    const t = stats.transport('confluence', inner);
    const req = { method: 'GET' as const, url: new URL('https://example.test'), headers: {} };
    const running = t(req);
    expect(stats.running().confluence).toBe(1);
    release(401);
    await running;
    expect(stats.running().confluence).toBe(0);
    await expect(stats.transport('confluence', () => Promise.reject(new Error('down')))(req)).rejects.toThrow('down');
    expect(stats.totals('confluence', 10 * MIN)).toMatchObject({ total: 2, ok: 0, rejected: 1, failed: 1 });
  });
});
