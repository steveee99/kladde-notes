import { useEffect, useState, type ReactNode } from 'react';
import { ADMIN_SERVICE_RANGES, type AdminService, type AdminServiceBucket, type AdminServiceRange, type AdminServiceStats, type AdminServiceTotals } from '@kladde/shared';
import { Network } from '../lib/icons';
import { api } from '../lib/api';
import { locale, tl, useLang, type I18nKey, type Lang } from '../lib/i18n';

/*
 * Time line of the server's outgoing requests (GitLab, GitHub, Confluence, Jira, Jenkins) in the admin dashboard:
 * per bucket how many there were and how they ended (stacked bars) and how long they took (a second chart, never a
 * second axis). Hovering a bucket shows its numbers in both charts; every service also has a table view.
 */

const REFRESH_MS = 30_000;
const RANGES = Object.keys(ADMIN_SERVICE_RANGES) as AdminServiceRange[];

export const SERVICE_NAMES: Record<AdminService, string> = { gitlab: 'GitLab', github: 'GitHub', confluence: 'Confluence', jira: 'Jira', jenkins: 'Jenkins' };
/** Shown even without requests in the range: the ones the admin asked about most */
const ALWAYS: AdminService[] = ['gitlab', 'confluence'];

const OUTCOMES = [
  { key: 'ok', label: 'admin.services.ok', tone: 'bg-green' },
  { key: 'rejected', label: 'admin.services.rejected', tone: 'bg-amber' },
  { key: 'failed', label: 'admin.services.failed', tone: 'bg-red' },
] as const satisfies readonly { key: keyof AdminServiceTotals; label: I18nKey; tone: string }[];

