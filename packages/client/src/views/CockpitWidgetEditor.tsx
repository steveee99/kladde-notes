/**
 * The widget editor of the cockpit: everything a widget is made of (source, parameters, filters, sort order, view,
 * fields, highlights, notifications), generated from the source's description in shared/cockpit.ts, with a live
 * preview. The widget is copied as JSON (for a colleague or a dashboard) or as a ```cockpit block (for a note), and
 * "From JSON" takes over a pasted widget or block.
 */
import { createPortal } from 'react-dom';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  blankLayoutWidget,
  blankWidget,
  cockpitBlockMarkdown,
  COCKPIT_ACTION_ICONS,
  COCKPIT_ACTION_POSITIONS,
  COCKPIT_FILTER_OPS,
  COCKPIT_HEATMAP_RUNS,
  COCKPIT_LAYOUT_KINDS,
  COCKPIT_LIMIT,
  COCKPIT_MAX_COLUMNS,
  COCKPIT_STATE_ICONS,
  COCKPIT_STATE_OPS,
  COCKPIT_STATE_TONES,
  COCKPIT_TONES,
  COCKPIT_VIEWS,
  isLayoutWidget,
  listCockpitSources,
  newWidgetId,
  normalizeLayoutWidget,
  normalizeWidget,
  readShared,
  shareWidget,
  sourceDef,
  type CockpitActionIcon,
  type CockpitActionPosition,
  type CockpitDashboardItem,
  type CockpitFilter,
  type CockpitFilterOp,
  type CockpitLayoutKind,
  type CockpitLayoutWidget,
  type CockpitParamDef,
  type CockpitParamValue,
  type CockpitSourceDef,
  type CockpitSourceKind,
  type CockpitState,
  type CockpitStateIcon,
  type CockpitStateOp,
  type CockpitStateTone,
  type CockpitTone,
  type CockpitWidget,
  type CockpitWidgetAction,
  type JenkinsCredentialInfo,
} from '@kladde/shared';
import { ensureConnections, useConnections } from '../data/cockpit';
import { ClipboardPaste, Code, Copy, Plus, Trash2, X } from '../lib/icons';
import { copyText } from '../lib/clipboard';
import { tl, useLang, type I18nKey, type Lang } from '../lib/i18n';
import { useModal } from '../lib/modal';
import { showToast } from '../lib/toast';
import { Dropdown } from './Dropdown';
import { Switch } from './Switch';
import { ACTION_ICONS, LayoutCard, WidgetCard } from './CockpitWidget';

const OP_KEYS: Record<CockpitFilterOp, I18nKey> = {
  eq: 'cockpit.op.eq',
  ne: 'cockpit.op.ne',
  contains: 'cockpit.op.contains',
  not_contains: 'cockpit.op.notContains',
  matches: 'cockpit.op.matches',
  gt: 'cockpit.op.gt',
  lt: 'cockpit.op.lt',
  older_than: 'cockpit.op.olderThan',
  newer_than: 'cockpit.op.newerThan',
  empty: 'cockpit.op.empty',
  not_empty: 'cockpit.op.notEmpty',
};
const VIEW_KEYS: Record<CockpitWidget['view'], I18nKey> = {
  list: 'cockpit.view.list',
  table: 'cockpit.view.table',
  count: 'cockpit.view.count',
  board: 'cockpit.view.board',
  heatmap: 'cockpit.view.heatmap',
};
const TONE_KEYS: Record<CockpitTone, I18nKey> = { amber: 'cockpit.tone.amber', red: 'cockpit.tone.red', green: 'cockpit.tone.green', accent: 'cockpit.tone.accent', violet: 'cockpit.tone.violet' };
const STATE_TONE_KEYS: Record<CockpitStateTone, I18nKey> = { ...TONE_KEYS, neutral: 'cockpit.tone.neutral' };
const STATE_ICON_KEYS: Record<CockpitStateIcon, I18nKey> = { check: 'cockpit.icon.check', warning: 'cockpit.icon.warning', error: 'cockpit.icon.error', clock: 'cockpit.icon.clock', info: 'cockpit.icon.info', none: 'cockpit.icon.none' };
const STATE_SIGNS: Record<CockpitStateOp, string> = { eq: '=', ne: '≠', gt: '>', ge: '≥', lt: '<', le: '≤' };
const ACTION_POS_KEYS: Record<CockpitActionPosition, I18nKey> = {
  footer: 'cockpit.actionPos.footer',
  header: 'cockpit.actionPos.header',
};
const ACTION_ICON_KEYS: Record<CockpitActionIcon, I18nKey> = {
  link: 'cockpit.actionIcon.link',
  jobs: 'cockpit.actionIcon.jobs',
  mr: 'cockpit.actionIcon.mr',
  compare: 'cockpit.actionIcon.compare',
  branch: 'cockpit.actionIcon.branch',
  project: 'cockpit.actionIcon.project',
  group: 'cockpit.actionIcon.group',
  jira: 'cockpit.actionIcon.jira',
  globe: 'cockpit.actionIcon.globe',
  activity: 'cockpit.actionIcon.activity',
  code: 'cockpit.actionIcon.code',
  doc: 'cockpit.actionIcon.doc',
  zap: 'cockpit.actionIcon.zap',
  clock: 'cockpit.actionIcon.clock',
  settings: 'cockpit.actionIcon.settings',
  dashboard: 'cockpit.actionIcon.dashboard',
  database: 'cockpit.actionIcon.database',
  check: 'cockpit.actionIcon.check',
  star: 'cockpit.actionIcon.star',
  bookmark: 'cockpit.actionIcon.bookmark',
};
/** "0 is green, more is red": the usual pair for a count that should stay at zero */
const TRAFFIC_LIGHT = (lang: Lang): CockpitState[] => [
  { op: 'eq', value: 0, label: tl(lang, 'cockpit.state.okLabel'), icon: 'check', tone: 'green' },
  { op: 'gt', value: 0, label: tl(lang, 'cockpit.state.badLabel'), icon: 'warning', tone: 'red' },
];
const noValue = (op: CockpitFilterOp) => op === 'empty' || op === 'not_empty';

