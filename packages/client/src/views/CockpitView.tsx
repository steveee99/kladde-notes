/**
 * The development cockpit (`/cockpit`, `/cockpit/:id`, opt-in feature `cockpit`): the user's dashboards and those of
 * their groups, each a grid of live widgets (views/CockpitWidget.tsx) that read GitLab and Jira with the user's own
 * connections. Dashboards are hidden notes (data/cockpit.ts); widgets and whole dashboards travel as JSON.
 */
import { useEffect, useMemo, useState } from 'react';
import { buildFromTemplate, COCKPIT_MAX_COLUMNS, DASHBOARD_TEMPLATES, dashboardTemplate, dashboardVariables, defaultDashboard, definedVariables, isFilterWidget, templateProblems, type DashboardTemplate, type DashboardTemplateId, isLayoutWidget, normalizeDashboard, readShared, shareDashboard, shareWidget, newWidgetId, widgetVariables, type CockpitComputedVar, type CockpitDashboard, type CockpitDashboardItem } from '@kladde/shared';
import {
  createDashboard,
  deleteDashboard,
  loadDashboards,
  refreshConnections,
  runWidget,
  saveDashboard,
  useConnections,
  useDashboards,
  type DashboardRef,
} from '../data/cockpit';
import { useVault, vault } from '../data/vault';
import { ArrowDown, ArrowUp, ClipboardPaste, CloseFullscreen, Copy, GitBranch, KeyRound, LayoutGrid, Merge, Monitor, Pencil, Plus, RefreshCw, Speed, Star, Ticket, Trash2, Variables } from '../lib/icons';
import { copyText } from '../lib/clipboard';
import { tl, useLang } from '../lib/i18n';
import { navigate, useSearch } from '../lib/router';
import { useReadOnly } from '../lib/readOnly';
import { showToast } from '../lib/toast';
import { PageBody, PageHeader } from './PageHeader';
import { Sheet } from './Dialogs';
import { MenuButton, useItemMenu, type MenuAction } from './ContextMenu';
import { Dropdown } from './Dropdown';
import { LayoutCard, WidgetCard } from './CockpitWidget';
import { WidgetEditor } from './CockpitWidgetEditor';
import { FilterBar, defaultsFromState } from './CockpitFilterBar';
import { ComputedVarsEditor, cleanComputed } from './CockpitVarEditors';
import { useDashboardFilters, type DashboardFilterState } from '../data/cockpitFilters';
import { AppLogo } from './AppLogo';

const fail = (err: unknown) => showToast((err as Error).message, 'danger');

type Dialog =
  | { kind: 'widget'; widget: CockpitDashboardItem | null }
  | { kind: 'paste' }
  | { kind: 'rename' }
  | { kind: 'vars'; focus?: string }
  | { kind: 'new' };

/*
 * The grid: one column on phones, at most two on tablets, three on small desktops and the dashboard's own number from
 * `xl` on. Classes are written out so Tailwind finds them.
 */
const MD_COLS = ['', 'md:grid-cols-1', 'md:grid-cols-2'];
const LG_COLS = ['', 'lg:grid-cols-1', 'lg:grid-cols-2', 'lg:grid-cols-3'];
const XL_COLS = ['', 'xl:grid-cols-1', 'xl:grid-cols-2', 'xl:grid-cols-3', 'xl:grid-cols-4', 'xl:grid-cols-5', 'xl:grid-cols-6'];
const MD_SPAN = ['', 'md:col-span-1', 'md:col-span-2'];
const LG_SPAN = ['', 'lg:col-span-1', 'lg:col-span-2', 'lg:col-span-3'];
const XL_SPAN = ['', 'xl:col-span-1', 'xl:col-span-2', 'xl:col-span-3', 'xl:col-span-4', 'xl:col-span-5', 'xl:col-span-6'];

function gridClass(columns: number): string {
  const n = Math.max(1, Math.min(COCKPIT_MAX_COLUMNS, columns));
  return `${MD_COLS[Math.min(n, 2)]} ${LG_COLS[Math.min(n, 3)]} ${XL_COLS[n]}`;
}

/** A widget's span at each width: its own, at most the columns there */
function spanClass(width: number, columns: number): string {
  const n = Math.max(1, Math.min(COCKPIT_MAX_COLUMNS, columns));
  const w = Math.max(1, Math.min(n, width));
  return `${MD_SPAN[Math.min(w, 2)]} ${LG_SPAN[Math.min(w, 3)]} ${XL_SPAN[w]}`;
}

