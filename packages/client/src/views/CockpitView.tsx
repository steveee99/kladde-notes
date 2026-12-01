/**
 * The development cockpit (`/cockpit`, `/cockpit/:id`, opt-in feature `cockpit`): the user's dashboards and those of
 * their groups, each a grid of live widgets (views/CockpitWidget.tsx) that read GitLab and Jira with the user's own
 * connections. Dashboards are hidden notes (data/cockpit.ts); widgets and whole dashboards travel as JSON.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { COCKPIT_MAX_COLUMNS, defaultDashboard, isLayoutWidget, normalizeDashboard, readShared, shareDashboard, shareWidget, newWidgetId, widgetVariables, type CockpitDashboard, type CockpitDashboardItem } from '@kladde/shared';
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
import { ArrowDown, ArrowUp, ClipboardPaste, CloseFullscreen, Copy, KeyRound, LayoutGrid, Monitor, Pencil, Plus, RefreshCw, Speed, Trash2, Variables } from '../lib/icons';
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
import { CockpitConnectionsView } from './CockpitConnections';

const fail = (err: unknown) => showToast((err as Error).message, 'danger');

type Dialog =
  | { kind: 'widget'; widget: CockpitDashboardItem | null }
  | { kind: 'paste' }
  | { kind: 'rename' }
  | { kind: 'vars'; focus?: string }
  | { kind: 'connections' }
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

function WidgetTile({ widget, dashboard, index, canEdit, onEdit, onChange, onConnect, onSetVar }: {
  widget: CockpitDashboardItem;
  dashboard: CockpitDashboard;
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
  if (isLayoutWidget(widget)) {
    return (
      <LayoutCard
        widget={widget}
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
      vars={dashboard.vars}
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
  onClose,
  onWidgets,
  onDashboard,
}: {
  hasEditableCurrent: boolean;
  currentGroup?: string;
  onClose: () => void;
  onWidgets: (w: CockpitDashboardItem[], targetGroup?: string | null) => void;
  onDashboard: (d: CockpitDashboard, group?: string) => void;
}) {
  const lang = useLang();
  const groups = vault.groups.filter((g) => g.role === 'owner' || g.role === 'editor');
  const [text, setText] = useState('');
  const [target, setTarget] = useState<'current' | 'new'>(() => (hasEditableCurrent ? 'current' : 'new'));
  const [space, setSpace] = useState(() => (currentGroup && groups.some((g) => g.id === currentGroup) ? currentGroup : ''));
  const shared = useMemo(() => (text.trim() ? readShared(text) : null), [text]);
  const showTargetSwitch = shared?.kind === 'widgets' && hasEditableCurrent && groups.length > 0;
  const creatingNewDashboard = shared?.kind === 'dashboard' || (shared?.kind === 'widgets' && (!hasEditableCurrent || target === 'new'));
  return (
    <Sheet title={tl(lang, 'cockpit.paste')} onClose={onClose}>
      <form
        className="space-y-3 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (shared?.kind === 'widgets') onWidgets(shared.widgets, hasEditableCurrent && target === 'current' ? null : space || undefined);
          else if (shared?.kind === 'dashboard') onDashboard(shared.dashboard, space || undefined);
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
                : hasEditableCurrent && target === 'current'
                  ? tl(lang, 'cockpit.pasteWidgets', { n: shared.widgets.length })
                  : tl(lang, 'cockpit.pasteWidgetsNew', { n: shared.widgets.length })}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-text" onClick={onClose}>
            {tl(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn-primary" disabled={!shared}>
            {tl(lang, 'cockpit.add')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function VarsSheet({ dashboard, focus, onClose, onSave }: { dashboard: CockpitDashboard; focus?: string; onClose: () => void; onSave: (vars: Record<string, string>) => void }) {
  const lang = useLang();
  const used = useMemo(() => {
    const names = new Set(Object.keys(dashboard.vars));
    for (const w of dashboard.widgets) {
      if (isLayoutWidget(w)) continue;
      for (const n of widgetVariables(w)) if (!n.startsWith('this.')) names.add(n);
    }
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
          onSave(Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v])));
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

function NewDashboardSheet({ onClose, onCreate }: { onClose: () => void; onCreate: (d: CockpitDashboard, group?: string) => void }) {
  const lang = useLang();
  const groups = vault.groups.filter((g) => g.role === 'owner' || g.role === 'editor');
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState<'empty' | 'default'>('empty');
  const [space, setSpace] = useState('');
  return (
    <Sheet title={tl(lang, 'cockpit.newDashboard')} onClose={onClose}>
      <form
        className="space-y-3 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          const base = template === 'default' ? defaultDashboard(lang) : normalizeDashboard({ title: '', widgets: [] });
          onCreate({ ...base, title: title.trim() || base.title }, space || undefined);
        }}
      >
        <label className="block">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.fieldTitle')}</span>
          <input className="input" value={title} maxLength={120} autoFocus placeholder={template === 'default' ? defaultDashboard(lang).title : 'Dashboard'} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <div className="segmented" role="group" aria-label={tl(lang, 'cockpit.template')}>
          <button type="button" aria-pressed={template === 'empty'} onClick={() => setTemplate('empty')}>
            {tl(lang, 'cockpit.templateEmpty')}
          </button>
          <button type="button" aria-pressed={template === 'default'} onClick={() => setTemplate('default')}>
            {tl(lang, 'cockpit.templateDefault')}
          </button>
        </div>
        {groups.length > 0 && (
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.space')}</span>
            <Dropdown aria-label={tl(lang, 'cockpit.space')} value={space} onChange={setSpace} options={[{ value: '', label: tl(lang, 'cockpit.ownSpace') }, ...groups.map((g) => ({ value: g.id, label: g.name }))]} />
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-text" onClick={onClose}>
            {tl(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn-primary">
            {tl(lang, 'cockpit.create')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

export function CockpitView({ id }: { id?: string }) {
  useVault();
  const lang = useLang();
  const locked = useReadOnly();
  const list = useDashboards();
  const { connections } = useConnections();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [showTvExit, setShowTvExit] = useState(false);
  const tvHideTimer = useRef<number | null>(null);
  const search = useSearch();
  const enabled = vault.features().cockpit.enabled;

  useEffect(() => {
    void loadDashboards().finally(() => setLoaded(true));
    void refreshConnections();
  }, []);

  const current: DashboardRef | undefined = list.find((d) => d.noteId === id) ?? list[0];
  const d = current?.dashboard;
  const canEdit = !!current?.canEdit && !locked;
  const tv = enabled && !!d && new URLSearchParams(search).get('tv') === '1';

  const exitTv = () => navigate(current ? `/cockpit/${current.noteId}` : '/cockpit');

  useEffect(() => {
    if (!tv) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dialog) {
        e.preventDefault();
        exitTv();
      }
    };
    const reveal = () => {
      setShowTvExit(true);
      if (tvHideTimer.current) window.clearTimeout(tvHideTimer.current);
      tvHideTimer.current = window.setTimeout(() => setShowTvExit(false), 2500);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', reveal);
    window.addEventListener('touchstart', reveal);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', reveal);
      window.removeEventListener('touchstart', reveal);
      if (tvHideTimer.current) window.clearTimeout(tvHideTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tv, dialog, current?.noteId]);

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

  const noConnection = connections && !connections.gitlab && !connections.jira && !connections.jenkins && !(connections.jenkinsInstances?.length);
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
          ...(canEdit
            ? [
                { icon: Pencil, label: tl(lang, 'cockpit.dashboardSettings'), onSelect: () => setDialog({ kind: 'rename' }) },
                { icon: Variables, label: tl(lang, 'cockpit.vars'), onSelect: () => setDialog({ kind: 'vars' }) },
              ]
            : []),
        ]
      : []),
    { icon: KeyRound, label: tl(lang, 'cockpit.connections'), onSelect: () => setDialog({ kind: 'connections' }) },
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

  const widgetCount = d ? d.widgets.filter((w) => !isLayoutWidget(w)).length : 0;
  const tvCols = d ? Math.max(1, Math.min(COCKPIT_MAX_COLUMNS, d.columns)) : 2;

  return (
    <>
      {tv && d && current ? (
        <div className="relative flex h-full w-full flex-col overflow-hidden bg-bg p-2.5" data-cockpit-tv>
          <button
            type="button"
            onClick={exitTv}
            title={tl(lang, 'cockpit.tvExit')}
            aria-label={tl(lang, 'cockpit.tvExit')}
            data-cockpit-tv-exit
            className={`btn-tonal fixed right-3 top-3 z-50 !h-8 !px-2.5 shadow-elevation-2 transition-opacity duration-200 focus-visible:opacity-100 focus-visible:pointer-events-auto ${showTvExit ? 'opacity-95' : 'pointer-events-none opacity-0 hover:opacity-100'}`}
          >
            <CloseFullscreen size={15} />
          </button>
          {d.widgets.length === 0 ? (
            <p className="card m-auto p-6 text-body-m text-muted">{tl(lang, 'cockpit.noWidgets')}</p>
          ) : (
            <div
              className="grid min-h-0 flex-1 gap-2.5 overflow-hidden"
              style={{
                gridTemplateColumns: `repeat(${tvCols}, minmax(0, 1fr))`,
                gridTemplateRows: tvRowTemplate(d.widgets, tvCols),
              }}
              data-cockpit-grid={tvCols}
            >
              {d.widgets.map((w) => {
                const span = Math.max(1, Math.min(tvCols, w.width));
                const style = { gridColumn: `span ${span} / span ${span}` };
                return isLayoutWidget(w) ? (
                  <LayoutCard key={`${current.noteId}-${w.id}`} widget={w} style={style} className="!py-0.5" />
                ) : (
                  <WidgetCard
                    key={`${current.noteId}-${w.id}`}
                    widget={w}
                    vars={d.vars}
                    refreshMinutes={d.refreshMinutes}
                    tv
                    style={style}
                    onConnect={() => setDialog({ kind: 'connections' })}
                    onSetVar={(name) => (canEdit ? setDialog({ kind: 'vars', focus: name }) : undefined)}
                  />
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <>
          <PageHeader
            title={d?.title ?? tl(lang, 'cockpit.title')}
            subtitle={d ? tl(lang, 'cockpit.subtitle', { n: widgetCount }) : tl(lang, 'cockpit.intro')}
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
                {d && (
                  <button
                    type="button"
                    className="btn-icon"
                    title={tl(lang, 'cockpit.refreshAll')}
                    aria-label={tl(lang, 'cockpit.refreshAll')}
                    onClick={() => d.widgets.forEach((w) => !isLayoutWidget(w) && void runWidget(w, d.vars, true))}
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
                <button type="button" className="btn-tonal" onClick={() => setDialog({ kind: 'connections' })}>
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
                    index={i}
                    canEdit={canEdit}
                    onEdit={() => setDialog({ kind: 'widget', widget: w })}
                    onChange={(widgets) => save({ ...d, widgets })}
                    onConnect={() => setDialog({ kind: 'connections' })}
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
          vars={d.vars}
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
          onClose={() => setDialog(null)}
          onDashboard={(next, group) => void create(next, group)}
          onWidgets={(widgets, targetGroup) => {
            if (targetGroup === null && d && canEdit) {
              save({ ...d, widgets: [...d.widgets, ...widgets] });
              setDialog(null);
            } else void create(normalizeDashboard({ title: 'Dashboard', widgets }), targetGroup ?? undefined);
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
          onClose={() => setDialog(null)}
          onSave={(vars) => {
            save({ ...d, vars });
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'new' && <NewDashboardSheet onClose={() => setDialog(null)} onCreate={(next, group) => void create(next, group)} />}
      {dialog?.kind === 'connections' && (
        <Sheet title={tl(lang, 'cockpit.connections')} onClose={() => setDialog(null)}>
          <div className="pb-4">
            <CockpitConnectionsView />
          </div>
        </Sheet>
      )}
    </>
  );
}