function StateRow({ state, onChange, onRemove, lang }: { state: CockpitState; onChange: (s: CockpitState) => void; onRemove: () => void; lang: Lang }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-cockpit-state-rule>
      <Dropdown aria-label={tl(lang, 'cockpit.state.when')} className="w-20" value={state.op} options={COCKPIT_STATE_OPS.map((op) => ({ value: op, label: STATE_SIGNS[op] }))} onChange={(op) => onChange({ ...state, op: op as CockpitStateOp })} />
      <input className="input w-20" type="number" aria-label={tl(lang, 'cockpit.value')} value={state.value} onChange={(e) => onChange({ ...state, value: Number(e.target.value) || 0 })} />
      <input className="input min-w-0 flex-1 basis-32" aria-label={tl(lang, 'cockpit.state.label')} placeholder={tl(lang, 'cockpit.state.labelHint')} maxLength={80} value={state.label} onChange={(e) => onChange({ ...state, label: e.target.value })} />
      <Dropdown aria-label={tl(lang, 'cockpit.state.icon')} className="w-32" value={state.icon} options={COCKPIT_STATE_ICONS.map((i) => ({ value: i, label: tl(lang, STATE_ICON_KEYS[i]) }))} onChange={(icon) => onChange({ ...state, icon: icon as CockpitStateIcon })} />
      <Dropdown aria-label={tl(lang, 'cockpit.tone')} className="w-28" value={state.tone} options={COCKPIT_STATE_TONES.map((t) => ({ value: t, label: tl(lang, STATE_TONE_KEYS[t]) }))} onChange={(tone) => onChange({ ...state, tone: tone as CockpitStateTone })} />
      <button type="button" className="btn-icon h-8 w-8" onClick={onRemove} title={tl(lang, 'common.delete')} aria-label={tl(lang, 'common.delete')}>
        <Trash2 size={15} />
      </button>
    </div>
  );
}

function ParamField({
  def,
  value,
  onChange,
  lang,
  jenkinsInstances,
}: {
  def: CockpitParamDef;
  value: CockpitParamValue | undefined;
  onChange: (v: CockpitParamValue | undefined) => void;
  lang: Lang;
  jenkinsInstances?: JenkinsCredentialInfo[];
}) {
  const id = useId();
  const label = def.label[lang];
  if (jenkinsInstances) {
    const current = typeof value === 'string' ? value : '';
    const options = [
      { value: '', label: tl(lang, 'cockpit.jenkinsDefaultInstance') },
      ...jenkinsInstances.map((j) => {
        let host = j.url;
        try {
          host = new URL(j.url).host;
        } catch {
          /* keep URL */
        }
        return { value: j.id, label: j.name && j.name !== host ? `${j.name} (${host})` : j.name || host };
      }),
    ];
    if (current && !options.some((o) => o.value === current)) options.push({ value: current, label: current });
    return (
      <label className="block">
        <span className="mb-1 block text-label-m text-muted">{label}</span>
        <Dropdown aria-label={label} value={current} options={options} onChange={(v) => onChange(v)} />
        {def.hint && <span className="mt-1 block text-caption text-faint">{def.hint[lang]}</span>}
      </label>
    );
  }
  if (def.type === 'bool')
    return (
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-body-m text-body">
          {label}
        </label>
        <Switch id={id} label={label} checked={value === true} onChange={(v) => onChange(v)} />
      </div>
    );
  return (
    <label className="block">
      <span className="mb-1 block text-label-m text-muted">{label}</span>
      {def.type === 'enum' ? (
        <Dropdown aria-label={label} value={String(value ?? def.default ?? '')} options={(def.options ?? []).map((o) => ({ value: o.value, label: o.label[lang] }))} onChange={(v) => onChange(v)} />
      ) : (
        <input
          className={`input ${def.key === 'jql' ? 'font-mono text-body-s' : ''}`}
          type={def.type === 'number' ? 'number' : 'text'}
          min={def.min}
          max={def.max}
          placeholder={def.placeholder}
          value={Array.isArray(value) ? value.join(', ') : value === undefined ? '' : String(value)}
          onChange={(e) => {
            const raw = e.target.value;
            if (def.type === 'number') onChange(raw === '' ? undefined : Number(raw));
            else if (def.type === 'list') onChange(raw.split(',').map((s) => s.trim()).filter(Boolean));
            else onChange(raw);
          }}
        />
      )}
      {def.hint && <span className="mt-1 block text-caption text-faint">{def.hint[lang]}</span>}
    </label>
  );
}

