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
  COCKPIT_BUCKETS,
  COCKPIT_HEATMAP_RUNS,
  COCKPIT_TIMELINE_BUCKETS,
  COCKPIT_LAYOUT_KINDS,
  COCKPIT_LIMIT,
  COCKPIT_MAX_COLUMNS,
  COCKPIT_STATE_ICONS,
  COCKPIT_STATE_OPS,
  COCKPIT_STATE_TONES,
  COCKPIT_TONES,
  viewsOf,
  isPluginView,
  normalizeParamValues,
  isCockpitColor,
  isFilterWidget,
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
  type CockpitHighlight,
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
  type CockpitBuiltInView,
  type CockpitWidget,
  type CockpitWidgetAction,
  type JenkinsCredentialInfo,
  validNavDestination,
  widgetVariables,
} from '@kladde/shared';
import { ensureConnections, useConnections } from '../data/cockpit';
import { ClipboardPaste, Code, Copy, Plus, Trash2, X } from '../lib/icons';
import { copyText } from '../lib/clipboard';
import { FilterBar } from './CockpitFilterBar';
import { FilterFieldsEditor } from './CockpitVarEditors';
import { useDashboardFilters } from '../data/cockpitFilters';
import { tl, useLang, type I18nKey, type Lang } from '../lib/i18n';
import { localize } from '@kladde/plugin-api/client';
import { pluginCockpitViews, pluginNameOf } from '../plugins/registry';
import { useModal } from '../lib/modal';
import { showToast } from '../lib/toast';
import { cockpitPlaceholders } from '../lib/placeholderComplete';
import { PlaceholderInput } from './PlaceholderInput';
import { Dropdown } from './Dropdown';
import { Switch } from './Switch';
import { ACTION_ICONS } from './cockpitIcons';
import { CockpitNavEditor } from './CockpitNavEditor';
import { LayoutCard, WidgetCard } from './CockpitWidget';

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
const VIEW_KEYS: Record<CockpitBuiltInView, I18nKey> = {
  list: 'cockpit.view.list',
  table: 'cockpit.view.table',
  count: 'cockpit.view.count',
  board: 'cockpit.view.board',
  heatmap: 'cockpit.view.heatmap',
  timeline: 'cockpit.view.timeline',
  pie: 'cockpit.view.pie',
  relations: 'cockpit.view.relations',
  releases: 'cockpit.view.releases',
  trend: 'cockpit.view.trend',
  aging: 'cockpit.view.aging',
  bars: 'cockpit.view.bars',
  progress: 'cockpit.view.progress',
  matrix: 'cockpit.view.matrix',
  line: 'cockpit.view.line',
  cards: 'cockpit.view.cards',
  segments: 'cockpit.view.segments',
  calendar: 'cockpit.view.calendar',
  chain: 'cockpit.view.chain',
};
const TONE_KEYS: Record<CockpitTone, I18nKey> = {
  amber: 'cockpit.tone.amber',
  orange: 'cockpit.tone.orange',
  red: 'cockpit.tone.red',
  pink: 'cockpit.tone.pink',
  violet: 'cockpit.tone.violet',
  blue: 'cockpit.tone.blue',
  teal: 'cockpit.tone.teal',
  green: 'cockpit.tone.green',
  accent: 'cockpit.tone.accent',
};
/** Swatches of the tones (written out so Tailwind finds the classes) */
const TONE_SWATCH: Record<CockpitTone, string> = {
  amber: 'bg-amber',
  orange: 'bg-orange',
  red: 'bg-red',
  pink: 'bg-pink',
  violet: 'bg-violet',
  blue: 'bg-blue',
  teal: 'bg-teal',
  green: 'bg-green',
  accent: 'bg-acc',
};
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

