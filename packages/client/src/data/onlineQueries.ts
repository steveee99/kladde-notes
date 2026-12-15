import type { OnlineQueryAnswer, QueryGroup, QueryResult } from '@kladde/shared';
import type { TableView } from '../editor/datatable';
import { api } from '../lib/api';
import { isBuilding } from './online';
import { vault } from './vault';

/**
 * Online mode: query blocks (```query```) run on the server (`POST /api/online/query`), over every note the user may
 * see, because the device holds the texts of only the notes it loaded. A block shows its last answer at once and is
 * asked again after every sync; the server answers `same` while nothing it sees changed.
 * Pages load incrementally via `cursor`/`limit` (`loadMore`).
 */

type Answer = QueryResult | { error: string };

interface Entry {
  answer: Answer | null;
  stamp: string;
  /** `vault.lastSync` of the last question */
  askedFor: number | null | undefined;
  running: boolean;
  loadingMore: boolean;
  progress?: number;
  tableView?: TableView;
  retryTimer?: ReturnType<typeof setTimeout>;
}

/** Blocks kept: the ones of the open notes, and some more for going back and forth */
const MAX_ENTRIES = 50;

export function mergePagedQueryResult(prev: QueryResult, next: QueryResult): QueryResult {
  const rows = [...prev.rows, ...next.rows];

  let groups = prev.groups;
  if (prev.groups && next.groups) {
    if (prev.summary) {
      groups = [...prev.groups, ...next.groups];
    } else {
      const byKey = new Map<string, QueryGroup>();
      const ordered: QueryGroup[] = [];
      for (const g of prev.groups) {
        const copy = { ...g, rows: [...g.rows] };
        byKey.set(g.key, copy);
        ordered.push(copy);
      }
      for (const g of next.groups) {
        const existing = byKey.get(g.key);
        if (existing) {
          existing.rows.push(...g.rows);
        } else {
          const copy = { ...g, rows: [...g.rows] };
          byKey.set(g.key, copy);
          ordered.push(copy);
        }
      }
      groups = ordered;
    }
  }

  let lanes = prev.lanes;
  if (prev.lanes && next.lanes) {
    const byVal = new Map(prev.lanes.map((l) => [l.value, { ...l, rows: [...l.rows] }]));
    const ordered = [...byVal.values()];
    for (const l of next.lanes) {
      const existing = byVal.get(l.value);
      if (existing) existing.rows.push(...l.rows);
      else {
        const copy = { ...l, rows: [...l.rows] };
        byVal.set(l.value, copy);
        ordered.push(copy);
      }
    }
    lanes = ordered;
  }

  const out: QueryResult = {
    ...prev,
    rows,
    ...(groups ? { groups } : {}),
    ...(lanes ? { lanes } : {}),
    total: next.total ?? prev.total,
  };
  if (next.nextCursor) out.nextCursor = next.nextCursor;
  else delete out.nextCursor;
  return out;
}

class OnlineQueryStore {
  private entries = new Map<string, Entry>();
  private user = '';

  /** Clears cached query answers and timers (e.g. on mode switch) */
  reset(): void {
    for (const e of this.entries.values()) if (e.retryTimer) clearTimeout(e.retryTimer);
    this.entries.clear();
    this.user = '';
  }

  onIndexStamp(): void {
    if (this.entries.size === 0) return;
    for (const entry of this.entries.values()) entry.askedFor = undefined;
    vault.refreshViews();
  }

  /** The block's answer, `loading` (with optional `progress`) until the first one came; asks the server once per sync */
  get(src: string): Answer | { loading: true; progress?: number } {
    const user = vault.localDb()?.userId ?? '';
    if (user !== this.user) {
      for (const e of this.entries.values()) if (e.retryTimer) clearTimeout(e.retryTimer);
      this.entries.clear();
      this.user = user;
    }
    let entry = this.entries.get(src);
    if (!entry) {
      entry = { answer: null, stamp: '', askedFor: undefined, running: false, loadingMore: false };
      this.entries.set(src, entry);
      if (this.entries.size > MAX_ENTRIES) {
        const oldestKey = this.entries.keys().next().value!;
        const oldest = this.entries.get(oldestKey);
        if (oldest?.retryTimer) clearTimeout(oldest.retryTimer);
        this.entries.delete(oldestKey);
      }
    }
    if (!entry.running && entry.askedFor !== vault.lastSync) this.ask(src, entry, user);
    return entry.answer ?? { loading: true, ...(entry.progress !== undefined ? { progress: entry.progress } : {}) };
  }

