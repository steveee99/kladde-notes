import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  Activity,
  AlignJustify,
  ArrowRight,
  Briefcase,
  CalendarCheck,
  CalendarDays,
  Clock,
  Flame,
  Gamepad,
  Inbox,
  Kanban,
  Link2,
  List,
  ListChecks,
  Pencil,
  Plus,
} from '../lib/icons';
import { INBOX_FOLDER, Task, bucketOf, isHiddenPath, isoWeek, projectTitleOfMeta, projectsOf, splitPath, toDateString } from '@kladde/shared';
import { openDialog } from '../lib/dialogs';
import { reviewDue } from './Review';
import { useVault, vault } from '../data/vault';
import { appUrl, navigate } from '../lib/router';
import { useReadOnly } from '../lib/readOnly';
import { formatDue } from '../editor/widgets';
import { PageBody, PageHeader } from './PageHeader';
import { HabitsToday } from './HabitsToday';
import { habits as loadHabits } from '../data/habits';
import { ActivityHeatmap } from './ActivityHeatmap';
import { FlightGame, minigameBest } from './FlightGame';
import { TaskBuckets, TaskKanban, TaskQuickAdd, collectTasks } from './TaskParts';
import { locale, t, useLang } from '../lib/i18n';
import { useInboxZero } from '../lib/prefs';
import { openCapture } from '../lib/capture';
import { WeekStrip } from './WeekStrip';
import { HomeMergeRequests } from './HomeMergeRequests';
import { PluginHomeContent, visiblePluginHomeWidgets } from '../plugins/registry';
import { arrangeHome, homeRows } from '../lib/homeLayout';
import { QuickLinks } from './QuickLinks';
import { quickLinkSettings, quickLinkSources } from '../data/quickLinks';
import { safeUrl } from '@kladde/shared';

