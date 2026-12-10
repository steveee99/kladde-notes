/**
 * Plugin side of the cockpit (plugin API 1.6): `useCockpitSource` for home boxes, pages and blocks, and the body that
 * draws a widget with a plugin's own view. Rows are plain values; URLs go through `safeUrl`.
 */
import { Suspense, useEffect, useMemo, type ReactNode } from 'react';
import type { PluginCockpitParamValue, PluginCockpitRow, PluginCockpitSourceOptions, PluginCockpitSourceState, PluginCockpitView, PluginTone } from '@kladde/plugin-api/client';
import { highlightOf, normalizeParamValues, normalizeWidget, safeUrl, type CockpitRow, type CockpitParamDef, type CockpitPluginViewDef, type CockpitSourceDef, type CockpitTone, type CockpitWidget } from '@kladde/shared';
import { ensureConnections, runWidget, useConnections, useResults, widgetKey, widgetState } from '../data/cockpit';
import { tl, type Lang } from '../lib/i18n';
import { Loading } from './PluginCharts';
import { WithPluginHost } from './registry';
import type { InstalledClientPlugin } from './types';

const NO_VARS: Record<string, string> = {};
const noop = () => {};

/** Kladde's tones as the plugin API's six */
const TONE_OF: Record<CockpitTone, PluginTone> = {
  accent: 'accent',
  green: 'green',
  teal: 'green',
  amber: 'amber',
  orange: 'amber',
  red: 'red',
  pink: 'red',
  violet: 'violet',
  blue: 'accent',
};
export const toPluginTone = (t: CockpitTone | null): PluginTone | null => (t ? (TONE_OF[t] ?? null) : null);

const toRow = (r: CockpitRow): PluginCockpitRow =>
  Object.freeze({ id: r.id, ...(r.url ? { url: r.url } : {}), ...(r.links ? { links: Object.freeze({ ...r.links }) } : {}), values: Object.freeze({ ...r.values }) }) as PluginCockpitRow;

/** Runs a cockpit source for the signed-in person (same route, cache and limits as widgets) */
export function useCockpitSource(kind: string, params: Record<string, PluginCockpitParamValue> = {}, opts: PluginCockpitSourceOptions = {}): PluginCockpitSourceState {
  useResults();
  const { connections } = useConnections();
  useEffect(() => {
    void ensureConnections();
  }, []);
  const vars = opts.vars ?? NO_VARS;
  const varsKey = JSON.stringify(vars);
  const optsKey = JSON.stringify([opts.fields, opts.limit, opts.sort]);
  const widget = useMemo(
    () =>
      normalizeWidget(
        { title: kind, source: { kind, params }, view: 'table', fields: opts.fields, limit: opts.limit ?? 50, ...(opts.sort ? { sort: opts.sort } : {}) },
        connections?.pluginSources
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, JSON.stringify(params), optsKey, connections?.pluginSources]
  );
  const stableVars = useMemo(() => vars, [varsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = widget ? widgetKey(widget, stableVars) : '';
  const state = widget ? widgetState(widget, stableVars) : null;
  const refreshMinutes = opts.refreshMinutes ? Math.max(1, Math.round(opts.refreshMinutes)) : 0;

  useEffect(() => {
    if (!widget) return;
    void runWidget(widget, stableVars);
    if (!refreshMinutes) return;
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void runWidget(widget, stableVars), refreshMinutes * 60_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshMinutes]);

  const result = state?.result ?? null;
  const shown = result && 'rows' in result ? result : state?.lastRows && 'rows' in state.lastRows ? state.lastRows : null;
  const rows = useMemo(() => Object.freeze((shown?.rows ?? []).map(toRow)) as readonly PluginCockpitRow[], [shown]);
  const refresh = useMemo(() => (widget ? () => void runWidget(widget, stableVars, true) : noop), [widget, stableVars]);
  if (!widget) return { rows: [], total: 0, loading: false, problem: 'invalid', refresh: noop };
  const problem = result && 'problem' in result ? result.problem : null;
  return { rows, total: shown?.total ?? 0, loading: !result && !shown ? true : !!state?.loading, problem, refresh };
}

const toLoc = (v: string | { de: string; en?: string }): { de: string; en: string } => (typeof v === 'string' ? { de: v, en: v } : { de: v.de, en: v.en ?? v.de });

/** The plugin view's definition without its component, for the shared code (`viewsOf`, the editor) */
export function viewDefOf(entry: InstalledClientPlugin, view: PluginCockpitView): CockpitPluginViewDef {
  return {
    view: `plugin:${entry.plugin.id}:${view.name}`,
    label: toLoc(view.label),
    ...(view.sources?.length ? { sources: view.sources.filter((s) => typeof s === 'string') } : {}),
    ...(view.needs ? { needs: view.needs } : {}),
    ...(view.options?.length
      ? {
          options: view.options.map((o): CockpitParamDef => ({
            key: o.key,
            type: o.type,
            label: toLoc(o.label),
            ...(o.options ? { options: o.options.map((x) => ({ value: x.value, label: toLoc(x.label) })) } : {}),
            ...(o.default !== undefined ? { default: o.default } : {}),
            ...(o.placeholder ? { placeholder: o.placeholder } : {}),
            ...(o.hint ? { hint: toLoc(o.hint) } : {}),
            ...(o.min !== undefined ? { min: o.min } : {}),
            ...(o.max !== undefined ? { max: o.max } : {}),
          })),
        }
      : {}),
    ...(view.tv ? { tv: true } : {}),
  };
}

/** A widget's rows drawn by a plugin's view, inside its host and error boundary */
export function PluginViewBody({
  found,
  w,
  rows,
  total,
  def,
  lang,
  tv,
}: {
  found: { entry: InstalledClientPlugin; view: PluginCockpitView; def: CockpitPluginViewDef };
  w: CockpitWidget;
  rows: CockpitRow[];
  total: number;
  def?: CockpitSourceDef;
  lang: Lang;
  tv?: boolean;
}): ReactNode {
  const View = found.view.component;
  const plain = useMemo(() => rows.map(toRow), [rows]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const fields = useMemo(() => (def?.fields ?? []).map((f) => ({ key: f.key, label: f.label, type: f.type })), [def]);
  const options = useMemo(() => normalizeParamValues(found.def.options ?? [], w.viewOptions), [found.def, w.viewOptions]) as Record<string, PluginCockpitParamValue>;
  return (
    <div data-cockpit-plugin-view={w.view} className={tv ? 'min-h-0 flex-1 overflow-hidden' : undefined} role="group" aria-label={found.def.label[lang]}>
      <WithPluginHost entry={found.entry} inline>
        <Suspense fallback={<Loading />}>
          <View
            rows={plain}
            total={total}
            fields={fields}
            shown={w.fields}
            groupBy={w.groupBy}
            splitBy={w.splitBy}
            valueField={w.valueField}
            options={options}
            toneOf={(row) => {
              const original = byId.get(row.id);
              return original ? toPluginTone(highlightOf(original, w)) : null;
            }}
            open={(row, field) => {
              const href = safeUrl((field ? row.links?.[field] : row.url) ?? '');
              if (href) window.open(href, '_blank', 'noopener,noreferrer');
            }}
            lang={lang}
            tv={!!tv}
            width={Math.max(1, w.width)}
          />
        </Suspense>
      </WithPluginHost>
    </div>
  );
}

export const pluginViewMissingText = (lang: Lang, name: string): string => tl(lang, 'cockpit.pluginViewMissing', { name });
