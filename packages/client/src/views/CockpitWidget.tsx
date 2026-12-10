/**
 * One cockpit widget (dashboard tile or ```cockpit block in a note): asks the server for its rows, shows them as a
 * list, a table, a count or a board, keeps the last rows while offline and explains what is missing (a connection,
 * a variable, access). Values are text only; links go through `safeUrl`.
 */
import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  builtInWidgetActions,
  COCKPIT_HEATMAP_RUNS,
  COCKPIT_TIMELINE_BUCKETS,
  dateFieldsOf,
  highlightOf,
  isPluginView,
  pieSlices,
  timelineBuckets,
  HYGIENE,
  highlightRuleOf,
  resolveHighlights,
  resolveJenkinsInstance,
  resolveWidgetActionUrl,
  safeUrl,
  sourceDef,
  stateLabel,
  stateOf,
  trimChar,
  type CockpitActionIcon,
  type CockpitActionPosition,
  type CockpitFieldType,
  type CockpitHighlight,
  type CockpitLayoutWidget,
  type CockpitRelated,
  type CockpitResult,
  type CockpitRow,
  type CockpitSourceDef,
  type CockpitStateIcon,
  type CockpitStateTone,
  type CockpitTone,
  type CockpitValue,
  type CockpitWidget,
  type TicketHygiene,
} from '@kladde/shared';
import { ensureConnections, runWidget, useConnections, useResults, widgetState } from '../data/cockpit';
import {
  Activity,
  AlertTriangle,
  Ban,
  Bookmark,
  BugReport,
  CheckCircle2,
  Clock,
  CloudOff,
  Code,
  Dashboard,
  Database,
  Extension,
  ExternalLink,
  FileText,
  GitBranch,
  Globe,
  Info,
  Merge,
  RefreshCw,
  SlidersHorizontal,
  Star,
  SwapHoriz,
  Ticket,
  Users,
  Zap,
} from '../lib/icons';
import { compareText, locale, tl, useLang, type I18nKey, type Lang } from '../lib/i18n';
import { openTicketNote } from '../data/jiraNotes';
import { PluginViewBody, pluginViewMissingText } from '../plugins/PluginCockpit';
import { pluginNameOf, pluginViewFor } from '../plugins/registry';
import { AgingView, BarsView, CalendarView, CardsView, ChainView, LineView, MatrixView, SegmentsView, TrendView } from './CockpitCharts';

export const TONE: Record<CockpitTone, string> = {
  amber: 'bg-amber-bg text-amber',
  orange: 'bg-orange-bg text-orange',
  red: 'bg-red-bg text-red',
  pink: 'bg-pink-bg text-pink',
  violet: 'bg-violet-bg text-violet',
  blue: 'bg-blue-bg text-blue',
  teal: 'bg-teal-bg text-teal',
  green: 'bg-green-bg text-green',
  accent: 'bg-acc-bg text-acc-hi',
};
/** The token of each tone, for the edge mark and the tint of highlighted rows */
export const TONE_VAR: Record<CockpitTone, string> = {
  amber: '--amber',
  orange: '--orange',
  red: '--red',
  pink: '--pink',
  violet: '--violet',
  blue: '--blue',
  teal: '--teal',
  green: '--green',
  accent: '--acc',
};

/**
 * How a highlighted row looks: a mark on its left edge, or with `fill` also a soft background in the color. The tint is
 * the color at low strength over the surface, so it fits the dark, light and Mocha schemes alike.
 */