function FilterRow({ kind, filter, onChange, onRemove, lang, tone, onTone, extraSources }: { kind: CockpitSourceKind; filter: CockpitFilter; onChange: (f: CockpitFilter) => void; onRemove: () => void; lang: Lang; tone?: CockpitTone; onTone?: (t: CockpitTone) => void; extraSources?: readonly CockpitSourceDef[] }) {
  const fields = sourceDef(kind, extraSources)?.fields ?? [];
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-cockpit-filter>
      <Dropdown aria-label={tl(lang, 'cockpit.field')} className="w-36" value={filter.field} options={fields.map((f) => ({ value: f.key, label: f.label[lang] }))} onChange={(field) => onChange({ ...filter, field })} />
      <Dropdown aria-label={tl(lang, 'cockpit.operator')} className="w-36" value={filter.op} options={COCKPIT_FILTER_OPS.map((op) => ({ value: op, label: tl(lang, OP_KEYS[op]) }))} onChange={(op) => onChange({ ...filter, op: op as CockpitFilterOp })} />
      {!noValue(filter.op) && (
        <input
          className="input min-w-0 flex-1 basis-24"
          aria-label={tl(lang, 'cockpit.value')}
          placeholder={filter.op === 'older_than' || filter.op === 'newer_than' ? '24h, 3d, 2w' : ''}
          value={filter.value}
          onChange={(e) => onChange({ ...filter, value: e.target.value })}
        />
      )}
      {onTone && <Dropdown aria-label={tl(lang, 'cockpit.tone')} className="w-28" value={tone ?? 'amber'} options={COCKPIT_TONES.map((t) => ({ value: t, label: tl(lang, TONE_KEYS[t]) }))} onChange={(t) => onTone(t as CockpitTone)} />}
      <button type="button" className="btn-icon h-8 w-8" onClick={onRemove} title={tl(lang, 'common.delete')} aria-label={tl(lang, 'common.delete')}>
        <Trash2 size={15} />
      </button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-2.5 border-t border-line pt-3.5">
      <legend className="section-label float-left mb-1 w-full">{title}</legend>
      <div className="clear-both space-y-2.5">{children}</div>
    </fieldset>
  );
}

export interface WidgetEditorProps {
  /** null: a new widget */
  widget: CockpitDashboardItem | null;
  vars: Record<string, string>;
  /** Columns of the dashboard's grid (the widget's width picks from them); none in a note */
  columns?: number;
  onSave: (w: CockpitDashboardItem) => void;
  onClose: () => void;
}

