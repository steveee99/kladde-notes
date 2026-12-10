/**
 * The chart building blocks of `ui` (plugin API 1.6): plain data in, Werkbank tokens out, so plugin views follow the
 * account's accent and the color scheme. Everything is drawn through React (text, SVG); nothing from a plugin becomes HTML.
 */
import { useMemo } from 'react';
import { localize, type PluginBadgeProps, type PluginBarsProps, type PluginChartDatum, type PluginCountProps, type PluginEmptyProps, type PluginLineProps, type PluginLoadingProps, type PluginPieProps, type PluginSegmentsProps, type PluginTone, type PluginTrendProps } from '@kladde/plugin-api/client';
import { locale, tl, useLang } from '../lib/i18n';
import { STATE_ICONS, STATE_TILE, duration, pieColors } from '../views/CockpitWidget';

const TONES: readonly PluginTone[] = ['neutral', 'accent', 'green', 'amber', 'red', 'violet'];
const TONE_TOKEN: Record<PluginTone, string> = { neutral: '--line2', accent: '--acc', green: '--green', amber: '--amber', red: '--red', violet: '--violet' };
const isTone = (t: unknown): t is PluginTone => TONES.includes(t as PluginTone);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const text = (v: unknown): string => (typeof v === 'string' ? v : String(v ?? ''));

/** A color per datum: its tone, else a stable one per label */
function colorsOf(data: readonly { label: string; tone?: PluginTone }[]): string[] {
  const picked = pieColors(data.filter((d) => !isTone(d.tone)).map((d) => d.label));
  return data.map((d) => (isTone(d.tone) ? `rgb(var(${TONE_TOKEN[d.tone]}))` : (picked.get(d.label) ?? 'rgb(var(--line2))')));
}

const cleanData = (data: readonly PluginChartDatum[] | undefined): PluginChartDatum[] =>
  (Array.isArray(data) ? data : []).slice(0, 40).map((d) => ({ label: text(d?.label), value: Math.max(0, num(d?.value)), ...(isTone(d?.tone) ? { tone: d.tone } : {}) }));