export function rowHighlightStyle(h: CockpitHighlight | null): CSSProperties | undefined {
  if (!h) return undefined;
  const color = h.color ?? `rgb(var(${TONE_VAR[h.tone]}))`;
  return {
    boxShadow: `inset 3px 0 0 ${color}`,
    ...(h.fill ? { backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` } : {}),
  };
}

const HEATMAP_BOX: Record<CockpitStateTone, string> = {
  green: 'bg-green',
  red: 'bg-red',
  amber: 'bg-amber',
  orange: 'bg-orange',
  pink: 'bg-pink',
  blue: 'bg-blue',
  teal: 'bg-teal',
  accent: 'bg-acc',
  violet: 'bg-violet',
  neutral: 'bg-line2',
};

/** A count tile in the color of its state */
export const STATE_TILE: Record<CockpitStateTone, string> = { ...TONE, neutral: 'bg-raised text-soft' };
export const STATE_ICONS: Record<Exclude<CockpitStateIcon, 'none'>, typeof Info> = { check: CheckCircle2, warning: AlertTriangle, error: Ban, clock: Clock, info: Info };

/** What stands out about a ticket (`jira.git`): red for what is wrong, amber for what wants a look */
const HYGIENE_TONE: Record<TicketHygiene, CockpitTone> = {
  done_open_mr: 'red',
  missing_release: 'red',
  conflicts: 'red',
  merged_not_done: 'amber',
  stale: 'amber',
  done_no_mr: 'amber',
};
const isHygiene = (v: unknown): v is TicketHygiene => typeof v === 'string' && (HYGIENE as readonly string[]).includes(v);

/** States of GitLab, Jenkins, Jira and plugins in the colors of the design */
export function stateTone(v: string): CockpitTone | null {
  const s = v.toLowerCase();
  if (/^(failed|failure|error|canceled|cancelled|conflict|broken_status|blocked_status|ci_still_running_failed|bad|down)$/.test(s)) return 'red';
  if (/^(success|passed|merged|mergeable|ready|approved|done|closed|erledigt|ok|good|up|healthy)$/.test(s)) return 'green';
  if (/^(reviewed)$/.test(s)) return 'blue';
  if (/^(running|pending|building|queued|created|active|in progress|in arbeit|ci_still_running|checking)$/.test(s)) return 'accent';
  if (/^(unstable|warning|warn|okay|skipped|manual|waiting_for_resource|aborted|not_approved|draft_status|discussions_not_resolved|need_rebase|requested_changes|unreviewed|review|in review)$/.test(s)) return 'amber';
  return null;
}

/** Values Kladde itself computes (merge request phase and review state) in the user's language; others as delivered */
const OWN_STATES = new Set(['draft', 'review', 'reviewed', 'ready', 'approved', 'requested_changes', 'unreviewed', 'none']);
export function stateText(v: string, lang: Lang): string {
  return OWN_STATES.has(v) ? tl(lang, `cockpit.state.${v}` as I18nKey) : v.replace(/_/g, ' ');
}

export function relativeTime(ms: number, lang: Lang, now = Date.now()): string {
  const diff = ms - now;
  const abs = Math.abs(diff);
  const fmt = new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto', style: 'short' });
  if (abs < 3_600_000) return fmt.format(Math.round(diff / 60_000), 'minute');
  if (abs < 86_400_000) return fmt.format(Math.round(diff / 3_600_000), 'hour');
  if (abs < 30 * 86_400_000) return fmt.format(Math.round(diff / 86_400_000), 'day');
  return new Date(ms).toLocaleDateString(locale(lang), { dateStyle: 'medium' });
}

export function duration(seconds: number): string {
  // Cycle times run into days: "3d 4h" reads better than "76:00:00"
  if (seconds >= 86_400) {
    const d = Math.floor(seconds / 86_400);
    const h = Math.floor((seconds % 86_400) / 3600);
    return h ? `${d}d ${h}h` : `${d}d`;
  }
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** One value as the field's type shows it */
export function FieldValue({ type, value, lang }: { type: CockpitFieldType; value: CockpitValue | undefined; lang: Lang }) {
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return <span className="text-faint">–</span>;
  switch (type) {
    case 'date':
      return typeof value === 'number' ? (
        <time className="whitespace-nowrap font-mono text-caption text-muted" dateTime={new Date(value).toISOString()} title={new Date(value).toLocaleString(locale(lang))}>
          {relativeTime(value, lang)}
        </time>
      ) : (
        <span>{String(value)}</span>
      );
    case 'duration':
      return <span className="font-mono text-caption text-muted">{typeof value === 'number' ? duration(value) : String(value)}</span>;
    case 'bool':
      return value === true ? <span className="text-soft">{tl(lang, 'cockpit.yes')}</span> : <span className="text-faint">{tl(lang, 'cockpit.no')}</span>;
    case 'key':
      return <span className="whitespace-nowrap font-mono text-caption text-acc-hi">{String(value)}</span>;
    case 'number':
      return <span className="font-mono text-caption">{String(value)}</span>;
    case 'state': {
      if (isHygiene(value)) return <span className={`pill whitespace-nowrap ${TONE[HYGIENE_TONE[value]]}`}>{tl(lang, `cockpit.hygiene.${value}` as I18nKey)}</span>;
      const tone = stateTone(String(value));
      return <span className={`pill whitespace-nowrap ${tone ? TONE[tone] : 'bg-raised text-soft'}`}>{stateText(String(value), lang)}</span>;
    }
    case 'labels':
      return (
        <span className="inline-flex flex-wrap gap-1">
          {(Array.isArray(value) ? value : [String(value)]).map((l) => (
            <span key={l} className="pill bg-raised text-soft">
              {l}
            </span>
          ))}
        </span>
      );
    default:
      return <span>{Array.isArray(value) ? value.join(', ') : String(value)}</span>;
  }
}

/** Fixed colors of the merge request phases; other values take the categorical order below */
const PIE_FIXED: Record<string, string> = {
  draft: 'rgb(var(--faint))',
  review: 'rgb(var(--amber))',
  reviewed: 'rgb(var(--blue))',
  ready: 'rgb(var(--green))',
  merged: 'rgb(var(--violet))',
  closed: 'rgb(var(--red))',
};
const PIE_ORDER: CockpitTone[] = ['blue', 'violet', 'teal', 'orange', 'pink', 'amber', 'green', 'red'];
const PIE_MAX = 8;

/** A stable color per value: known states keep theirs, others follow a hash into the fixed order (free slot first) */
export function pieColors(values: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<CockpitTone>();
  for (const v of values) if (PIE_FIXED[v]) out.set(v, PIE_FIXED[v]);
  for (const v of values) {
    if (out.has(v)) continue;
    if (v === '\u0000other') {
      out.set(v, 'rgb(var(--line2))');
      continue;
    }
    let h = 0;
    for (let i = 0; i < v.length; i++) h = (h * 31 + v.charCodeAt(i)) >>> 0;
    let tone = PIE_ORDER[h % PIE_ORDER.length];
    for (let i = 0; used.has(tone) && i < PIE_ORDER.length; i++) tone = PIE_ORDER[(h + i + 1) % PIE_ORDER.length];
    used.add(tone);
    out.set(v, `rgb(var(${TONE_VAR[tone]}))`);
  }
  return out;
}

/** Donut of the rows by one field, with a legend (label, count, share); the rest beyond eight slices is "other" */
function PieView({ w, rows, lang, def, tv }: ViewProps) {
  const field = w.groupBy || def?.fields.find((f) => f.type === 'state')?.key || def?.titleField || 'status';
  const fd = def?.fields.find((f) => f.key === field);
  const slices = useMemo(() => {
    const all = pieSlices(rows, field);
    if (all.length <= PIE_MAX) return all;
    const rest = all.slice(PIE_MAX - 1).reduce((n, x) => n + x.count, 0);
    return [...all.slice(0, PIE_MAX - 1), { value: '\u0000other', count: rest }];
  }, [rows, field]);
  const colors = useMemo(() => pieColors(slices.map((x) => x.value)), [slices]);
  const total = slices.reduce((n, x) => n + x.count, 0);
  const label = (v: string) => (v === '\u0000other' ? tl(lang, 'cockpit.pieOther') : v === '' ? tl(lang, 'cockpit.noValue') : fd?.type === 'state' ? stateText(v, lang) : v);
  const r = 15.9155; // circumference 100
  const gap = slices.length > 1 ? 1.2 : 0;
  let offset = 0;
  const summary = slices.map((x) => `${label(x.value)}: ${x.count}`).join(', ');
  return (
    <div className={`flex flex-wrap items-center gap-4 ${tv ? 'min-h-0 flex-1 p-2.5' : 'px-3.5 py-3'}`} data-cockpit-rows data-cockpit-pie>
      <svg viewBox="0 0 42 42" className={tv ? 'h-24 w-24 shrink-0' : 'h-28 w-28 shrink-0'} role="img" aria-label={`${fd?.label[lang] ?? field}: ${summary}`}>
        <circle cx="21" cy="21" r={r} fill="none" stroke="rgb(var(--line))" strokeWidth="6" />
        {slices.map((x) => {
          const share = (x.count / total) * 100;
          const dash = Math.max(0.01, share - gap);
          const el = (
            <circle
              key={x.value}
              cx="21"
              cy="21"
              r={r}
              fill="none"
              stroke={colors.get(x.value)}
              strokeWidth="6"
              strokeDasharray={`${dash} ${100 - dash}`}
              strokeDashoffset={25 - offset - gap / 2}
              data-pie-slice={x.value}
              className="transition-opacity hover:opacity-80"
            >
              <title>{`${label(x.value)}: ${x.count} (${Math.round(share)} %)`}</title>
            </circle>
          );
          offset += share;
          return el;
        })}
        <text x="21" y="21" textAnchor="middle" dominantBaseline="central" className="fill-[rgb(var(--strong))] font-mono" fontSize="8">
          {total}
        </text>
      </svg>
      <ul className="min-w-[11rem] flex-1 space-y-1" aria-label={fd?.label[lang] ?? field}>
        {slices.map((x) => (
          <li key={x.value} className="flex items-center gap-2 text-body-s" data-pie-legend={x.value}>
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: colors.get(x.value) }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-text">{label(x.value)}</span>
            <span className="font-mono text-caption text-soft">{x.count}</span>
            <span className="w-10 text-right font-mono text-caption text-muted">{Math.round((x.count / total) * 100)} %</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Bars of rows per day or week by a date field (merges per day), the last `buckets` up to today */
function TimelineView({ w, rows, lang, def, tv }: ViewProps) {
  const field = w.groupBy && def?.fields.some((f) => f.key === w.groupBy && f.type === 'date') ? w.groupBy : (dateFieldsOf(def)[0]?.key ?? 'created');
  const bucket = w.bucket ?? 'day';
  const bars = useMemo(() => timelineBuckets(rows, field, bucket, w.buckets ?? COCKPIT_TIMELINE_BUCKETS.default), [rows, field, bucket, w.buckets]);
  const max = Math.max(1, ...bars.map((b) => b.count));
  const sum = bars.reduce((n, b) => n + b.count, 0);
  const fmt = (t: number, long = false) =>
    new Date(t).toLocaleDateString(locale(lang), long ? { weekday: bucket === 'day' ? 'short' : undefined, day: '2-digit', month: '2-digit', year: 'numeric' } : { day: '2-digit', month: '2-digit' });
  const fd = def?.fields.find((f) => f.key === field);
  const tip = (b: { start: number; count: number }) => `${bucket === 'week' ? tl(lang, 'cockpit.weekOf', { date: fmt(b.start, true) }) : fmt(b.start, true)}: ${b.count}`;
  const mid = bars[Math.floor(bars.length / 2)];
  return (
    <div className={`flex flex-col gap-1.5 ${tv ? 'min-h-0 flex-1 p-2.5' : 'px-3.5 py-3'}`} data-cockpit-rows data-cockpit-timeline>
      <div className="flex items-baseline gap-2 text-caption text-muted">
        <span className="font-mono text-body-m text-strong">{sum}</span>
        <span>{tl(lang, bucket === 'week' ? 'cockpit.timelineSumWeeks' : 'cockpit.timelineSumDays', { n: bars.length, field: fd?.label[lang] ?? field })}</span>
        <span className="ml-auto font-mono">max {max}</span>
      </div>
      <div className={`flex items-end gap-[2px] border-b border-line ${tv ? 'min-h-16 flex-1' : 'h-28'}`} role="list" aria-label={fd?.label[lang] ?? field}>
        {bars.map((b) => (
          <div key={b.start} role="listitem" className="group flex h-full min-w-0 flex-1 items-end" title={tip(b)} aria-label={tip(b)} data-timeline-bar={b.count}>
            <div
              className={`w-full rounded-t-[3px] ${b.count ? 'bg-acc group-hover:bg-acc-hi' : 'bg-line'}`}
              style={{ height: b.count ? `${Math.max(4, (b.count / max) * 100)}%` : '2px' }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between font-mono text-caption text-faint">
        <span>{fmt(bars[0].start)}</span>
        {bars.length > 6 && <span>{fmt(mid.start)}</span>}
        <span>{fmt(bars[bars.length - 1].start)}</span>
      </div>
    </div>
  );
}

const SourceIcon = ({ w, size = 16 }: { w: CockpitWidget; size?: number }) => {
  const kind = w.source.kind;
  const Icon =
    kind === 'gitlab.jobs'
      ? BugReport
      : kind === 'jenkins.builds'
        ? Activity
        : kind === 'jira.issues' || kind === 'jira.git'
          ? Ticket
          : kind === 'gitlab.projects' || kind === 'gitlab.branches' || kind === 'gitlab.tags'
            ? GitBranch
            : kind === 'gitlab.registry' || kind === 'gitlab.packages'
              ? Database
              : kind === 'gitlab.groups'
                ? Users
                : kind === 'gitlab.compare'
                  ? SwapHoriz
                  : kind.startsWith('plugin:')
                    ? Extension
                    : Merge;
  return <Icon size={size} />;
};

/**
 * Jira widgets open a ticket as a note (`/jira/KEY`) instead of leaving for Jira; Ctrl/Cmd-click still opens Jira.
 * Null for every other source.
 */
const TicketOpener = createContext<((row: CockpitRow) => void) | null>(null);

const isJiraSource = (w: CockpitWidget) => w.source.kind === 'jira.git' || w.source.kind === 'jira.issues';

function ticketOpenerFor(w: CockpitWidget): ((row: CockpitRow) => void) | null {
  if (!isJiraSource(w)) return null;
  return (row) => {
    const key = typeof row.values.key === 'string' ? row.values.key : '';
    if (key && row.url) openTicketNote(key, row.url, w.source.params);
  };
}

/** A click that opens the ticket note, unless a modifier asks for the browser's own way */
function ticketClick(open: ((row: CockpitRow) => void) | null, row: CockpitRow | undefined) {
  if (!open || !row || typeof row.values.key !== 'string') return undefined;
  return (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    open(row);
  };
}

export function RowLink({ row, children, className = '' }: { row: CockpitRow; children: ReactNode; className?: string }) {
  const open = useContext(TicketOpener);
  const href = row.url ? safeUrl(row.url) : '';
  if (!href) return <span className={className}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`hover:underline ${className}`} onClick={ticketClick(open, row)} data-ticket-open={open ? String(row.values.key ?? '') : undefined}>
      {children}
    </a>
  );
}

/** Resolves a field's click target from explicit `row.links`, Jira key cross-linking, or primary title/key fallback */
function resolveFieldHref(row: CockpitRow, fieldKey: string, defType: CockpitFieldType | undefined, titleField: string, jiraUrl?: string): string {
  const direct = row.links?.[fieldKey];
  if (direct) return safeUrl(direct) ?? '';
  const val = row.values[fieldKey];
  if (fieldKey === 'jira' && typeof val === 'string' && /^[A-Z][A-Z0-9_]*-\d+$/.test(val.trim()) && jiraUrl) {
    return safeUrl(`${trimChar(jiraUrl.trim(), '/')}/browse/${encodeURIComponent(val.trim())}`) ?? '';
  }
  if (fieldKey === 'jira' || fieldKey === 'parent' || fieldKey === 'pipeline') return '';
  if (fieldKey === titleField || defType === 'key') return (row.url ? safeUrl(row.url) : '') ?? '';
  return '';
}

function CellLink({ href, field, children, className = '', row }: { href: string; field?: string; children: ReactNode; className?: string; row?: CockpitRow }) {
  const open = useContext(TicketOpener);
  if (!href) return <>{children}</>;
  // The ticket's own link (its key or title) opens the ticket note in Jira widgets
  const own = !!row && (field === 'key' || href === (row.url ? safeUrl(row.url) : null));
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`hover:text-acc-hi hover:underline ${className}`} data-cockpit-cell-link={field} onClick={own ? ticketClick(open, row) : undefined}>
      {children}
    </a>
  );
}

export type ViewProps = { w: CockpitWidget; rows: CockpitRow[]; lang: Lang; def?: CockpitSourceDef; jiraUrl?: string; tv?: boolean; vars?: Record<string, string> };

export function ListView({ w, rows, lang, def, jiraUrl, tv }: ViewProps) {
  const titleField = def?.titleField ?? w.fields[0] ?? 'title';
  const rest = w.fields.filter((f) => f !== titleField);
  return (
    <ul className={`divide-y divide-line ${tv ? 'min-h-0 flex-1 overflow-hidden' : ''}`} data-cockpit-rows>
      {rows.map((r) => {
        const hl = highlightRuleOf(r, w);
        return (
          <li key={r.id} className={`flex items-start gap-3 ${tv ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'}`} style={rowHighlightStyle(hl)} data-tone={hl?.tone} data-fill={hl?.fill ? 'true' : undefined}>
            <div className="min-w-0 flex-1">
              <RowLink row={r} className={`block truncate ${tv ? 'text-body-s' : 'text-body-m'} text-text`}>
                {String(r.values[titleField] ?? r.id)}
              </RowLink>
              {rest.length > 0 && (
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-body-s text-muted">
                  {rest.map((f) => {
                    const fd = def?.fields.find((x) => x.key === f);
                    if (!fd) return null;
                    const href = resolveFieldHref(r, f, fd.type, titleField, jiraUrl);
                    return (
                      <CellLink key={f} href={href} field={f} row={r}>
                        <FieldValue type={fd.type} value={r.values[f]} lang={lang} />
                      </CellLink>
                    );
                  })}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function TableView({ w, rows, lang, def, jiraUrl, tv }: ViewProps) {
  const titleField = def?.titleField ?? w.fields[0] ?? 'title';
  return (
    <div className={tv ? 'min-h-0 flex-1 overflow-hidden' : 'overflow-x-auto'}>
      <table className={`w-full border-collapse text-body-s ${tv ? 'table-fixed' : 'min-w-[560px]'}`} data-cockpit-rows>
        <thead>
          <tr className="text-left text-caption text-muted">
            {w.fields.map((f) => (
              <th key={f} scope="col" className={`${tv ? 'truncate px-2 py-1' : 'px-3.5 py-2'} font-medium`}>
                {def?.fields.find((x) => x.key === f)?.label[lang] ?? f}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const hl = highlightRuleOf(r, w);
            return (
              <tr key={r.id} className="border-t border-line" style={rowHighlightStyle(hl)} data-tone={hl?.tone} data-fill={hl?.fill ? 'true' : undefined}>
                {w.fields.map((f) => {
                  const fd = def?.fields.find((x) => x.key === f);
                  const cell = fd ? <FieldValue type={fd.type} value={r.values[f]} lang={lang} /> : <span>{String(r.values[f] ?? '–')}</span>;
                  const href = resolveFieldHref(r, f, fd?.type, titleField, jiraUrl);
                  return (
                    <td key={f} className={`${tv ? 'truncate px-2 py-1' : 'px-3.5 py-2'} align-top text-body`}>
                      <CellLink href={href} field={f} row={r}>
                        {cell}
                      </CellLink>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BoardView({ w, rows, lang, def, jiraUrl, tv }: ViewProps) {
  const titleField = def?.titleField ?? w.fields[0] ?? 'title';
  const group = w.groupBy ?? 'status';
  const lanes = useMemo(() => {
    const map = new Map<string, CockpitRow[]>();
    for (const r of rows) {
      const v = r.values[group];
      const key = Array.isArray(v) ? (v[0] ?? '') : v === null || v === undefined ? '' : String(v);
      const lane = map.get(key);
      if (lane) lane.push(r);
      else map.set(key, [r]);
    }
    return [...map].sort(([a], [b]) => compareText(a, b, lang));
  }, [rows, group, lang]);
  const rest = w.fields.filter((f) => f !== titleField);
  return (
    <div className={`flex ${tv ? 'min-h-0 flex-1 gap-2 overflow-hidden p-2' : 'gap-3 overflow-x-auto p-3'}`} data-cockpit-rows>
      {lanes.map(([lane, items]) => (
        <div key={lane} className={`flex flex-col ${tv ? 'min-w-0 flex-1 gap-1.5 overflow-hidden' : 'w-60 shrink-0 gap-2'}`}>
          <div className="flex items-center gap-1.5 text-caption text-muted">
            <span className="truncate">{lane || tl(lang, 'cockpit.noValue')}</span>
            <span className="font-mono">{items.length}</span>
          </div>
          {items.map((r) => {
            const hl = highlightRuleOf(r, w);
            return (
              <div key={r.id} className={`rounded-md border border-line bg-raised ${tv ? 'px-2 py-1.5' : 'px-2.5 py-2'}`} style={rowHighlightStyle(hl)} data-tone={hl?.tone} data-fill={hl?.fill ? 'true' : undefined}>
                <RowLink row={r} className={`block text-body-s text-text ${tv ? 'truncate' : ''}`}>
                  {String(r.values[titleField] ?? r.id)}
                </RowLink>
                {rest.length > 0 && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
                    {rest.map((f) => {
                      const fd = def?.fields.find((x) => x.key === f);
                      if (!fd) return null;
                      const href = resolveFieldHref(r, f, fd.type, titleField, jiraUrl);
                      return (
                        <CellLink key={f} href={href} field={f} row={r}>
                          <FieldValue type={fd.type} value={r.values[f]} lang={lang} />
                        </CellLink>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * Vertical uptime-style heatmap: one row per item (`groupBy`, or job/project/title), showing a strip of
 * status bars for the most recent N runs (oldest left, newest right) with tooltips and links to each run.
 */
function HeatmapView({ w, rows, lang, def, jiraUrl, tv }: ViewProps) {
  const titleField = def?.titleField ?? w.fields[0] ?? 'title';
  const group = w.groupBy || def?.fields.find((f) => f.key === 'job' || f.key === 'name' || f.key === 'project')?.key || titleField;
  const groupDef = def?.fields.find((f) => f.key === group);
  const stateKey = def?.fields.find((f) => f.type === 'state')?.key ?? (rows.some((r) => r.values.status !== undefined) ? 'status' : undefined);
  const timeKey = def?.fields.find((f) => f.type === 'date')?.key ?? 'finished';
  const maxRuns = w.heatmapRuns ?? COCKPIT_HEATMAP_RUNS.default;
  const metaFields = w.fields.filter((f) => f !== group && f !== titleField && f !== stateKey && f !== timeKey).slice(0, 2);

  const entries = useMemo(() => {
    const map = new Map<string, CockpitRow[]>();
    for (const r of rows) {
      const v = r.values[group] ?? r.values[titleField];
      const key = Array.isArray(v) ? (v[0] ?? r.id) : v === null || v === undefined || v === '' ? tl(lang, 'cockpit.noValue') : String(v);
      const list = map.get(key);
      if (list) list.push(r);
      else map.set(key, [r]);
    }
    return [...map].map(([label, list]) => {
      const chronological = [...list].sort((a, b) => {
        const ta = typeof a.values[timeKey] === 'number' ? (a.values[timeKey] as number) : 0;
        const tb = typeof b.values[timeKey] === 'number' ? (b.values[timeKey] as number) : 0;
        if (ta !== tb) return ta - tb;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      return { label, runs: chronological.slice(-maxRuns) };
    });
  }, [rows, group, titleField, timeKey, maxRuns, lang]);

  return (
    <ul className={`divide-y divide-line ${tv ? 'min-h-0 flex-1 overflow-hidden' : ''}`} data-cockpit-rows data-cockpit-heatmap>
      {entries.map(({ label, runs }) => {
        const latest = runs[runs.length - 1];
        const groupHref =
          (latest.links?.[group] ? safeUrl(latest.links[group]) : '') ||
          resolveFieldHref(latest, group, groupDef?.type, titleField, jiraUrl) ||
          (latest.url ? safeUrl(latest.url) : '') ||
          '';
        const tones = runs.map((r): CockpitStateTone => highlightOf(r, w) ?? (stateKey ? stateTone(String(r.values[stateKey] ?? '')) : null) ?? 'neutral');
        // An own highlight color paints the box itself
        const ownColors = runs.map((r) => highlightRuleOf(r, w)?.color);
        const okCount = tones.filter((t) => t === 'green').length;
        const latestTime = typeof latest.values[timeKey] === 'number' ? (latest.values[timeKey] as number) : null;
        return (
          <li key={label} className={tv ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'} data-heatmap-row={label}>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <div className="min-w-0 flex-1 truncate text-body-s font-medium text-text">
                {groupHref ? (
                  <a href={groupHref} target="_blank" rel="noopener noreferrer" className="hover:text-acc-hi hover:underline">
                    {label}
                  </a>
                ) : (
                  <span>{label}</span>
                )}
              </div>
              {metaFields.map((f) => {
                const fd = def?.fields.find((x) => x.key === f);
                if (!fd) return null;
                const href = resolveFieldHref(latest, f, fd.type, titleField, jiraUrl);
                return (
                  <span key={f} className="text-caption text-muted">
                    <CellLink href={href} field={f} row={latest}>
                      <FieldValue type={fd.type} value={latest.values[f]} lang={lang} />
                    </CellLink>
                  </span>
                );
              })}
              {stateKey && latest.values[stateKey] !== undefined && <FieldValue type="state" value={latest.values[stateKey]} lang={lang} />}
              <span className="font-mono text-caption text-muted">{tl(lang, 'cockpit.heatmapPassRate', { ok: okCount, total: runs.length })}</span>
              {latestTime !== null && <FieldValue type="date" value={latestTime} lang={lang} />}
            </div>
            <div className={`${tv ? 'mt-1' : 'mt-1.5'} flex items-center gap-1`} role="list" aria-label={label}>
              {runs.map((r, i) => {
                const tone = tones[i];
                const boxStyle = ownColors[i] ? { backgroundColor: ownColors[i] } : undefined;
                const href = r.url ? safeUrl(r.url) : '';
                const tip = [
                  String(r.values[titleField] ?? r.id),
                  stateKey && r.values[stateKey] ? String(r.values[stateKey]) : '',
                  typeof r.values[timeKey] === 'number' ? relativeTime(r.values[timeKey] as number, lang) : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                const cls = `${tv ? 'h-4' : 'h-5'} min-w-2 flex-1 max-w-4 rounded-[3px] transition-opacity hover:opacity-80 ${HEATMAP_BOX[tone]} ${i === runs.length - 1 ? 'ring-1 ring-inset ring-black/20 dark:ring-white/25' : 'opacity-90'}`;
                return href ? (
                  <a key={r.id} role="listitem" href={href} target="_blank" rel="noopener noreferrer" className={cls} style={boxStyle} title={tip} aria-label={tip} data-heatmap-run={r.id} data-tone={tone} />
                ) : (
                  <span key={r.id} role="listitem" className={cls} style={boxStyle} title={tip} aria-label={tip} data-heatmap-run={r.id} data-tone={tone} />
                );
              })}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** A merge request's state for its color (a draft counts on its own) */
type RelState = 'opened' | 'draft' | 'merged' | 'closed' | 'locked';
const relState = (m: CockpitRelated): RelState => (m.state === 'opened' && m.draft ? 'draft' : m.state === 'merged' || m.state === 'closed' || m.state === 'locked' ? m.state : 'opened');
const REL_TEXT: Record<RelState, string> = { opened: 'text-acc-hi', draft: 'text-muted', merged: 'text-green', closed: 'text-red', locked: 'text-amber' };
const REL_DOT: Record<RelState, string> = { opened: 'bg-acc', draft: 'bg-line2', merged: 'bg-green', closed: 'bg-red', locked: 'bg-amber' };

function RelatedDots({ related }: { related: CockpitRelated[] }) {
  const shown = related.slice(0, 6);
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" aria-hidden="true">
      {shown.map((m) => (
        <span key={m.id} className={`h-2 w-2 rounded-full ${REL_DOT[relState(m)]}`} />
      ))}
      {related.length > shown.length && <span className="ml-0.5 font-mono text-caption text-faint">+{related.length - shown.length}</span>}
    </span>
  );
}

/** The Jenkins build that took a merge in */
function BuildBadge({ build, lang }: { build: NonNullable<CockpitRelated['build']>; lang: Lang }) {
  const tone = stateTone(build.status === 'pending' ? 'skipped' : build.status);
  const href = (build.url ? safeUrl(build.url) : '') ?? '';
  const label = `${tl(lang, 'cockpit.rel.build', { number: build.number !== null ? `#${build.number}` : '' }).trim()} · ${tl(lang, `cockpit.build.${build.status}` as I18nKey)}`;
  const body = (
    <span className={`pill inline-flex items-center gap-1 ${tone ? TONE[tone] : 'bg-raised text-soft'}`} title={tl(lang, 'cockpit.rel.buildTitle', { job: build.job })} data-build={build.status}>
      <Activity size={12} />
      {label}
    </span>
  );
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="hover:opacity-80">
      {body}
    </a>
  ) : (
    body
  );
}

/** Why a ticket stands out, in a sentence */
function hygieneHint(r: CockpitRow, lang: Lang): string {
  const h = r.values.hygiene;
  if (!isHygiene(h)) return '';
  const versions = Array.isArray(r.values.missingIn) ? r.values.missingIn.join(', ') : '';
  return tl(lang, `cockpit.hygieneHint.${h}` as I18nKey, { versions, days: String(r.values.staleDays ?? '') });
}

function RelatedCard({ m, lang }: { m: CockpitRelated; lang: Lang }) {
  const st = relState(m);
  const href = (m.url ? safeUrl(m.url) : '') ?? '';
  const byBranch = m.match === 'branch';
  return (
    <li className="rounded-md border border-line bg-bg px-3 py-2" data-cockpit-related={m.id} data-state={st} data-match={m.match}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`text-label-m ${REL_TEXT[st]}`}>{tl(lang, `cockpit.rel.state.${st}` as I18nKey)}</span>
        <CellLink href={href} field="ref">
          <span className="font-mono text-caption text-soft">
            {m.project} {m.ref}
          </span>
        </CellLink>
        {m.conflicts && <span className="pill bg-red-bg text-red">{tl(lang, 'cockpit.rel.conflicts')}</span>}
        {m.build && <BuildBadge build={m.build} lang={lang} />}
        <span className="flex-1" />
        <span className="pill inline-flex items-center gap-1 bg-raised text-soft" title={tl(lang, byBranch ? 'cockpit.rel.byBranchHint' : 'cockpit.rel.byTitleHint')}>
          {byBranch ? <GitBranch size={12} /> : <FileText size={12} />}
          {tl(lang, byBranch ? 'cockpit.rel.byBranch' : 'cockpit.rel.byTitle')}
        </span>
      </div>
      <CellLink href={href} field="title" className="mt-1 block text-body-s text-text">
        {m.title || m.ref}
      </CellLink>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-caption text-muted">
        <span className={`min-w-0 truncate ${byBranch ? 'rounded bg-amber-bg px-1 text-amber' : ''}`}>{m.branch}</span>
        <span aria-hidden="true">→</span>
        <span className="truncate">{m.target}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-faint">
        {m.author && <span>{m.author}</span>}
        {m.merged !== null ? (
          <span>{tl(lang, 'cockpit.rel.mergedAt', { time: relativeTime(m.merged, lang) })}</span>
        ) : (
          m.updated !== null && <span>{tl(lang, 'cockpit.rel.updatedAt', { time: relativeTime(m.updated, lang) })}</span>
        )}
      </div>
    </li>
  );
}

/**
 * Tickets with their merge requests (source `jira.git`): the tickets on the left as the way in, the selected one's
 * merge requests and the branches it went into on the right. Narrow tiles stack both; the wallboard shows the list.
 */
function RelationsView({ w, rows, lang, def, jiraUrl, tv }: ViewProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const titleField = def?.titleField ?? 'title';
  const rest = w.fields.filter((f) => f !== titleField && f !== 'key');
  const q = query.trim().toLowerCase();
  const visible = q ? rows.filter((r) => `${r.values.key ?? ''} ${r.values[titleField] ?? ''}`.toLowerCase().includes(q)) : rows;
  const current = rows.find((r) => r.id === selected) ?? visible[0] ?? null;
  const related = current?.related ?? [];
  const mergedInto = current && Array.isArray(current.values.mergedInto) ? current.values.mergedInto : [];
  const key = current ? String(current.values.key ?? '') : '';
  const keyHref = current ? resolveFieldHref(current, 'key', 'key', titleField, jiraUrl) : '';
  return (
    <div className={`flex flex-wrap ${tv ? 'min-h-0 flex-1 overflow-hidden' : ''}`} data-cockpit-rows data-cockpit-relations>
      <div className={`flex min-w-[220px] flex-1 flex-col ${tv ? '' : 'border-line bg-bar sm:border-r'}`}>
        {!tv && rows.length > 6 && (
          <div className="border-b border-line px-2.5 py-1.5">
            <input
              type="search"
              className="input !h-8 w-full text-body-s"
              placeholder={tl(lang, 'cockpit.rel.filter')}
              aria-label={tl(lang, 'cockpit.rel.filter')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        <ul className="divide-y divide-line" aria-label={tl(lang, 'cockpit.rel.ticketsOf')}>
          {visible.map((r) => {
            const hl = highlightRuleOf(r, w);
            const on = !tv && current?.id === r.id;
            return (
              <li key={r.id} style={rowHighlightStyle(hl)} data-tone={hl?.tone} data-fill={hl?.fill ? 'true' : undefined}>
                <button
                  type="button"
                  className={`block w-full text-left ${tv ? 'px-2.5 py-1.5' : 'px-3 py-2'} ${on ? 'bg-acc-bg' : 'hover:bg-raised'}`}
                  onClick={() => setSelected(r.id)}
                  aria-pressed={on}
                  data-cockpit-ticket={String(r.values.key ?? r.id)}
                >
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-caption text-acc-hi">{String(r.values.key ?? '')}</span>
                    <span className="flex-1" />
                    {isHygiene(r.values.hygiene) && (
                      <span className={HYGIENE_TONE[r.values.hygiene] === 'red' ? 'text-red' : 'text-amber'} title={hygieneHint(r, lang)} data-hygiene={r.values.hygiene}>
                        <AlertTriangle size={14} />
                      </span>
                    )}
                    {r.related?.length ? <RelatedDots related={r.related} /> : <span className="text-caption text-faint">–</span>}
                  </span>
                  <span className={`mt-0.5 block truncate ${tv ? 'text-body-s' : 'text-body-m'} text-text`}>{String(r.values[titleField] ?? r.id)}</span>
                  {rest.length > 0 && (
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-body-s text-muted">
                      {rest.map((f) => {
                        const fd = def?.fields.find((x) => x.key === f);
                        return fd ? <FieldValue key={f} type={fd.type} value={r.values[f]} lang={lang} /> : null;
                      })}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
          {!visible.length && <li className="px-3 py-3 text-body-s text-muted">{tl(lang, 'cockpit.rel.noMatch')}</li>}
        </ul>
      </div>
      {current && !tv && (
        <div className="min-w-[280px] flex-[2] border-t border-line px-3.5 py-3 sm:border-t-0" data-cockpit-ticket-detail={key}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <CellLink href={keyHref} field="key" row={current}>
                <span className="font-mono text-caption text-acc-hi">{key}</span>
              </CellLink>
              <p className="mt-0.5 text-title-s text-text">{String(current.values[titleField] ?? '')}</p>
            </div>
            {current.values.status ? <FieldValue type="state" value={current.values.status} lang={lang} /> : null}
            <button type="button" className="btn-text !h-7 shrink-0 !px-2" onClick={() => current.url && openTicketNote(key, current.url, w.source.params)} data-ticket-details={key}>
              <FileText size={14} /> {tl(lang, 'cockpit.detail.open')}
            </button>
          </div>
          {isHygiene(current.values.hygiene) && (
            <p
              className={`mt-2 flex items-start gap-2 rounded-md px-2.5 py-1.5 text-body-s ${TONE[HYGIENE_TONE[current.values.hygiene]]}`}
              data-cockpit-hygiene={current.values.hygiene}
            >
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              {hygieneHint(current, lang)}
            </p>
          )}
          <p className="section-label mt-3">{tl(lang, 'cockpit.rel.mergedInto')}</p>
          <div className="mt-1 flex flex-wrap gap-1.5" data-cockpit-merged-into>
            {mergedInto.length ? (
              mergedInto.map((b) => (
                <span key={b} className="pill inline-flex items-center gap-1 bg-green-bg font-mono text-green">
                  <Merge size={12} />
                  {b}
                </span>
              ))
            ) : (
              <span className="text-body-s text-muted">{tl(lang, 'cockpit.rel.notMerged')}</span>
            )}
          </div>
          <TimingLine row={current} lang={lang} />
          <p className="section-label mt-3">{tl(lang, 'cockpit.rel.mrs', { count: related.length })}</p>
          {related.length ? (
            <ul className="mt-1 flex flex-col gap-2">
              {related.map((m) => (
                <RelatedCard key={m.id} m={m} lang={lang} />
              ))}
            </ul>
          ) : (
            <p className="mt-1 rounded-md border border-dashed border-line px-3 py-3 text-body-s text-muted">{tl(lang, 'cockpit.rel.noMrs', { key })}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** How long the ticket's merge requests took: to the merge, open so far, from the merge to done */
function TimingLine({ row, lang }: { row: CockpitRow; lang: Lang }) {
  const items = (['cycleTime', 'openFor', 'mergeToDone'] as const)
    .map((k) => ({ k, v: row.values[k] }))
    .filter((x): x is { k: 'cycleTime' | 'openFor' | 'mergeToDone'; v: number } => typeof x.v === 'number');
  if (!items.length) return null;
  const label = { cycleTime: 'cockpit.rel.cycle', openFor: 'cockpit.rel.openFor', mergeToDone: 'cockpit.rel.mergeToDone' } as const;
  return (
    <>
      <p className="section-label mt-3">{tl(lang, 'cockpit.rel.timing')}</p>
      <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-body-s" data-cockpit-timing>
        {items.map(({ k, v }) => (
          <div key={k} className="flex items-baseline gap-1.5">
            <dt className="text-muted">{tl(lang, label[k])}</dt>
            <dd className="font-mono text-text">{duration(v)}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

const MAINLINE_FIRST = ['main', 'master', 'develop'];
/** Branches newest release first, the mainline before them */
const compareBranches = (a: string, b: string): number => {
  const ma = MAINLINE_FIRST.indexOf(a);
  const mb = MAINLINE_FIRST.indexOf(b);
  if (ma >= 0 || mb >= 0) return (ma < 0 ? 99 : ma) - (mb < 0 ? 99 : mb);
  return b.localeCompare(a, undefined, { numeric: true });
};
const stringList = (v: CockpitValue | undefined): string[] => (Array.isArray(v) ? v : []);

type CellState = 'merged' | 'open' | 'missing' | 'expected';
const CELL_CLASS: Record<CellState, string> = {
  merged: 'bg-green-bg text-green',
  open: 'bg-acc-bg text-acc-hi',
  missing: 'bg-red-bg text-red',
  expected: 'border border-dashed border-line2 text-faint',
};
const CELL_MARK: Record<CellState, string> = { merged: '✓', open: '○', missing: '✕', expected: '·' };

/**
 * Tickets by Jira release (fix version), and per branch whether they went in: merged, an open merge request, missing
 * (expected by its release, not there) or still expected. The branches are those the tickets went into, are heading
 * for or are expected in, so a missing backport stands out in its column.
 */
function ReleasesView({ rows, lang, def, jiraUrl, tv }: ViewProps) {
  const titleField = def?.titleField ?? 'title';
  const branches = [
    ...new Set(
      rows.flatMap((r) => [
        ...stringList(r.values.mergedInto),
        ...stringList(r.values.expectedIn),
        ...(r.related ?? []).filter((m) => m.state === 'opened' || m.state === 'locked').map((m) => m.target),
      ])
    ),
  ]
    .filter(Boolean)
    .sort(compareBranches)
    .slice(0, 8);
  const groups = new Map<string, { unreleased: boolean; rows: CockpitRow[] }>();
  for (const r of rows) {
    const versions = stringList(r.values.fixVersions);
    const unreleased = stringList(r.values.unreleased);
    for (const v of versions.length ? versions : ['']) {
      const g = groups.get(v) ?? { unreleased: unreleased.includes(v), rows: [] };
      g.rows.push(r);
      groups.set(v, g);
    }
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : b.localeCompare(a, undefined, { numeric: true })));
  if (!ordered.some(([v]) => v)) return <p className="px-3.5 py-3 text-body-s text-muted">{tl(lang, 'cockpit.rel.noReleases')}</p>;
  const cell = (r: CockpitRow, b: string, version: string): CellState | null => {
    if (stringList(r.values.mergedInto).includes(b)) return 'merged';
    if ((r.related ?? []).some((m) => (m.state === 'opened' || m.state === 'locked') && m.target === b)) return 'open';
    const expected = stringList(r.values.expectedIn);
    if (!expected.includes(b)) return null;
    // The branch of this group's release (patterns put the version into the name) is where it is missing
    return version && b.includes(version) && stringList(r.values.missingIn).includes(version) ? 'missing' : 'expected';
  };
  return (
    <div className={`overflow-x-auto ${tv ? 'min-h-0 flex-1' : ''}`} data-cockpit-rows data-cockpit-releases aria-label={tl(lang, 'cockpit.rel.matrixLabel')}>
      <table className="w-full border-collapse text-body-s">
        <thead>
          <tr className="text-left text-label-m text-muted">
            <th className="px-3 py-1.5 font-normal" />
            {branches.map((b) => (
              <th key={b} className="whitespace-nowrap px-1.5 py-1.5 text-center font-mono font-normal text-caption" scope="col">
                {b}
              </th>
            ))}
          </tr>
        </thead>
        {ordered.map(([version, g]) => {
          const done = g.rows.filter((r) => r.values.category === 'done').length;
          const missing = g.rows.filter((r) => version && stringList(r.values.missingIn).includes(version)).length;
          return (
            <tbody key={version || '-'} data-cockpit-release={version || '-'}>
              <tr className="border-t border-line bg-bar">
                <th colSpan={branches.length + 1} scope="rowgroup" className="px-3 py-1.5 text-left font-normal">
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span className="font-mono text-label-l text-strong">{version || tl(lang, 'cockpit.rel.noRelease')}</span>
                    {version && g.unreleased && <span className="pill bg-raised text-soft">{tl(lang, 'cockpit.rel.unreleased')}</span>}
                    <span className="text-caption text-muted">{tl(lang, 'cockpit.rel.releaseDone', { done: String(done), total: String(g.rows.length) })}</span>
                    {missing > 0 && <span className="pill bg-red-bg text-red">{tl(lang, 'cockpit.rel.releaseMissing', { count: String(missing) })}</span>}
                  </span>
                </th>
              </tr>
              {g.rows.map((r) => {
                const href = resolveFieldHref(r, 'key', 'key', titleField, jiraUrl);
                return (
                  <tr key={r.id} className="border-t border-line" data-cockpit-ticket={String(r.values.key ?? r.id)}>
                    <td className="max-w-[320px] px-3 py-1.5">
                      <span className="flex min-w-0 items-center gap-2">
                        <CellLink href={href} field="key" row={r}>
                          <span className="font-mono text-caption text-acc-hi">{String(r.values.key ?? '')}</span>
                        </CellLink>
                        <span className="min-w-0 truncate text-text">{String(r.values[titleField] ?? '')}</span>
                        {r.values.status ? <FieldValue type="state" value={r.values.status} lang={lang} /> : null}
                      </span>
                    </td>
                    {branches.map((b) => {
                      const st = cell(r, b, version);
                      return (
                        <td key={b} className="px-1.5 py-1 text-center">
                          {st && (
                            <span
                              className={`inline-flex h-6 min-w-[2rem] items-center justify-center rounded px-1.5 font-mono text-caption ${CELL_CLASS[st]}`}
                              title={`${b}: ${tl(lang, `cockpit.rel.cell.${st}` as I18nKey)}`}
                              data-cell={st}
                            >
                              {CELL_MARK[st]}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

/** What a problem means for the user, and what to do */
export function problemText(result: Extract<CockpitResult, { problem: string }>, lang: Lang): string {
  const provider = result.provider === 'jira' ? 'Jira' : result.provider === 'jenkins' ? 'Jenkins' : result.provider === 'plugin' ? 'Plugin' : 'GitLab';
  switch (result.problem) {
    case 'not_connected':
      return tl(lang, 'cockpit.problem.notConnected', { provider });
    case 'missing_var':
      return tl(lang, 'cockpit.problem.missingVar', { names: (result.missing ?? []).join(', ') });
    case 'no_access':
      return tl(lang, 'cockpit.problem.noAccess', { provider });
    case 'not_found':
      return tl(lang, 'cockpit.problem.notFound');
    case 'upstream_limit':
    case 'busy':
      return tl(lang, 'cockpit.problem.busy');
    case 'invalid':
      if (result.detail === 'scope') return tl(lang, 'cockpit.problem.scope');
      return result.detail && result.detail !== 'invalid' ? tl(lang, 'cockpit.problem.invalidDetail', { detail: result.detail }) : tl(lang, 'cockpit.problem.invalid');
    case 'offline':
      return tl(lang, 'cockpit.problem.offline');
    default:
      return tl(lang, 'cockpit.problem.unreachable', { provider });
  }
}

export interface WidgetCardProps {
  widget: CockpitWidget;
  vars: Record<string, string>;
  /** Minutes between automatic refreshes; 0 never */
  refreshMinutes?: number;
  /** Header actions (menu) of the dashboard */
  actions?: ReactNode;
  /** Opens the connection settings (a problem offers it) */
  onConnect?: () => void;
  /** Lets the user fill in a missing variable */
  onSetVar?: (name: string) => void;
  /** In a note: a slimmer frame */
  embedded?: boolean;
  /** Fullscreen TV wallboard mode: compact, fitted to container height/width, no scrollbars */
  tv?: boolean;
  className?: string;
  style?: CSSProperties;
}

export const ACTION_ICONS: Record<CockpitActionIcon, typeof ExternalLink> = {
  compare: SwapHoriz,
  mr: Merge,
  branch: GitBranch,
  jobs: BugReport,
  project: GitBranch,
  group: Users,
  jira: Ticket,
  link: ExternalLink,
  globe: Globe,
  activity: Activity,
  code: Code,
  doc: FileText,
  zap: Zap,
  clock: Clock,
  settings: SlidersHorizontal,
  dashboard: Dashboard,
  database: Database,
  check: CheckCircle2,
  star: Star,
  bookmark: Bookmark,
};

/** A visual grouping or separator card in a cockpit dashboard */
export function LayoutCard({ widget: w, actions, className = '', style }: { widget: CockpitLayoutWidget; actions?: ReactNode; className?: string; style?: CSSProperties }) {
  if (w.kind === 'divider') {
    return (
      <div
        role="separator"
        aria-label={w.title || undefined}
        className={`flex min-w-0 items-center gap-3 py-1.5 ${className}`}
        style={style}
        data-cockpit-layout="divider"
      >
        <hr className="flex-1 border-0 border-t border-line" />
        {w.title && <span className="section-label shrink-0">{w.title}</span>}
        <hr className="flex-1 border-0 border-t border-line" />
        {actions && <div className="flex shrink-0 items-center opacity-70 hover:opacity-100 focus-within:opacity-100">{actions}</div>}
      </div>
    );
  }
  return (
    <section
      aria-label={w.title}
      className={`flex min-w-0 items-end justify-between gap-2 border-b border-line pb-2 pt-2 ${className}`}
      style={style}
      data-cockpit-layout="heading"
    >
      <div className="min-w-0 flex-1">
        <h2 className="panel-title truncate">{w.title}</h2>
        {w.subtitle && <p className="mt-0.5 text-body-s text-muted">{w.subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center opacity-70 hover:opacity-100 focus-within:opacity-100">{actions}</div>}
    </section>
  );
}

/** A widget with its header, its rows and its state */
/** Views that still say something without rows (a zero trend, an empty calendar, a chain without gaps) */
const EMPTY_OK = new Set<string>(['timeline', 'trend', 'aging', 'calendar', 'chain']);

export function WidgetCard({ widget: w, vars, refreshMinutes = 0, actions, onConnect, onSetVar, embedded, tv, className = '', style }: WidgetCardProps) {
  const lang = useLang();
  useResults();
  const { connections } = useConnections();
  useEffect(() => {
    void ensureConnections();
  }, []);
  const state = widgetState(w, vars);
  const key = JSON.stringify([w.source, w.filters, w.sort, w.limit, vars]);

  useEffect(() => {
    if (!state.result || 'problem' in state.result) void runWidget(w, vars);
    if (!refreshMinutes) return;
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void runWidget(w, vars), refreshMinutes * 60_000);
    const online = () => void runWidget(w, vars);
    window.addEventListener('online', online);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', online);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshMinutes]);

  const result = state.result;
  const shown = result && 'rows' in result ? result : state.lastRows && 'rows' in state.lastRows ? state.lastRows : null;
  const problem = result && 'problem' in result ? result : null;
  const count = shown ? shown.total : null;

  const def = sourceDef(w.source.kind, connections?.pluginSources);
  const jenkinsInstance = useMemo(
    () => (def?.provider === 'jenkins' ? resolveJenkinsInstance(connections?.jenkinsInstances, w.source.params.instance, connections?.jenkins) : connections?.jenkins ?? null),
    [def?.provider, connections?.jenkinsInstances, connections?.jenkins, w.source.params.instance]
  );

  const { headerActions, footerActions } = useMemo(() => {
    // Header icons by default; the footer only when the widget asks for it
    const builtInPos: CockpitActionPosition = w.builtInActionsPosition === 'footer' ? 'footer' : 'header';
    const builtIn = builtInWidgetActions(w, vars, {
      gitlabUrl: connections?.gitlab?.url,
      gitlabUser: connections?.gitlab?.username,
      jiraUrl: connections?.jira?.url,
      jenkinsUrl: jenkinsInstance?.url,
    }).map((a) => ({
      id: a.id,
      label: typeof a.label === 'string' ? a.label : a.label[lang],
      href: safeUrl(a.url),
      icon: a.icon,
      position: builtInPos,
    }));
    const custom = (w.actions ?? []).map((a) => {
      const resolved = resolveWidgetActionUrl(a.url, vars, connections?.gitlab?.username);
      return {
        id: a.id,
        label: a.label,
        href: resolved ? safeUrl(resolved) : '',
        icon: (a.icon && a.icon in ACTION_ICONS ? a.icon : 'link') as CockpitActionIcon,
        position: (a.position === 'header' ? 'header' : 'footer') as CockpitActionPosition,
      };
    });
    const valid = [...builtIn, ...custom].filter(
      (a): a is { id: string; label: string; href: string; icon: CockpitActionIcon; position: CockpitActionPosition } => typeof a.href === 'string' && a.href.length > 0
    );
    return {
      headerActions: valid.filter((a) => a.position === 'header'),
      footerActions: valid.filter((a) => a.position !== 'header'),
    };
  }, [w, vars, connections?.gitlab?.url, connections?.gitlab?.username, connections?.jira?.url, jenkinsInstance?.url, lang]);

  const hasFooter = footerActions.length > 0 || !!embedded;
  // Highlight rules may use variables too; a rule without a value for its placeholder is left out
  const shownWidget = useMemo(
    () => (w.highlight.some((h) => h.when.value.includes('{{')) ? { ...w, highlight: resolveHighlights(w.highlight, vars, connections?.gitlab?.username) } : w),
    [w, vars, connections?.gitlab?.username]
  );

  // A plugin's view while its plugin is on and allowed; else a table (the stored widget stays as it is)
  const pluginView = isPluginView(w.view) ? pluginViewFor(w.view) : null;
  const pluginUsable = !!pluginView && (!tv || pluginView.view.tv === true);
  const view = isPluginView(w.view) && !pluginUsable ? ('table' as const) : w.view;
  const missingPlugin = isPluginView(w.view) && !pluginView;

  let body: ReactNode;
  if (shown && w.view === 'count') {
    const st = stateOf(shown.total, w.states);
    const label = st ? stateLabel(st, shown.total) : '';
    const Icon = st && st.icon !== 'none' ? STATE_ICONS[st.icon] : null;
    body = st ? (
      <div className={`flex flex-1 items-center gap-2.5 ${hasFooter ? '' : 'rounded-b-lg'} px-3.5 py-3 ${STATE_TILE[st.tone]}`} data-cockpit-state={st.tone} data-cockpit-count={shown.total}>
        {Icon && <Icon size={26} className="shrink-0" />}
        <span className="min-w-0 flex-1 text-title-m">{label || <span className="font-mono text-[30px] leading-10">{shown.total}</span>}</span>
        {label && !st.label.includes('{{') && <span className="font-mono text-body-m opacity-80">{shown.total}</span>}
      </div>
    ) : (
      <div className={tv ? 'flex flex-1 items-center px-3 py-2' : 'px-3.5 pb-3 pt-1'}>
        <span className="font-mono text-[30px] leading-10 text-strong" data-cockpit-count={shown.total}>
          {shown.total}
        </span>
      </div>
    );
  } else if (shown && shown.rows.length === 0 && !pluginUsable && !EMPTY_OK.has(view)) {
    body = <p className={`${tv ? 'px-2.5 py-2' : 'px-3.5 py-4'} text-body-s text-muted`}>{tl(lang, 'cockpit.empty')}</p>;
  } else if (shown) {
    const viewProps: ViewProps = { w: view === w.view ? shownWidget : { ...shownWidget, view }, rows: shown.rows, lang, def, jiraUrl: connections?.jira?.url, tv, vars };
    body =
      pluginUsable && pluginView ? (
        <PluginViewBody found={pluginView} w={shownWidget} rows={shown.rows} total={shown.total} def={def} lang={lang} tv={tv} />
      ) : view === 'table' ? (
        <TableView {...viewProps} />
      ) : view === 'board' ? (
        <BoardView {...viewProps} />
      ) : view === 'heatmap' ? (
        <HeatmapView {...viewProps} />
      ) : view === 'timeline' ? (
        <TimelineView {...viewProps} />
      ) : view === 'pie' ? (
        <PieView {...viewProps} />
      ) : view === 'relations' ? (
        <RelationsView {...viewProps} />
      ) : view === 'releases' ? (
        <ReleasesView {...viewProps} />
      ) : view === 'trend' ? (
        <TrendView {...viewProps} />
      ) : view === 'aging' ? (
        <AgingView {...viewProps} />
      ) : view === 'bars' || view === 'progress' ? (
        <BarsView {...viewProps} />
      ) : view === 'matrix' ? (
        <MatrixView {...viewProps} />
      ) : view === 'line' ? (
        <LineView {...viewProps} />
      ) : view === 'cards' ? (
        <CardsView {...viewProps} />
      ) : view === 'segments' ? (
        <SegmentsView {...viewProps} />
      ) : view === 'calendar' ? (
        <CalendarView {...viewProps} />
      ) : view === 'chain' ? (
        <ChainView {...viewProps} />
      ) : (
        <ListView {...viewProps} />
      );
    body = <TicketOpener.Provider value={ticketOpenerFor(shownWidget)}>{body}</TicketOpener.Provider>;
  } else if (!problem) {
    body = (
      <div className="px-3.5 py-4" role="status">
        <span className="sr-only">{tl(lang, 'cockpit.loading')}</span>
        <div className="h-1 overflow-hidden rounded-full bg-line">
          <div className="load-bar-run h-full w-1/3 rounded-full bg-acc" />
        </div>
      </div>
    );
  }

  const problemBox = problem && (problem.problem !== 'offline' || !shown) && (
    <div className={`flex flex-wrap items-center gap-2 ${tv ? 'px-2.5 py-2' : 'px-3.5 py-3'} text-body-s ${problem.problem === 'offline' ? 'text-muted' : 'text-amber'}`} role="status" data-cockpit-problem={problem.problem}>
      {problem.problem === 'offline' ? <CloudOff size={16} /> : <AlertTriangle size={16} />}
      <span className="min-w-0 flex-1">{problemText(problem, lang)}</span>
      {problem.problem === 'not_connected' && onConnect && (
        <button type="button" className="btn-text" onClick={onConnect}>
          {tl(lang, 'cockpit.connect')}
        </button>
      )}
      {problem.problem === 'missing_var' &&
        onSetVar &&
        (problem.missing ?? []).filter((n) => !n.startsWith('this.')).map((n) => (
          <button key={n} type="button" className="btn-text" onClick={() => onSetVar(n)}>
            {tl(lang, 'cockpit.setVar', { name: n })}
          </button>
        ))}
    </div>
  );

  const pluginNote = missingPlugin && (
    <p className="px-3.5 pt-2 text-caption text-muted" data-cockpit-plugin-missing>
      {pluginViewMissingText(lang, pluginNameOf(w.view))}
    </p>
  );
  const offline = problem?.problem === 'offline' && shown;
  return (
    <section
      className={`flex min-w-0 flex-col rounded-lg border bg-panel ${embedded ? 'border-acc-line' : 'border-line'} ${tv ? 'h-full min-h-0 overflow-hidden' : ''} ${className}`}
      style={style}
      aria-label={w.title}
      data-cockpit-widget={w.id}
      aria-busy={state.loading}
    >
      <div className={`flex items-center gap-1.5 border-b border-line ${tv ? 'px-2.5 py-1.5' : 'px-3.5 py-2'}`}>
        <span className="text-muted">
          <SourceIcon w={w} />
        </span>
        <h2 className="min-w-0 flex-1 truncate text-title-s text-text">{w.title}</h2>
        {count !== null && w.view !== 'count' && <span className="font-mono text-caption text-muted">{count > (shown?.rows.length ?? 0) ? `${shown?.rows.length}/${count}` : count}</span>}
        {offline ? (
          <span className="pill bg-amber-bg text-amber">{tl(lang, 'cockpit.offlineSince', { time: state.at ? new Date(state.at).toLocaleTimeString(locale(lang), { timeStyle: 'short' }) : '–' })}</span>
        ) : (
          !tv &&
          state.at && (
            <span className="hidden font-mono text-caption text-faint sm:inline" title={tl(lang, 'cockpit.fetchedAt')}>
              {new Date(state.at).toLocaleTimeString(locale(lang), { timeStyle: 'short' })}
            </span>
          )
        )}
        {shown && 'partial' in shown && shown.partial && (
          <span className="text-amber" title={tl(lang, 'cockpit.partial')}>
            <AlertTriangle size={14} />
          </span>
        )}
        {headerActions.map((a) => {
          const Icon = ACTION_ICONS[a.icon];
          return (
            <a
              key={a.id}
              href={a.href}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-icon h-7 w-7 shrink-0"
              title={a.label}
              aria-label={a.label}
              data-cockpit-action={a.id}
              data-cockpit-action-pos="header"
            >
              <Icon size={15} />
            </a>
          );
        })}
        <button
          type="button"
          className="btn-icon h-7 w-7"
          onClick={() => void runWidget(w, vars, true)}
          title={tl(lang, 'cockpit.refresh')}
          aria-label={tl(lang, 'cockpit.refreshOf', { title: w.title })}
          disabled={state.loading}
        >
          <RefreshCw size={15} className={state.loading ? 'animate-spin' : ''} />
        </button>
        {actions}
      </div>
      {pluginNote}
      {problemBox}
      {body}
      {hasFooter && (
        <div className={`flex flex-wrap items-center gap-1.5 border-t border-line ${tv ? 'px-2.5 py-1' : 'px-3.5 py-1.5'}`} data-cockpit-actions>
          {footerActions.map((a) => {
            const Icon = ACTION_ICONS[a.icon];
            return (
              <a
                key={a.id}
                href={a.href}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-text !h-7 !px-2 text-caption text-acc-hi"
                data-cockpit-action={a.id}
                data-cockpit-action-pos="footer"
              >
                <Icon size={13} />
                <span>{a.label}</span>
              </a>
            );
          })}
          {embedded && (
            <span className="ml-auto flex items-center gap-1.5 text-caption text-faint">
              <ExternalLink size={12} />
              <span className="truncate">{def?.label[lang] ?? w.source.kind}</span>
            </span>
          )}
        </div>
      )}
    </section>
  );
}