export function ParamField({
  def,
  value,
  onChange,
  lang,
  jenkinsInstances,
  suggestions,
}: {
  def: CockpitParamDef;
  value: CockpitParamValue | undefined;
  onChange: (v: CockpitParamValue | undefined) => void;
  lang: Lang;
  jenkinsInstances?: JenkinsCredentialInfo[];
  /** Placeholders offered after `{{` in text fields */
  suggestions?: readonly string[];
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
        <Dropdown aria-label={label} value={String(value ?? def.default ?? def.options?.[0]?.value ?? '')} options={(def.options ?? []).map((o) => ({ value: o.value, label: o.label[lang] }))} onChange={(v) => onChange(v)} />
      ) : def.type === 'number' ? (
        <input
          className="input"
          type="number"
          min={def.min}
          max={def.max}
          placeholder={def.placeholder}
          value={value === undefined ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        />
      ) : (
        <PlaceholderInput
          className={`input ${def.key === 'jql' ? 'font-mono text-body-s' : ''}`}
          placeholder={def.placeholder}
          suggestions={suggestions}
          value={Array.isArray(value) ? value.join(', ') : value === undefined ? '' : String(value)}
          onValue={(raw) => onChange(def.type === 'list' ? raw.split(',').map((s) => s.trim()).filter(Boolean) : raw)}
        />
      )}
      {def.hint && <span className="mt-1 block text-caption text-faint">{def.hint[lang]}</span>}
    </label>
  );
}

export function FilterRow({ kind, filter, onChange, onRemove, lang, tone, onTone, extraSources, suggestions }: { kind: CockpitSourceKind; filter: CockpitFilter; onChange: (f: CockpitFilter) => void; onRemove: () => void; lang: Lang; tone?: CockpitTone; onTone?: (t: CockpitTone) => void; extraSources?: readonly CockpitSourceDef[]; suggestions?: readonly string[] }) {
  const fields = sourceDef(kind, extraSources)?.fields ?? [];
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-cockpit-filter>
      <Dropdown aria-label={tl(lang, 'cockpit.field')} className="w-36" value={filter.field} options={fields.map((f) => ({ value: f.key, label: f.label[lang] }))} onChange={(field) => onChange({ ...filter, field })} />
      <Dropdown aria-label={tl(lang, 'cockpit.operator')} className="w-36" value={filter.op} options={COCKPIT_FILTER_OPS.map((op) => ({ value: op, label: tl(lang, OP_KEYS[op]) }))} onChange={(op) => onChange({ ...filter, op: op as CockpitFilterOp })} />
      {!noValue(filter.op) && (
        <PlaceholderInput
          className="input"
          wrapperClassName="flex-1 basis-24"
          aria-label={tl(lang, 'cockpit.value')}
          placeholder={filter.op === 'older_than' || filter.op === 'newer_than' ? '24h, 3d, 2w' : ''}
          suggestions={suggestions}
          value={filter.value}
          onValue={(value) => onChange({ ...filter, value })}
        />
      )}
      {onTone && <Dropdown aria-label={tl(lang, 'cockpit.tone')} className="w-28" value={tone ?? 'amber'} options={COCKPIT_TONES.map((t) => ({ value: t, label: tl(lang, TONE_KEYS[t]) }))} onChange={(t) => onTone(t as CockpitTone)} />}
      <button type="button" className="btn-icon h-8 w-8" onClick={onRemove} title={tl(lang, 'common.delete')} aria-label={tl(lang, 'common.delete')}>
        <Trash2 size={15} />
      </button>
    </div>
  );
}

/** A `#rrggbb` field: keeps what is typed and passes it on once it is a whole color (or empty) */
function HexColorInput({ label, value, onChange }: { label: string; value?: string; onChange: (color: string | undefined) => void }) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  return (
    <input
      className="input h-7 w-24 px-2 font-mono text-body-s"
      aria-label={label}
      placeholder="#rrggbb"
      maxLength={7}
      spellCheck={false}
      value={text}
      onChange={(e) => {
        const v = e.target.value.trim();
        setText(v);
        if (!v) onChange(undefined);
        else if (isCockpitColor(v)) onChange(v.toLowerCase());
      }}
      data-cockpit-highlight-hex
    />
  );
}

