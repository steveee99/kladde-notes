/**
 * The cockpit's chart views beyond lists and tables: a number with its trend, age classes, bars and progress split by
 * a second field, a matrix of the newest row per cell, a line over a number field, the newest row per group as cards,
 * the rows split into segments by a field and the sum of another, the days ahead as a calendar and the missing commits along a branch chain. What they count comes from
 * `shared/cockpitViews.ts`; clicking a bar, class, day or pair lists its rows below the chart.
 */
import { useMemo, useState, type ReactNode } from 'react';
import {
  AGING_CLASSES,
  agingOf,
  barGroups,
  calendarOf,
  chainPairs,
  chainRefs,
  dateFieldsOf,
  highlightRuleOf,
  linePoints,
  matrixKey,
  matrixOf,
  median,
  newestPerGroup,
  resolveParams,
  SEGMENT_OTHER,
  segmentsOf,
  sumOf,
  trendOf,
  type CockpitFieldDef,
  type CockpitFieldType,
  type CockpitRow,
  type CockpitSourceDef,
} from '@kladde/shared';
import { X } from '../lib/icons';
import { locale, tl, type I18nKey, type Lang } from '../lib/i18n';
import { duration, FieldValue, ListView, pieColors, relativeTime, RowLink, stateText, stateTone, TONE_VAR, type ViewProps } from './CockpitWidget';

// ------------------------------------------------------------------ shared pieces

const fieldOf = (def: CockpitSourceDef | undefined, key: string | undefined): CockpitFieldDef | undefined => (key ? def?.fields.find((f) => f.key === key) : undefined);

/** A date field the widget names, else the source's first one */
function dateField(w: ViewProps['w'], def: CockpitSourceDef | undefined, preferred?: string): string {
  const dates = dateFieldsOf(def);
  if (preferred && dates.some((f) => f.key === preferred)) return preferred;
  return dates[0]?.key ?? 'created';
}

/** The state field that colors a row (status, phase, …): one the widget shows first, else the source's first */
function stateFieldOf(w: ViewProps['w'], def: CockpitSourceDef | undefined): string | undefined {
  return w.fields.find((f) => fieldOf(def, f)?.type === 'state') ?? def?.fields.find((f) => f.type === 'state')?.key;
}

/** Fixed colors of values Kladde knows (review states, Jira status categories); others by their state tone, then the categorical order */
const FIXED: Record<string, string> = {
  approved: '--green',
  reviewed: '--blue',
  requested_changes: '--orange',
  unreviewed: '--amber',
  none: '--faint',
  done: '--green',
  active: '--acc',
  open: '--line2',
  '': '--line2',
};

function valueColors(values: string[], type?: CockpitFieldType): Map<string, string> {
  const out = new Map<string, string>();
  const rest: string[] = [];
  for (const v of values) {
    const tone = type === 'state' ? stateTone(v) : null;
    if (FIXED[v]) out.set(v, `rgb(var(${FIXED[v]}))`);
    else if (tone) out.set(v, `rgb(var(${TONE_VAR[tone]}))`);
    else rest.push(v);
  }
  for (const [v, c] of pieColors(rest)) out.set(v, c);
  return out;
}

/** Jira's status categories as Kladde writes them */
const CATEGORY_LABELS: Record<string, { de: string; en: string }> = {
  done: { de: 'Erledigt', en: 'Done' },
  active: { de: 'In Arbeit', en: 'In progress' },
  open: { de: 'Offen', en: 'Open' },
};

function valueLabel(v: string, type: CockpitFieldType | undefined, lang: Lang, field?: string): string {
  if (v === '') return tl(lang, 'cockpit.noValue');
  if (field === 'category' && CATEGORY_LABELS[v]) return CATEGORY_LABELS[v][lang];
  return type === 'state' ? stateText(v, lang) : v;
}

const pad = (tv?: boolean) => (tv ? 'min-h-0 flex-1 p-2.5' : 'px-3.5 py-3');

