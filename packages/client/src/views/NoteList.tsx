import { toastDeleted } from '../lib/undoDelete';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Activity as ActivityIcon, Archive, ArchiveRestore, ArrowDownAZ, CheckBoxBlank, CheckSquare, ChevronRight, Clock, CornerLeftUp, Download, Folder, FolderInput, FolderPlus, Hash, Kanban, LayoutGrid, List, Plus, SelectCheck, Star, Table2, Trash2, Users, Variables } from '../lib/icons';
import { PageBody, PageHeader } from './PageHeader';
import { INBOX_FOLDER, ISSUES_FOLDER, archiveTarget, findDatabaseNote, databaseFileName, inferPropertyKeys, isDatabasePath, isHiddenPath, newDatabaseContent, projectTitleOfMeta, resolveVariables, restoreTarget, splitPath } from '@kladde/shared';
import type { SharedFolder } from '@kladde/shared';
import { useVault, vault } from '../data/vault';
import type { CatalogNote, LocalNote } from '../data/db';
import { useVirtualWindow } from '../lib/virtual';
import { navigate } from '../lib/router';
import { newUuid } from '../lib/uuid';
import { openDialog } from '../lib/dialogs';
import { FolderNameInput, newNote } from './Shell';
import { dragSource, useDropTarget } from '../lib/dnd';
import { describePermissions } from './ShareDialog';
import { activityPath, NewMark } from './ActivityView';
import { Avatar } from './Avatar';
import { MoveToGroupSheet } from './Groups';
import { MoveNoteSheet } from './MoveNoteSheet';
import { showToast } from '../lib/toast';
import { DatabaseView } from './DatabaseView';
import { MakeProjectSheet, ProjectView } from './ProjectView';
import { MenuButton, useItemMenu, type MenuAction } from './ContextMenu';
import { isReadOnly } from '../lib/readOnly';
import { projectAt } from '../data/tickets';
import { variablesOfNote } from '../data/variables';
import { DEMO } from '../demo/demoApi';
import { compareText, folderDisplayName, folderLeafDisplayName, locale, t, useLang, type I18nKey, type Lang } from '../lib/i18n';

export type NoteViewMode = 'cards' | 'list' | 'table';
const VIEW_KEY = 'kladde.noteView';
const viewListeners = new Set<() => void>();
let viewMode: NoteViewMode = (() => {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === 'list' || v === 'table' ? v : 'cards';
  } catch {
    return 'cards';
  }
})();

/** Cards, list or table: one choice for every place that lists notes, remembered on this device */
export function useNoteViewMode(): [NoteViewMode, (m: NoteViewMode) => void] {
  const mode = useSyncExternalStore(
    (l) => {
      viewListeners.add(l);
      return () => viewListeners.delete(l);
    },
    () => viewMode
  );
  return [
    mode,
    (m) => {
      viewMode = m;
      try {
        localStorage.setItem(VIEW_KEY, m);
      } catch {
        /* private mode: keep it for this session only */
      }
      viewListeners.forEach((l) => l());
    },
  ];
}

const MODES: { id: NoteViewMode; labelKey: I18nKey; Icon: typeof List }[] = [
  { id: 'cards', labelKey: 'list.viewCards', Icon: LayoutGrid },
  { id: 'list', labelKey: 'list.viewList', Icon: List },
  { id: 'table', labelKey: 'list.viewTable', Icon: Table2 },
];

export function ViewSwitch() {
  useLang();
  const [mode, setMode] = useNoteViewMode();
  return (
    <div className="segmented shrink-0" role="group" aria-label={t('list.viewLabel')}>
      {MODES.map(({ id, labelKey, Icon }) => (
        <button
          key={id}
          title={t(labelKey)}
          aria-pressed={mode === id}
          onClick={() => setMode(id)}
          aria-label={t(labelKey)}
          className="w-12 !px-0"
        >
          <Icon size={20} filled={mode === id} />
        </button>
      ))}
    </div>
  );
}

const fmtDate = (ts: number, lang: Lang, long = false) =>
  new Date(ts).toLocaleDateString(locale(lang), long ? { day: '2-digit', month: '2-digit', year: 'numeric' } : { day: 'numeric', month: 'short' });

/**
 * Selecting several notes (#132). The list provides it for own notes: Ctrl/⌘+click toggles a note (and starts
 * selecting), Shift+click selects the range from the last one, and while selecting a plain click toggles.
 */
