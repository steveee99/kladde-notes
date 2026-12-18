/**
 * The task page (`/tasks`, #45): every task of the vault, including the ones without a due date, as a
 * list grouped by bucket or as a Kanban board. Filters (status, folder, done) and the sort order are
 * remembered per device.
 */
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { AlignJustify, AtSign, Ban, Kanban, List, ListChecks, SavedSearch } from '../lib/icons';
import { TASK_PREFS_KEY, TASK_VIEW_EVENT } from '../lib/savedSearch';
import { isReadOnly } from '../lib/readOnly';
import { showToast } from '../lib/toast';
import { mentionsUser, toDateString, type TaskStatus } from '@kladde/shared';
import { useVault, vault } from '../data/vault';
import { onlineTasks } from '../data/onlineTasks';
import { LoadBar } from './LoadBar';
import { TaskBuckets, TaskKanban, TaskQuickAdd, collectTasks, type TaskRow } from './TaskParts';
import { PageBody, PageHeader } from './PageHeader';
import { Dropdown } from './Dropdown';
import { Switch } from './Switch';
import { compareText, folderDisplayName, t, useLang } from '../lib/i18n';

type Sort = 'due' | 'note' | 'text';
type StatusFilter = 'all' | Exclude<TaskStatus, 'done'>;

interface TaskPagePrefs {
  layout: 'list' | 'kanban';
  compact: boolean;
  status: StatusFilter;
  /** Folder of the note, `*` for all, `` for the free tasks and top-level notes */
  folder: string;
  sort: Sort;
  showDone: boolean;
  /** Only tasks that mention the user (`@username`, #69) */
  mine: boolean;
  /** Only the next steps: no task that waits for another one (#75) */
  actionable: boolean;
}

const PREFS_KEY = TASK_PREFS_KEY;
const DEFAULTS: TaskPagePrefs = { layout: 'list', compact: false, status: 'all', folder: '*', sort: 'due', showDone: false, mine: false, actionable: false };