function Legend({ items }: { items: { key: string; label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted">
      {items.map((x) => (
        <li key={x.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: x.color }} />
          {x.label}
        </li>
      ))}
    </ul>
  );
}

interface DrillState {
  key: string;
  label: string;
  ids: string[];
}

/** The rows behind a clicked part of a chart, as the widget's list */
function Drill({ p, drill, onClose }: { p: ViewProps; drill: DrillState | null; onClose: () => void }) {
  if (!drill || p.tv) return null;
  const ids = new Set(drill.ids);
  const rows = p.rows.filter((r) => ids.has(r.id)).slice(0, 15);
  return (
    <div className="border-t border-line" data-cockpit-drill={drill.key}>
      <div className="flex items-center gap-2 px-3.5 pt-2 text-caption text-muted">
        <span className="min-w-0 flex-1 truncate">
          {drill.label} · <span className="font-mono">{drill.ids.length}</span>
        </span>
        <button type="button" className="btn-icon h-6 w-6" onClick={onClose} aria-label={tl(p.lang, 'common.close')} title={tl(p.lang, 'common.close')}>
          <X size={14} />
        </button>
      </div>
      {rows.length ? <ListView {...p} rows={rows} /> : <p className="px-3.5 py-2 text-body-s text-muted">{tl(p.lang, 'cockpit.empty')}</p>}
    </div>
  );
}

function useDrill(): [DrillState | null, (d: DrillState) => void, () => void] {
  const [drill, setDrill] = useState<DrillState | null>(null);
  return [drill, (d) => setDrill((cur) => (cur?.key === d.key ? null : d)), () => setDrill(null)];
}

// ------------------------------------------------------------------ trend

/** A number for the current day or week, the change against the one before and a sparkline of the last buckets */
export function TrendView(p: ViewProps) {
  const { w, rows, lang, def, tv } = p;
  const field = dateField(w, def, w.groupBy);
  const bucket = w.bucket ?? 'week';
  const t = useMemo(() => trendOf(rows, field, bucket, w.buckets ?? 8), [rows, field, bucket, w.buckets]);
  const max = Math.max(1, ...t.series.map((b) => b.count));
  const width = 140;
  const height = 44;
  const step = width / Math.max(1, t.series.length - 1);
  const pts = t.series.map((b, i) => [i * step, height - 4 - (b.count / max) * (height - 8)] as const);
  const fd = fieldOf(def, field);
  const fmt = (ms: number) => new Date(ms).toLocaleDateString(locale(lang), { day: '2-digit', month: '2-digit' });
  const arrow = t.delta > 0 ? '▲' : t.delta < 0 ? '▼' : '=';
  const summary = t.series.map((b) => `${fmt(b.start)}: ${b.count}`).join(', ');
  return (
    <div className={`flex flex-wrap items-end justify-between gap-3 ${pad(tv)}`} data-cockpit-rows data-cockpit-trend={t.current}>
      <div className="min-w-0">
        <p className="text-caption text-muted">
          {tl(lang, bucket === 'week' ? 'cockpit.trend.thisWeek' : 'cockpit.trend.today')} · {fd?.label[lang] ?? field}
        </p>
        <p className="font-mono text-[30px] leading-10 text-strong">{t.current}</p>
        <p className="text-caption text-soft">
          <span aria-hidden>{arrow}</span> {tl(lang, bucket === 'week' ? 'cockpit.trend.vsLastWeek' : 'cockpit.trend.vsYesterday', { delta: t.delta > 0 ? `+${t.delta}` : String(t.delta), n: t.previous })}
        </p>
      </div>
      <svg viewBox={`-4 -4 ${width + 8} ${height + 8}`} className="h-12 w-36 shrink-0" role="img" aria-label={`${fd?.label[lang] ?? field}: ${summary}`}>
        <polyline points={pts.map(([x, y]) => `${x},${y}`).join(' ')} fill="none" stroke="rgb(var(--acc))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {pts.length > 0 && <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="4" fill="rgb(var(--acc))" stroke="rgb(var(--panel))" strokeWidth="2" />}
      </svg>
    </div>
  );
}

