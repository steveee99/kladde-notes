import type { PluginCockpitViewProps } from '@kladde/plugin-api/client';
import { useKladde } from '@kladde/plugin-api/client';

/** A cockpit view (plugin API 1.6): the share of rows whose grouping field has the target value, as a gauge */
export function GaugeView({ rows, groupBy, options, tv }: PluginCockpitViewProps) {
  const { ui } = useKladde();
  const target = typeof options.value === 'string' ? options.value : 'good';
  if (!rows.length || !groupBy) return <ui.Empty />;
  const hits = rows.filter((r) => {
    const v = r.values[groupBy];
    return Array.isArray(v) ? v.includes(target) : String(v ?? '') === target;
  }).length;
  const share = hits / rows.length;
  const percent = Math.round(share * 100);
  // A half circle of radius 40; the arc's length is 1 for the full half
  const arc = 'M10 50 A40 40 0 0 1 90 50';
  return (
    <div className={`flex flex-col items-center gap-1 ${tv ? 'p-2' : 'px-3.5 py-3'}`}>
      <svg viewBox="0 0 100 58" className={tv ? 'h-24 w-40' : 'h-20 w-36'} role="img" aria-label={`${percent} % ${target}`}>
        <path d={arc} fill="none" strokeWidth="9" strokeLinecap="round" className="stroke-[rgb(var(--line))]" />
        {hits > 0 && <path d={arc} fill="none" strokeWidth="9" strokeLinecap="round" pathLength={1} strokeDasharray={`${share} 1`} className="stroke-[rgb(var(--acc))]" />}
      </svg>
      <p className="font-mono text-[28px] leading-8 text-strong">{percent} %</p>
      <p className="text-caption text-muted">
        {target} · {hits}/{rows.length}
      </p>
    </div>
  );
}