/** TV mode: computes grid row tracks so headings/dividers take `auto` and widget rows split remaining height (`1fr`) */
function tvRowTemplate(items: CockpitDashboardItem[], columns: number): string {
  const cols = Math.max(1, Math.min(COCKPIT_MAX_COLUMNS, columns));
  const rows: ('auto' | 'fr')[] = [];
  let used = 0;
  let hasWidget = false;
  for (const item of items) {
    const span = Math.max(1, Math.min(cols, item.width));
    if (used > 0 && used + span > cols) {
      rows.push(hasWidget ? 'fr' : 'auto');
      used = 0;
      hasWidget = false;
    }
    used += span;
    if (!isLayoutWidget(item)) hasWidget = true;
    if (used >= cols) {
      rows.push(hasWidget ? 'fr' : 'auto');
      used = 0;
      hasWidget = false;
    }
  }
  if (used > 0) rows.push(hasWidget ? 'fr' : 'auto');
  return rows.map((r) => (r === 'auto' ? 'auto' : 'minmax(0, 1fr)')).join(' ') || 'minmax(0, 1fr)';
}

function WidgetTile({ widget, dashboard, vars, filters, index, canEdit, onEdit, onChange, onConnect, onSetVar }: {
  widget: CockpitDashboardItem;
  dashboard: CockpitDashboard;
  /** The dashboard's variables with the quick filters' current values */
  vars: Record<string, string>;
  filters: DashboardFilterState | null;
  index: number;
  canEdit: boolean;
  onEdit: () => void;
  onChange: (widgets: CockpitDashboardItem[]) => void;
  onConnect: () => void;
  onSetVar: (name: string) => void;
}) {
  const lang = useLang();
  const list = dashboard.widgets;
  const move = (to: number) => {
    const next = [...list];
    next.splice(index, 1);
    next.splice(to, 0, widget);
    onChange(next);
  };
  const labelTitle = widget.title || (isLayoutWidget(widget) ? tl(lang, `cockpit.layout.${widget.kind}`) : '');
  const actions: MenuAction[] = [
    ...(canEdit ? [{ icon: Pencil, label: tl(lang, 'cockpit.editWidget'), onSelect: onEdit }] : []),
    { icon: Copy, label: tl(lang, 'cockpit.copyJson'), onSelect: () => void copyText(shareWidget(widget)).then((ok) => showToast(tl(lang, ok ? 'cockpit.copied' : 'cockpit.copyFailed'), ok ? 'ok' : 'warn')) },
    ...(canEdit
      ? [
          { icon: LayoutGrid, label: tl(lang, 'cockpit.duplicate'), onSelect: () => onChange([...list.slice(0, index + 1), { ...widget, id: newWidgetId(), ...(widget.title ? { title: `${widget.title} (2)` } : {}) }, ...list.slice(index + 1)]) },
          ...(index > 0 ? [{ icon: ArrowUp, label: tl(lang, 'cockpit.moveUp'), onSelect: () => move(index - 1) }] : []),
          ...(index < list.length - 1 ? [{ icon: ArrowDown, label: tl(lang, 'cockpit.moveDown'), onSelect: () => move(index + 1) }] : []),
          { icon: Trash2, label: tl(lang, 'cockpit.removeWidget'), danger: true, onSelect: () => onChange(list.filter((w) => w.id !== widget.id)) },
        ]
      : []),
  ];
  const { button, menu } = useItemMenu(actions, tl(lang, 'cockpit.widgetMenu', { title: labelTitle }), { buttonClass: 'btn-icon h-7 w-7', iconSize: 16 });
  const span = spanClass(widget.width, dashboard.columns);
  if (isFilterWidget(widget) && filters) {
    return (
      <FilterBar
        widget={widget}
        state={filters}
        className={span}
        onSaveDefaults={canEdit ? () => onChange(list.map((w) => (w.id === widget.id ? { ...widget, fields: defaultsFromState(widget.fields, filters) } : w))) : undefined}
        actions={
          <>
            {button}
            {menu}
          </>
        }
      />
    );
  }
  if (isLayoutWidget(widget)) {
    return (
      <LayoutCard
        widget={widget}
        vars={vars}
        className={span}
        actions={
          <>
            {button}
            {menu}
          </>
        }
      />
    );
  }
  return (
    <WidgetCard
      widget={widget}
      vars={vars}
      refreshMinutes={dashboard.refreshMinutes}
      className={span}
      onConnect={onConnect}
      onSetVar={onSetVar}
      actions={
        <>
          {button}
          {menu}
        </>
      }
    />
  );
}