/** Cockpit-styled box for a home page widget */
export function HomeBox({
  icon: Icon,
  label,
  subtitle,
  aside,
  children,
  className = '',
  labelId,
  href,
}: {
  icon: typeof ListChecks;
  label: ReactNode;
  subtitle?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  labelId?: string;
  /** The heading links here (an app path) */
  href?: string;
}) {
  const url = safeUrl(href);
  return (
    <section aria-labelledby={labelId} className={`card flex min-w-0 flex-col ${className}`}>
      <div className="flex items-center gap-2 border-b border-line px-3.5 py-2">
        <span className="shrink-0 text-muted">
          <Icon size={16} />
        </span>
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h2 id={labelId} className="min-w-0 truncate text-title-s text-text">
            {url ? (
              <a href={appUrl(url)} className="outline-none hover:underline focus-visible:underline" onClick={(e) => {
                if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                navigate(url);
              }}>
                {label}
              </a>
            ) : (
              label
            )}
          </h2>
          {subtitle}
        </div>
        {aside && <div className="flex shrink-0 items-center gap-1.5 text-muted">{aside}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

interface HomeWidgetEntry {
  key: string;
  weight: number;
  wide?: boolean;
  node: ReactNode;
}

/** Phones: the content of plugin boxes gets less room */
const phoneQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 639px)') : null;
const subscribePhone = (l: () => void) => {
  phoneQuery?.addEventListener('change', l);
  return () => phoneQuery?.removeEventListener('change', l);
};
const usePhone = () => useSyncExternalStore(subscribePhone, () => !!phoneQuery?.matches);
const columnsQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 1024px)') : null;
const subscribeColumns = (listener: () => void) => {
  columnsQuery?.addEventListener('change', listener);
  return () => columnsQuery?.removeEventListener('change', listener);
};

export function HomeView() {
  const version = useVault();
  const lang = useLang();
  const inboxZero = useInboxZero();
  const phone = usePhone();
  const twoColumns = useSyncExternalStore(subscribeColumns, () => !!columnsQuery?.matches);
  const locked = useReadOnly();
  const habitsList = vault.features().habits.enabled ? loadHabits() : [];
  const [best, setBest] = useState(minigameBest);
  const [compact, setCompactState] = useState(() => {
    try {
      return localStorage.getItem('kladde.tasksCompact') === '1';
    } catch {
      return false;
    }
  });
  const setCompact = (v: boolean) => {
    setCompactState(v);
    try {
      localStorage.setItem('kladde.tasksCompact', v ? '1' : '0');
    } catch {
      /* ignore */
    }
  };
  const [layout, setLayoutState] = useState<'list' | 'kanban'>(() => {
    try {
      return localStorage.getItem('kladde.tasksLayout') === 'kanban' ? 'kanban' : 'list';
    } catch {
      return 'list';
    }
  });
  const setLayout = (v: 'list' | 'kanban') => {
    setLayoutState(v);
    try {
      localStorage.setItem('kladde.tasksLayout', v);
    } catch {
      /* ignore */
    }
  };
  const notes = vault.list();
  const roleConfig = vault.roleConfig();

  /**
   * Tasks with a due date (#45): open ones plus the ones finished today or yesterday (for the board's
   * "done" column). Tasks without a date live on the task page.
   */
  const allTasks = useMemo(() => {
    const since = new Date();
    since.setDate(since.getDate() - 1);
    const recent = toDateString(since);
    const keep = (tk: Task) => !!tk.due && (!tk.done || (!!tk.doneDate && tk.doneDate >= recent));
    return collectTasks(version).filter(keep);
  }, [version]);
  const tasks = useMemo(() => allTasks.filter((tk) => !tk.done), [allTasks]);
  const undated = useMemo(() => collectTasks(version).filter((tk) => !tk.done && !tk.due).length, [version]);

  const own = notes.filter((n) => n.access === 'owner' && !isHiddenPath(n.path));
  const features = vault.features();
  const dailyNote = features.daily.enabled ? vault.findDailyNote() : undefined;
  const showDailyBtn = features.daily.enabled && (!locked || !!dailyNote);
  const dueByNote = useMemo(() => {
    const map = new Map<string, string>();
    for (const tk of tasks) {
      if (!tk.due) continue;
      const prev = map.get(tk.noteId);
      if (!prev || tk.due < prev) map.set(tk.noteId, tk.due);
    }
    return map;
  }, [tasks]);
  const projects = features.para.enabled
    ? projectsOf(
        own.map((n) => vault.full(n.id) ?? n),
        new Date(),
        roleConfig,
        { dueByNote }
      ).sort((a, b) => (a.status === b.status ? b.updatedAt - a.updatedAt : a.status === 'aktiv' ? -1 : 1))
    : [];
  const todayStr = toDateString(new Date());
  const inboxCount = own.filter((n) => splitPath(n.path).folder === INBOX_FOLDER).length;
  // Database notes (`_database-<uuid>.md`) are folder settings, no notes to go back to
  const recent = vault.recentNotes(6, { includeMemory: true });
  const openCount = tasks.filter((tk) => bucketOf(tk) === 'overdue' || bucketOf(tk) === 'today').length;
  const openCountText = openCount === 0 ? t('home.allDoneToday') : openCount === 1 ? t('home.openTodaySingle') : t('home.openTodayPlural', { n: openCount });
  const inboxChipText = inboxCount === 1 ? t('home.inboxSingle') : t('home.inboxPlural', { n: inboxCount });

  const inboxNotes = own
    .filter((n) => splitPath(n.path).folder === INBOX_FOLDER)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const dateTitle = new Date().toLocaleDateString(locale(lang), { weekday: 'long', day: 'numeric', month: 'long' });
  // Phones: the short month keeps the date on one line
  const dateTitleShort = new Date().toLocaleDateString(locale(lang), { weekday: 'long', day: 'numeric', month: 'short' });
  const overdueCount = tasks.filter((tk) => bucketOf(tk) === 'overdue').length;
  const todayCount = tasks.filter((tk) => bucketOf(tk) === 'today').length;
  const when = (ts: number) =>
    new Date(ts).toDateString() === new Date().toDateString()
      ? new Date(ts).toLocaleTimeString(locale(lang), { hour: '2-digit', minute: '2-digit' })
      : new Date(ts).toLocaleDateString(locale(lang), { day: 'numeric', month: 'short' });

  const layoutSwitch = (
    <>
      {tasks.length > 0 && layout === 'list' && (
        <button
          className="btn-icon h-7 w-7"
          aria-pressed={compact}
          onClick={() => setCompact(!compact)}
          title={compact ? t('home.viewNormalTitle') : t('home.viewCompactTitle')}
          aria-label={compact ? t('home.viewNormal') : t('home.viewCompact')}
        >
          {compact ? <List size={16} /> : <AlignJustify size={16} />}
        </button>
      )}
      <div role="group" aria-label={t('home.layoutAria')} className="segmented !h-7 phone:!hidden">
        {(
          [
            ['list', ListChecks, 'home.layoutList'],
            ['kanban', Kanban, 'home.layoutKanban'],
          ] as const
        ).map(([id, Icon, key]) => (
          <button key={id} type="button" aria-pressed={layout === id} title={t(key)} onClick={() => setLayout(id)} aria-label={t(key)} className="!px-2">
            <Icon size={15} />
          </button>
        ))}
      </div>
    </>
  );

  const tasksEntry: HomeWidgetEntry = {
    key: 'tasks',
    weight: 2.2,
    node: (
      <HomeBox
        key="tasks"
        icon={ListChecks}
        labelId="home-tasks-heading"
        label={t('home.tasksTitle')}
        aside={
          <>
            <button type="button" className="btn-text !h-7 !px-2 text-label-m" onClick={() => navigate('/tasks')} title={t('tasks.allTitle')}>
              <span className="hidden sm:inline">{t('tasks.allBtn')}</span> <ArrowRight size={14} />
            </button>
            {layoutSwitch}
          </>
        }
      >
        <TaskQuickAdd />
        {layout === 'kanban' ? (
          <div className="p-3">
            <TaskKanban tasks={allTasks} />
          </div>
        ) : (
          <div className="pb-1">
            <TaskBuckets tasks={tasks} compact={compact} />
            {tasks.length === 0 && <p className="px-3.5 py-4 text-body-m text-muted">{t('home.allDoneToday')}</p>}
            {undated > 0 && (
              <button type="button" className="btn-text mx-2 my-1.5" onClick={() => navigate('/tasks')}>
                {t('tasks.undatedLink', { n: undated })} <ArrowRight size={14} />
              </button>
            )}
          </div>
        )}
      </HomeBox>
    ),
  };

  const secondary: HomeWidgetEntry[] = [
    // Merge requests waiting for the person (cockpit with a GitLab connection; the box hides itself without one)
    ...(features.cockpit.enabled && !vault.standalone ? [{ key: 'mrs', weight: 1.4, node: <HomeMergeRequests key="mrs" /> }] : []),
    {
      key: 'week',
      weight: 1.1,
      node: (
        <HomeBox key="week" icon={CalendarDays} labelId="home-week-heading" label={t('home.weekTitle')} aside={<span className="font-mono text-[11px]">{t('home.weekShort', { n: isoWeek(new Date()) })}</span>}>
          <div className="pb-2">
            <WeekStrip tasks={tasks} />
          </div>
        </HomeBox>
      ),
    },
    ...(inboxNotes.length > 0
      ? [
          {
            key: 'inbox',
            weight: 1.2,
            node: (
              <HomeBox
                key="inbox"
                icon={Inbox}
                labelId="home-inbox-heading"
                label={t('nav.inbox')}
                aside={
                  <span title={t('home.inboxChipTitle')} className={`pill ${inboxZero ? 'bg-amber-bg text-amber-hi' : 'bg-raised text-soft'}`}>
                    {inboxChipText}
                  </span>
                }
              >
                <ul>
                  {inboxNotes.slice(0, 4).map((n) => (
                    <li key={n.id} className="flex items-center gap-3 border-b border-line px-3.5 py-2 last:border-b-0">
                      <button type="button" className="min-w-0 flex-1 text-left outline-none focus-visible:underline" onClick={() => navigate(`/n/${n.id}`)}>
                        <span className="block truncate text-body-m text-text">{projectTitleOfMeta(n.path, n.meta, roleConfig)}</span>
                        <span className="block font-mono text-[11px] text-muted">{when(n.updatedAt)}</span>
                      </button>
                      <button type="button" className="chip shrink-0" onClick={() => navigate('/inbox')}>
                        {t('home.inboxSortIn')}
                      </button>
                    </li>
                  ))}
                </ul>
                {inboxNotes.length > 4 && (
                  <button type="button" className="btn-text mx-2 my-1.5" onClick={() => navigate('/inbox')}>
                    {t('home.inboxMore', { n: inboxNotes.length })} <ArrowRight size={14} />
                  </button>
                )}
              </HomeBox>
            ),
          },
        ]
      : []),
    ...(vault.features().habits.enabled && habitsList.length > 0
      ? [
          {
            key: 'habits',
            weight: 0.7,
            node: (
              <HomeBox
                key="habits"
                icon={Flame}
                labelId="home-habits-heading"
                label={t('habits.title')}
                aside={
                  <button type="button" className="btn-text !h-7 !px-2 text-label-m" onClick={() => navigate('/habits')} title={t('habits.open')} aria-label={t('habits.open')}>
                    <span className="hidden sm:inline">{t('habits.open')}</span> <ArrowRight size={14} />
                  </button>
                }
              >
                <HabitsToday />
              </HomeBox>
            ),
          },
        ]
      : []),
    ...(features.heatmap.enabled
      ? [
          {
            key: 'heatmap',
            weight: 1.3,
            node: (
              <ActivityHeatmap
                key="heatmap"
                renderBox={({ badge, controls, body }) => (
                  <HomeBox
                    icon={Activity}
                    labelId="home-heatmap-heading"
                    label={t('heatmap.title')}
                    subtitle={<span className="hidden shrink-0 font-mono text-[11px] text-muted sm:inline">· {badge}</span>}
                    aside={controls}
                  >
                    {body}
                  </HomeBox>
                )}
              />
            ),
          },
        ]
      : []),
    ...(features.minigame.enabled
      ? [
          {
            key: 'minigame',
            weight: 1.6,
            node: (
              <HomeBox
                key="minigame"
                icon={Gamepad}
                labelId="home-minigame-heading"
                label={t('minigame.title')}
                aside={best > 0 ? <span className="pill bg-raised font-mono text-soft">{t('minigame.bestPill', { n: best })}</span> : undefined}
              >
                <div className="overflow-hidden rounded-b-lg">
                  <FlightGame onBest={setBest} />
                </div>
              </HomeBox>
            ),
          },
        ]
      : []),
    ...(features.para.enabled
      ? [
          {
            key: 'projects',
            weight: 1.5,
            node: (
              <HomeBox
                key="projects"
                icon={Briefcase}
                labelId="home-projects-heading"
                label={t('home.projectsTitle')}
                aside={
                  <button className="edit-only btn-text !h-7 !px-2 text-label-m" onClick={() => openDialog({ kind: 'note', folder: features.para.folders.projects })}>
                    <Plus size={14} /> {t('home.addProject')}
                  </button>
                }
              >
                {projects.length === 0 ? (
                  <div className="empty-sheet m-3 rounded-lg border border-dashed border-line2 px-4 py-5 text-center">
                    <p className="font-display text-[17px] text-text">{t('home.noProjectsYet')}</p>
                    <p className="mt-1 text-body-s text-muted">{t('home.noProjectsHint', { folder: features.para.folders.projects })}</p>
                  </div>
                ) : (
                  <ul className="stagger grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
                    {projects.map((p) => {
                      const total = p.openTasks + p.doneTasks;
                      const share = total ? Math.round((p.doneTasks / total) * 100) : 0;
                      return (
                        <li key={p.id} className="min-w-0">
                          <button
                            onClick={() => navigate(`/n/${p.id}`)}
                            className="card flex h-full w-full min-w-0 flex-col gap-2.5 px-3.5 py-3 text-left outline-none transition-colors hover:border-line2 focus-visible:ring-2 focus-visible:ring-acc"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span aria-hidden className="para-dot !mx-0" data-role="projects" />
                              <span className="truncate text-body-m font-semibold text-strong">{p.title}</span>
                              {p.status === 'pausiert' && <span className="pill bg-amber-bg text-amber-hi">{t('home.statusPaused')}</span>}
                            </span>
                            {total > 0 && (
                              <span
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={share}
                                aria-label={t('home.projectProgress', { done: p.doneTasks, total })}
                                className="block h-1 overflow-hidden rounded-full bg-line"
                              >
                                <span className="block h-full rounded-full bg-acc" style={{ width: `${share}%` }} />
                              </span>
                            )}
                            <span className="flex flex-wrap items-center justify-between gap-1.5 font-mono text-[11px] text-muted">
                              {p.openTasks ? <span>{t('home.projectOpenTasks', { n: p.openTasks })}</span> : <span className="text-amber">{t('home.projectNoNextStep')}</span>}
                              {p.nextDue && (
                                <span className={p.nextDue < todayStr ? 'text-red' : p.nextDue === todayStr ? 'text-amber' : 'text-violet'}>{formatDue(p.nextDue)}</span>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </HomeBox>
            ),
          },
        ]
      : []),
    {
      key: 'recent',
      weight: 1.4,
      node: (
        <HomeBox key="recent" icon={Clock} labelId="home-recent-heading" label={t('home.recentTitle')}>
          {recent.length === 0 ? (
            <p className="px-3.5 py-4 text-body-s text-muted">{t('home.noNotesYet')}</p>
          ) : (
            <table className="w-full table-fixed border-collapse text-body-m">
              <tbody>
                {recent.map((n) => {
                  const { folder } = splitPath(n.path);
                  return (
                    <tr key={n.id} className="cursor-pointer border-b border-line last:border-b-0 hover:bg-raised/60" onClick={() => navigate(`/n/${n.id}`)}>
                      <td className="truncate px-3.5 py-2">
                        <a href={`/n/${n.id}`} onClick={(e) => e.preventDefault()} className="text-text no-underline outline-none focus-visible:underline">
                          {projectTitleOfMeta(n.path, n.meta, roleConfig)}
                        </a>
                      </td>
                      <td className="hidden truncate px-3 py-2 text-muted sm:table-cell">{n.group ? vault.groups.find((g) => g.id === n.group)?.name ?? '' : folder.replace(/\//g, ' / ')}</td>
                      <td className="w-24 whitespace-nowrap px-3.5 py-2 text-right font-mono text-[11.5px] text-muted">{when(n.updatedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </HomeBox>
      ),
    },
  ];

  // Boxes of the plugins that are on come after Kladde's own; the account's layout setting hides and orders all
  const pluginEntries: HomeWidgetEntry[] = visiblePluginHomeWidgets(lang).map((item) => {
    const labelId = `home-${item.key.replace(/:/g, '-')}-heading`;
    return {
      key: item.key,
      weight: item.weight,
      wide: item.widget.wide === true,
      node: (
        <HomeBox key={item.key} icon={item.Icon} labelId={labelId} label={item.label} href={item.href}>
          <PluginHomeContent item={item} compact={phone} />
        </HomeBox>
      ),
    };
  });
  const settings = quickLinkSettings();
  const links = quickLinkSources(lang, true).filter((source) => !settings.hiddenSources.includes(source.key)).flatMap((source) =>
    source.links.flatMap((link) => {
      const key = `${source.key}:${link.id}`;
      return settings.hiddenLinks.includes(key) ? [] : [{ ...link, key, source: source.key === 'personal' ? undefined : source.name }];
    })
  );
  const quickLinksEntry: HomeWidgetEntry = {
    key: 'quick-links',
    weight: 1.1,
    wide: true,
    node: (
      <HomeBox icon={Link2} label={t('quickLinks.title')} labelId="home-quick-links-heading" aside={
        <button type="button" className="btn-icon h-7 w-7" aria-label={t('quickLinks.manage')} title={t('quickLinks.manage')} onClick={() => navigate('/settings/home#quick-links-settings')}>
          <Pencil size={15} />
        </button>
      }>
        <QuickLinks links={links} />
      </HomeBox>
    ),
  };
  const homeLayout = vault.homeLayout();
  const arranged = arrangeHome([quickLinksEntry, tasksEntry, ...secondary, ...pluginEntries], homeLayout);
  const rows = homeRows(arranged, homeLayout, !twoColumns);

  return (
    <div>
      <PageHeader
        display
        title={
          <>
            <span className="capitalize phone:hidden">{dateTitle}</span>
            <span className="hidden capitalize phone:inline">{dateTitleShort}</span>
          </>
        }
        subtitle={
          <>
            <span className="font-mono text-[12px] text-soft">{t('home.weekShort', { n: isoWeek(new Date()) })}</span> · {openCountText}
          </>
        }
        actions={
          <>
            {reviewDue() && (
              <button className="btn-outlined" onClick={() => navigate('/review')}>
                <CalendarCheck size={16} /> {t('home.reviewDueChip')}
              </button>
            )}
            {showDailyBtn && (
              <button type="button" className="btn-tonal phone:!hidden" title={t('daily.todayBtn')} onClick={() => void vault.openDailyNote().then((n) => navigate(`/n/${n.id}`))}>
                <CalendarDays size={16} /> {t('home.dailyOpenShort')}
                <kbd className="kbd hidden nav:inline">⇧⌘D</kbd>
              </button>
            )}
            {/* The page's one filled button (desktop; phones have the capture button above the navigation bar) */}
            <button type="button" className="edit-only btn-primary hidden nav:inline-flex" title={t('nav.capture')} onClick={openCapture}>
              <Pencil size={16} /> {t('nav.captureShort')}
              <kbd className="kbd !border-on-acc/35 !bg-transparent !text-on-acc">⇧⌘E</kbd>
            </button>
          </>
        }
      >
        {/* Phones: what needs attention as chips instead of a tall header; a tap leads to the list */}
        <div className="mt-3 hidden flex-wrap gap-1.5 phone:flex">
          {overdueCount > 0 && (
            <button type="button" className="chip !border-red-bg bg-red-bg text-red" onClick={() => navigate('/tasks')}>
              {t('home.bucketOverdue')} <span className="font-mono text-[11.5px]">{overdueCount}</span>
            </button>
          )}
          <button type="button" className="chip" onClick={() => navigate('/tasks')}>
            {t('home.bucketToday')} <span className="font-mono text-[11.5px]">{todayCount}</span>
          </button>
          {inboxCount > 0 && (
            <button type="button" className="chip" onClick={() => navigate('/inbox')}>
              {t('nav.inbox')} <span className="font-mono text-[11.5px]">{inboxCount}</span>
            </button>
          )}
        </div>
      </PageHeader>
      <PageBody className="flex flex-col gap-6 pb-24">
        {arranged.length === 0 ? (
          <p className="text-body-m text-muted lg:col-span-2">
            {t('home.allHidden')}{' '}
            <a href="/settings/home" className="underline" onClick={(e) => { e.preventDefault(); navigate('/settings/home'); }}>
              {t('home.allHiddenLink')}
            </a>
          </p>
        ) : (
          rows.map((row) => (
            <div key={row.key} className={row.columns.length === 2 ? 'grid grid-cols-2 items-start gap-6' : 'min-w-0'}>
              {row.columns.map((column, i) => <div key={i} className="flex min-w-0 flex-col gap-6">{column.map((entry) => <div key={entry.key} className="min-w-0">{entry.node}</div>)}</div>)}
            </div>
          ))
        )}
      </PageBody>
    </div>
  );
}