// ------------------------------------------------------------------ aging

const AGING_TONE = ['--acc', '--acc', '--amber', '--red'];

/** Rows by how long ago a date field was, as bars; a click lists them */
export function AgingView(p: ViewProps) {
  const { w, rows, lang, def, tv } = p;
  const field = dateField(w, def, w.groupBy);
  const classes = useMemo(() => agingOf(rows, field), [rows, field]);
  const max = Math.max(1, ...classes.map((c) => c.count));
  const [drill, toggle, close] = useDrill();
  return (
    <>
      <div className={`flex flex-col gap-1.5 ${pad(tv)}`} data-cockpit-rows data-cockpit-aging>
        <p className="text-caption text-muted">{tl(lang, 'cockpit.aging.by', { field: fieldOf(def, field)?.label[lang] ?? field })}</p>
        {classes.map((c, i) => {
          const label = tl(lang, `cockpit.aging.${AGING_CLASSES[i].key}` as I18nKey);
          return (
            <button
              key={c.key}
              type="button"
              className={`grid grid-cols-[5.5rem_1fr_2rem] items-center gap-2 rounded-md px-1 py-0.5 text-left text-body-s hover:bg-raised ${drill?.key === c.key ? 'bg-raised' : ''}`}
              onClick={() => c.count && toggle({ key: c.key, label, ids: c.ids })}
              aria-pressed={drill?.key === c.key}
              data-aging-class={c.key}
              data-count={c.count}
            >
              <span className="text-soft">{label}</span>
              <span className="h-3 overflow-hidden rounded-r bg-line/0">
                <span className="block h-full rounded-r" style={{ width: c.count ? `${Math.max(3, (c.count / max) * 100)}%` : '0', backgroundColor: `rgb(var(${AGING_TONE[i]}))` }} />
              </span>
              <span className="text-right font-mono text-caption">{c.count}</span>
            </button>
          );
        })}
      </div>
      <Drill p={p} drill={drill} onClose={close} />
    </>
  );
}

// ------------------------------------------------------------------ bars and progress