export function Pie({ data, label, total: showTotal = true }: PluginPieProps) {
  const lang = useLang();
  const items = useMemo(() => cleanData(data).filter((d) => d.value > 0), [data]);
  const colors = useMemo(() => colorsOf(items), [items]);
  const sum = items.reduce((n, d) => n + d.value, 0);
  if (!sum) return <Empty />;
  const r = 15.9155; // circumference 100
  const gap = items.length > 1 ? 1.2 : 0;
  let offset = 0;
  const nf = new Intl.NumberFormat(locale(lang));
  const summary = items.map((d) => `${d.label}: ${nf.format(d.value)}`).join(', ');
  return (
    <div className="flex flex-wrap items-center gap-4 px-3.5 py-3" data-plugin-chart="pie">
      <svg viewBox="0 0 42 42" className="h-28 w-28 shrink-0" role="img" aria-label={`${text(label)}: ${summary}`}>
        <circle cx="21" cy="21" r={r} fill="none" stroke="rgb(var(--line))" strokeWidth="6" />
        {items.map((d, i) => {
          const share = (d.value / sum) * 100;
          const dash = Math.max(0.01, share - gap);
          const el = <circle key={`${d.label}-${i}`} cx="21" cy="21" r={r} fill="none" stroke={colors[i]} strokeWidth="6" strokeDasharray={`${dash} ${100 - dash}`} strokeDashoffset={25 - offset - gap / 2} />;
          offset += share;
          return el;
        })}
        {showTotal && (
          <text x="21" y="21" textAnchor="middle" dominantBaseline="central" className="fill-[rgb(var(--strong))] font-mono" fontSize="8">
            {nf.format(sum)}
          </text>
        )}
      </svg>
      <ul className="min-w-[11rem] flex-1 space-y-1" aria-label={text(label)}>
        {items.map((d, i) => (
          <li key={`${d.label}-${i}`} className="flex items-center gap-2 text-body-s">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: colors[i] }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-text">{d.label}</span>
            <span className="font-mono text-caption text-soft">{nf.format(d.value)}</span>
            <span className="w-10 text-right font-mono text-caption text-muted">{Math.round((d.value / sum) * 100)} %</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Bars({ data, label, max, onSelect }: PluginBarsProps) {
  const lang = useLang();
  const nf = new Intl.NumberFormat(locale(lang));
  const groups = useMemo(
    () =>
      (Array.isArray(data) ? data : []).slice(0, 40).map((g) => {
        const split = Array.isArray(g?.split) ? cleanData(g.split) : [];
        const value = split.length ? split.reduce((n, d) => n + d.value, 0) : Math.max(0, num(g?.value));
        return { label: text(g?.label), value, tone: isTone(g?.tone) ? g.tone : undefined, split };
      }),
    [data]
  );
  const scale = Math.max(1, num(max) > 0 ? num(max) : 0, ...groups.map((g) => g.value));
  if (!groups.length) return <Empty />;
  return (
    <ul className="flex flex-col gap-1.5 px-3.5 py-3" aria-label={text(label)} data-plugin-chart="bars">
      {groups.map((g, i) => {
        const colors = colorsOf(g.split);
        const fill = g.split.length ? (
          g.split.map((d, j) => <span key={`${d.label}-${j}`} className="block h-full" style={{ width: `${(d.value / scale) * 100}%`, backgroundColor: colors[j] }} title={`${d.label}: ${nf.format(d.value)}`} />)
        ) : (
          <span className="block h-full rounded-full" style={{ width: `${(g.value / scale) * 100}%`, backgroundColor: `rgb(var(${TONE_TOKEN[g.tone ?? 'accent']}))` }} />
        );
        const row = (
          <>
            <span className="truncate text-left text-body-s text-soft" title={g.label}>
              {g.label}
            </span>
            <span className="flex h-2 overflow-hidden rounded-full bg-line">{fill}</span>
            <span className="font-mono text-caption text-muted">{nf.format(g.value)}</span>
          </>
        );
        const cls = 'grid grid-cols-[minmax(4rem,30%)_1fr_auto] items-center gap-2';
        return (
          <li key={`${g.label}-${i}`}>
            {onSelect ? (
              <button type="button" className={`${cls} w-full rounded outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-acc`} onClick={() => onSelect(g.label)}>
                {row}
              </button>
            ) : (
              <div className={cls}>{row}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const pointsOf = (points: PluginLineProps['points'] | undefined) =>
  (Array.isArray(points) ? points : [])
    .slice(0, 200)
    .map((p) => ({ at: num(p?.at), value: num(p?.value), tone: isTone(p?.tone) ? p.tone : undefined }))
    .sort((a, b) => a.at - b.at);

export function Line({ points, label, format = 'number' }: PluginLineProps) {
  const lang = useLang();
  const pts = useMemo(() => pointsOf(points), [points]);
  if (!pts.length) return <Empty />;
  const fmt = (v: number) => (format === 'duration' ? duration(v) : new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 1 }).format(v));
  const W = 300;
  const H = 110;
  const max = Math.max(...pts.map((p) => p.value)) || 1;
  const x = (i: number) => (pts.length === 1 ? W / 2 : 6 + (i / (pts.length - 1)) * (W - 12));
  const y = (v: number) => H - 6 - (v / max) * (H - 18);
  const last = pts[pts.length - 1];
  return (
    <div className="px-3.5 py-3" data-plugin-chart="line">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={`${text(label)}: ${fmt(last.value)}, max ${fmt(max)}`}>
        <line x1="0" x2={W} y1={H - 6} y2={H - 6} stroke="rgb(var(--line))" />
        <polyline points={pts.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} fill="none" stroke="rgb(var(--acc))" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

export function Trend({ points, label, current, previous }: PluginTrendProps) {
  const lang = useLang();
  const pts = useMemo(() => pointsOf(points), [points]);
  const nf = new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 1 });
  const cur = num(current);
  const delta = previous === undefined ? null : cur - num(previous);
  const width = 140;
  const height = 44;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const step = width / Math.max(1, pts.length - 1);
  const xy = pts.map((p, i) => [i * step, height - 4 - (p.value / max) * (height - 8)] as const);
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 px-3.5 py-3" data-plugin-chart="trend">
      <div className="min-w-0">
        <p className="text-caption text-muted">{text(label)}</p>
        <p className="font-mono text-[30px] leading-10 text-strong">{nf.format(cur)}</p>
        {delta !== null && (
          <p className="text-caption text-soft">
            <span aria-hidden>{delta > 0 ? '▲' : delta < 0 ? '▼' : '='}</span> {delta > 0 ? '+' : ''}
            {nf.format(delta)}
          </p>
        )}
      </div>
      {xy.length > 0 && (
        <svg viewBox={`-4 -4 ${width + 8} ${height + 8}`} className="h-12 w-36 shrink-0" role="img" aria-label={`${text(label)}: ${pts.map((p) => nf.format(p.value)).join(', ')}`}>
          <polyline points={xy.map(([px, py]) => `${px},${py}`).join(' ')} fill="none" stroke="rgb(var(--acc))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r="4" fill="rgb(var(--acc))" stroke="rgb(var(--panel))" strokeWidth="2" />
        </svg>
      )}
    </div>
  );
}

export function Count({ value, label, tone, icon }: PluginCountProps) {
  const lang = useLang();
  const t = isTone(tone) ? tone : 'neutral';
  const Icon = icon && icon in STATE_ICONS ? STATE_ICONS[icon] : null;
  return (
    <div className={`flex items-center gap-2.5 px-3.5 py-3 ${STATE_TILE[t]}`} data-plugin-chart="count" data-cockpit-state={t}>
      {Icon && <Icon size={26} className="shrink-0" />}
      <span className="font-mono text-[30px] leading-10">{new Intl.NumberFormat(locale(lang)).format(num(value))}</span>
      {label && <span className="min-w-0 flex-1 text-title-m">{text(label)}</span>}
    </div>
  );
}

export function Segments({ data, label }: PluginSegmentsProps) {
  const lang = useLang();
  const items = useMemo(() => cleanData(data).filter((d) => d.value > 0), [data]);
  const colors = useMemo(() => colorsOf(items), [items]);
  const sum = items.reduce((n, d) => n + d.value, 0);
  if (!sum) return <Empty />;
  const nf = new Intl.NumberFormat(locale(lang));
  return (
    <div className="flex flex-col gap-1.5 px-3.5 py-3" data-plugin-chart="segments">
      <ul className="flex h-9 w-full overflow-hidden rounded-md" aria-label={text(label)}>
        {items.map((d, i) => (
          <li key={`${d.label}-${i}`} className="min-w-0 border-r border-panel last:border-r-0" style={{ flex: `${d.value} 1 0`, backgroundColor: colors[i] }} title={`${d.label}: ${nf.format(d.value)} (${Math.round((d.value / sum) * 100)} %)`}>
            <span className="sr-only">{`${d.label}: ${nf.format(d.value)}`}</span>
          </li>
        ))}
      </ul>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted" aria-hidden>
        {items.map((d, i) => (
          <li key={`${d.label}-${i}`} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i] }} />
            {d.label} <span className="font-mono text-soft">{nf.format(d.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Badge({ text: content, tone, title }: PluginBadgeProps) {
  return (
    <span className={`wz-badge wz-badge-${isTone(tone) ? tone : 'neutral'}`} title={typeof title === 'string' && title ? title : undefined}>
      {text(content)}
    </span>
  );
}

export function Empty({ text: custom }: PluginEmptyProps) {
  const lang = useLang();
  return <p className="px-3.5 py-4 text-body-s text-muted">{custom ? localize(custom, lang) : tl(lang, 'cockpit.empty')}</p>;
}

export function Loading({ label }: PluginLoadingProps) {
  const lang = useLang();
  return (
    <div className="px-3.5 py-4" role="status">
      <span className="sr-only">{label ? localize(label, lang) : tl(lang, 'cockpit.loading')}</span>
      <div className="h-1 overflow-hidden rounded-full bg-line">
        <div className="load-bar-run h-full w-1/3 rounded-full bg-acc" />
      </div>
    </div>
  );
}