export function WidgetEditor({ widget, vars, columns, onSave, onClose }: WidgetEditorProps) {
  const lang = useLang();
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useModal(panel, onClose);
  const { connections } = useConnections();
  useEffect(() => void ensureConnections(), []);
  const pluginSources = connections?.pluginSources;
  const sources = useMemo(() => listCockpitSources(pluginSources), [pluginSources]);
  const allowLayout = columns !== undefined;
  const [item, setItem] = useState<CockpitDashboardItem>(() => widget ?? blankWidget('gitlab.mrs', lang));
  /** The "From JSON" field, null while closed */
  const [paste, setPaste] = useState<string | null>(null);
  const [preview, setPreview] = useState(item);
  const layout = isLayoutWidget(item);
  const w = layout ? null : item;
  const def = w ? sourceDef(w.source.kind, pluginSources) ?? null : null;

  // The preview asks the server only after typing pauses
  useEffect(() => {
    const t = window.setTimeout(() => setPreview(item), isLayoutWidget(item) ? 100 : 600);
    return () => window.clearTimeout(t);
  }, [item]);

  const update = (next: CockpitDashboardItem) => setItem(next);
  const pasted = useMemo(() => {
    const shared = paste?.trim() ? readShared(paste, pluginSources) : null;
    if (shared?.kind !== 'widgets') return null;
    const first = shared.widgets[0];
    return !allowLayout && isLayoutWidget(first) ? null : first;
  }, [paste, allowLayout, pluginSources]);
  const applyPaste = () => {
    if (!pasted) return;
    const next = { ...pasted, id: item.id };
    update(next);
    setPreview(next);
    setPaste(null);
  };
  const copy = (text: string, done: I18nKey) => void copyText(text).then((ok) => showToast(tl(lang, ok ? done : 'cockpit.copyFailed'), ok ? 'ok' : 'warn'));
  const patch = (p: Partial<CockpitWidget>) => w && update({ ...w, ...p });
  const patchLayout = (p: Partial<CockpitLayoutWidget>) => layout && update({ ...item, ...p });
  const setParam = (key: string, v: CockpitParamValue | undefined) => {
    if (!w) return;
    const params = { ...w.source.params };
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete params[key];
    else params[key] = v;
    patch({ source: { ...w.source, params } });
  };
  const changeKind = (kind: CockpitSourceKind) => {
    const fresh = blankWidget(kind, lang, pluginSources);
    if (!w) {
      update({ ...fresh, id: item.id });
      return;
    }
    const oldDefault = sourceDef(w.source.kind, pluginSources)?.label[lang] ?? w.source.kind;
    update({
      ...fresh,
      id: w.id,
      title: w.title && w.title !== oldDefault ? w.title : fresh.title,
      notify: w.notify,
      width: w.width,
      limit: w.limit,
      view: w.view === 'count' ? 'count' : fresh.view,
      states: w.states,
      ...(w.actions ? { actions: w.actions } : {}),
      ...(w.hideBuiltInActions ? { hideBuiltInActions: true } : {}),
      ...(w.builtInActionsPosition ? { builtInActionsPosition: w.builtInActionsPosition } : {}),
    });
  };
  const changeLayout = (kind: CockpitLayoutKind) => {
    const fresh = blankLayoutWidget(kind, COCKPIT_MAX_COLUMNS, lang);
    update({
      ...fresh,
      id: item.id,
      ...(layout ? { title: item.title || fresh.title, width: item.width, ...(kind === 'heading' && item.subtitle ? { subtitle: item.subtitle } : {}) } : {}),
    });
  };
  const kindValue = layout ? `layout.${item.kind}` : (w?.source.kind ?? '');
  const kindOptions = useMemo(
    () => [
      ...sources.map((s) => ({ value: s.kind, label: s.label[lang], description: s.description[lang] })),
      ...(allowLayout
        ? COCKPIT_LAYOUT_KINDS.map((kind) => ({ value: `layout.${kind}`, label: tl(lang, `cockpit.layout.${kind}` as I18nKey), description: tl(lang, `cockpit.layout.${kind}Desc` as I18nKey) }))
        : []),
    ],
    [sources, allowLayout, lang]
  );
  const kindDescription = kindOptions.find((o) => o.value === kindValue)?.description;
  const changeType = (value: string) => {
    if (value.startsWith('layout.')) changeLayout(value.slice('layout.'.length) as CockpitLayoutKind);
    else changeKind(value as CockpitSourceKind);
  };
  const fieldOptions = useMemo(() => (def ? def.fields.map((f) => ({ value: f.key, label: f.label[lang] })) : []), [def, lang]);

  const firstField = def?.fields[0]?.key ?? 'title';
  const canSave = layout ? item.kind === 'divider' || !!item.title.trim() : !!item.title.trim();
  const save = () => {
    const clean = layout ? normalizeLayoutWidget(item) : normalizeWidget(item, pluginSources);
    if (clean) onSave({ ...clean, id: item.id });
  };

  const setActions = (actions: CockpitWidgetAction[]) => {
    if (!w) return;
    if (actions.length) patch({ actions });
    else {
      const { actions: _a, ...rest } = w;
      update(rest);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="fixed inset-0 bg-scrim/[0.32] anim-fade-in" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex max-h-[min(94vh,100%)] w-full max-w-[120rem] flex-col overflow-hidden rounded-t-xl border border-line2 bg-panel shadow-elevation-3 outline-none anim-sheet sm:rounded-xl"
        data-cockpit-editor
      >
        <div className="flex items-center gap-2 border-b border-line px-5 py-2.5">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-headline-s">
            {widget ? tl(lang, 'cockpit.editWidget') : tl(lang, 'cockpit.newWidget')}
          </h2>
          <button className="btn-icon shrink-0" onClick={onClose} title={tl(lang, 'common.close')} aria-label={tl(lang, 'common.close')}>
            <X size={18} />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
          <form
            className={`flex min-w-0 flex-1 flex-col gap-3.5 px-5 py-4 lg:grid lg:content-start lg:gap-x-6 lg:overflow-y-auto ${w ? 'lg:grid-cols-2 2xl:grid-cols-3 [&>*:first-child]:lg:row-span-2 [&>*:first-child]:2xl:row-span-1' : 'lg:grid-cols-1'}`}
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <div className="flex flex-col gap-3.5">
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-label-m text-muted">{layout && item.kind === 'divider' ? tl(lang, 'cockpit.dividerLabel') : tl(lang, 'cockpit.title')}</span>
                  <input
                    className="input"
                    value={item.title}
                    maxLength={120}
                    required={!layout || item.kind === 'heading'}
                    onChange={(e) => (layout ? patchLayout({ title: e.target.value }) : patch({ title: e.target.value }))}
                    data-cockpit-title
                  />
                </label>
                <div className="block min-w-0" data-cockpit-kind={kindValue}>
                  <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.type')}</span>
                  <Dropdown aria-label={tl(lang, 'cockpit.type')} className="w-full" value={kindValue} options={kindOptions} onChange={changeType} menuClassName="max-w-md" />
                </div>
              </div>
              {kindDescription && <p className="-mt-1.5 text-caption text-faint">{kindDescription}</p>}

              {layout && (
                <Section title={tl(lang, 'cockpit.display')}>
                  {item.kind === 'heading' && (
                    <label className="block">
                      <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.headingSubtitle')}</span>
                      <input className="input" value={item.subtitle ?? ''} maxLength={240} onChange={(e) => patchLayout({ subtitle: e.target.value || undefined })} />
                    </label>
                  )}
                  {columns !== undefined && columns > 1 && (
                    <label className="block">
                      <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.width')}</span>
                      <Dropdown
                        aria-label={tl(lang, 'cockpit.width')}
                        value={String(Math.min(item.width, columns))}
                        options={Array.from({ length: columns }, (_, i) => ({ value: String(i + 1), label: i + 1 === columns ? tl(lang, 'cockpit.wide') : tl(lang, 'cockpit.columnsN', { n: i + 1 }) }))}
                        onChange={(v) => patchLayout({ width: Number(v) === columns ? COCKPIT_MAX_COLUMNS : Number(v) })}
                      />
                    </label>
                  )}
                </Section>
              )}

              {w && def && def.params.length > 0 && (
                <Section title={tl(lang, 'cockpit.params')}>
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                    {def.params.map((p) => (
                      <div key={p.key} className={`min-w-0 ${p.type === 'bool' || p.key === 'jql' ? 'sm:col-span-2 lg:col-span-1 xl:col-span-2' : ''}`}>
                        <ParamField
                          def={p}
                          value={w.source.params[p.key]}
                          lang={lang}
                          jenkinsInstances={def.provider === 'jenkins' && p.key === 'instance' ? connections?.jenkinsInstances ?? (connections?.jenkins ? [connections.jenkins] : []) : undefined}
                          onChange={(v) => setParam(p.key, v)}
                        />
                      </div>
                    ))}
                  </div>
                  <p className="text-caption text-faint">{tl(lang, 'cockpit.varsHint')}</p>
                </Section>
              )}
            </div>

            {w && def && (
              <>
                <div className="flex flex-col gap-3.5">
                  <Section title={tl(lang, 'cockpit.display')}>
                    <div className="segmented flex-wrap" role="group" aria-label={tl(lang, 'cockpit.display')}>
                      {COCKPIT_VIEWS.map((v) => (
                        <button
                          key={v}
                          type="button"
                          aria-pressed={w.view === v}
                          onClick={() => {
                            if (v === 'board') {
                              patch({ view: v, ...(!w.groupBy ? { groupBy: def.fields.find((f) => f.type === 'state')?.key } : {}) });
                            } else if (v === 'heatmap') {
                              const defaultGroup = def.fields.find((f) => f.key === 'job' || f.key === 'name' || f.key === 'project')?.key ?? def.titleField;
                              const nextParams = w.source.params.latestOnly === true ? { ...w.source.params, latestOnly: false } : w.source.params;
                              patch({
                                view: v,
                                groupBy: w.groupBy || defaultGroup,
                                heatmapRuns: w.heatmapRuns ?? COCKPIT_HEATMAP_RUNS.default,
                                limit: Math.max(w.limit, 100),
                                ...(nextParams !== w.source.params ? { source: { ...w.source, params: nextParams } } : {}),
                              });
                            } else {
                              patch({ view: v });
                            }
                          }}
                        >
                          {tl(lang, VIEW_KEYS[v])}
                        </button>
                      ))}
                    </div>
                    {(w.view === 'board' || w.view === 'heatmap') && (
                      <div className={w.view === 'heatmap' ? 'grid gap-2.5 sm:grid-cols-2' : ''}>
                        <label className="block">
                          <span className="mb-1 block text-label-m text-muted">{tl(lang, w.view === 'heatmap' ? 'cockpit.rowsBy' : 'cockpit.groupBy')}</span>
                          <Dropdown aria-label={tl(lang, w.view === 'heatmap' ? 'cockpit.rowsBy' : 'cockpit.groupBy')} value={w.groupBy ?? ''} options={fieldOptions} onChange={(groupBy) => patch({ groupBy })} />
                        </label>
                        {w.view === 'heatmap' && (
                          <label className="block">
                            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.heatmapRuns')}</span>
                            <input
                              className="input"
                              type="number"
                              min={COCKPIT_HEATMAP_RUNS.min}
                              max={COCKPIT_HEATMAP_RUNS.max}
                              value={w.heatmapRuns ?? COCKPIT_HEATMAP_RUNS.default}
                              onChange={(e) => patch({ heatmapRuns: Math.max(COCKPIT_HEATMAP_RUNS.min, Math.min(COCKPIT_HEATMAP_RUNS.max, Number(e.target.value) || COCKPIT_HEATMAP_RUNS.default)) })}
                            />
                          </label>
                        )}
                      </div>
                    )}
                    {w.view !== 'count' && (
                      <div>
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.fields')}</span>
                        <div className="flex flex-wrap gap-1.5">
                          {def.fields.map((f) => {
                            const on = w.fields.includes(f.key);
                            return (
                              <button key={f.key} type="button" className="chip" aria-pressed={on} onClick={() => patch({ fields: on ? w.fields.filter((x) => x !== f.key) : [...w.fields, f.key] })}>
                                {f.label[lang]}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className={`grid grid-cols-2 gap-2.5 ${columns !== undefined && columns > 1 ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.sortBy')}</span>
                        <Dropdown aria-label={tl(lang, 'cockpit.sortBy')} value={w.sort?.field ?? ''} options={[{ value: '', label: tl(lang, 'cockpit.sortNone') }, ...fieldOptions]} onChange={(field) => patch({ sort: field ? { field, dir: w.sort?.dir ?? 'desc' } : undefined })} />
                      </label>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.sortDir')}</span>
                        <Dropdown
                          aria-label={tl(lang, 'cockpit.sortDir')}
                          disabled={!w.sort}
                          value={w.sort?.dir ?? 'desc'}
                          options={[
                            { value: 'desc', label: tl(lang, 'cockpit.desc') },
                            { value: 'asc', label: tl(lang, 'cockpit.asc') },
                          ]}
                          onChange={(dir) => w.sort && patch({ sort: { ...w.sort, dir: dir === 'asc' ? 'asc' : 'desc' } })}
                        />
                      </label>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.limit')}</span>
                        <input className="input" type="number" min={1} max={COCKPIT_LIMIT.max} value={w.limit} onChange={(e) => patch({ limit: Math.max(1, Math.min(COCKPIT_LIMIT.max, Number(e.target.value) || 1)) })} />
                      </label>
                      {columns !== undefined && columns > 1 && (
                        <label className="block min-w-0">
                          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.width')}</span>
                          <Dropdown
                            aria-label={tl(lang, 'cockpit.width')}
                            value={String(Math.min(w.width, columns))}
                            options={Array.from({ length: columns }, (_, i) => ({ value: String(i + 1), label: i + 1 === columns ? tl(lang, 'cockpit.wide') : tl(lang, 'cockpit.columnsN', { n: i + 1 }) }))}
                            onChange={(v) => patch({ width: Number(v) })}
                          />
                        </label>
                      )}
                    </div>
                  </Section>

                  {w.view === 'count' && (
                    <Section title={tl(lang, 'cockpit.states')}>
                      <p className="text-caption text-faint">{tl(lang, 'cockpit.statesHint')}</p>
                      {w.states.map((st, i) => (
                        <StateRow key={i} state={st} lang={lang} onChange={(next) => patch({ states: w.states.map((x, j) => (j === i ? next : x)) })} onRemove={() => patch({ states: w.states.filter((_, j) => j !== i) })} />
                      ))}
                      <div className="flex flex-wrap gap-1">
                        <button type="button" className="btn-text" onClick={() => patch({ states: [...w.states, { op: 'eq', value: 0, label: '', icon: 'check', tone: 'green' }] })} data-cockpit-add-state>
                          <Plus size={16} /> {tl(lang, 'cockpit.addState')}
                        </button>
                        {w.states.length === 0 && (
                          <button type="button" className="btn-text" onClick={() => patch({ states: TRAFFIC_LIGHT(lang) })} data-cockpit-traffic-light>
                            {tl(lang, 'cockpit.trafficLight')}
                          </button>
                        )}
                      </div>
                    </Section>
                  )}

                  <Section title={tl(lang, 'cockpit.filters')}>
                    {w.filters.map((f, i) => (
                      <FilterRow key={i} kind={w.source.kind} filter={f} lang={lang} extraSources={pluginSources} onChange={(nf) => patch({ filters: w.filters.map((x, j) => (j === i ? nf : x)) })} onRemove={() => patch({ filters: w.filters.filter((_, j) => j !== i) })} />
                    ))}
                    <button type="button" className="btn-text" onClick={() => patch({ filters: [...w.filters, { field: firstField, op: 'contains', value: '' }] })} data-cockpit-add-filter>
                      <Plus size={16} /> {tl(lang, 'cockpit.addFilter')}
                    </button>
                  </Section>
                </div>

                <div className="flex flex-col gap-3.5 2xl:col-start-3 2xl:row-start-1">
                  <Section title={tl(lang, 'cockpit.highlight')}>
                    {w.highlight.map((h, i) => (
                      <FilterRow
                        key={i}
                        kind={w.source.kind}
                        filter={h.when}
                        lang={lang}
                        extraSources={pluginSources}
                        tone={h.tone}
                        onTone={(tone) => patch({ highlight: w.highlight.map((x, j) => (j === i ? { ...x, tone } : x)) })}
                        onChange={(when) => patch({ highlight: w.highlight.map((x, j) => (j === i ? { ...x, when } : x)) })}
                        onRemove={() => patch({ highlight: w.highlight.filter((_, j) => j !== i) })}
                      />
                    ))}
                    <button type="button" className="btn-text" onClick={() => patch({ highlight: [...w.highlight, { when: { field: firstField, op: 'contains', value: '' }, tone: 'amber' }] })}>
                      <Plus size={16} /> {tl(lang, 'cockpit.addHighlight')}
                    </button>
                  </Section>

                  <Section title={tl(lang, 'cockpit.actions')}>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <Switch
                        label={tl(lang, 'cockpit.showBuiltInActions')}
                        checked={!w.hideBuiltInActions}
                        onChange={(on) => {
                          if (on) {
                            const { hideBuiltInActions: _h, ...rest } = w;
                            update(rest);
                          } else {
                            patch({ hideBuiltInActions: true });
                          }
                        }}
                      />
                      <span className="min-w-0 flex-1 text-body-m text-body" title={tl(lang, 'cockpit.showBuiltInActionsHint')}>
                        {tl(lang, 'cockpit.showBuiltInActions')}
                      </span>
                      {!w.hideBuiltInActions && (
                        <div className="segmented" role="group" aria-label={tl(lang, 'cockpit.actionPosition')}>
                          {COCKPIT_ACTION_POSITIONS.map((pos) => (
                            <button
                              key={pos}
                              type="button"
                              aria-pressed={(w.builtInActionsPosition ?? 'footer') === pos}
                              onClick={() => {
                                if (pos === 'footer') {
                                  const { builtInActionsPosition: _p, ...rest } = w;
                                  update(rest);
                                } else {
                                  patch({ builtInActionsPosition: pos });
                                }
                              }}
                              data-cockpit-builtin-pos={pos}
                            >
                              {tl(lang, ACTION_POS_KEYS[pos])}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {(w.actions ?? []).map((act, i) => {
                      const iconKey: CockpitActionIcon = act.icon && act.icon in ACTION_ICONS ? act.icon : 'link';
                      const ActIcon = ACTION_ICONS[iconKey];
                      const pos: CockpitActionPosition = act.position === 'header' ? 'header' : 'footer';
                      const updateAct = (next: CockpitWidgetAction) => setActions((w.actions ?? []).map((x, j) => (j === i ? next : x)));
                      return (
                        <div key={act.id} className="space-y-1.5 rounded-md border border-line bg-bg/50 p-2" data-cockpit-custom-action>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Dropdown
                              aria-label={tl(lang, 'cockpit.actionIcon')}
                              className="w-32"
                              leadingIcon={<ActIcon size={15} />}
                              value={iconKey}
                              options={COCKPIT_ACTION_ICONS.map((k) => ({ value: k, label: tl(lang, ACTION_ICON_KEYS[k]) }))}
                              onChange={(v) => {
                                const nextIcon = v as CockpitActionIcon;
                                if (nextIcon === 'link') {
                                  const { icon: _i, ...rest } = act;
                                  updateAct(rest);
                                } else {
                                  updateAct({ ...act, icon: nextIcon });
                                }
                              }}
                            />
                            <input
                              className="input min-w-0 flex-1 basis-24"
                              aria-label={tl(lang, 'cockpit.actionLabel')}
                              placeholder={tl(lang, 'cockpit.actionLabel')}
                              maxLength={80}
                              value={act.label}
                              onChange={(e) => updateAct({ ...act, label: e.target.value })}
                            />
                            <Dropdown
                              aria-label={tl(lang, 'cockpit.actionPosition')}
                              className="w-32"
                              value={pos}
                              options={COCKPIT_ACTION_POSITIONS.map((p) => ({ value: p, label: tl(lang, ACTION_POS_KEYS[p]) }))}
                              onChange={(v) => {
                                if (v === 'footer') {
                                  const { position: _p, ...rest } = act;
                                  updateAct(rest);
                                } else {
                                  updateAct({ ...act, position: 'header' });
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="btn-icon h-8 w-8"
                              onClick={() => setActions((w.actions ?? []).filter((_, j) => j !== i))}
                              title={tl(lang, 'common.delete')}
                              aria-label={tl(lang, 'common.delete')}
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                          <input
                            className="input w-full font-mono text-body-s"
                            aria-label={tl(lang, 'cockpit.actionUrl')}
                            placeholder="https://…"
                            maxLength={1000}
                            value={act.url}
                            onChange={(e) => updateAct({ ...act, url: e.target.value })}
                          />
                        </div>
                      );
                    })}
                    <div className="flex flex-wrap items-center gap-x-2">
                      <button
                        type="button"
                        className="btn-text"
                        onClick={() => setActions([...(w.actions ?? []), { id: newWidgetId(), label: '', url: '' }])}
                        data-cockpit-add-action
                      >
                        <Plus size={16} /> {tl(lang, 'cockpit.addAction')}
                      </button>
                      <span className="min-w-0 flex-1 text-caption text-faint">{tl(lang, 'cockpit.actionUrlHint')}</span>
                    </div>
                  </Section>

                  <Section title={tl(lang, 'cockpit.notifyTitle')}>
                    <div className="flex items-start gap-3">
                      <Switch label={tl(lang, 'cockpit.notify')} checked={w.notify} onChange={(notify) => patch({ notify })} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-body-m text-body">{tl(lang, 'cockpit.notify')}</span>
                        <span className="block text-caption text-faint">{tl(lang, 'cockpit.notifyHint')}</span>
                      </span>
                    </div>
                  </Section>
                </div>
              </>
            )}
            <button type="submit" className="hidden" />
          </form>

          <div className="flex min-w-0 flex-col gap-3 border-t border-line bg-bg px-5 py-4 lg:w-[34%] lg:shrink-0 lg:overflow-y-auto lg:border-l lg:border-t-0 2xl:w-[28%]">
            {paste !== null && (
              <div className="space-y-2 rounded-lg border border-line2 bg-panel p-3" data-cockpit-from-json>
                <p className="text-body-s text-muted">{tl(lang, 'cockpit.fromJsonHint')}</p>
                <textarea
                  className={`input min-h-48 w-full resize-y py-2 font-mono text-body-s ${paste.trim() && !pasted ? 'border-red' : ''}`}
                  spellCheck={false}
                  value={paste}
                  aria-label={tl(lang, 'cockpit.fromJson')}
                  aria-invalid={!!paste.trim() && !pasted}
                  autoFocus
                  onChange={(e) => setPaste(e.target.value)}
                  data-cockpit-paste-widget
                />
                {paste.trim() && !pasted && <p className="text-caption text-red">{tl(lang, 'cockpit.jsonInvalid')}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" className="btn-text" onClick={() => setPaste(null)}>
                    {tl(lang, 'common.cancel')}
                  </button>
                  <button type="button" className="btn-tonal" onClick={applyPaste} disabled={!pasted} data-cockpit-apply-json>
                    {tl(lang, 'cockpit.applyJson')}
                  </button>
                </div>
              </div>
            )}
            <span className="section-label">{tl(lang, 'cockpit.preview')}</span>
            {isLayoutWidget(preview) ? <LayoutCard widget={preview} /> : <WidgetCard widget={preview} vars={vars} />}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-2.5">
          <button type="button" className="btn-outlined" onClick={() => copy(shareWidget(item), 'cockpit.copied')} data-cockpit-copy-json>
            <Copy size={16} /> {tl(lang, 'cockpit.copyJson')}
          </button>
          {w && (
            <button type="button" className="btn-outlined" onClick={() => copy(cockpitBlockMarkdown(w), 'cockpit.copiedMarkdown')} data-cockpit-copy-markdown>
              <Code size={16} /> {tl(lang, 'cockpit.copyMarkdown')}
            </button>
          )}
          <button type="button" className="btn-outlined" onClick={() => setPaste((p) => (p === null ? '' : null))} aria-expanded={paste !== null} data-cockpit-from-json-toggle>
            <ClipboardPaste size={16} /> {tl(lang, 'cockpit.fromJson')}
          </button>
          <span className="text-caption text-faint">{tl(lang, 'cockpit.noTokens')}</span>
          <span className="flex-1" />
          <button type="button" className="btn-text" onClick={onClose}>
            {tl(lang, 'common.cancel')}
          </button>
          <button type="button" className="btn-primary" onClick={save} disabled={!canSave} data-cockpit-save>
            {tl(lang, 'common.save')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
