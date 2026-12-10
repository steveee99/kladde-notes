import type { CockpitBucket, CockpitRow, CockpitValue } from './cockpit.js';
import { timelineBuckets } from './cockpit.js';

/*
 * What the cockpit's chart views compute from a widget's rows (after its filters, sort and limit). Pure, so the
 * client only draws: a number with its trend, age classes, bars split by a second field, a matrix of the newest row
 * per cell, a line over a number field, the newest row per group as cards, the rows split into segments by a field and the sum of another, a calendar of the days ahead and the
 * pairs of a branch chain.
 */

const DAY = 86_400_000;

/** The value of a field as the keys it counts under: lists count once per entry, missing values as '' */
export function keysOf(v: CockpitValue | undefined): string[] {
  if (Array.isArray(v)) return v.length ? v : [''];
  return [v === null || v === undefined ? '' : String(v)];
}

const timeOf = (r: CockpitRow, field: string): number | null => {
  const v = r.values[field];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

// ------------------------------------------------------------------ trend

export interface TrendResult {
  /** Rows in the current (last) bucket and the one before */
  current: number;
  previous: number;
  /** current − previous */
  delta: number;
  /** Counts of every bucket, oldest first (the sparkline) */
  series: { start: number; count: number }[];
}

/** A number with its trend: rows per day or week by a date field, the last bucket against the one before */
export function trendOf(rows: readonly CockpitRow[], field: string, bucket: CockpitBucket = 'week', buckets = 8, now = Date.now()): TrendResult {
  const series = timelineBuckets(rows, field, bucket, Math.max(2, buckets), now).map(({ start, count }) => ({ start, count }));
  const current = series[series.length - 1].count;
  const previous = series[series.length - 2].count;
  return { current, previous, delta: current - previous, series };
}

// ------------------------------------------------------------------ aging

export type AgingClass = 'd1' | 'd3' | 'd7' | 'older';
export const AGING_CLASSES: { key: AgingClass; maxDays: number }[] = [
  { key: 'd1', maxDays: 1 },
  { key: 'd3', maxDays: 3 },
  { key: 'd7', maxDays: 7 },
  { key: 'older', maxDays: Infinity },
];

/** Rows by how long ago a date field was: under a day, 1–3 days, 3–7 days, older; rows without the date are left out */
export function agingOf(rows: readonly CockpitRow[], field: string, now = Date.now()): { key: AgingClass; count: number; ids: string[] }[] {
  const out = AGING_CLASSES.map((c) => ({ key: c.key, count: 0, ids: [] as string[] }));
  for (const r of rows) {
    const t = timeOf(r, field);
    if (t === null) continue;
    const days = Math.max(0, now - t) / DAY;
    const i = AGING_CLASSES.findIndex((c) => days < c.maxDays);
    out[i].count++;
    out[i].ids.push(r.id);
  }
  return out;
}

// ------------------------------------------------------------------ bars and progress

export interface BarGroup {
  value: string;
  total: number;
  /** Counts by the value of the split field, in the order the values first appear across all groups */
  parts: { value: string; count: number }[];
}

/**
 * Rows counted by one field (lists once per entry) and split by a second one: the bars of "review load per person"
 * or "progress per release". Largest group first, at most `max` groups.
 */
export function barGroups(rows: readonly CockpitRow[], groupBy: string, splitBy?: string, max = 12): { groups: BarGroup[]; splits: string[] } {
  const groups = new Map<string, Map<string, number>>();
  const splits: string[] = [];
  const seenSplit = new Set<string>();
  for (const r of rows) {
    const parts = splitBy ? keysOf(r.values[splitBy]).slice(0, 1) : [''];
    for (const g of keysOf(r.values[groupBy])) {
      let m = groups.get(g);
      if (!m) groups.set(g, (m = new Map()));
      for (const p of parts) {
        m.set(p, (m.get(p) ?? 0) + 1);
        if (!seenSplit.has(p)) {
          seenSplit.add(p);
          splits.push(p);
        }
      }
    }
  }
  const list = [...groups].map(([value, m]): BarGroup => {
    const parts = splits.filter((p) => m.has(p)).map((p) => ({ value: p, count: m.get(p)! }));
    return { value, total: parts.reduce((n, p) => n + p.count, 0), parts };
  });
  list.sort((a, b) => b.total - a.total || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return { groups: list.slice(0, max), splits };
}

// ------------------------------------------------------------------ matrix

export interface MatrixResult {
  rows: string[];
  cols: string[];
  /** The newest row of each cell, by `row\0col` */
  cells: Map<string, CockpitRow>;
}

export const matrixKey = (row: string, col: string): string => `${row}\u0000${col}`;

/**
 * A matrix of two fields (repository × branch): each cell holds the newest row by `dateField` (else the first in the
 * rows' order). Rows and columns in the order they first appear, at most `maxRows` and `maxCols`.
 */
export function matrixOf(rows: readonly CockpitRow[], rowField: string, colField: string, dateField?: string, maxRows = 20, maxCols = 8): MatrixResult {
  const rowKeys: string[] = [];
  const colKeys: string[] = [];
  const cells = new Map<string, CockpitRow>();
  for (const r of rows) {
    const rk = keysOf(r.values[rowField])[0];
    const ck = keysOf(r.values[colField])[0];
    if (!rowKeys.includes(rk)) {
      if (rowKeys.length >= maxRows) continue;
      rowKeys.push(rk);
    }
    if (!colKeys.includes(ck)) {
      if (colKeys.length >= maxCols) continue;
      colKeys.push(ck);
    }
    const key = matrixKey(rk, ck);
    const old = cells.get(key);
    if (!old) cells.set(key, r);
    else if (dateField) {
      const a = timeOf(r, dateField);
      const b = timeOf(old, dateField);
      if (a !== null && (b === null || a > b)) cells.set(key, r);
    }
  }
  return { rows: rowKeys, cols: colKeys, cells };
}

// ------------------------------------------------------------------ line

/** Points of a line: rows with a number in `valueField`, ordered by a date field (oldest first), at most `max` */
export function linePoints(rows: readonly CockpitRow[], valueField: string, dateField: string, max = 60): { row: CockpitRow; at: number; value: number }[] {
  const points: { row: CockpitRow; at: number; value: number }[] = [];
  for (const r of rows) {
    const v = r.values[valueField];
    const at = timeOf(r, dateField);
    if (typeof v !== 'number' || !Number.isFinite(v) || at === null) continue;
    points.push({ row: r, at, value: v });
  }
  points.sort((a, b) => a.at - b.at);
  return points.slice(-max);
}

/** Median of numbers (null for none) */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ------------------------------------------------------------------ cards

/** The first row per value of a field (the rows come sorted, so it is the newest by the widget's sort); without a field every row */
export function newestPerGroup(rows: readonly CockpitRow[], groupBy: string | undefined, max = 12): { group: string; row: CockpitRow }[] {
  if (!groupBy) return rows.slice(0, max).map((row) => ({ group: '', row }));
  const out: { group: string; row: CockpitRow }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const g = keysOf(row.values[groupBy])[0];
    if (seen.has(g)) continue;
    seen.add(g);
    out.push({ group: g, row });
    if (out.length >= max) break;
  }
  return out;
}

// ------------------------------------------------------------------ calendar

export interface CalendarResult {
  /** Rows dated before today */
  overdue: string[];
  /** Today and the following days */
  days: { start: number; ids: string[] }[];
}

/** Rows by the day of a date field: the overdue ones and today plus the next `days − 1` days; later ones are left out */
export function calendarOf(rows: readonly CockpitRow[], field: string, days = 14, now = Date.now()): CalendarResult {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const out: CalendarResult = {
    overdue: [],
    days: Array.from({ length: days }, (_, i) => {
      const d = new Date(today);
      d.setDate(d.getDate() + i);
      return { start: d.getTime(), ids: [] as string[] };
    }),
  };
  const index = new Map(out.days.map((d, i) => [d.start, i]));
  for (const r of rows) {
    const t = timeOf(r, field);
    if (t === null) continue;
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    if (d.getTime() < today.getTime()) out.overdue.push(r.id);
    else {
      const i = index.get(d.getTime());
      if (i !== undefined) out.days[i].ids.push(r.id);
    }
  }
  return out;
}

// ------------------------------------------------------------------ branch chain

/** Most refs a chain compares (five pairs) */
export const CHAIN_MAX = 6;

/** The refs of a `gitlab.compare` chain parameter: at most `CHAIN_MAX`, no repeats */
export function chainRefs(raw: unknown): string[] {
  // An entry filled from a variable may hold several refs
  const list = (Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []).flatMap((x) => (typeof x === 'string' ? x.split(',') : []));
  const out: string[] = [];
  for (const x of list) {
    const ref = typeof x === 'string' ? x.trim() : '';
    if (ref && !out.includes(ref)) out.push(ref);
  }
  return out.slice(0, CHAIN_MAX);
}

/** The pairs of a chain with the rows (missing commits) of each, oldest pair first */
export function chainPairs(refs: readonly string[], rows: readonly CockpitRow[]): { from: string; to: string; rows: CockpitRow[] }[] {
  const pairs = refs.slice(0, -1).map((from, i) => ({ from, to: refs[i + 1], rows: [] as CockpitRow[] }));
  for (const r of rows) {
    const p = pairs.find((x) => x.from === r.values.from && x.to === r.values.to);
    if (p) p.rows.push(r);
  }
  return pairs;
}

// ---- segments

export const SEGMENTS_MAX = 12;
/** The key of the segment that joins everything beyond the maximum */
export const SEGMENT_OTHER = '\u0000other';

export interface Segment {
  value: string;
  sum: number;
  rows: CockpitRow[];
}

/**
 * Rows split by one field (lists by their first entry, so every row counts once) with the sum of a number field
 * (negative, missing or non-numeric values add 0; without a field every row adds 1). Largest sum first (ties by
 * value), segments with sum 0 left out, beyond `max` the rest joined into one `SEGMENT_OTHER` segment.
 */
export function segmentsOf(rows: readonly CockpitRow[], groupBy: string, valueField?: string, max = SEGMENTS_MAX): { total: number; segments: Segment[] } {
  const groups = new Map<string, Segment>();
  for (const r of rows) {
    const key = keysOf(r.values[groupBy])[0];
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { value: key, sum: 0, rows: [] }));
    const v = valueField ? r.values[valueField] : 1;
    g.sum += typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
    g.rows.push(r);
  }
  let segments = [...groups.values()].filter((g) => g.sum > 0).sort((a, b) => b.sum - a.sum || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  if (segments.length > max) {
    const rest = segments.slice(max - 1);
    segments = [...segments.slice(0, max - 1), { value: SEGMENT_OTHER, sum: rest.reduce((n, g) => n + g.sum, 0), rows: rest.flatMap((g) => g.rows) }];
  }
  return { total: segments.reduce((n, g) => n + g.sum, 0), segments };
}

/** The sum of a number field over rows (non-numbers add 0) */
export function sumOf(rows: readonly CockpitRow[], field: string): number {
  let n = 0;
  for (const r of rows) {
    const v = r.values[field];
    if (typeof v === 'number' && Number.isFinite(v)) n += v;
  }
  return n;
}