/** Bars per value of a field, split by a second one; `progress` stretches every bar to its own total */
export function BarsView(p: ViewProps) {
  const { w, rows, lang, def, tv } = p;
  const progress = w.view === 'progress';
  const groupBy = w.groupBy ?? def?.titleField ?? 'title';
  const split = w.splitBy;
  const gd = fieldOf(def, groupBy);
  const sd = fieldOf(def, split);
  const { groups, splits } = useMemo(() => barGroups(rows, groupBy, split), [rows, groupBy, split]);
  const colors = useMemo(() => valueColors(splits, sd?.type), [splits, sd?.type]);
  const max = Math.max(1, ...groups.map((g) => g.total));
  const [drill, toggle, close] = useDrill();
  const idsOf = (group: string, part?: string) =>
    rows
      .filter((r) => {
        const gv = r.values[groupBy];
        const inGroup = Array.isArray(gv) ? (gv.length ? gv.includes(group) : group === '') : String(gv ?? '') === group;
        if (!inGroup) return false;
        if (part === undefined || !split) return true;
        const sv = r.values[split];
        return String((Array.isArray(sv) ? sv[0] : sv) ?? '') === part;
      })
      .map((r) => r.id);
  const doneOf = (parts: { value: string; count: number }[]) => parts.filter((x) => FIXED[x.value] === '--green' || stateTone(x.value) === 'green').reduce((n, x) => n + x.count, 0);
  return (
    <>
      <div className={`flex flex-col gap-2 ${pad(tv)}`} data-cockpit-rows data-cockpit-bars={w.view}>
        {split && splits.length > 1 && <Legend items={splits.map((v) => ({ key: v, label: valueLabel(v, sd?.type, lang, split), color: colors.get(v)! }))} />}
        <div className="flex flex-col gap-1.5">
          {groups.map((g) => {
            const label = valueLabel(g.value, gd?.type, lang);
            const scale = progress ? g.total : max;
            return (
              <div key={g.value} className={progress ? 'flex flex-col gap-1' : 'grid grid-cols-[minmax(4rem,30%)_1fr_auto] items-center gap-2'} data-bar-group={g.value}>
                {progress ? (
                  <div className="flex items-baseline justify-between gap-2 text-body-s">
                    <span className="truncate font-mono text-strong">{label}</span>
                    <span className="shrink-0 text-caption text-muted">{tl(lang, 'cockpit.progress.of', { done: doneOf(g.parts), total: g.total })}</span>
                  </div>
                ) : (
                  <span className="truncate text-body-s text-soft" title={label}>
                    {label}
                  </span>
                )}
                <div className={`flex gap-[2px] ${progress ? 'h-2.5' : 'h-3'}`} style={progress ? undefined : { width: `${Math.max(4, (g.total / scale) * 100)}%` }}>
                  {g.parts.map((part, i) => {
                    const partLabel = split ? `${label} · ${valueLabel(part.value, sd?.type, lang, split)}` : label;
                    return (
                      <button
                        key={part.value}
                        type="button"
                        className={`h-full min-w-[3px] hover:opacity-80 ${i === g.parts.length - 1 ? 'rounded-r' : ''} ${i === 0 && progress ? 'rounded-l' : ''}`}
                        style={{ flexGrow: part.count, flexBasis: 0, backgroundColor: split ? colors.get(part.value) : 'rgb(var(--acc))' }}
                        title={`${partLabel}: ${part.count}`}
                        aria-label={`${partLabel}: ${part.count}`}
                        onClick={() => toggle({ key: `${g.value}\u0000${part.value}`, label: partLabel, ids: idsOf(g.value, split ? part.value : undefined) })}
                      />
                    );
                  })}
                </div>
                {!progress && <span className="font-mono text-caption text-soft">{g.total}</span>}
              </div>
            );
          })}
        </div>
      </div>
      <Drill p={p} drill={drill} onClose={close} />
    </>
  );
}

// ------------------------------------------------------------------ matrix