function PasteSheet({
  hasEditableCurrent,
  currentGroup,
  currentVars,
  currentDefined,
  onClose,
  onWidgets,
  onDashboard,
}: {
  hasEditableCurrent: boolean;
  currentGroup?: string;
  /** The variables of the open dashboard (pasted widgets that use one of them need no value) */
  currentVars?: Record<string, string>;
  currentDefined?: ReadonlySet<string>;
  onClose: () => void;
  onWidgets: (w: CockpitDashboardItem[], targetGroup: string | null | undefined, vars: Record<string, string>) => void;
  onDashboard: (d: CockpitDashboard, group?: string) => void;
}) {
  const lang = useLang();
  const groups = vault.groups.filter((g) => g.role === 'owner' || g.role === 'editor');
  const [text, setText] = useState('');
  const [target, setTarget] = useState<'current' | 'new'>(() => (hasEditableCurrent ? 'current' : 'new'));
  const [space, setSpace] = useState(() => (currentGroup && groups.some((g) => g.id === currentGroup) ? currentGroup : ''));
  /** Second step: the variables the paste needs, with the values it brought along or the ones typed in */
  const [vars, setVars] = useState<[string, string][] | null>(null);
  const shared = useMemo(() => (text.trim() ? readShared(text) : null), [text]);
  const showTargetSwitch = shared?.kind === 'widgets' && hasEditableCurrent && groups.length > 0;
  const intoCurrent = shared?.kind === 'widgets' && hasEditableCurrent && target === 'current';
  const creatingNewDashboard = shared?.kind === 'dashboard' || (shared?.kind === 'widgets' && !intoCurrent);
  const widgets = shared ? (shared.kind === 'dashboard' ? shared.dashboard.widgets : shared.widgets) : [];

  /** The variables to ask for: all of a pasted dashboard, of pasted widgets those the target does not have a value for */
  const needed = (): [string, string][] => {
    if (!shared) return [];
    if (shared.kind === 'dashboard') {
      const names = [...new Set([...Object.keys(shared.dashboard.vars), ...dashboardVariables(widgets, shared.dashboard.computed)])];
      return names.map((n) => [n, shared.dashboard.vars[n] ?? '']);
    }
    return dashboardVariables(widgets)
      .filter((n) => !(intoCurrent && (currentDefined?.has(n) || currentVars?.[n]?.trim())))
      .map((n) => [n, '']);
  };

  const finish = (values: [string, string][]) => {
    if (!shared) return;
    const filled = Object.fromEntries(values);
    if (shared.kind === 'dashboard') onDashboard({ ...shared.dashboard, vars: { ...shared.dashboard.vars, ...filled } }, space || undefined);
    else onWidgets(shared.widgets, intoCurrent ? null : space || undefined, filled);
  };

  const usedBy = (name: string) =>
    widgets
      .filter((w) => widgetVariables(w).includes(name))
      .map((w) => w.title)
      .join(', ');

  if (vars)
    return (
      <Sheet title={tl(lang, 'cockpit.pasteVarsTitle')} onClose={onClose}>
        <form
          className="space-y-3 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            finish(vars);
          }}
          data-cockpit-paste-vars
        >
          <p className="text-body-s text-muted">{tl(lang, 'cockpit.pasteVarsIntro')}</p>
          {vars.map(([k, v], i) => {
            const by = usedBy(k);
            return (
              <label key={k} className="block" data-cockpit-var={k}>
                <span className="mb-1 block font-mono text-label-m text-muted">{k}</span>
                <input className="input w-full" value={v} autoFocus={i === vars.findIndex(([, x]) => !x.trim())} onChange={(e) => setVars(vars.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
                {by && <span className="mt-1 block truncate text-caption text-faint">{tl(lang, 'cockpit.pasteVarsUsedBy', { widgets: by })}</span>}
              </label>
            );
          })}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-text" onClick={() => setVars(null)}>
              {tl(lang, 'common.back')}
            </button>
            <button type="submit" className="btn-primary">
              {tl(lang, 'cockpit.add')}
            </button>
          </div>
        </form>
      </Sheet>
    );

  return (
    <Sheet title={tl(lang, 'cockpit.paste')} onClose={onClose}>
      <form
        className="space-y-3 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (!shared) return;
          const ask = needed();
          // Values that came along are taken as they are; the wizard only opens when one is missing
          if (ask.some(([, v]) => !v.trim())) setVars(ask);
          else finish(ask);
        }}
      >
        <p className="text-body-s text-muted">{tl(lang, 'cockpit.pasteHint')}</p>
        <textarea className="input min-h-48 w-full py-2 font-mono text-body-s" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} aria-label={tl(lang, 'cockpit.json')} autoFocus data-cockpit-paste />
        {showTargetSwitch && (
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.pasteTarget')}</span>
            <Dropdown
              aria-label={tl(lang, 'cockpit.pasteTarget')}
              value={target}
              onChange={(v) => setTarget(v === 'new' ? 'new' : 'current')}
              options={[
                { value: 'current', label: tl(lang, 'cockpit.pasteThisDashboard') },
                { value: 'new', label: tl(lang, 'cockpit.pasteNewDashboard') },
              ]}
            />
          </label>
        )}
        {creatingNewDashboard && groups.length > 0 && (
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.space')}</span>
            <Dropdown
              aria-label={tl(lang, 'cockpit.space')}
              value={space}
              onChange={setSpace}
              options={[{ value: '', label: tl(lang, 'cockpit.ownSpace') }, ...groups.map((g) => ({ value: g.id, label: g.name }))]}
            />
          </label>
        )}
        <p className={`text-body-s ${text.trim() && !shared ? 'text-red' : 'text-muted'}`} role="status">
          {!text.trim()
            ? ''
            : !shared
              ? tl(lang, 'cockpit.jsonInvalid')
              : shared.kind === 'dashboard'
                ? tl(lang, 'cockpit.pasteDashboard', { title: shared.dashboard.title, n: shared.dashboard.widgets.length })
                : intoCurrent
                  ? tl(lang, 'cockpit.pasteWidgets', { n: shared.widgets.length })
                  : tl(lang, 'cockpit.pasteWidgetsNew', { n: shared.widgets.length })}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-text" onClick={onClose}>
            {tl(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn-primary" disabled={!shared}>
            {shared && needed().some(([, v]) => !v.trim()) ? tl(lang, 'cockpit.pasteNext') : tl(lang, 'cockpit.add')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function VarsSheet({ dashboard, focus, current, onClose, onSave }: {
  dashboard: CockpitDashboard;
  focus?: string;
  /** The variables as the open dashboard has them (shows what dynamic ones come to) */
  current: Record<string, string>;
  onClose: () => void;
  onSave: (vars: Record<string, string>, computed: CockpitComputedVar[]) => void;
}) {
  const lang = useLang();
  const { connections } = useConnections();
  const [computed, setComputed] = useState<CockpitComputedVar[]>(() => dashboard.computed ?? []);
  const used = useMemo(() => {
    const defined = definedVariables(dashboard);
    const names = new Set(Object.keys(dashboard.vars).filter((n) => !defined.has(n)));
    for (const n of dashboardVariables(dashboard.widgets, dashboard.computed)) names.add(n);
    if (focus) names.add(focus);
    return [...names];
  }, [dashboard, focus]);
  const [rows, setRows] = useState<[string, string][]>(() => used.map((n) => [n, dashboard.vars[n] ?? '']));
  return (
    <Sheet title={tl(lang, 'cockpit.vars')} onClose={onClose}>
      <form
        className="space-y-3 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v])), cleanComputed(computed, connections?.pluginSources));
        }}
      >
        <p className="text-body-s text-muted">{tl(lang, 'cockpit.varsIntro')}</p>
        {rows.map(([k, v], i) => (
          <div key={i} className="flex items-center gap-2" data-cockpit-var={k}>
            <input className="input w-40 font-mono text-body-s" aria-label={tl(lang, 'cockpit.varName')} value={k} onChange={(e) => setRows(rows.map((r, j) => (j === i ? [e.target.value.replace(/[^\p{L}\p{N}_.-]/gu, ''), r[1]] : r)))} />
            <input className="input min-w-0 flex-1" aria-label={tl(lang, 'cockpit.varValue', { name: k })} value={v} autoFocus={k === focus} onChange={(e) => setRows(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
            <button type="button" className="btn-icon h-8 w-8" aria-label={tl(lang, 'common.delete')} title={tl(lang, 'common.delete')} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <Trash2 size={15} />
            </button>
          </div>
        ))}
        <button type="button" className="btn-text" onClick={() => setRows([...rows, ['', '']])}>
          <Plus size={16} /> {tl(lang, 'cockpit.addVar')}
        </button>
        <div className="space-y-2 border-t border-line pt-3">
          <h3 className="text-title-s text-text">{tl(lang, 'cockpit.vars.computed')}</h3>
          <p className="text-body-s text-muted">{tl(lang, 'cockpit.vars.computedIntro')}</p>
          <ComputedVarsEditor computed={computed} current={current} extra={connections?.pluginSources} onChange={setComputed} />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-text" onClick={onClose}>
            {tl(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn-primary">
            {tl(lang, 'common.save')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function RenameSheet({ dashboard, onClose, onSave }: { dashboard: CockpitDashboard; onClose: () => void; onSave: (title: string, refreshMinutes: number, columns: number) => void }) {
  const lang = useLang();
  const [title, setTitle] = useState(dashboard.title);
  const [refresh, setRefresh] = useState(String(dashboard.refreshMinutes));
  const [columns, setColumns] = useState(dashboard.columns);
  return (
    <Sheet title={tl(lang, 'cockpit.dashboardSettings')} onClose={onClose}>
      <form
        className="space-y-3 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) onSave(title.trim(), Number(refresh), columns);
        }}
      >
        <label className="block">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.fieldTitle')}</span>
          <input className="input" value={title} maxLength={120} required autoFocus onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.refreshEvery')}</span>
          <Dropdown
            aria-label={tl(lang, 'cockpit.refreshEvery')}
            value={refresh}
            onChange={setRefresh}
            options={[0, 2, 5, 15, 30, 60].map((m) => ({ value: String(m), label: m ? tl(lang, 'cockpit.minutes', { n: m }) : tl(lang, 'cockpit.manual') }))}
          />
        </label>
        <div>
          <span className="mb-1 block text-label-m text-muted" id="cockpit-columns">
            {tl(lang, 'cockpit.columns')}
          </span>
          <div className="segmented" role="group" aria-labelledby="cockpit-columns">
            {Array.from({ length: COCKPIT_MAX_COLUMNS }, (_, i) => i + 1).map((n) => (
              <button key={n} type="button" aria-pressed={columns === n} onClick={() => setColumns(n)} data-cockpit-columns={n}>
                {n}
              </button>
            ))}
          </div>
          <span className="mt-1 block text-caption text-faint">{tl(lang, 'cockpit.columnsHint')}</span>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-text" onClick={onClose}>
            {tl(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn-primary">
            {tl(lang, 'common.save')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

const TEMPLATE_ICONS: Record<'empty' | DashboardTemplateId, typeof Plus> = { empty: Plus, default: Star, repo: GitBranch, review: Merge, jira: Ticket };

/** A new dashboard: empty or from the gallery of templates, whose values (a repository, a Jira project) become its variables */
function NewDashboardSheet({ onClose, onCreate }: { onClose: () => void; onCreate: (d: CockpitDashboard, group?: string) => void }) {
  const lang = useLang();
  const { connections } = useConnections();
  const groups = vault.groups.filter((g) => g.role === 'owner' || g.role === 'editor');
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState<'empty' | DashboardTemplateId>('empty');
  const [values, setValues] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  const [space, setSpace] = useState('');
  const t = template === 'empty' ? undefined : dashboardTemplate(template);
  const problems = t ? templateProblems(t, values) : {};
  const ok = Object.keys(problems).length === 0;
  const preview = t && ok ? buildFromTemplate(t.id, values, lang) : null;
  const missing = (tpl: DashboardTemplate) => (connections ? tpl.providers.filter((p) => (p === 'gitlab' ? !connections.gitlab : p === 'jira' ? !connections.jira : false)) : []);
  const cards: { id: 'empty' | DashboardTemplateId; title: string; description: string; tpl?: DashboardTemplate }[] = [
    { id: 'empty', title: tl(lang, 'cockpit.templateEmpty'), description: tl(lang, 'cockpit.templateEmptyHint') },
    ...DASHBOARD_TEMPLATES.map((tpl) => ({ id: tpl.id, title: tpl.title[lang], description: tpl.description[lang], tpl })),
  ];
  return (
    <Sheet title={tl(lang, 'cockpit.newDashboard')} onClose={onClose}>
      <form
        className="space-y-3 pb-1"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (t && !ok) return;
          const base = t ? buildFromTemplate(t.id, values, lang) : normalizeDashboard({ title: '', widgets: [] });
          if (!base) return;
          onCreate({ ...base, title: title.trim() || base.title }, space || undefined);
        }}
      >
        <fieldset>
          <legend className="mb-1.5 block text-label-m text-muted">{tl(lang, 'cockpit.template')}</legend>
          <div className="grid gap-2 sm:grid-cols-2" data-cockpit-gallery>
            {cards.map((c) => {
              const Icon = TEMPLATE_ICONS[c.id];
              const lacks = c.tpl ? missing(c.tpl) : [];
              const active = template === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setTemplate(c.id);
                    if (c.id === 'jira' && connections?.jira?.url) {
                      const jiraUrl = connections.jira.url;
                      setValues((v) => ({ jiraUrl, ...v }));
                    }
                    setTouched(false);
                  }}
                  className={`flex min-w-0 items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left ${active ? 'border-acc-line bg-acc-bg' : 'border-line hover:bg-raised'}`}
                  data-cockpit-template={c.id}
                >
                  <Icon size={18} className={`mt-0.5 shrink-0 ${active ? 'text-acc-hi' : 'text-muted'}`} />
                  <span className="min-w-0">
                    <span className={`block text-body-m ${active ? 'text-acc-hi' : 'text-strong'}`}>{c.title}</span>
                    <span className="mt-0.5 block text-caption text-muted">{c.description}</span>
                    {lacks.length > 0 && <span className="mt-1 block text-caption text-amber">{tl(lang, 'cockpit.templateNeeds', { what: lacks.map((p) => (p === 'gitlab' ? 'GitLab' : 'Jira')).join(', ') })}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
        {t &&
          t.params.map((p) => {
            const problem = problems[p.var];
            const show = problem && (touched || (problem === 'invalid' && !!values[p.var]));
            const id = `cockpit-template-${p.var}`;
            return (
              <label key={`${t.id}:${p.var}`} className="block" htmlFor={id}>
                <span className="mb-1 block text-label-m text-muted">{p.label[lang]}</span>
                <input
                  id={id}
                  className="input"
                  type={p.kind === 'url' ? 'url' : 'text'}
                  value={values[p.var] ?? ''}
                  maxLength={300}
                  required={p.required}
                  placeholder={p.placeholder}
                  aria-invalid={show ? true : undefined}
                  aria-describedby={`${id}-hint`}
                  onChange={(e) => setValues((v) => ({ ...v, [p.var]: e.target.value }))}
                  data-template-param={p.var}
                  data-cockpit-repo={t.id === 'repo' && p.var === 'repo' ? '' : undefined}
                />
                <span id={`${id}-hint`} className={`mt-1 block text-caption ${show ? 'text-red' : 'text-faint'}`}>
                  {show ? tl(lang, problem === 'required' ? 'cockpit.templateRequired' : 'cockpit.templateInvalid') : p.hint?.[lang]}
                </span>
              </label>
            );
          })}
        <label className="block">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.fieldTitle')}</span>
          <input className="input" value={title} maxLength={120} placeholder={preview?.title ?? (t ? t.title[lang] : 'Dashboard')} onChange={(e) => setTitle(e.target.value)} />
        </label>
        {groups.length > 0 && (
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.space')}</span>
            <Dropdown aria-label={tl(lang, 'cockpit.space')} value={space} onChange={setSpace} options={[{ value: '', label: tl(lang, 'cockpit.ownSpace') }, ...groups.map((g) => ({ value: g.id, label: g.name }))]} />
          </label>
        )}
        <div className="flex items-center justify-end gap-2">
          {preview && <span className="mr-auto text-caption text-muted">{tl(lang, 'cockpit.templateWidgets', { n: preview.widgets.filter((x) => !isLayoutWidget(x)).length })}</span>}
          <button type="button" className="btn-text" onClick={onClose}>
            {tl(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn-primary" disabled={!!t && !ok && touched}>
            {tl(lang, 'cockpit.create')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

export function CockpitView({ id }: { id?: string }) {
  const version = useVault();
  const lang = useLang();
  const locked = useReadOnly();
  const list = useDashboards();
  const { connections } = useConnections();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [loaded, setLoaded] = useState(false);
  const search = useSearch();
  const enabled = vault.features().cockpit.enabled;

  useEffect(() => {
    void loadDashboards().finally(() => setLoaded(true));
  }, [version]);

  useEffect(() => {
    void refreshConnections();
  }, []);

  const current: DashboardRef | undefined = list.find((d) => d.noteId === id) ?? list[0];
  const d = current?.dashboard;
  const canEdit = !!current?.canEdit && !locked;
  const tv = enabled && !!d && new URLSearchParams(search).get('tv') === '1';
  // Quick filters: picked values live only while this dashboard is open
  const filters = useDashboardFilters(d, current?.noteId ?? '');
  const vars = filters?.vars ?? d?.vars ?? {};

  const exitTv = () => navigate(current ? `/cockpit/${current.noteId}` : '/cockpit');

  useEffect(() => {
    if (!tv) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dialog) {
        e.preventDefault();
        exitTv();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tv, dialog, current?.noteId]);

  /** The connections live in the settings: a link there instead of a long sheet to scroll through */
  const openConnections = () => navigate('/settings/credentials');

  const save = (next: CockpitDashboard) => current && void saveDashboard(current.noteId, next).catch(fail);
  const create = async (next: CockpitDashboard, group?: string) => {
    try {
      const noteId = await createDashboard(next, group);
      setDialog(null);
      navigate(`/cockpit/${noteId}`);
    } catch (err) {
      fail(err);
    }
  };

  if (!enabled)
    return (
      <>
        <PageHeader title={tl(lang, 'cockpit.title')} />
        <PageBody followWidth>
          <div className="card flex flex-col items-start gap-3 p-6">
            <Speed size={28} className="text-muted" />
            <p className="text-body-m text-muted">{tl(lang, 'cockpit.off')}</p>
            <button type="button" className="btn-primary" disabled={locked} onClick={() => void vault.updateFeatures({ ...vault.features(), cockpit: { enabled: true } }).catch(fail)}>
              {tl(lang, 'cockpit.turnOn')}
            </button>
          </div>
        </PageBody>
      </>
    );

  const dataWidgetCount = d?.widgets.filter((w) => !isLayoutWidget(w)).length ?? 0;
  const noConnection = (!d || dataWidgetCount > 0) && connections && !connections.gitlab && !connections.jira && !connections.jenkins && !(connections.jenkinsInstances?.length);
  const menu: MenuAction[] = [
    { icon: Plus, label: tl(lang, 'cockpit.newDashboard'), onSelect: () => setDialog({ kind: 'new' }) },
    { icon: ClipboardPaste, label: tl(lang, 'cockpit.paste'), onSelect: () => setDialog({ kind: 'paste' }) },
    ...(d
      ? [
          {
            icon: Monitor,
            label: tl(lang, 'cockpit.tvMode'),
            attrs: { 'data-cockpit-tv-toggle': 'true' },
            onSelect: () => navigate(current ? `/cockpit/${current.noteId}?tv=1` : '/cockpit?tv=1'),
          },
          { icon: Copy, label: tl(lang, 'cockpit.copyDashboard'), onSelect: () => void copyText(shareDashboard(d)).then((ok) => showToast(tl(lang, ok ? 'cockpit.copied' : 'cockpit.copyFailed'), ok ? 'ok' : 'warn')) },
          ...(Object.values(d.vars).some((v) => v.trim())
            ? [
                {
                  icon: Variables,
                  label: tl(lang, 'cockpit.copyDashboardWithVars'),
                  attrs: { 'data-cockpit-copy-with-vars': 'true' },
                  onSelect: () => void copyText(shareDashboard(d, { withValues: true })).then((ok) => showToast(tl(lang, ok ? 'cockpit.copiedWithVars' : 'cockpit.copyFailed'), ok ? 'ok' : 'warn')),
                },
              ]
            : []),
          ...(canEdit
            ? [
                { icon: Pencil, label: tl(lang, 'cockpit.dashboardSettings'), onSelect: () => setDialog({ kind: 'rename' }) },
                { icon: Variables, label: tl(lang, 'cockpit.vars'), onSelect: () => setDialog({ kind: 'vars' }) },
              ]
            : []),
        ]
      : []),
    { icon: KeyRound, label: tl(lang, 'cockpit.connections'), onSelect: openConnections },
    ...(d && canEdit
      ? [
          {
            icon: Trash2,
            label: tl(lang, 'cockpit.deleteDashboard'),
            danger: true,
            onSelect: () => {
              if (current && confirm(tl(lang, 'cockpit.deleteConfirm', { title: d.title }))) void deleteDashboard(current.noteId).then(() => navigate('/cockpit', true)).catch(fail);
            },
          },
        ]
      : []),
  ];

  const tvCols = d ? Math.max(1, Math.min(COCKPIT_MAX_COLUMNS, d.columns)) : 2;

  return (
    <>
      {tv && d && current ? (
        <div className="flex h-full w-full flex-col overflow-hidden bg-bg" data-cockpit-tv>
          <header className="flex h-10 shrink-0 items-center gap-2.5 border-b border-line bg-bar px-3" data-cockpit-tv-bar>
            <AppLogo size={20} />
            <h1 className="min-w-0 flex-1 truncate font-display text-title-s text-strong">{d.title}</h1>
            <button type="button" className="btn-icon h-8 w-8" onClick={exitTv} title={tl(lang, 'cockpit.tvExit')} aria-label={tl(lang, 'cockpit.tvExit')} data-cockpit-tv-exit>
              <CloseFullscreen size={18} />
            </button>
          </header>
          <div className="flex min-h-0 flex-1 flex-col p-2.5">
          {d.widgets.length === 0 ? (
            <p className="card m-auto p-6 text-body-m text-muted">{tl(lang, 'cockpit.noWidgets')}</p>
          ) : (
            <div
              className="grid min-h-0 flex-1 gap-2.5 overflow-y-auto overflow-x-hidden"
              style={{
                gridTemplateColumns: `repeat(${tvCols}, minmax(0, 1fr))`,
                gridTemplateRows: tvRowTemplate(d.widgets, tvCols),
              }}
              data-cockpit-grid={tvCols}
            >
              {d.widgets.map((w) => {
                const span = Math.max(1, Math.min(tvCols, w.width));
                const style = { gridColumn: `span ${span} / span ${span}` };
                return isFilterWidget(w) && filters ? (
                  <FilterBar key={`${current.noteId}-${w.id}`} widget={w} state={filters} style={style} />
                ) : isLayoutWidget(w) ? (
                  <LayoutCard key={`${current.noteId}-${w.id}`} widget={w} vars={vars} style={style} className="!py-0.5" />
                ) : (
                  <WidgetCard
                    key={`${current.noteId}-${w.id}`}
                    widget={w}
                    vars={vars}
                    refreshMinutes={d.refreshMinutes}
                    tv
                    style={style}
                    onConnect={openConnections}
                    onSetVar={(name) => (canEdit ? setDialog({ kind: 'vars', focus: name }) : undefined)}
                  />
                );
              })}
            </div>
          )}
          </div>
        </div>
      ) : (
        <>
          <PageHeader
            title={d?.title ?? tl(lang, 'cockpit.title')}
            subtitle={d ? (dataWidgetCount ? tl(lang, 'cockpit.subtitle', { n: dataWidgetCount }) : undefined) : tl(lang, 'cockpit.intro')}
            actions={
              <>
                {list.length > 1 && (
                  <Dropdown
                    variant="chip"
                    aria-label={tl(lang, 'cockpit.dashboards')}
                    value={current?.noteId ?? ''}
                    onChange={(noteId) => navigate(`/cockpit/${noteId}`)}
                    options={list.map((x) => ({ value: x.noteId, label: x.group ? `${x.dashboard.title} · ${vault.group(x.group)?.name ?? ''}` : x.dashboard.title }))}
                  />
                )}
                {d && dataWidgetCount > 0 && (
                  <button
                    type="button"
                    className="btn-icon"
                    title={tl(lang, 'cockpit.refreshAll')}
                    aria-label={tl(lang, 'cockpit.refreshAll')}
                    onClick={() => d.widgets.forEach((w) => !isLayoutWidget(w) && void runWidget(w, vars, true))}
                  >
                    <RefreshCw size={18} />
                  </button>
                )}
                {d && canEdit && (
                  <button type="button" className="btn-primary" onClick={() => setDialog({ kind: 'widget', widget: null })} data-cockpit-add>
                    <Plus size={16} /> {tl(lang, 'cockpit.addWidget')}
                  </button>
                )}
                <MenuButton actions={menu} label={tl(lang, 'cockpit.menu')} id="cockpit-menu" />
              </>
            }
          />
          <PageBody followWidth className="space-y-4">
            {noConnection && (
              <div className="card flex flex-wrap items-center gap-3 p-4" data-cockpit-connect-hint>
                <KeyRound size={20} className="text-acc" />
                <p className="min-w-0 flex-1 text-body-m text-body">{tl(lang, 'cockpit.connectHint')}</p>
                <button type="button" className="btn-tonal" onClick={openConnections}>
                  {tl(lang, 'cockpit.connections')}
                </button>
              </div>
            )}
            {!d && loaded && (
              <div className="card flex flex-col items-start gap-3 p-6" data-cockpit-empty>
                <Speed size={28} className="text-muted" />
                <p className="text-body-m text-muted">{tl(lang, 'cockpit.noDashboards')}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-primary" disabled={locked} onClick={() => void create(defaultDashboard(lang))}>
                    {tl(lang, 'cockpit.createDefault')}
                  </button>
                  <button type="button" className="btn-outlined" disabled={locked} onClick={() => setDialog({ kind: 'paste' })}>
                    <ClipboardPaste size={16} /> {tl(lang, 'cockpit.paste')}
                  </button>
                </div>
              </div>
            )}
            {d && d.widgets.length === 0 && <p className="card p-6 text-body-m text-muted">{tl(lang, 'cockpit.noWidgets')}</p>}
            {d && current && (
              <div className={`grid gap-4 ${gridClass(d.columns)}`} data-cockpit-grid={d.columns}>
                {d.widgets.map((w, i) => (
                  <WidgetTile
                    key={`${current.noteId}-${w.id}`}
                    widget={w}
                    dashboard={d}
                    vars={vars}
                    filters={filters}
                    index={i}
                    canEdit={canEdit}
                    onEdit={() => setDialog({ kind: 'widget', widget: w })}
                    onChange={(widgets) => save({ ...d, widgets })}
                    onConnect={openConnections}
                    onSetVar={(name) => (canEdit ? setDialog({ kind: 'vars', focus: name }) : undefined)}
                  />
                ))}
              </div>
            )}
          </PageBody>
        </>
      )}

      {dialog?.kind === 'widget' && d && (
        <WidgetEditor
          widget={dialog.widget}
          vars={vars}
          columns={d.columns}
          onClose={() => setDialog(null)}
          onSave={(w) => {
            const exists = d.widgets.some((x) => x.id === w.id);
            save({ ...d, widgets: exists ? d.widgets.map((x) => (x.id === w.id ? w : x)) : [...d.widgets, w] });
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'paste' && (
        <PasteSheet
          hasEditableCurrent={!!d && canEdit}
          currentGroup={current?.group}
          currentVars={d?.vars}
          currentDefined={d && definedVariables(d)}
          onClose={() => setDialog(null)}
          onDashboard={(next, group) => void create(next, group)}
          onWidgets={(widgets, targetGroup, vars) => {
            if (targetGroup === null && d && canEdit) {
              const kept = Object.fromEntries(Object.entries(vars).filter(([k, v]) => v.trim() || !(k in d.vars)));
              save({ ...d, vars: { ...d.vars, ...kept }, widgets: [...d.widgets, ...widgets] });
              setDialog(null);
            } else void create(normalizeDashboard({ title: 'Dashboard', vars, widgets }), targetGroup ?? undefined);
          }}
        />
      )}
      {dialog?.kind === 'rename' && d && (
        <RenameSheet
          dashboard={d}
          onClose={() => setDialog(null)}
          onSave={(title, refreshMinutes, columns) => {
            save({ ...d, title, refreshMinutes, columns });
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'vars' && d && (
        <VarsSheet
          dashboard={d}
          focus={dialog.focus}
          current={vars}
          onClose={() => setDialog(null)}
          onSave={(nextVars, computed) => {
            const { computed: _old, ...rest } = d;
            save({ ...rest, vars: nextVars, ...(computed.length ? { computed } : {}) });
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'new' && <NewDashboardSheet onClose={() => setDialog(null)} onCreate={(next, group) => void create(next, group)} />}
    </>
  );
}