/** One highlight rule: the condition, then its color (a tone or an own color) and whether the whole row is tinted */
function HighlightRow({ kind, rule, onChange, onRemove, lang, extraSources, suggestions }: { kind: CockpitSourceKind; rule: CockpitHighlight; onChange: (h: CockpitHighlight) => void; onRemove: () => void; lang: Lang; extraSources?: readonly CockpitSourceDef[]; suggestions?: readonly string[] }) {
  const pickTone = (tone: CockpitTone) => {
    const { color: _c, ...rest } = rule;
    onChange({ ...rest, tone });
  };
  const setFill = (fill: boolean) => {
    const { fill: _f, ...rest } = rule;
    onChange(fill ? { ...rest, fill: true } : rest);
  };
  return (
    <div className="space-y-2 rounded-md border border-line bg-bg/50 p-2" data-cockpit-highlight-rule>
      <FilterRow kind={kind} filter={rule.when} lang={lang} extraSources={extraSources} suggestions={suggestions} onChange={(when) => onChange({ ...rule, when })} onRemove={onRemove} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={tl(lang, 'cockpit.highlightColors')}>
          {COCKPIT_TONES.map((t) => {
            const on = !rule.color && rule.tone === t;
            return (
              <button
                key={t}
                type="button"
                className={`h-6 w-6 rounded-full p-0.5 outline-none ring-offset-1 ring-offset-panel focus-visible:ring-2 focus-visible:ring-acc ${on ? 'ring-2 ring-text' : 'hover:ring-1 hover:ring-line2'}`}
                aria-pressed={on}
                aria-label={tl(lang, TONE_KEYS[t])}
                title={tl(lang, TONE_KEYS[t])}
                onClick={() => pickTone(t)}
                data-cockpit-tone={t}
              >
                <span className={`block h-full w-full rounded-full ${TONE_SWATCH[t]}`} />
              </button>
            );
          })}
          <label
            className={`relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-full p-0.5 ring-offset-1 ring-offset-panel focus-within:ring-2 focus-within:ring-acc ${rule.color ? 'ring-2 ring-text' : 'hover:ring-1 hover:ring-line2'}`}
            title={tl(lang, 'cockpit.highlightColor')}
          >
            <span
              className="block h-full w-full rounded-full border border-line2"
              style={{ background: rule.color ?? 'conic-gradient(rgb(var(--red)), rgb(var(--amber)), rgb(var(--green)), rgb(var(--teal)), rgb(var(--blue)), rgb(var(--violet)), rgb(var(--pink)), rgb(var(--red)))' }}
            />
            <input
              type="color"
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              aria-label={tl(lang, 'cockpit.highlightColor')}
              value={rule.color ?? '#3b82f6'}
              onChange={(e) => isCockpitColor(e.target.value) && onChange({ ...rule, color: e.target.value.toLowerCase() })}
              data-cockpit-highlight-color
            />
          </label>
          <HexColorInput label={tl(lang, 'cockpit.highlightColor')} value={rule.color} onChange={(color) => (color ? onChange({ ...rule, color }) : pickTone(rule.tone))} />
        </div>
        <div className="segmented" role="group" aria-label={tl(lang, 'cockpit.highlightStyle')}>
          <button type="button" aria-pressed={!rule.fill} onClick={() => setFill(false)} data-cockpit-highlight-fill="false">
            {tl(lang, 'cockpit.highlightMark')}
          </button>
          <button type="button" aria-pressed={!!rule.fill} onClick={() => setFill(true)} data-cockpit-highlight-fill="true">
            {tl(lang, 'cockpit.highlightFill')}
          </button>
        </div>
      </div>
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

/** A quick filter as it will look, with its own selection (nothing of it reaches the dashboard) */
function FilterPreview({ widget, vars }: { widget: CockpitLayoutWidget; vars: Record<string, string> }) {
  const d = useMemo(() => ({ vars, widgets: [widget] }), [vars, widget]);
  const state = useDashboardFilters(d, 'preview');
  return state ? <FilterBar widget={widget} state={state} /> : null;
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
  // Offered after `{{`: the variables the widget sees and the ones it already uses
  const suggestions = useMemo(() => cockpitPlaceholders([...Object.keys(vars), ...widgetVariables(item)]), [vars, item]);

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
    return !allowLayout && isLayoutWidget(first) && first.kind !== 'nav' ? null : first;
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
      ...(layout ? { title: item.title || fresh.title, width: item.width, ...(kind === 'heading' && item.subtitle ? { subtitle: item.subtitle } : {}), ...(kind === 'filter' && item.fields?.length ? { fields: item.fields } : {}) } : {}),
    });
  };
  const kindValue = layout ? `layout.${item.kind}` : (w?.source.kind ?? '');
  const kindOptions = useMemo(
    () => [
      ...sources.map((s) => ({ value: s.kind, label: s.label[lang], description: s.description[lang] })),
      ...COCKPIT_LAYOUT_KINDS.filter((kind) => allowLayout || kind === 'nav').map((kind) => ({ value: `layout.${kind}`, label: tl(lang, `cockpit.layout.${kind}` as I18nKey), description: tl(lang, `cockpit.layout.${kind}Desc` as I18nKey) })),
    ],
    [sources, allowLayout, lang]
  );
  const kindDescription = kindOptions.find((o) => o.value === kindValue)?.description;
  const changeType = (value: string) => {
    if (value.startsWith('layout.')) changeLayout(value.slice('layout.'.length) as CockpitLayoutKind);
    else changeKind(value as CockpitSourceKind);
  };
  const pluginViews = pluginCockpitViews();
  const pluginViewDefs = pluginViews.map((x) => x.def);
  const setView = (v: CockpitWidget['view']) => {
    if (!w || !def) return;
    if (isPluginView(v)) {
      const vd = pluginViewDefs.find((x) => x.view === v);
      const firstOf = (types?: readonly string[]) => (types?.length ? def.fields.find((f) => types.includes(f.type))?.key : undefined);
      const fits = (key: string | undefined, types?: readonly string[]) => !types?.length || (!!key && def.fields.some((f) => f.key === key && types.includes(f.type)));
      const group = vd?.needs?.groupBy;
      const value = vd?.needs?.valueField;
      patch({
        view: v,
        viewOptions: normalizeParamValues(vd?.options ?? [], w.viewOptions),
        ...(group?.length && !fits(w.groupBy, group) ? { groupBy: firstOf(group) } : {}),
        ...(value?.length && !fits(w.valueField, value) ? { valueField: firstOf(value) } : {}),
      });
      return;
    }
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
    } else if (v === 'timeline') {
      const dates = def.fields.filter((f) => f.type === 'date');
      const current = dates.find((f) => f.key === w.groupBy)?.key;
      patch({
        view: v,
        groupBy: current ?? dates.find((f) => f.key === 'merged' && w.source.params.state === 'merged')?.key ?? dates[0]?.key,
        bucket: w.bucket ?? 'day',
        buckets: w.buckets ?? COCKPIT_TIMELINE_BUCKETS.default,
        limit: COCKPIT_LIMIT.max,
      });
    } else if (v === 'pie') {
      patch({
        view: v,
        groupBy: w.groupBy || (w.source.kind === 'gitlab.mrs' ? 'phase' : def.fields.find((f) => f.type === 'state')?.key ?? def.titleField),
        limit: COCKPIT_LIMIT.max,
      });
    } else if (v === 'trend' || v === 'aging' || v === 'calendar') {
      const dates = def.fields.filter((f) => f.type === 'date');
      const prefer = v === 'calendar' ? ['due'] : v === 'aging' ? ['created'] : w.source.params.state === 'merged' ? ['merged', 'resolved'] : ['resolved', 'finished', 'created'];
      const current = dates.find((f) => f.key === w.groupBy)?.key;
      patch({
        view: v,
        groupBy: current ?? dates.find((f) => prefer.includes(f.key))?.key ?? dates[0]?.key,
        ...(v === 'trend' ? { bucket: w.bucket ?? 'week', buckets: w.buckets ?? 8 } : v === 'calendar' ? { buckets: w.buckets ?? 14 } : {}),
        limit: COCKPIT_LIMIT.max,
      });
    } else if (v === 'bars' || v === 'progress' || v === 'matrix') {
      const has = (k: string) => def.fields.some((f) => f.key === k);
      const group =
        v === 'progress' ? (has('fixVersions') ? 'fixVersions' : def.fields.find((f) => f.type === 'state')?.key) : v === 'matrix' ? (['name', 'project', 'job'].find(has) ?? def.titleField) : ['reviewers', 'assignee', 'author', 'project'].find(has);
      const split = v === 'progress' ? (has('category') ? 'category' : def.fields.find((f) => f.type === 'state')?.key) : v === 'matrix' ? (['ref', 'branch'].find(has) ?? undefined) : undefined;
      patch({ view: v, groupBy: w.groupBy || group || def.titleField, ...(split && !w.splitBy ? { splitBy: split } : {}), limit: COCKPIT_LIMIT.max });
    } else if (v === 'line') {
      const value = def.fields.find((f) => f.key === 'duration')?.key ?? def.fields.find((f) => f.type === 'duration' || f.type === 'number')?.key;
      const dates = def.fields.filter((f) => f.type === 'date');
      patch({ view: v, valueField: w.valueField ?? value, groupBy: dates.find((f) => f.key === w.groupBy || f.key === 'finished')?.key ?? dates[0]?.key, limit: Math.max(w.limit, 100) });
    } else if (v === 'segments') {
      const group = w.groupBy || def.fields.find((f) => f.type === 'state')?.key || def.titleField;
      const value = w.valueField ?? def.fields.find((f) => f.type === 'number' || f.type === 'duration')?.key;
      patch({ view: v, groupBy: group, ...(value ? { valueField: value } : {}), mainField: w.mainField ?? group, limit: COCKPIT_LIMIT.max });
    } else {
      patch({ view: v });
    }
  };
  const numberOptions = useMemo(() => (def ? def.fields.filter((f) => f.type === 'number' || f.type === 'duration').map((f) => ({ value: f.key, label: f.label[lang] })) : []), [def, lang]);
  const dateOptions = useMemo(() => (def ? def.fields.filter((f) => f.type === 'date').map((f) => ({ value: f.key, label: f.label[lang] })) : []), [def, lang]);
  const fieldOptions = useMemo(() => (def ? def.fields.map((f) => ({ value: f.key, label: f.label[lang] })) : []), [def, lang]);

  const viewOptions = useMemo(() => {
    const offered = viewsOf(w?.source.kind ?? 'gitlab.mrs', { views: pluginViewDefs, sources: pluginSources });
    const label = (v: CockpitWidget['view']) => {
      if (!isPluginView(v)) return tl(lang, VIEW_KEYS[v]);
      const x = pluginViews.find((y) => y.def.view === v);
      return x ? `${x.def.label[lang]} · ${localize(x.entry.plugin.name, lang)}` : tl(lang, 'cockpit.pluginViewMissing', { name: pluginNameOf(v) });
    };
    // A stored plugin view whose plugin is not here stays selectable, so the dropdown never changes the value itself
    const list = w && isPluginView(w.view) && !offered.includes(w.view) ? [...offered, w.view] : offered;
    return list.map((v) => ({ value: v, label: label(v) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w?.source.kind, w?.view, pluginSources, lang]);
  const plugin = w && isPluginView(w.view) ? pluginViewDefs.find((x) => x.view === w.view) : undefined;
  const typedOptions = (types?: readonly string[]) => (def ? def.fields.filter((f) => !types?.length || types.includes(f.type)).map((f) => ({ value: f.key, label: f.label[lang] })) : []);

  const firstField = def?.fields[0]?.key ?? 'title';
  const canSave = layout
    ? (item.kind !== 'heading' || !!item.title.trim()) && (item.kind !== 'nav' || (item.buttons ?? []).every((b) => b.label.trim() && validNavDestination(b.destination.trim())))
    : !!item.title.trim();
  const save = () => {
    const clean = layout ? normalizeLayoutWidget(item, pluginSources) : normalizeWidget(item, pluginSources);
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
            className={`flex min-w-0 flex-1 flex-col gap-3.5 px-5 py-4 lg:grid lg:content-start lg:gap-x-6 lg:overflow-y-auto ${w ? 'lg:grid-cols-2' : 'lg:grid-cols-1'}`}
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <div className="flex min-w-0 flex-col gap-3.5" data-cockpit-editor-col="source">
              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-label-m text-muted">{layout && item.kind === 'divider' ? tl(lang, 'cockpit.dividerLabel') : tl(lang, 'cockpit.fieldTitle')}</span>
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

              {layout && item.kind === 'nav' && (
                <Section title={tl(lang, 'cockpit.layout.nav')}>
                  <CockpitNavEditor widget={item} suggestions={suggestions} onChange={patchLayout} />
                </Section>
              )}

              {layout && item.kind === 'filter' && (
                <Section title={tl(lang, 'cockpit.filter.fields')}>
                  <FilterFieldsEditor fields={item.fields ?? []} extra={pluginSources} onChange={(fields) => patchLayout({ fields })} />
                </Section>
              )}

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
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {def.params.map((p) => (
                      <div key={p.key} className={`min-w-0 ${p.type === 'bool' || p.key === 'jql' ? 'sm:col-span-2' : ''}`}>
                        <ParamField
                          def={p}
                          value={w.source.params[p.key]}
                          lang={lang}
                          jenkinsInstances={def.provider === 'jenkins' && p.key === 'instance' ? connections?.jenkinsInstances ?? (connections?.jenkins ? [connections.jenkins] : []) : undefined}
                          suggestions={suggestions}
                          onChange={(v) => setParam(p.key, v)}
                        />
                      </div>
                    ))}
                  </div>
                  <p className="text-caption text-faint">{tl(lang, 'cockpit.varsHint')}</p>
                </Section>
              )}

              {w && def && (
                <>
                  <Section title={tl(lang, 'cockpit.filters')}>
                    {w.filters.map((f, i) => (
                      <FilterRow key={i} kind={w.source.kind} filter={f} lang={lang} extraSources={pluginSources} suggestions={suggestions} onChange={(nf) => patch({ filters: w.filters.map((x, j) => (j === i ? nf : x)) })} onRemove={() => patch({ filters: w.filters.filter((_, j) => j !== i) })} />
                    ))}
                    <button type="button" className="btn-text" onClick={() => patch({ filters: [...w.filters, { field: firstField, op: 'contains', value: '' }] })} data-cockpit-add-filter>
                      <Plus size={16} /> {tl(lang, 'cockpit.addFilter')}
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
                        <div className="segmented basis-full sm:basis-auto" role="group" aria-label={tl(lang, 'cockpit.actionPosition')}>
                          {[...COCKPIT_ACTION_POSITIONS].reverse().map((pos) => (
                            <button
                              key={pos}
                              type="button"
                              aria-pressed={(w.builtInActionsPosition ?? 'header') === pos}
                              onClick={() => {
                                if (pos === 'header') {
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
                          <PlaceholderInput
                            className="input font-mono text-body-s"
                            aria-label={tl(lang, 'cockpit.actionUrl')}
                            placeholder="https://…"
                            maxLength={1000}
                            suggestions={suggestions}
                            value={act.url}
                            onValue={(url) => updateAct({ ...act, url })}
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
                </>
              )}
            </div>

            {w && def && (
              <div className="flex min-w-0 flex-col gap-3.5" data-cockpit-editor-col="display">
                <Section title={tl(lang, 'cockpit.display')}>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block min-w-0">
                      <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.view')}</span>
                      <Dropdown aria-label={tl(lang, 'cockpit.view')} value={w.view} options={viewOptions} onChange={(v) => setView(v as CockpitWidget['view'])} />
                    </label>
                    {w.view !== 'count' && (
                      <label className="block min-w-0" data-cockpit-fields>
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.fields')}</span>
                        <Dropdown
                          aria-label={tl(lang, 'cockpit.fields')}
                          value=""
                          values={w.fields}
                          placeholder={tl(lang, 'cockpit.noFields')}
                          options={fieldOptions}
                          onToggle={(key) => patch({ fields: w.fields.includes(key) ? w.fields.filter((x) => x !== key) : [...w.fields, key] })}
                        />
                      </label>
                    )}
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
                  {w.view === 'pie' && (
                    <label className="block">
                      <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.slicesBy')}</span>
                      <Dropdown aria-label={tl(lang, 'cockpit.slicesBy')} value={w.groupBy ?? ''} options={fieldOptions} onChange={(groupBy) => patch({ groupBy })} />
                    </label>
                  )}
                  {(w.view === 'aging' || w.view === 'calendar' || w.view === 'line') && (
                    <div className="grid gap-2.5 sm:grid-cols-2" data-cockpit-chart-options>
                      {w.view === 'line' && (
                        <label className="block min-w-0">
                          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.valueField')}</span>
                          <Dropdown aria-label={tl(lang, 'cockpit.valueField')} value={w.valueField ?? ''} options={numberOptions} onChange={(valueField) => patch({ valueField })} />
                        </label>
                      )}
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.dateField')}</span>
                        <Dropdown aria-label={tl(lang, 'cockpit.dateField')} value={w.groupBy ?? ''} options={dateOptions} onChange={(groupBy) => patch({ groupBy })} />
                      </label>
                      {w.view === 'calendar' && (
                        <label className="block min-w-0">
                          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.calendarDays')}</span>
                          <input className="input" type="number" min={7} max={42} value={w.buckets ?? 14} onChange={(e) => patch({ buckets: Math.max(7, Math.min(42, Number(e.target.value) || 14)) })} />
                        </label>
                      )}
                    </div>
                  )}
                  {(w.view === 'bars' || w.view === 'progress' || w.view === 'matrix' || w.view === 'cards') && (
                    <div className="grid gap-2.5 sm:grid-cols-2" data-cockpit-chart-options>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, w.view === 'matrix' ? 'cockpit.rowsBy' : 'cockpit.groupBy')}</span>
                        <Dropdown
                          aria-label={tl(lang, w.view === 'matrix' ? 'cockpit.rowsBy' : 'cockpit.groupBy')}
                          value={w.groupBy ?? ''}
                          options={w.view === 'cards' ? [{ value: '', label: tl(lang, 'cockpit.noGrouping') }, ...fieldOptions] : fieldOptions}
                          onChange={(groupBy) => patch({ groupBy: groupBy || undefined })}
                        />
                      </label>
                      {w.view !== 'cards' && (
                        <label className="block min-w-0">
                          <span className="mb-1 block text-label-m text-muted">{tl(lang, w.view === 'matrix' ? 'cockpit.columnsBy' : 'cockpit.splitBy')}</span>
                          <Dropdown
                            aria-label={tl(lang, w.view === 'matrix' ? 'cockpit.columnsBy' : 'cockpit.splitBy')}
                            value={w.splitBy ?? ''}
                            options={w.view === 'matrix' ? fieldOptions : [{ value: '', label: tl(lang, 'cockpit.noSplit') }, ...fieldOptions]}
                            onChange={(splitBy) => patch({ splitBy: splitBy || undefined })}
                          />
                        </label>
                      )}
                    </div>
                  )}
                  {plugin && (
                    <div className="grid gap-2.5 sm:grid-cols-2" data-cockpit-plugin-options>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.groupBy')}</span>
                        <Dropdown aria-label={tl(lang, 'cockpit.groupBy')} value={w.groupBy ?? ''} options={[{ value: '', label: tl(lang, 'cockpit.noGrouping') }, ...typedOptions(plugin.needs?.groupBy)]} onChange={(groupBy) => patch({ groupBy: groupBy || undefined })} />
                      </label>
                      {plugin.needs?.valueField?.length ? (
                        <label className="block min-w-0">
                          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.segments.sumOf')}</span>
                          <Dropdown aria-label={tl(lang, 'cockpit.segments.sumOf')} value={w.valueField ?? ''} options={typedOptions(plugin.needs.valueField)} onChange={(valueField) => patch({ valueField: valueField || undefined })} />
                        </label>
                      ) : null}
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.splitBy')}</span>
                        <Dropdown aria-label={tl(lang, 'cockpit.splitBy')} value={w.splitBy ?? ''} options={[{ value: '', label: tl(lang, 'cockpit.noSplit') }, ...fieldOptions]} onChange={(splitBy) => patch({ splitBy: splitBy || undefined })} />
                      </label>
                      {(plugin.options ?? []).map((o) => (
                        <div key={o.key} className={`min-w-0 ${o.type === 'bool' ? 'sm:col-span-2' : ''}`}>
                          <ParamField
                            def={o}
                            value={(w.viewOptions ?? {})[o.key]}
                            lang={lang}
                            onChange={(v) => {
                              const next = { ...(w.viewOptions ?? {}) };
                              if (v === undefined) delete next[o.key];
                              else next[o.key] = v;
                              patch({ viewOptions: Object.keys(next).length ? next : undefined });
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                  {w.view === 'segments' && (
                    <div className="grid gap-2.5 sm:grid-cols-3" data-cockpit-segment-options>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.groupBy')}</span>
                        <Dropdown aria-label={tl(lang, 'cockpit.groupBy')} value={w.groupBy ?? ''} options={fieldOptions} onChange={(groupBy) => patch({ groupBy })} />
                      </label>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.segments.sumOf')}</span>
                        <Dropdown
                          aria-label={tl(lang, 'cockpit.segments.sumOf')}
                          value={w.valueField ?? ''}
                          options={[{ value: '', label: tl(lang, 'cockpit.countRows') }, ...numberOptions]}
                          onChange={(valueField) => patch({ valueField: valueField || undefined })}
                        />
                      </label>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.segments.mainField')}</span>
                        <Dropdown aria-label={tl(lang, 'cockpit.segments.mainField')} value={w.mainField ?? w.groupBy ?? ''} options={fieldOptions} onChange={(mainField) => patch({ mainField })} />
                      </label>
                    </div>
                  )}
                  {(w.view === 'timeline' || w.view === 'trend') && (
                    <div className="grid gap-2.5 sm:grid-cols-3" data-cockpit-timeline-options>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.countBy')}</span>
                        <Dropdown aria-label={tl(lang, 'cockpit.countBy')} value={w.groupBy ?? ''} options={dateOptions} onChange={(groupBy) => patch({ groupBy })} />
                      </label>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.bucket')}</span>
                        <Dropdown
                          aria-label={tl(lang, 'cockpit.bucket')}
                          value={w.bucket ?? 'day'}
                          options={COCKPIT_BUCKETS.map((b) => ({ value: b, label: tl(lang, `cockpit.bucket.${b}` as I18nKey) }))}
                          onChange={(b) => patch({ bucket: b === 'week' ? 'week' : 'day' })}
                        />
                      </label>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.buckets')}</span>
                        <input
                          className="input"
                          type="number"
                          min={COCKPIT_TIMELINE_BUCKETS.min}
                          max={COCKPIT_TIMELINE_BUCKETS.max}
                          value={w.buckets ?? COCKPIT_TIMELINE_BUCKETS.default}
                          onChange={(e) => patch({ buckets: Math.max(COCKPIT_TIMELINE_BUCKETS.min, Math.min(COCKPIT_TIMELINE_BUCKETS.max, Number(e.target.value) || COCKPIT_TIMELINE_BUCKETS.default)) })}
                        />
                      </label>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2.5">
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

                <Section title={tl(lang, 'cockpit.highlight')}>
                  {w.highlight.map((h, i) => (
                    <HighlightRow
                      key={i}
                      kind={w.source.kind}
                      rule={h}
                      suggestions={suggestions}
                      lang={lang}
                      extraSources={pluginSources}
                      onChange={(next) => patch({ highlight: w.highlight.map((x, j) => (j === i ? next : x)) })}
                      onRemove={() => patch({ highlight: w.highlight.filter((_, j) => j !== i) })}
                    />
                  ))}
                  <button type="button" className="btn-text" onClick={() => patch({ highlight: [...w.highlight, { when: { field: firstField, op: 'contains', value: '' }, tone: 'amber' }] })} data-cockpit-add-highlight>
                    <Plus size={16} /> {tl(lang, 'cockpit.addHighlight')}
                  </button>
                </Section>
              </div>
            )}
            <button type="submit" className="hidden" />
          </form>

          <div className="flex min-w-0 flex-col gap-3 border-t border-line bg-bg px-5 py-4 lg:w-[36%] lg:shrink-0 lg:overflow-y-auto lg:border-l lg:border-t-0 2xl:w-[40%]" data-cockpit-editor-col="preview">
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
            {isFilterWidget(preview) ? <FilterPreview widget={preview} vars={vars} /> : isLayoutWidget(preview) ? <LayoutCard widget={preview} vars={vars} /> : <WidgetCard widget={preview} vars={vars} />}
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