function readPrefs(filters?: Record<string, unknown>): TaskPagePrefs {
  try {
    const raw = (filters ?? JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')) as Partial<TaskPagePrefs>;
    return {
      layout: raw.layout === 'kanban' ? 'kanban' : 'list',
      compact: raw.compact === true,
      status: raw.status === 'open' || raw.status === 'doing' || raw.status === 'blocked' ? raw.status : 'all',
      folder: typeof raw.folder === 'string' ? raw.folder : '*',
      sort: raw.sort === 'note' || raw.sort === 'text' ? raw.sort : 'due',
      showDone: raw.showDone === true,
      mine: raw.mine === true,
      actionable: raw.actionable === true,
    };
  } catch {
    return DEFAULTS;
  }
}

/**
 * Collation ranks of the texts a sort compares: ticking a task keeps every title and text, so the page sorts by
 * numbers instead of calling `compareText` millions of times over 100,000s of tasks (#180). Rebuilt only when a text
 * the ranks do not know turns up or the language changes.
 */
let ranks: { lang: string; of: Map<string, number> } | null = null;

function rankTexts(texts: string[], lang: string): Map<string, number> {
  let missing = !ranks || ranks.lang !== lang;
  if (!missing) for (const text of texts) if (!ranks!.of.has(text)) { missing = true; break; }
  if (!missing) return ranks!.of;
  const unique = [...new Set(texts)].sort((a, b) => compareText(a, b));
  const of = new Map<string, number>();
  // Texts the collator sees as equal share a rank, so the order stays what `compareText` gives
  unique.forEach((text, i) => of.set(text, i > 0 && compareText(unique[i - 1], text) === 0 ? of.get(unique[i - 1])! : i));
  ranks = { lang, of };
  return of;
}

/** Ordering inside a bucket */
function compare(sort: Sort, rows: TaskRow[], lang: string): (a: TaskRow, b: TaskRow) => number {
  if (sort === 'text') {
    const rank = rankTexts(rows.map((tk) => tk.text), lang);
    return (a, b) => rank.get(a.text)! - rank.get(b.text)!;
  }
  const rank = rankTexts(rows.map((tk) => tk.noteTitle), lang);
  const byNote = (a: TaskRow, b: TaskRow) => rank.get(a.noteTitle)! - rank.get(b.noteTitle)! || a.line - b.line;
  if (sort === 'note') return byNote;
  return (a, b) => {
    const x = a.due ?? '9999';
    const y = b.due ?? '9999';
    return x < y ? -1 : x > y ? 1 : byNote(a, b);
  };
}

export function TasksView({ filters }: { filters?: Record<string, unknown> }) {
  const version = useDeferredValue(useVault());
  const lang = useLang();
  const [prefs, setPrefsState] = useState(() => readPrefs(filters));
  const setPrefs = (patch: Partial<TaskPagePrefs>) =>
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });

  // A saved task view (#78) opened from the sidebar while the page is showing
  useEffect(() => {
    const onView = () => setPrefsState(readPrefs());
    window.addEventListener(TASK_VIEW_EVENT, onView);
    return () => window.removeEventListener(TASK_VIEW_EVENT, onView);
  }, []);
  const saveView = () => {
    const name = prompt(t('saved.namePrompt'), t('saved.taskViewDefault'));
    if (!name) return;
    const { layout, compact, status, folder: f, sort, showDone, mine, actionable } = prefs;
    void vault
      .saveSearch({ name, q: '', kind: 'tasks', filters: { layout, compact, status, folder: f, sort, showDone, mine, actionable } })
      .then(() => showToast(t('saved.savedToast', { name }), 'ok'))
      .catch((err: Error) => alert(err.message));
  };

  const all = collectTasks(version);
  const folders = useMemo(() => [...new Set(all.map((tk) => tk.folder))].sort(compareText), [all]);
  // A remembered folder that no longer has tasks falls back to "all folders"
  const folder = prefs.folder === '*' || folders.includes(prefs.folder) ? prefs.folder : '*';

  const filtered = useMemo(() => {
    const since = new Date();
    since.setDate(since.getDate() - 1);
    const recent = toDateString(since);
    const me = prefs.mine && vault.features().mentions.enabled ? vault.actorName : '';
    const rows = all
      .filter((tk) => folder === '*' || tk.folder === folder)
      .filter((tk) => !me || mentionsUser(tk.text, me))
      .filter((tk) => !prefs.actionable || tk.done || !tk.waiting)
      .filter((tk) => (tk.done ? prefs.showDone || (prefs.layout === 'kanban' && !!tk.doneDate && tk.doneDate >= recent) : prefs.status === 'all' || tk.status === prefs.status))
    return rows.sort(compare(prefs.sort, rows, lang));
  }, [all, folder, prefs.showDone, prefs.status, prefs.sort, prefs.layout, prefs.mine, prefs.actionable, lang]);
  const open = useMemo(() => filtered.filter((tk) => !tk.done), [filtered]);
  const done = useMemo(() => filtered.filter((tk) => tk.done), [filtered]);
  const openTotal = useMemo(() => all.filter((tk) => !tk.done).length, [all]);

  const folderLabel = (f: string) => (f ? folderDisplayName(f, lang) : t('tasks.folderTop'));

  return (
    <div>
      <PageHeader
        title={t('tasks.title')}
        subtitle={openTotal === 1 ? t('tasks.openSingle') : t('tasks.openPlural', { n: openTotal })}
        actions={
        <div className="flex items-center gap-1">
          {prefs.layout === 'list' && (
            <button
              className="btn-icon h-8 w-8"
              aria-pressed={prefs.compact}
              onClick={() => setPrefs({ compact: !prefs.compact })}
              title={prefs.compact ? t('home.viewNormalTitle') : t('home.viewCompactTitle')}
              aria-label={prefs.compact ? t('home.viewNormal') : t('home.viewCompact')}
            >
              {prefs.compact ? <List size={18} /> : <AlignJustify size={18} />}
            </button>
          )}
          <div role="group" aria-label={t('home.layoutAria')} className="segmented">
            {(
              [
                ['list', ListChecks, 'home.layoutList'],
                ['kanban', Kanban, 'home.layoutKanban'],
              ] as const
            ).map(([id, Icon, key]) => (
              <button key={id} type="button" aria-pressed={prefs.layout === id} title={t(key)} aria-label={t(key)} onClick={() => setPrefs({ layout: id })}>
                <Icon size={16} /> <span className="hidden sm:inline">{t(key)}</span>
              </button>
            ))}
          </div>
        </div>
        }
      >
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {prefs.layout === 'list' && (
          <Dropdown
            variant="chip"
            value={prefs.status}
            aria-label={t('tasks.filterStatus')}
            onChange={(v) => setPrefs({ status: v as StatusFilter })}
            options={[
              { value: 'all', label: t('tasks.statusAll') },
              { value: 'open', label: t('task.status.open') },
              { value: 'doing', label: t('task.status.doing') },
              { value: 'blocked', label: t('task.status.blocked') },
            ]}
          />
        )}
        <Dropdown
          variant="chip"
          value={folder}
          aria-label={t('tasks.filterFolder')}
          onChange={(v) => setPrefs({ folder: v })}
          options={[{ value: '*', label: t('tasks.folderAll') }, ...folders.map((f) => ({ value: f, label: folderLabel(f) }))]}
        />
        <Dropdown
          variant="chip"
          value={prefs.sort}
          aria-label={t('tasks.sortLabel')}
          onChange={(v) => setPrefs({ sort: v as Sort })}
          options={[
            { value: 'due', label: t('tasks.sortDue') },
            { value: 'note', label: t('tasks.sortNote') },
            { value: 'text', label: t('tasks.sortText') },
          ]}
        />
        {vault.features().mentions.enabled && !vault.standalone && (
          <button type="button" className="chip" aria-pressed={prefs.mine} onClick={() => setPrefs({ mine: !prefs.mine })} data-assigned-to-me>
            <AtSign size={14} /> {t('tasks.assignedToMe')}
          </button>
        )}
        {all.some((tk) => tk.waiting) && (
          <button type="button" className="chip" aria-pressed={prefs.actionable} onClick={() => setPrefs({ actionable: !prefs.actionable })} data-actionable-only>
            <Ban size={14} /> {t('tasks.hideWaiting')}
          </button>
        )}
        {!isReadOnly() && (
          <button type="button" className="chip" onClick={saveView} data-save-task-view title={t('saved.taskViewTitle')}>
            <SavedSearch size={14} /> {t('saved.saveView')}
          </button>
        )}
        <label className="ml-auto flex items-center gap-2 text-body-m text-muted">
          {t('tasks.showDone')}
          <Switch checked={prefs.showDone} label={t('tasks.showDone')} onChange={(v) => setPrefs({ showDone: v })} />
        </label>
      </div>
      </PageHeader>
      <PageBody>
      {vault.online && onlineTasks.building && (
        <LoadBar label={t('online.buildingIndex')} value={onlineTasks.progress} className="mb-3" />
      )}

      {prefs.layout === 'kanban' ? (
        <TaskKanban tasks={filtered} />
      ) : (
        <div className="card overflow-hidden pb-1">
          <TaskQuickAdd />
          {filtered.length === 0 ? (
            !(vault.online && onlineTasks.building) && (
              <div className="empty-sheet"><p className="empty-title">{all.length ? t('tasks.emptyFiltered') : t('tasks.empty')}</p></div>
            )
          ) : (
            <TaskBuckets tasks={open} done={done} compact={prefs.compact} />
          )}
        </div>
      )}
      </PageBody>
    </div>
  );
}