export const formatMs = (ms: number | null) => (ms === null ? '–' : ms >= 10_000 ? `${(ms / 1000).toFixed(0)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

/** "12 ok · 1 abgelehnt · 0 Fehler" */
export function outcomeSummary(t: AdminServiceTotals, lang: Lang): string {
  const loc = locale(lang);
  return OUTCOMES.map((o) => `${t[o.key].toLocaleString(loc)} ${tl(lang, o.label)}`).join(' · ');
}

function Legend({ lang }: { lang: Lang }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted" aria-label={tl(lang, 'admin.services.legend')}>
      {OUTCOMES.map((o) => (
        <li key={o.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={`h-2.5 w-2.5 rounded-sm ${o.tone}`} />
          {tl(lang, o.label)}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="h-2.5 w-2.5 rounded-sm bg-acc" />
        {tl(lang, 'admin.services.avg')}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="h-0.5 w-2.5 bg-strong" />
        {tl(lang, 'admin.services.max')}
      </li>
    </ul>
  );
}

/** One chart: a column per bucket, the whole column height is its hover target */
function Bars({
  buckets,
  max,
  hover,
  onHover,
  label,
  top,
  render,
  tooltip,
  axis,
}: {
  buckets: AdminServiceBucket[];
  max: number;
  hover: number | null;
  onHover: (i: number | null) => void;
  label: string;
  top: string;
  render: (b: AdminServiceBucket) => ReactNode;
  /** Shown above the hovered column while the pointer is on this chart */
  tooltip: ReactNode;
  /** Start and end time under the chart */
  axis: [string, string];
}) {
  const [active, setActive] = useState(false);
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 flex items-baseline justify-between text-caption text-muted">
        <span>{label}</span>
        <span className="font-mono">{top}</span>
      </figcaption>
      <div className="relative h-20 border-b border-t border-dashed border-line" onMouseLeave={() => onHover(null)}>
        <div className="absolute inset-0 flex items-stretch gap-[2px]" aria-hidden>
          {buckets.map((b, i) => (
            <div
              key={b.at}
              className={`relative flex min-w-0 flex-1 flex-col-reverse rounded-t-sm ${hover === i ? 'bg-line' : ''}`}
              onMouseEnter={() => {
                setActive(true);
                onHover(i);
              }}
              onMouseLeave={() => setActive(false)}
              data-bucket={i}
            >
              {max > 0 && render(b)}
            </div>
          ))}
        </div>
        {active && hover !== null && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-full z-10 mt-2 w-48 rounded-lg border border-line2 bg-raised px-3 py-2 text-body-s shadow-lg"
            style={{ left: `clamp(0px, calc(${((hover + 0.5) / buckets.length) * 100}% - 6rem), calc(100% - 12rem))` }}
          >
            {tooltip}
          </div>
        )}
      </div>
      <div className="mt-1 flex justify-between font-mono text-caption text-faint" aria-hidden>
        <span>{axis[0]}</span>
        <span>{axis[1]}</span>
      </div>
    </figure>
  );
}

function ServiceRow({ s, range, lang }: { s: AdminServiceStats['services'][number]; range: AdminServiceStats; lang: Lang }) {
  const loc = locale(lang);
  const [hover, setHover] = useState<number | null>(null);
  const maxCount = Math.max(0, ...s.buckets.map((b) => b.total));
  const maxMs = Math.max(0, ...s.buckets.map((b) => b.maxMs ?? 0));
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  const h = hover === null ? null : s.buckets[hover];
  const pct = (v: number, of: number) => `${of > 0 ? (v / of) * 100 : 0}%`;
  const name = SERVICE_NAMES[s.service];
  const axis: [string, string] = [clock(range.from), clock(range.to)];
  const tooltip = h && (
    <>
      <div className="mb-1 font-mono text-caption text-muted">
        {clock(h.at)}–{clock(h.at + range.bucketMs)}
      </div>
      <div className="font-medium text-strong">{tl(lang, 'admin.services.requests', { n: h.total.toLocaleString(loc) })}</div>
      {OUTCOMES.map((o) => (
        <div key={o.key} className="flex items-center gap-1.5 text-body">
          <span aria-hidden className={`h-2 w-2 rounded-sm ${o.tone}`} />
          <span className="flex-1">{tl(lang, o.label)}</span>
          <span className="font-mono">{h[o.key].toLocaleString(loc)}</span>
        </div>
      ))}
      <div className="mt-1 font-mono text-caption text-muted">
        {tl(lang, 'admin.services.avgShort')} {formatMs(h.avgMs)} · {tl(lang, 'admin.services.maxShort')} {formatMs(h.maxMs)}
      </div>
    </>
  );

  return (
    <section className="space-y-2 border-t border-line pt-3 first:border-t-0 first:pt-0" aria-label={name} data-admin-service={s.service}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h3 className="text-title-s text-strong">{name}</h3>
        <span className="font-mono text-body-s text-soft">{tl(lang, 'admin.services.requests', { n: s.totals.total.toLocaleString(loc) })}</span>
        <span className="text-body-s text-muted">{outcomeSummary(s.totals, lang)}</span>
        <span className="text-body-s text-muted">
          {tl(lang, 'admin.services.avgShort')} {formatMs(s.totals.avgMs)} · {tl(lang, 'admin.services.maxShort')} {formatMs(s.totals.maxMs)}
        </span>
        {s.running > 0 && <span className="pill bg-acc-bg text-acc-hi">{tl(lang, 'admin.services.running', { n: s.running })}</span>}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <Bars
          buckets={s.buckets}
          max={maxCount}
          hover={hover}
          onHover={setHover}
          label={tl(lang, 'admin.services.countChart')}
          top={maxCount.toLocaleString(loc)}
          tooltip={tooltip}
          axis={axis}
          render={(b) =>
            OUTCOMES.map((o) =>
              b[o.key] > 0 ? <div key={o.key} className={`${o.tone} shrink-0 border-t-2 border-[var(--panel)] last:rounded-t-sm`} style={{ height: `max(${pct(b[o.key], maxCount)}, 3px)` }} /> : null
            )
          }
        />
        <Bars
          buckets={s.buckets}
          max={maxMs}
          hover={hover}
          onHover={setHover}
          label={tl(lang, 'admin.services.durationChart')}
          top={formatMs(maxMs)}
          tooltip={tooltip}
          axis={axis}
          render={(b) =>
            b.avgMs !== null ? (
              <>
                <div className="shrink-0 rounded-t-sm bg-acc" style={{ height: pct(b.avgMs, maxMs) }} />
                <div className="absolute inset-x-0 h-0.5 bg-strong" style={{ bottom: `calc(${pct(b.maxMs ?? 0, maxMs)} - 1px)` }} />
              </>
            ) : null
          }
        />
      </div>

      <details className="text-body-s">
        <summary className="cursor-pointer text-muted">{tl(lang, 'admin.services.table')}</summary>
        {s.totals.total === 0 ? (
          <p className="py-2 text-muted">{tl(lang, 'admin.services.none')}</p>
        ) : (
          <table className="mt-2 w-full text-left">
            <caption className="sr-only">{tl(lang, 'admin.services.tableCaption', { service: name })}</caption>
            <thead className="text-caption text-muted">
              <tr>
                <th scope="col" className="py-1 font-normal">{tl(lang, 'admin.services.time')}</th>
                <th scope="col" className="py-1 text-right font-normal">{tl(lang, 'admin.services.total')}</th>
                {OUTCOMES.map((o) => (
                  <th key={o.key} scope="col" className="py-1 text-right font-normal">{tl(lang, o.label)}</th>
                ))}
                <th scope="col" className="py-1 text-right font-normal">{tl(lang, 'admin.services.avgShort')}</th>
                <th scope="col" className="py-1 text-right font-normal">{tl(lang, 'admin.services.maxShort')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line font-mono">
              {s.buckets
                .filter((b) => b.total > 0)
                .reverse()
                .map((b) => (
                  <tr key={b.at}>
                    <td className="py-1">{clock(b.at)}–{clock(b.at + range.bucketMs)}</td>
                    <td className="py-1 text-right">{b.total}</td>
                    {OUTCOMES.map((o) => (
                      <td key={o.key} className="py-1 text-right">{b[o.key]}</td>
                    ))}
                    <td className="py-1 text-right">{formatMs(b.avgMs)}</td>
                    <td className="py-1 text-right">{formatMs(b.maxMs)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </details>
    </section>
  );
}

export function AdminServicesPanel({ onError, refresh }: { onError: (msg: string) => void; refresh: number }) {
  const lang = useLang();
  const [range, setRange] = useState<AdminServiceRange>('1h');
  const [data, setData] = useState<AdminServiceStats | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api<AdminServiceStats>(`/admin/services?range=${range}`).then(
        (d) => alive && setData(d),
        (e) => alive && onError(e.message)
      );
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [range, onError, refresh]);

  const shown = data?.services.filter((s) => ALWAYS.includes(s.service) || s.totals.total > 0 || s.running > 0) ?? [];
  const bucketMin = ADMIN_SERVICE_RANGES[range].bucketMinutes;

  return (
    <section className="card flex min-w-0 flex-col gap-3 p-4" aria-label={tl(lang, 'admin.services.title')} data-admin-tile="services">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="flex flex-1 items-center gap-2 text-label-l text-muted">
          <Network size={16} className="shrink-0 text-soft" />
          <span className="truncate">{tl(lang, 'admin.services.title')}</span>
        </h2>
        <div className="segmented" role="group" aria-label={tl(lang, 'admin.services.range')}>
          {RANGES.map((r) => (
            <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>
              {tl(lang, 'admin.services.lastHours', { n: ADMIN_SERVICE_RANGES[r].minutes / 60 })}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Legend lang={lang} />
        <span className="text-caption text-muted">{tl(lang, 'admin.services.bucket', { n: bucketMin })}</span>
      </div>
      {!data ? <div className="py-6 text-center text-muted">…</div> : shown.map((s) => <ServiceRow key={s.service} s={s} range={data} lang={lang} />)}
      <p className="text-caption text-muted">{tl(lang, 'admin.services.note')}</p>
    </section>
  );
}