  tableView(src: string): TableView | undefined {
    const entry = this.entries.get(src);
    if (!entry) return undefined;
    return (entry.tableView ??= { sort: -1, desc: false, filter: '' });
  }

  isLoadingMore(src: string): boolean {
    return this.entries.get(src)?.loadingMore ?? false;
  }

  loadMore(src: string): void {
    const entry = this.entries.get(src);
    if (!entry || entry.loadingMore || entry.running) return;
    if (!entry.answer || 'error' in entry.answer || !entry.answer.nextCursor) return;
    const cursor = entry.answer.nextCursor;
    const user = this.user;
    entry.loadingMore = true;
    const daily = vault.features().daily;
    api<OnlineQueryAnswer>('/online/query', {
      method: 'POST',
      json: { src, daily: daily.enabled ? daily : null, cursor },
    })
      .then((res) => {
        if (user !== this.user || this.entries.get(src) !== entry) return;
        if (isBuilding(res)) {
          entry.progress = res.progress;
          vault.refreshViews();
          if (!entry.retryTimer) {
            entry.retryTimer = setTimeout(() => {
              entry.retryTimer = undefined;
              this.loadMore(src);
            }, 250);
          }
          return;
        }
        entry.progress = undefined;
        if (res.stamp !== entry.stamp) {
          entry.stamp = res.stamp;
          entry.answer = null;
          entry.tableView = undefined;
          entry.loadingMore = false;
          this.ask(src, entry, user);
          vault.refreshViews();
          return;
        }
        if (!entry.answer || 'error' in entry.answer) {
          entry.answer = res.result ?? { error: 'Keine Antwort' };
          entry.tableView = undefined;
        } else if (res.result && !('error' in res.result)) {
          entry.answer = mergePagedQueryResult(entry.answer, res.result);
        } else if (res.result) {
          entry.answer = res.result;
        }
        vault.refreshViews();
      })
      .catch(() => {
        // Keep current rows on transient error
      })
      .finally(() => {
        entry.loadingMore = false;
      });
  }

  private ask(src: string, entry: Entry, user: string): void {
    entry.askedFor = vault.lastSync;
    entry.running = true;
    const daily = vault.features().daily;
    api<OnlineQueryAnswer>('/online/query', {
      method: 'POST',
      json: { src, daily: daily.enabled ? daily : null, have: entry.answer ? entry.stamp : '' },
    })
      .then((res) => {
        if (user !== this.user || this.entries.get(src) !== entry) return;
        if (isBuilding(res)) {
          entry.progress = res.progress;
          entry.askedFor = undefined;
          vault.refreshViews();
          if (!entry.retryTimer) {
            entry.retryTimer = setTimeout(() => {
              entry.retryTimer = undefined;
              this.get(src);
            }, 250);
          }
          return;
        }
        entry.progress = undefined;
        entry.stamp = res.stamp;
        if (res.same && entry.answer) return;
        entry.answer = res.result ?? { error: 'Keine Antwort' };
        entry.tableView = undefined;
        vault.refreshViews();
      })
      .catch((e: unknown) => {
        if (user !== this.user || this.entries.get(src) !== entry) return;
        // Asked again with the next sync; an answer already shown stays
        entry.askedFor = undefined;
        if (!entry.answer) {
          entry.answer = { error: e instanceof Error ? e.message : String(e) };
          vault.refreshViews();
        }
      })
      .finally(() => {
        entry.running = false;
      });
  }
}

export const onlineQueries = new OnlineQueryStore();