/** Rows × columns of two fields, each cell the newest row's state (repository or job × branch) */
export function MatrixView({ w, rows, lang, def, tv }: ViewProps) {
  const rowField = w.groupBy ?? 'project';
  const colField = w.splitBy ?? 'ref';
  const date = dateField(w, def);
  const state = stateFieldOf(w, def);
  const m = useMemo(() => matrixOf(rows, rowField, colField, date), [rows, rowField, colField, date]);
  const rd = fieldOf(def, rowField);
  const cd = fieldOf(def, colField);
  return (
    <div className={`overflow-x-auto ${pad(tv)}`} data-cockpit-rows data-cockpit-matrix>
      <table className="w-full border-separate border-spacing-1 text-body-s">
        <thead>
          <tr className="text-left text-caption text-muted">
            <th scope="col" className="px-1 font-normal">
              {rd?.label[lang] ?? rowField}
            </th>
            {m.cols.map((c) => (
              <th key={c} scope="col" className="max-w-[10rem] truncate px-1 font-mono font-normal" title={c}>
                {valueLabel(c, cd?.type, lang)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {m.rows.map((r) => (
            <tr key={r}>
              <th scope="row" className="max-w-[12rem] truncate px-1 text-left font-mono font-normal text-soft" title={r}>
                {valueLabel(r, rd?.type, lang)}
              </th>
              {m.cols.map((c) => {
                const cell = m.cells.get(matrixKey(r, c));
                if (!cell) return <td key={c} className="rounded-md bg-raised/40 px-2 py-1.5 text-faint">–</td>;
                const v = state ? String(cell.values[state] ?? '') : '';
                const tone = v ? stateTone(v) : null;
                const at = cell.values[date];
                return (
                  <td
                    key={c}
                    className="rounded-md px-2 py-1.5"
                    style={tone ? { backgroundColor: `color-mix(in srgb, rgb(var(${TONE_VAR[tone]})) 16%, transparent)`, color: `rgb(var(${TONE_VAR[tone]}))` } : { backgroundColor: 'rgb(var(--raised))' }}
                    data-matrix-cell={v}
                  >
                    <RowLink row={cell} className="block whitespace-nowrap">
                      {v ? stateText(v, lang) : '•'}
                      {typeof at === 'number' && <span className="ml-1.5 font-mono text-caption opacity-80">{relativeTime(at, lang)}</span>}
                    </RowLink>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ line

/** A number or duration field over time, rows with a red state marked, with the median as a dashed line */
export function LineView({ w, rows, lang, def, tv }: ViewProps) {
  const valueField = w.valueField ?? def?.fields.find((f) => f.type === 'duration' || f.type === 'number')?.key ?? 'duration';
  const date = dateField(w, def, w.groupBy);
  const state = stateFieldOf(w, def);
  const vd = fieldOf(def, valueField);
  const pts = useMemo(() => linePoints(rows, valueField, date), [rows, valueField, date]);
  const fmt = (v: number) => (vd?.type === 'duration' ? duration(v) : String(Math.round(v * 10) / 10));
  if (!pts.length) return <p className={`${tv ? 'px-2.5 py-2' : 'px-3.5 py-4'} text-body-s text-muted`}>{tl(lang, 'cockpit.empty')}</p>;
  const W = 300;
  const H = 110;
  const max = Math.max(...pts.map((x) => x.value)) || 1;
  const med = median(pts.map((x) => x.value)) ?? 0;
  const x = (i: number) => (pts.length === 1 ? W / 2 : 6 + (i / (pts.length - 1)) * (W - 12));
  const y = (v: number) => H - 6 - (v / max) * (H - 18);
  const bad = (r: CockpitRow) => !!state && stateTone(String(r.values[state] ?? '')) === 'red';
  const failed = pts.filter((pt) => bad(pt.row)).length;
  return (
    <div className={`flex flex-col gap-1.5 ${pad(tv)}`} data-cockpit-rows data-cockpit-line={pts.length}>
      <div className="flex flex-wrap items-baseline gap-x-3 text-caption text-muted">
        <span>{vd?.label[lang] ?? valueField}</span>
        <span>
          {tl(lang, 'cockpit.line.median')} <span className="font-mono text-soft">{fmt(med)}</span>
        </span>
        <span>
          max <span className="font-mono text-soft">{fmt(max)}</span>
        </span>
        {failed > 0 && <span className="text-red">{tl(lang, 'cockpit.line.failed', { n: failed })}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={`${vd?.label[lang] ?? valueField}: ${tl(lang, 'cockpit.line.median')} ${fmt(med)}, max ${fmt(max)}`}>
        <line x1="0" x2={W} y1={H - 6} y2={H - 6} stroke="rgb(var(--line))" />
        <line x1="0" x2={W} y1={y(med)} y2={y(med)} stroke="rgb(var(--line2))" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        <polyline points={pts.map((pt, i) => `${x(i)},${y(pt.value)}`).join(' ')} fill="none" stroke="rgb(var(--acc))" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="relative -mt-[7.4rem] h-28" aria-hidden>
        {pts.map((pt, i) => (
          <span
            key={pt.row.id}
            className={`absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-[rgb(var(--panel))] ${bad(pt.row) ? 'bg-red' : 'bg-acc opacity-0 hover:opacity-100'}`}
            style={{ left: `${(x(i) / W) * 100}%`, top: `${(y(pt.value) / H) * 100}%` }}
            title={`${new Date(pt.at).toLocaleString(locale(lang), { dateStyle: 'short', timeStyle: 'short' })}: ${fmt(pt.value)}${state ? ` · ${stateText(String(pt.row.values[state] ?? ''), lang)}` : ''}`}
          />
        ))}
      </div>
      <div className="flex justify-between font-mono text-caption text-faint">
        <span>{relativeTime(pts[0].at, lang)}</span>
        <span>{relativeTime(pts[pts.length - 1].at, lang)}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ cards

/** The newest row per value of a field as a card: its first field large, the others below */
export function CardsView({ w, rows, lang, def, tv }: ViewProps) {
  const cards = useMemo(() => newestPerGroup(rows, w.groupBy), [rows, w.groupBy]);
  const [head, ...rest] = w.fields.length ? w.fields : [def?.titleField ?? 'title'];
  const gd = fieldOf(def, w.groupBy);
  return (
    <div className={`grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2 ${pad(tv)}`} data-cockpit-rows data-cockpit-cards={cards.length}>
      {cards.map(({ group, row }) => (
        <RowLink key={row.id} row={row} className="flex min-w-0 flex-col gap-1 rounded-md bg-raised px-3 py-2.5 no-underline hover:no-underline hover:ring-1 hover:ring-line2">
          {w.groupBy && <span className="truncate text-caption text-muted">{valueLabel(group, gd?.type, lang)}</span>}
          <span className="truncate font-mono text-[18px] leading-6 text-strong">{String(row.values[head] ?? '–')}</span>
          {rest.map((f) => {
            const fd = fieldOf(def, f);
            return fd ? (
              <span key={f} className="truncate text-caption text-soft">
                <FieldValue type={fd.type} value={row.values[f]} lang={lang} />
              </span>
            ) : null;
          })}
        </RowLink>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ segments

/** The rows split by a field into segments of one strip; each is as wide as its share of the sum of a number field (or of the rows) */
export function SegmentsView(p: ViewProps) {
  const { w, rows, lang, def, tv } = p;
  const groupBy = w.groupBy ?? stateFieldOf(w, def) ?? def?.titleField ?? 'title';
  const valueField = w.valueField;
  const main = w.mainField ?? groupBy;
  const rest = w.fields.filter((f) => f !== main);
  const gd = fieldOf(def, groupBy);
  const vd = fieldOf(def, valueField);
  const { total, segments } = useMemo(() => segmentsOf(rows, groupBy, valueField), [rows, groupBy, valueField]);
  const colors = useMemo(() => valueColors(segments.map((s) => s.value), gd?.type), [segments, gd?.type]);
  const [drill, toggle, close] = useDrill();
  if (!total) return <p className={`${tv ? 'px-2.5 py-2' : 'px-3.5 py-4'} text-body-s text-muted`}>{tl(lang, 'cockpit.empty')}</p>;
  const fmtSum = (n: number) => (vd?.type === 'duration' ? duration(n) : String(Math.round(n * 10) / 10));
  const sumLabel = (n: number) => (valueField ? fmtSum(n) : String(n));
  const segLabel = (s: { value: string }) => (s.value === SEGMENT_OTHER ? tl(lang, 'cockpit.segments.other') : valueLabel(s.value, gd?.type, lang, groupBy));
  const isSum = (f: string) => {
    const t = fieldOf(def, f)?.type;
    return t === 'number' || t === 'duration';
  };
  const mainText = (s: (typeof segments)[number]): string => {
    if (main === groupBy) return segLabel(s);
    if (isSum(main)) return fmtSum(sumOf(s.rows, main));
    const v = s.rows[0]?.values[main];
    return Array.isArray(v) ? v.join(', ') : String(v ?? '–');
  };
  const fieldNode = (s: (typeof segments)[number], f: string): ReactNode => {
    const fd = fieldOf(def, f);
    if (!fd) return null;
    if (f === groupBy) return segLabel(s);
    if (isSum(f)) return <FieldValue type={fd.type} value={sumOf(s.rows, f)} lang={lang} />;
    return <FieldValue type={fd.type} value={s.rows[0]?.values[f]} lang={lang} />;
  };
  return (
    <>
      <div className={`flex flex-col gap-1.5 ${pad(tv)}`} data-cockpit-rows data-cockpit-segments={segments.length}>
        <p className="text-caption text-muted">{tl(lang, 'cockpit.segments.total', { field: vd?.label[lang] ?? tl(lang, 'cockpit.countRows'), total: sumLabel(total) })}</p>
        <div className={`flex w-full overflow-hidden rounded-md ${tv ? 'min-h-0 flex-1' : 'min-h-[5.5rem]'}`}>
          {segments.map((s) => {
            const share = s.sum / total;
            const label = segLabel(s);
            const pct = Math.round(share * 1000) / 10;
            const text = `${label}: ${sumLabel(s.sum)} (${pct} %)`;
            const hl = s.rows.map((r) => highlightRuleOf(r, w)).find(Boolean);
            const color = hl ? (hl.color ?? `rgb(var(${TONE_VAR[hl.tone]}))`) : colors.get(s.value)!;
            return (
              <button
                type="button"
                key={s.value}
                className={`block min-w-0 overflow-hidden p-0 text-left hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-acc`}
                style={{ width: `${share * 100}%`, backgroundColor: `color-mix(in srgb, ${color} 22%, rgb(var(--panel)))`, boxShadow: `inset 0 3px 0 ${color}, inset -2px 0 0 rgb(var(--panel))` }}
                title={text}
                aria-label={share >= 0.06 ? undefined : text}
                aria-pressed={drill?.key === s.value}
                data-segment={s.value}
                data-sum={s.sum}
                data-share={(share * 100).toFixed(1)}
                onClick={() => toggle({ key: s.value, label, ids: s.rows.map((r) => r.id) })}
              >
                {share >= 0.06 && (
                  <span className="flex min-w-0 flex-col items-start gap-0.5 py-1.5" style={{ paddingInline: 'min(0.5rem, 12%)' }}>
                    <span className="w-full truncate font-display text-[18px] font-semibold leading-6 text-strong">{mainText(s)}</span>
                    {rest.map((f) => (
                      <span key={f} className="w-full truncate text-caption text-soft">
                        {fieldNode(s, f)}
                      </span>
                    ))}
                    <span className="sr-only">{text}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <Drill p={p} drill={drill} onClose={close} />
    </>
  );
}

// ------------------------------------------------------------------ calendar

/** The days ahead by a date field (due dates): overdue first, a count per day; a click lists the day's rows */
export function CalendarView(p: ViewProps) {
  const { w, rows, lang, def, tv } = p;
  const field = dateField(w, def, w.groupBy);
  const cal = useMemo(() => calendarOf(rows, field, w.buckets ?? 14), [rows, field, w.buckets]);
  const [drill, toggle, close] = useDrill();
  const loc = locale(lang);
  const today = cal.days[0]?.start;
  const cell = (key: string, label: ReactNode, ids: string[], tone: 'red' | 'today' | 'plain', title: string) => (
    <button
      key={key}
      type="button"
      className={`flex min-w-0 flex-col items-center rounded-md px-1 py-1.5 text-caption ${
        tone === 'red' && ids.length ? 'bg-red-bg text-red' : ids.length ? 'bg-acc-bg text-acc-hi' : tone === 'today' ? 'bg-raised text-strong ring-1 ring-acc-line' : 'bg-raised text-muted'
      } ${drill?.key === key ? 'ring-2 ring-acc' : ''}`}
      onClick={() => ids.length && toggle({ key, label: title, ids })}
      title={`${title}: ${ids.length}`}
      aria-pressed={drill?.key === key}
      data-calendar-day={key}
      data-count={ids.length}
    >
      <span aria-hidden>{label}</span>
      <span className="sr-only">{title}</span>
      <span className="font-mono text-body-s">{ids.length || '·'}</span>
    </button>
  );
  return (
    <>
      <div className={`flex flex-col gap-2 ${pad(tv)}`} data-cockpit-rows data-cockpit-calendar>
        <div className="grid grid-cols-7 gap-1">
          {cal.days.map((d) => {
            const date = new Date(d.start);
            const title = date.toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long' });
            return cell(
              String(d.start),
              <span className="font-mono">
                {date.toLocaleDateString(loc, { weekday: 'short' }).slice(0, 2)} {date.getDate()}
              </span>,
              d.ids,
              d.start === today ? 'today' : 'plain',
              title
            );
          })}
        </div>
        {cal.overdue.length > 0 && (
          <button
            type="button"
            className={`self-start rounded px-2 py-0.5 text-caption ${drill?.key === 'overdue' ? 'ring-2 ring-acc' : ''} bg-red-bg text-red`}
            onClick={() => toggle({ key: 'overdue', label: tl(lang, 'cockpit.calendar.overdue'), ids: cal.overdue })}
            data-calendar-day="overdue"
          >
            {tl(lang, 'cockpit.calendar.overdue')} <span className="font-mono">{cal.overdue.length}</span>
          </button>
        )}
      </div>
      <Drill p={p} drill={drill} onClose={close} />
    </>
  );
}

// ------------------------------------------------------------------ branch chain

/** The refs of a chain with the number of commits each next one lacks; a click lists them (the first gap opens) */
export function ChainView(p: ViewProps) {
  const { w, rows, lang, tv, vars } = p;
  const refs = useMemo(() => chainRefs(resolveParams(w.source.params, vars ?? {}).params.chain), [w.source.params, vars]);
  const pairs = useMemo(() => chainPairs(refs, rows), [refs, rows]);
  const [picked, setPicked] = useState<string | null>(null);
  const key = (x: { from: string; to: string }) => `${x.from}..${x.to}`;
  const open = pairs.find((x) => key(x) === picked) ?? (picked === null ? pairs.find((x) => x.rows.length) : undefined);
  if (refs.length < 2) return <p className="px-3.5 py-4 text-body-s text-muted">{tl(lang, 'cockpit.chain.none')}</p>;
  return (
    <>
      <div className={`flex flex-wrap items-center gap-1.5 ${pad(tv)}`} data-cockpit-rows data-cockpit-chain>
        {refs.map((ref, i) => {
          const pair = pairs[i];
          return (
            <span key={ref} className="inline-flex items-center gap-1.5">
              <span className="rounded-md bg-raised px-2.5 py-1 font-mono text-body-s text-strong">{ref}</span>
              {pair && (
                <button
                  type="button"
                  className={`rounded px-1.5 py-0.5 font-mono text-caption ${pair.rows.length ? 'bg-amber-bg text-amber' : 'text-green'} ${open && key(open) === key(pair) ? 'ring-2 ring-acc' : ''}`}
                  onClick={() => setPicked(open && key(open) === key(pair) ? '' : key(pair))}
                  aria-label={tl(lang, 'cockpit.chain.missing', { n: pair.rows.length, from: pair.from, to: pair.to })}
                  title={tl(lang, 'cockpit.chain.missing', { n: pair.rows.length, from: pair.from, to: pair.to })}
                  data-chain-pair={key(pair)}
                  data-count={pair.rows.length}
                >
                  → {pair.rows.length} →
                </button>
              )}
            </span>
          );
        })}
      </div>
      {open && open.rows.length > 0 && (
        <Drill p={p} drill={{ key: key(open), label: tl(lang, 'cockpit.chain.missing', { n: open.rows.length, from: open.from, to: open.to }), ids: open.rows.map((r) => r.id) }} onClose={() => setPicked('')} />
      )}
    </>
  );
}
