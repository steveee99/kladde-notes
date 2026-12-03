import {
  ADMIN_SERVICES,
  ADMIN_SERVICE_RANGES,
  type AdminService,
  type AdminServiceBucket,
  type AdminServiceRange,
  type AdminServiceStats,
  type AdminServiceTotals,
} from '@kladde/shared';
import type { HttpTransport } from '../confluence/ConfluenceClient.js';

/**
 * Outgoing requests to the connected services (GitLab, GitHub, Confluence, Jira, Jenkins) for the admin dashboard:
 * how many run right now and, per minute of the last 12 hours, how many there were, how they ended and how long they
 * took. Kept in memory only (a restart starts empty); it holds no addresses, users or contents.
 */

const MINUTE = 60_000;
/** Minutes kept: the longest range the dashboard offers */
const KEEP_MINUTES = 12 * 60;

export type ServiceOutcome = 'ok' | 'rejected' | 'failed';

interface Slot {
  minute: number;
  total: number;
  ok: number;
  rejected: number;
  failed: number;
  ms: number;
  max: number;
}

const emptySlot = (minute: number): Slot => ({ minute, total: 0, ok: 0, rejected: 0, failed: 0, ms: 0, max: 0 });

/** An HTTP status as the dashboard counts it: answers from 400 on were refused by the service */
export const outcomeOf = (status: number): ServiceOutcome => (status > 0 && status < 400 ? 'ok' : 'rejected');

export class ServiceStats {
  private readonly open = new Map<AdminService, number>();
  /** One ring of minute slots per service, indexed by minute modulo KEEP_MINUTES */
  private readonly rings = new Map<AdminService, Slot[]>();

  constructor(private readonly clock: () => number = Date.now) {}

  /** Starts one request; call the returned function once with how it ended */
  begin(service: AdminService): (outcome: ServiceOutcome) => void {
    const started = this.clock();
    this.open.set(service, (this.open.get(service) ?? 0) + 1);
    let done = false;
    return (outcome) => {
      if (done) return;
      done = true;
      this.open.set(service, Math.max(0, (this.open.get(service) ?? 1) - 1));
      const now = this.clock();
      this.record(service, outcome, Math.max(0, now - started), now);
    };
  }

  /** Counts a finished request (tests, callers that time on their own) */
  record(service: AdminService, outcome: ServiceOutcome, ms: number, at = this.clock()): void {
    const minute = Math.floor(at / MINUTE);
    let ring = this.rings.get(service);
    if (!ring) this.rings.set(service, (ring = []));
    const i = minute % KEEP_MINUTES;
    let slot = ring[i];
    if (!slot || slot.minute !== minute) ring[i] = slot = emptySlot(minute);
    slot.total++;
    slot[outcome]++;
    slot.ms += ms;
    if (ms > slot.max) slot.max = ms;
  }

  /** A transport (Confluence, Jira, Jenkins) that counts its requests */
  transport(service: AdminService, inner: HttpTransport): HttpTransport {
    return async (req) => {
      const end = this.begin(service);
      try {
        const res = await inner(req);
        end(outcomeOf(res.status));
        return res;
      } catch (err) {
        end('failed');
        throw err;
      }
    };
  }

  /** A fetch (GitLab sign-in) that counts its requests; the time ends with the headers */
  fetch(service: AdminService, inner: typeof fetch): typeof fetch {
    return (async (...args: Parameters<typeof fetch>) => {
      const end = this.begin(service);
      try {
        const res = await inner(...args);
        end(outcomeOf(res.status));
        return res;
      } catch (err) {
        end('failed');
        throw err;
      }
    }) as typeof fetch;
  }

  /** Requests running right now, per service */
  running(): Record<AdminService, number> {
    return Object.fromEntries(ADMIN_SERVICES.map((s) => [s, this.open.get(s) ?? 0])) as Record<AdminService, number>;
  }

  private slots(service: AdminService, fromMinute: number, toMinute: number): Slot[] {
    const ring = this.rings.get(service);
    if (!ring) return [];
    return ring.filter((s) => s && s.minute >= fromMinute && s.minute <= toMinute);
  }

  /** Sums of the last `ms` (whole minutes, the current one included) */
  totals(service: AdminService, ms: number, now = this.clock()): AdminServiceTotals {
    const to = Math.floor(now / MINUTE);
    const from = to - Math.max(1, Math.round(ms / MINUTE)) + 1;
    return toTotals(this.slots(service, from, to));
  }

  /** The time line of one range: buckets of equal length ending with the current minute, oldest first */
  series(range: AdminServiceRange, now = this.clock()): AdminServiceStats {
    const { minutes, bucketMinutes } = ADMIN_SERVICE_RANGES[range];
    const count = minutes / bucketMinutes;
    const last = Math.floor(now / MINUTE);
    const first = last - minutes + 1;
    const services = ADMIN_SERVICES.map((service) => {
      const groups: Slot[][] = Array.from({ length: count }, () => []);
      for (const s of this.slots(service, first, last)) groups[Math.floor((s.minute - first) / bucketMinutes)].push(s);
      const buckets: AdminServiceBucket[] = groups.map((g, i) => ({ at: (first + i * bucketMinutes) * MINUTE, ...toTotals(g) }));
      return { service, running: this.open.get(service) ?? 0, totals: toTotals(groups.flat()), buckets };
    });
    return { range, bucketMs: bucketMinutes * MINUTE, from: first * MINUTE, to: (last + 1) * MINUTE, services };
  }
}

function toTotals(slots: Slot[]): AdminServiceTotals {
  const t = { total: 0, ok: 0, rejected: 0, failed: 0, avgMs: null as number | null, maxMs: null as number | null };
  let ms = 0;
  for (const s of slots) {
    t.total += s.total;
    t.ok += s.ok;
    t.rejected += s.rejected;
    t.failed += s.failed;
    ms += s.ms;
    if (s.total) t.maxMs = Math.max(t.maxMs ?? 0, s.max);
  }
  if (t.total) t.avgMs = Math.round(ms / t.total);
  return t;
}