interface NoteSelection {
  active: boolean;
  selected: ReadonlySet<string>;
  /** Handles a click on a note; true when it was a selection click (the note is not opened) */
  onItem(id: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean;
}
const SelectionContext = createContext<NoteSelection | null>(null);

/** Click on a note: a selection click, or else opening it */
function useOpenOrSelect(id: string) {
  const sel = useContext(SelectionContext);
  const selected = !!sel?.selected.has(id);
  return {
    sel,
    selected,
    onClick: (e: React.MouseEvent | React.KeyboardEvent) => {
      if (sel?.onItem(id, e)) {
        e.preventDefault();
        return;
      }
      navigate(`/n/${id}`);
    },
  };
}

function SelectMark({ selected }: { selected: boolean }) {
  return selected ? <CheckSquare size={18} className="shrink-0 text-acc-hi" aria-hidden /> : <CheckBoxBlank size={18} className="shrink-0 text-muted" aria-hidden />;
}

function NoteRow({ note }: { note: CatalogNote }) {
  const lang = useLang();
  const { folder } = splitPath(note.path);
  const title = projectTitleOfMeta(note.path, note.meta, vault.roleConfig());
  const { sel, selected, onClick } = useOpenOrSelect(note.id);
  return (
    <li
      role="button"
      tabIndex={0}
      aria-pressed={sel?.active ? selected : undefined}
      data-note-item={note.id}
      {...(note.access === 'owner' && !sel?.active ? dragSource({ kind: 'note', id: note.id }) : {})}
      onMouseEnter={() => vault.online && vault.prefetch(note.id)}
      onClick={onClick}
      onKeyDown={(e) => (e.key === 'Enter' || (sel?.active && e.key === ' ')) && onClick(e)}
      className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 transition-colors ${selected ? 'bg-line' : 'hover:bg-surface-container-high/60'}`}
    >
      {sel?.active && <SelectMark selected={selected} />}
      <NewMark noteId={note.id} />
      <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
      {note.access !== 'owner' && (
        <span className="chip hidden shrink-0 sm:inline-flex">
          <Avatar name={note.owner ?? ''} avatarUrl={note.ownerAvatar} size="xs" /> {note.owner}
        </span>
      )}
      {note.dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warn" title={t('list.unsynced')} />}
      <span className="hidden max-w-[40%] truncate text-xs text-on-surface-variant md:inline">{folder ? folderDisplayName(folder, lang) : ''}</span>
      <span className="shrink-0 text-xs text-on-surface-variant">{fmtDate(note.updatedAt, lang)}</span>
    </li>
  );
}

function NoteTable({ notes }: { notes: CatalogNote[] }) {
  const lang = useLang();
  const sel = useContext(SelectionContext);
  const rc = vault.roleConfig();
  const scrollRef = useRef<HTMLTableSectionElement>(null);
  const virtualized = notes.length > 60;
  const win = useVirtualWindow({ count: notes.length, rowHeight: 41, overscan: 15, scrollRef, enabled: virtualized });
  const visible = virtualized ? notes.slice(win.start, win.end) : notes;
  return (
    <div className="card overflow-x-auto scrollbar-thin">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-title-s text-on-surface-variant">
            <th className="px-3 py-2 font-medium">{t('list.colTitle')}</th>
            <th className="px-3 py-2 font-medium">{t('list.colFolder')}</th>
            <th className="px-3 py-2 font-medium">{t('list.colTags')}</th>
            <th className="px-3 py-2 font-medium">{t('list.colCreated')}</th>
            <th className="px-3 py-2 font-medium">{t('list.colUpdated')}</th>
          </tr>
        </thead>
        <tbody ref={scrollRef}>
          {win.topPad > 0 && (
            <tr aria-hidden="true">
              <td colSpan={5} style={{ height: win.topPad, padding: 0, border: 0 }} />
            </tr>
          )}
          {visible.map((n) => {
            const { folder } = splitPath(n.path);
            const tags = n.meta.tags ?? [];
            const title = projectTitleOfMeta(n.path, n.meta, rc);
            return (
              <tr
                key={n.id}
                tabIndex={0}
                data-note-item={n.id}
                aria-selected={sel?.active ? sel.selected.has(n.id) : undefined}
                onMouseEnter={() => vault.online && vault.prefetch(n.id)}
                onClick={(e) => (sel?.onItem(n.id, e) ? undefined : navigate(`/n/${n.id}`))}
                onKeyDown={(e) => {
                  if (sel?.active && (e.key === ' ' || e.key === 'Enter')) {
                    e.preventDefault();
                    sel.onItem(n.id, e);
                  } else if (e.key === 'Enter') navigate(`/n/${n.id}`);
                }}
                className={`cursor-pointer border-t border-outline-variant/60 transition-colors ${sel?.selected.has(n.id) ? 'bg-line' : 'hover:bg-surface-container-high/60'}`}
              >
                <td className="max-w-[18rem] truncate px-3 py-2 font-medium">
                  <span className="inline-flex max-w-full items-center gap-2">
                    {sel?.active && <SelectMark selected={sel.selected.has(n.id)} />}
                    <NewMark noteId={n.id} />
                    <span className="truncate">{title}</span>
                  </span>
                </td>
                <td className="max-w-[12rem] truncate px-3 py-2 text-on-surface-variant">{folder ? folderDisplayName(folder, lang) : ''}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    {tags.slice(0, 4).map((tag) => (
                      <span key={tag} className="cm-tag">
                        #{tag}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-on-surface-variant">{fmtDate(n.createdAt, lang, true)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-on-surface-variant">{fmtDate(n.updatedAt, lang, true)}</td>
              </tr>
            );
          })}
          {win.bottomPad > 0 && (
            <tr aria-hidden="true">
              <td colSpan={5} style={{ height: win.bottomPad, padding: 0, border: 0 }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function useGridColumns(cols: string): number {
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);
  if (width >= 1024 && cols.includes('lg:grid-cols-3')) return 3;
  if (width >= 640 && cols.includes('sm:grid-cols-2')) return 2;
  return 1;
}

/** Notes as cards, rows or a table, depending on the chosen view */
export function NoteCollection({ notes, cols = 'sm:grid-cols-2 lg:grid-cols-3' }: { notes: CatalogNote[]; cols?: string }) {
  const [mode] = useNoteViewMode();
  const listRef = useRef<HTMLUListElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const virtualized = notes.length > 60;
  const colCount = useGridColumns(cols);
  const listWin = useVirtualWindow({ count: notes.length, rowHeight: 42, overscan: 15, scrollRef: listRef, enabled: mode === 'list' && virtualized });
  const rowCount = Math.ceil(notes.length / colCount);
  const gridWin = useVirtualWindow({ count: rowCount, rowHeight: 144, overscan: 6, scrollRef: gridRef, enabled: mode === 'cards' && virtualized });

  if (mode === 'table') return <NoteTable notes={notes} />;
  if (mode === 'list') {
    const visible = virtualized ? notes.slice(listWin.start, listWin.end) : notes;
    return (
      <ul ref={listRef} className={`card ${virtualized ? '' : 'stagger '}divide-y divide-outline-variant/60 p-1`}>
        {listWin.topPad > 0 && <li aria-hidden="true" style={{ height: listWin.topPad }} />}
        {visible.map((n) => (
          <NoteRow key={n.id} note={n} />
        ))}
        {listWin.bottomPad > 0 && <li aria-hidden="true" style={{ height: listWin.bottomPad }} />}
      </ul>
    );
  }
  const visibleCards = virtualized ? notes.slice(gridWin.start * colCount, gridWin.end * colCount) : notes;
  return (
    <div ref={gridRef} className={`${virtualized ? '' : 'stagger '}grid grid-cols-1 gap-3 ${cols}`}>
      {gridWin.topPad > 0 && <div aria-hidden="true" style={{ gridColumn: '1 / -1', height: Math.max(0, gridWin.topPad - 12) }} />}
      {visibleCards.map((n) => (
        <NoteCard key={n.id} note={n} />
      ))}
      {gridWin.bottomPad > 0 && <div aria-hidden="true" style={{ gridColumn: '1 / -1', height: Math.max(0, gridWin.bottomPad - 12) }} />}
    </div>
  );
}

export function NoteCard({ note }: { note: CatalogNote }) {
  const lang = useLang();
  const title = projectTitleOfMeta(note.path, note.meta, vault.roleConfig());
  const tags = note.meta.tags ?? [];
  const { sel, selected, onClick } = useOpenOrSelect(note.id);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={sel?.active ? selected : undefined}
      data-note-item={note.id}
      {...(note.access === 'owner' && !sel?.active ? dragSource({ kind: 'note', id: note.id }) : {})}
      onMouseEnter={() => vault.online && vault.prefetch(note.id)}
      onClick={onClick}
      onKeyDown={(e) => (e.key === 'Enter' || (sel?.active && e.key === ' ')) && onClick(e)}
      className={`card group flex h-[132px] w-full min-w-0 cursor-pointer flex-col p-4 text-left transition-all duration-200 ${selected ? 'border-acc-line bg-acc-bg' : 'hover:bg-surface-container'}`}
    >
      <div className="flex items-center gap-2">
        {sel?.active && <SelectMark selected={selected} />}
        <NewMark noteId={note.id} />
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        {note.access !== 'owner' && (
          <span className="chip max-w-[55%] shrink-0">
            <Avatar name={note.owner ?? ''} avatarUrl={note.ownerAvatar} size="xs" /> <span className="truncate">{note.owner}</span>
          </span>
        )}
        {note.dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warn" title={t('list.unsynced')} />}
      </div>
      <p className="mt-1 min-h-0 flex-1 line-clamp-2 break-words text-sm text-on-surface-variant">{resolveVariables(note.meta.excerpt ?? '', variablesOfNote(note)) || t('common.empty')}</p>
      <div className="mt-2 flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-xs text-on-surface-variant">
        <span className="shrink-0">{fmtDate(note.updatedAt, lang)}</span>
        {tags.slice(0, 4).map((tag) => (
          <span key={tag} className="cm-tag shrink-0">
            #{tag}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The selection of the note list (#132): ids in list order, so Shift+click selects a range */
function useNoteSelection(order: string[]) {
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  // Notes that left the list (moved, deleted) leave the selection too
  useEffect(() => {
    setSelected((cur) => {
      if (cur.size === 0) return cur;
      const ids = new Set(orderRef.current);
      const next = new Set([...cur].filter((id) => ids.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [order]);
  const stop = useCallback(() => {
    setActive(false);
    setSelected(new Set());
    anchor.current = null;
  }, []);
  const onItem = useCallback(
    (id: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
      if (e.shiftKey && (active || anchor.current)) {
        const ids = orderRef.current;
        const from = ids.indexOf(anchor.current ?? id);
        const to = ids.indexOf(id);
        if (from < 0 || to < 0) return false;
        const range = ids.slice(Math.min(from, to), Math.max(from, to) + 1);
        setSelected((cur) => new Set([...cur, ...range]));
        setActive(true);
        return true;
      }
      if (e.ctrlKey || e.metaKey || active) {
        setSelected((cur) => {
          const next = new Set(cur);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        anchor.current = id;
        setActive(true);
        return true;
      }
      return false;
    },
    [active]
  );
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) stop();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, stop]);
  const value = useMemo<NoteSelection>(() => ({ active, selected, onItem }), [active, selected, onItem]);
  return {
    value,
    start: () => setActive(true),
    stop,
    selectAll: () => setSelected(new Set(orderRef.current)),
  };
}

/** The bar above a list while notes are selected: how many, and what can be done with them */
function SelectionBar({ ids, all, folder, onSelectAll, onDone }: { ids: string[]; all: number; folder: string; onSelectAll: () => void; onDone: () => void }) {
  const lang = useLang();
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const n = ids.length;
  const favorites = vault.features().favorites.enabled;
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      showToast((err as Error).message, 'danger');
    } finally {
      setBusy(false);
    }
  };
  const btn = (Icon: typeof Star, label: string, onClick: () => void, attrs: Record<string, string> = {}, danger = false) => (
    <button type="button" className={`btn-text h-8 shrink-0 px-2 ${danger ? 'text-red' : ''}`} disabled={!n || busy} onClick={onClick} {...attrs}>
      <Icon size={17} /> <span className="phone:sr-only">{label}</span>
    </button>
  );
  return (
    <div role="toolbar" aria-label={t('bulk.toolbar')} data-selection-bar="" className="sticky top-0 z-20 mb-3 flex flex-wrap items-center gap-1 rounded-lg border border-line bg-panel px-2 py-1.5 anim-fade-in">
      <span className="px-1.5 font-mono text-caption text-soft" aria-live="polite">
        {t('bulk.selected', { n })}
      </span>
      {n < all && (
        <button type="button" className="btn-text h-8 shrink-0 px-2 text-caption" onClick={onSelectAll}>
          {t('bulk.selectAll')}
        </button>
      )}
      <span className="flex-1" />
      {btn(FolderInput, t('bulk.move'), () => setMoving(true), { 'data-bulk-move': '' })}
      {btn(Hash, t('bulk.tag'), () => {
        const tag = prompt(t('bulk.tagPrompt'))?.trim().replace(/^#/, '');
        if (!tag) return;
        void run(async () => {
          let changed = 0;
          for (const id of ids) if (await vault.addTag(id, tag)) changed++;
          showToast(t('bulk.tagged', { n: changed, tag }), 'ok');
        });
      }, { 'data-bulk-tag': '' })}
      {favorites &&
        btn(Star, t('bulk.favorite'), () =>
          void run(async () => {
            const added = await vault.addFavorites(ids);
            showToast(t('bulk.favorited', { n: added }), 'ok');
          }), { 'data-bulk-favorite': '' }
        )}
      {btn(Trash2, t('bulk.delete'), () => {
        if (!confirm(t('bulk.deleteConfirm', { n }))) return;
        void run(async () => {
          const gone = [...ids];
          const first = splitPath(vault.get(gone[0])?.path ?? '').name;
          for (const id of gone) await vault.remove(id);
          toastDeleted(gone, gone.length === 1 ? t('undo.noteDeleted', { name: first }) : t('undo.notesDeleted', { n: gone.length }));
        });
      }, { 'data-bulk-delete': '' }, true)}
      <button type="button" className="btn-tonal h-8 shrink-0 px-3" onClick={onDone}>
        {t('bulk.done')}
      </button>
      {moving && (
        <MoveNoteSheet
          noteTitle={t('bulk.countNotes', { n })}
          currentFolder={folder}
          onMove={(target) => {
            setMoving(false);
            void run(async () => {
              for (const id of ids) await vault.moveNote(id, target);
              showToast(t('bulk.moved', { n, folder: target ? folderDisplayName(target, lang) : t('common.topLevelPlain') }), 'ok');
            });
          }}
          onClose={() => setMoving(false)}
        />
      )}
    </div>
  );
}

/** Subfolder row: opens the folder, accepts dropped notes and folders, can itself be dragged */
function FolderRow({ path, count }: { path: string; count: number }) {
  const lang = useLang();
  const drop = useDropTarget(path);
  return (
    <li
      role="button"
      tabIndex={0}
      {...dragSource({ kind: 'folder', path })}
      {...drop.props}
      className={`drop-target flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-surface-container-high/60 ${drop.over ? 'drop-over' : ''}`}
      onClick={() => navigate(`/f/${encodeURIComponent(path)}`)}
      onKeyDown={(e) => e.key === 'Enter' && navigate(`/f/${encodeURIComponent(path)}`)}
    >
      <Folder size={17} className="shrink-0 text-primary" />
      <span className="min-w-0 flex-1 truncate font-medium">{folderLeafDisplayName(path, lang)}</span>
      {count > 0 && <span className="text-xs text-on-surface-variant">{count}</span>}
      <ChevronRight size={16} className="shrink-0 text-on-surface-variant" />
    </li>
  );
}

/** "Up one level" row, also a drop target for the parent folder */
function ParentRow({ folder }: { folder: string }) {
  const lang = useLang();
  const drop = useDropTarget(folder);
  const label = folder ? folderLeafDisplayName(folder, lang) : t('list.parentLevel');
  return (
    <li
      role="button"
      tabIndex={0}
      {...drop.props}
      className={`drop-target flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-on-surface-variant transition-colors hover:bg-surface-container-high/60 hover:text-on-surface ${drop.over ? 'drop-over' : ''}`}
      onClick={() => navigate(folder ? `/f/${encodeURIComponent(folder)}` : '/notes')}
      onKeyDown={(e) => e.key === 'Enter' && navigate(folder ? `/f/${encodeURIComponent(folder)}` : '/notes')}
      title={folder ? folderDisplayName(folder, lang) : t('list.parentLevel')}
    >
      <CornerLeftUp size={17} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </li>
  );
}

/** One folder another user shares with me: its notes, and a new note in it when that is allowed */
function SharedFolderSection({ shared, notes }: { shared: SharedFolder; notes: CatalogNote[] }) {
  const folderLabel = shared.folder.split('/').pop() ?? shared.folder;
  return (
    <section className="anim-fade-up">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Folder size={16} className="shrink-0 text-primary" />
        <h2 className="min-w-0 truncate font-medium" title={shared.folder}>
          {folderLabel}
        </h2>
        <span className="chip min-w-0 max-w-full">
          <Avatar name={shared.owner} avatarUrl={shared.ownerAvatar} size="xs" />
          <span className="truncate">
            {shared.owner} · {describePermissions(shared)}
          </span>
        </span>
        {vault.features().activity.enabled && (
          <button
            className="btn-ghost ml-auto shrink-0 phone:!px-2.5"
            title={t('activity.title')}
            aria-label={`${t('activity.title')}: ${folderLabel}`}
            onClick={() => navigate(activityPath({ owner: shared.owner, folder: shared.folder }))}
            data-open-activity
          >
            <ActivityIcon size={16} /> <span className="hidden sm:inline">{t('activity.title')}</span>
          </button>
        )}
        {vault.isSpaceOnline(`u:${shared.owner}`) && (
          <MenuButton
            label={t('list.folderMenu')}
            actions={[{
              icon: Download,
              label: vault.isFolderPinned(shared.folder, `u:${shared.owner}`) ? t('nav.unpinOffline') : t('nav.pinOffline'),
              onSelect: () => void vault.togglePinFolder(shared.folder, `u:${shared.owner}`),
              attrs: { 'data-pin-offline': '' },
            }]}
          />
        )}
        {shared.canCreate && (
          <button className={`edit-only btn-ghost shrink-0 phone:!px-2.5 ${vault.features().activity.enabled ? '' : 'ml-auto'}`} onClick={() => openDialog({ kind: 'note', shared })}>
            <Plus size={16} /> <span className="hidden sm:inline">{t('nav.newNote')}</span>
          </button>
        )}
      </div>
      {notes.length === 0 ? (
        <p className="px-1 text-sm text-on-surface-variant">{t('list.emptySharedFolder')}</p>
      ) : (
        <NoteCollection notes={notes} />
      )}
    </section>
  );
}

/** "Shared with me": grouped by the folders shared with me, then single shared notes */
function SharedList({ notes }: { notes: CatalogNote[] }) {
  const byFolder = new Map<SharedFolder, CatalogNote[]>(vault.sharedFolders.map((f) => [f, []]));
  const single: CatalogNote[] = [];
  for (const n of notes) {
    const f = vault.sharedFolderOf(n);
    if (f && byFolder.has(f)) byFolder.get(f)!.push(n);
    else single.push(n);
  }
  if (!notes.length && !vault.sharedFolders.length) return <div className="empty-sheet anim-fade-in"><p className="empty-title">{t('list.emptyShared')}</p></div>;
  return (
    <div className="space-y-8">
      {[...byFolder].map(([f, list]) => (
        <SharedFolderSection key={`${f.owner}/${f.folder}`} shared={f} notes={list} />
      ))}
      {single.length > 0 && (
        <section className="anim-fade-up">
          {byFolder.size > 0 && <h2 className="mb-2 font-medium">{t('list.singleNotes')}</h2>}
          <NoteCollection notes={single} />
        </section>
      )}
    </div>
  );
}

/** Notes of one folder (with subfolders), all notes, or the ones shared with me */
export function NoteList({ folder, mode }: { folder?: string; mode: 'folder' | 'all' | 'shared' }) {
  const version = useVault();
  const lang = useLang();
  const [sort, setSort] = useState<'updated' | 'title'>('updated');
  const [creating, setCreating] = useState(false);
  const [movingToGroup, setMovingToGroup] = useState(false);
  const [makingProject, setMakingProject] = useState(false);
  const [makingDb, setMakingDb] = useState(false);
  const rc = vault.roleConfig();
  const { notes, order } = useMemo(() => {
    let list = vault.list();
    // Group notes (#58) live in their group, not among the notes shared with me
    if (mode === 'shared') list = list.filter((n) => n.access !== 'owner' && !n.group);
    else list = list.filter((n) => n.access === 'owner');
    // The schema note of a database (#76) is edited through the database view, not listed
    list = list.filter((n) => !isHiddenPath(n.path));
    if (mode === 'folder' && folder !== undefined) list = list.filter((n) => splitPath(n.path).folder === folder);
    list.sort((a, b) =>
      sort === 'updated'
        ? b.updatedAt - a.updatedAt
        : compareText(projectTitleOfMeta(a.path, a.meta, rc), projectTitleOfMeta(b.path, b.meta, rc), lang) ||
          compareText(a.path, b.path, lang)
    );
    return { notes: list, order: list.map((n) => n.id) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, mode, folder, sort, lang]);
  const selection = useNoteSelection(order);
  const dbNote = useMemo(() => {
    if (mode !== 'folder' || !folder) return null;
    const candidates = vault
      .list()
      .filter((n) => n.access === 'owner' && !n.group && isDatabasePath(n.path) && splitPath(n.path).folder === folder)
      .map((n) => vault.full(n.id))
      .filter((n): n is LocalNote => !!n);
    return findDatabaseNote(folder, candidates);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, mode, folder]);
  // A database that is a project shows board, backlog and roadmap when tickets are on
  const project = dbNote && folder ? projectAt({}, folder) : undefined;
  // Made with "Make project" (tickets in `Issues`): the folder is no project itself, but offers it no more
  const hasProjectBelow = mode === 'folder' && !!folder && !!projectAt({}, `${folder}/${ISSUES_FOLDER}`);
  const makeDatabase = async () => {
    if (makingDb) return;
    setMakingDb(true);
    try {
      if (vault.online && folder) {
        const missing = vault.list().filter((n) => n.partial && splitPath(n.path).folder === folder);
        if (missing.length) await Promise.all(missing.map((n) => vault.ensureFull(n.id)));
      }
      const keys = inferPropertyKeys(folder!, vault.list().map((n) => vault.full(n.id)).filter((n): n is LocalNote => !!n));
      await vault.create(folder!, databaseFileName(newUuid()).replace(/\.md$/, ''), newDatabaseContent(keys));
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setMakingDb(false);
    }
  };
  const subfolders = mode === 'folder' ? vault.folders().filter((f) => f.startsWith(`${folder}/`) && !f.slice(folder!.length + 1).includes('/')) : [];
  // Notes in a folder and all its subfolders (owned ones, like the list itself)
  const countIn = (f: string) => vault.list().filter((n) => n.access === 'owner' && !isHiddenPath(n.path) && (splitPath(n.path).folder === f || splitPath(n.path).folder.startsWith(`${f}/`))).length;
  const parent = mode === 'folder' && folder ? (folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '') : null;
  const title = mode === 'all' ? t('list.allNotes') : mode === 'shared' ? t('list.sharedWithMe') : folder ? folderLeafDisplayName(folder, lang) : t('list.parentLevel');
  const features = vault.features();
  const archiveRoot = features.para.folders.archive;
  const restoreDest = mode === 'folder' && folder && features.para.enabled ? restoreTarget(folder, archiveRoot) : null;
  const protectedFolders = new Set<string>([INBOX_FOLDER]);
  if (features.para.enabled) {
    protectedFolders.add(features.para.folders.projects);
    protectedFolders.add(features.para.folders.areas);
    protectedFolders.add(features.para.folders.resources);
    protectedFolders.add(features.para.folders.archive);
  }
  if (features.zettel.enabled) protectedFolders.add(features.zettel.folder);

  const readOnly = isReadOnly();
  const deletable = mode === 'folder' && !!folder && !protectedFolders.has(folder) && folder !== features.daily.folder;
  const folderActions: (MenuAction | false | null | undefined | '')[] = [
    mode === 'folder' && folder && !readOnly && !dbNote && !hasProjectBelow && features.tickets.enabled && !protectedFolders.has(folder) && {
      icon: Kanban,
      label: t('tickets.makeProject'),
      title: t('tickets.makeProjectTitle'),
      onSelect: () => setMakingProject(true),
      attrs: { 'data-make-project': '' },
    },
    mode === 'folder' && folder && !readOnly && !dbNote && features.database.enabled && !protectedFolders.has(folder) && { icon: Table2, label: t('db.makeBtn'), title: t('db.makeTitle'), onSelect: makeDatabase, attrs: { 'data-make-database': '' } },
    mode !== 'shared' && !readOnly && !dbNote && notes.length > 0 && !selection.value.active && { icon: SelectCheck, label: t('bulk.start'), title: t('bulk.startTitle'), onSelect: selection.start, attrs: { 'data-select-notes': '' } },
    mode !== 'shared' && { icon: Variables, label: t('vars.label'), title: t('vars.menu'), onSelect: () => openDialog({ kind: 'variables', space: 'own', folder: folder ?? '' }), attrs: { 'data-open-variables': '' } },
    mode === 'folder' && folder && vault.isSpaceOnline('own') && {
      icon: Download,
      label: vault.isFolderPinned(folder) ? t('nav.unpinOffline') : t('nav.pinOffline'),
      onSelect: () => void vault.togglePinFolder(folder),
      attrs: { 'data-pin-offline': '' },
    },
    mode === 'folder' && folder && features.activity.enabled && !vault.standalone && !DEMO && {
      icon: ActivityIcon,
      label: t('activity.title'),
      title: t('activity.folderTitle'),
      onSelect: () => navigate(activityPath({ owner: vault.actorName, folder })),
      attrs: { 'data-open-activity': '' },
    },
    mode === 'folder' && folder && !readOnly && features.para.enabled && folder !== archiveRoot &&
      (restoreDest !== null
        ? {
            icon: ArchiveRestore,
            label: t('para.restoreBtn'),
            title: t('para.restoreTitle', { folder: restoreDest ? folderDisplayName(restoreDest, lang) : t('common.topLevelPlain') }),
            onSelect: () => void vault.restoreFolder(folder).then(() => navigate(restoreDest ? `/f/${encodeURIComponent(restoreDest)}` : '/notes', true)),
          }
        : !protectedFolders.has(folder) && {
            icon: Archive,
            label: t('para.archiveBtn'),
            title: t('list.archiveFolderTitle'),
            onSelect: () =>
              confirm(t('list.archiveFolderConfirm', { folder: folderDisplayName(folder, lang) })) &&
              void vault.archiveFolder(folder).then(() => navigate(`/f/${encodeURIComponent(archiveTarget(folder, archiveRoot))}`, true)),
          }),
    deletable && !readOnly && !vault.standalone && !DEMO && vault.notesInFolder(folder) > 0 && { icon: Users, label: t('groups.moveFolderBtn'), title: t('groups.moveTitle'), onSelect: () => setMovingToGroup(true), attrs: { 'data-move-folder-to-group': '' } },
    deletable && !readOnly && {
      icon: Trash2,
      label: t('list.deleteFolderBtn'),
      title: t('list.deleteFolderTitle'),
      danger: true,
      attrs: { 'data-delete-folder': '' },
      onSelect: () => {
        const n = vault.notesInFolder(folder);
        const name = folderDisplayName(folder, lang);
        if (!confirm(n ? t('list.deleteFolderConfirm', { folder: name, n }) : t('list.deleteEmptyFolderConfirm', { folder: name }))) return;
        const up = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
        void vault.deleteFolderWithNotes(folder).then((done) => {
          if (!done) return;
          navigate(up ? `/f/${encodeURIComponent(up)}` : '/notes', true);
          toastDeleted(done.ids, t('undo.folderDeleted', { name }), done.batch);
        });
      },
    },
  ];
  const folderMenu = useItemMenu(
    folderActions.filter((x): x is MenuAction => !!x),
    t('list.folderMenu'),
    { buttonClass: 'btn-icon shrink-0', iconSize: 22, id: 'folder' }
  );

  return (
    <div>
      <PageHeader
        title={title}
        subtitle={
          <span className="font-mono text-[11.5px]">
            {mode === 'folder' && folder && folder.includes('/') ? `${folderDisplayName(folder.split('/').slice(0, -1).join('/'), lang).replace(/\//g, ' / ')} · ` : ''}
            {t('nav.noteCount', { n: notes.length })}
          </span>
        }
        actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <ViewSwitch />
          <button className="btn-icon shrink-0" title={t('list.sortTooltip')} onClick={() => setSort(sort === 'updated' ? 'title' : 'updated')}>
            {sort === 'updated' ? <Clock size={24} /> : <ArrowDownAZ size={24} />}
          </button>
          {mode !== 'shared' && (
            <button className="edit-only btn-tonal hidden md:inline-flex" onClick={() => newNote(folder)}>
              <Plus size={18} /> {t('list.newBtn')}
            </button>
          )}
          {folderMenu.button}
          {folderMenu.menu}
        </div>
        }
      />
      <PageBody>
      {mode === 'folder' && (
        <ul className="card mb-5 divide-y divide-line p-1 anim-fade-up">
          {parent !== null && <ParentRow folder={parent} />}
          {subfolders.map((f) => (
            <FolderRow key={f} path={f} count={countIn(f)} />
          ))}
          {creating ? (
            <li className="px-1 py-1">
              <FolderNameInput
                placeholder={t('list.subfolderPlaceholder')}
                onDone={(name) => {
                  setCreating(false);
                  if (name) void vault.addFolder(`${folder}/${name.replace(/\//g, '-')}`);
                }}
              />
            </li>
          ) : (
            <li className="edit-only">
              <button className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-on-surface-variant transition-colors hover:bg-surface-container-high/60 hover:text-on-surface" onClick={() => setCreating(true)}>
                <FolderPlus size={17} className="shrink-0" /> {t('list.subfolderAdd')}
              </button>
            </li>
          )}
        </ul>
      )}
      {makingProject && folder && <MakeProjectSheet space={{}} folder={folder} onClose={() => setMakingProject(false)} />}
      {movingToGroup && folder && (
        <MoveToGroupSheet noteIds={vault.notesOfFolder(folder).map((n) => n.id)} folder={folder} label={folderDisplayName(folder, lang)} onClose={() => setMovingToGroup(false)} />
      )}
      {mode === 'shared' ? (
        <SharedList notes={notes} />
      ) : dbNote && project ? (
        <ProjectView project={project} />
      ) : dbNote ? (
        <DatabaseView folder={folder!} dbNote={dbNote} />
      ) : notes.length === 0 ? (
        <div className="empty-sheet anim-fade-in"><p className="empty-title">{t('list.emptyFolder')}</p></div>
      ) : (
        <SelectionContext.Provider value={readOnly ? null : selection.value}>
          {selection.value.active && !readOnly && (
            <SelectionBar ids={[...selection.value.selected]} all={notes.length} folder={folder ?? ''} onSelectAll={selection.selectAll} onDone={selection.stop} />
          )}
          <NoteCollection notes={notes} />
        </SelectionContext.Provider>
      )}
      </PageBody>
    </div>
  );
}
