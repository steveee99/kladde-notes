import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountExportView } from './views/AccountExport';
import { applyAccentOf } from './lib/accent';
import { openNoteLink } from './lib/panes';
import { SplitContent } from './views/SplitView';
import { NoteView } from './views/NoteView';
import { INBOX_FOLDER, isHiddenPath, Me, projectTitleOfMeta, runQuery, splitPath, ZETTEL_ID_PATTERN, type AutoLinkCandidate } from '@kladde/shared';
import { api, ApiError, uploadFile } from './lib/api';
import { PaneRouteContext, match, navigate, usePath, useSearch } from './lib/router';
import { loadRemoteEmbed } from './data/remoteNotes';
import { loadGitlabCard, onRemoteHosts, remoteHosts } from './data/gitlabCards';
import { variablesOfNote } from './data/variables';
import { useVault, vault } from './data/vault';
import type { LocalNote } from './data/db';
import { onlineQueries } from './data/onlineQueries';
import { uploads } from './data/uploads';
import { recordVoice } from './views/VoiceRecorder';
import { getLang, t } from './lib/i18n';
import { editorHost, type UploadedFile } from './editor/host';
import { openDialog } from './lib/dialogs';
import { isReadOnly } from './lib/readOnly';
import { Invite, LinkDevice, Login } from './views/Auth';
import { PublicNote } from './views/Public';
import { PublicSite } from './views/PublicSite';
import { Shell } from './views/Shell';
import { HomeView } from './views/Home';
import { NoteList } from './views/NoteList';
import { GroupManageView, GroupView, GroupsView } from './views/Groups';
import { InboxView } from './views/Inbox';
import { GraphView } from './views/Graph';
import { ReviewView } from './views/Review';
import { McpSettingsView } from './views/McpSettings';
import { DailyNoteEmptyView } from './views/DailyNoteBar';
import { PeriodicEmptyView } from './views/PeriodicNoteBar';
import { ActivityView } from './views/ActivityView';
import { NotificationsView } from './views/NotificationsView';
import { CalendarView } from './views/ActivityHeatmap';
import { TasksView } from './views/TasksView';
import { isAdminPath, settingsSectionOf } from './lib/settingsRoutes';
import { ProjectsView } from './views/ProjectsView';
import { projectKeys, ticketById } from './data/tickets';
import { mountPluginBlock, pluginBlockFor, pluginSlashBlocks, setPluginUser } from './plugins/registry';

// Pages that are opened now and then load on first use, so the app starts with a smaller bundle (#64).
// The service worker caches them with everything else, so they work offline too.
const SearchView = lazy(() => import('./views/Search').then((m) => ({ default: m.SearchView })));
const SettingsView = lazy(() => import('./views/Settings').then((m) => ({ default: m.SettingsView })));
const ShareCaptureView = lazy(() => import('./views/ShareCapture').then((m) => ({ default: m.ShareCaptureView })));
const TagsView = lazy(() => import('./views/Tags').then((m) => ({ default: m.TagsView })));
const AdminView = lazy(() => import('./views/Admin').then((m) => ({ default: m.AdminView })));
const HomeSettingsView = lazy(() => import('./views/HomeSettings').then((m) => ({ default: m.HomeSettingsView })));
const NoteTypesView = lazy(() => import('./views/NoteTypesView').then((m) => ({ default: m.NoteTypesView })));
const TemplatesView = lazy(() => import('./views/Templates').then((m) => ({ default: m.TemplatesView })));
const ImportSettingsView = lazy(() => import('./views/ImportSettings').then((m) => ({ default: m.ImportSettingsView })));
const HabitsView = lazy(() => import('./views/HabitsView').then((m) => ({ default: m.HabitsView })));
const ProcessesView = lazy(() => import('./views/ProcessesView').then((m) => ({ default: m.ProcessesView })));
const CockpitView = lazy(() => import('./views/CockpitView').then((m) => ({ default: m.CockpitView })));
const JiraTicketPage = lazy(() => import('./views/JiraTicketPage').then((m) => ({ default: m.JiraTicketPage })));
const CockpitBlock = lazy(() => import('./views/CockpitBlock').then((m) => ({ default: m.CockpitBlock })));
const CockpitBlockEditor = lazy(() => import('./views/CockpitBlock').then((m) => ({ default: m.CockpitBlockEditor })));
const WebhookSettingsView = lazy(() => import('./views/WebhookSettings').then((m) => ({ default: m.WebhookSettingsView })));
const CalendarSettingsView = lazy(() => import('./views/CalendarSettings').then((m) => ({ default: m.CalendarSettingsView })));
const NotificationSettingsView = lazy(() => import('./views/NotificationSettings').then((m) => ({ default: m.NotificationSettingsView })));
const OAuthConsent = lazy(() => import('./views/OAuthConsent').then((m) => ({ default: m.OAuthConsent })));
const FilesView = lazy(() => import('./views/Files').then((m) => ({ default: m.FilesView })));
const TrashView = lazy(() => import('./views/Trash').then((m) => ({ default: m.TrashView })));
const ShortcutsSettingsView = lazy(() => import('./views/ShortcutsSettings').then((m) => ({ default: m.ShortcutsSettingsView })));
const ClipRoute = lazy(() => import('./views/ClipRoute').then((m) => ({ default: m.ClipRoute })));
const ConfluenceSettingsView = lazy(() => import('./views/ConfluenceSettings').then((m) => ({ default: m.ConfluenceSettingsView })));
const CredentialsSettingsView = lazy(() => import('./views/CredentialsSettings').then((m) => ({ default: m.CredentialsSettingsView })));
// Pages of build-time plugins (`/p/<id>/…`, docs/PLUGINS.md)
const PluginRoute = lazy(() => import('./plugins/PluginRoute').then((m) => ({ default: m.PluginRoute })));

const ME_KEY = 'kladde_me';

function cachedMe(): Me | null {
  try {
    return JSON.parse(localStorage.getItem(ME_KEY) ?? 'null');
  } catch {
    return null;
  }
}

// Widgets inside the editor reach the app through this bridge
Object.assign(editorHost, {
  openWiki: async (title: string) => {
    const target = vault.findByTitle(title);
    if (target) openNoteLink(target.id);
    else {
      const note = await vault.create(INBOX_FOLDER, title, `# ${title}\n\n`);
      openNoteLink(note.id);
    }
  },
  wikiExists: (title: string, noteId?: string) => {
    if (noteId) {
      const n = vault.get(noteId);
      const hints = n ? vault.linkHints(noteId, n.version) : undefined;
      if (hints && title in hints.resolved) return !!hints.resolved[title];
    }
    return !!vault.findByTitle(title);
  },
  openNote: (id: string) => openNoteLink(id),
  prefetchWiki: (title: string) => {
    const target = vault.findByTitle(title);
    if (target) vault.prefetch(target.id);
  },
  linkPreview: () => vault.features().linkPreview.enabled,
  // ```cockpit blocks: a live widget in its own React root, loaded on first use
  mountCockpit: (el: HTMLElement, src: string, doc: string, scope: Parameters<NonNullable<typeof editorHost.mountCockpit>>[3], onConfigure?: () => void) => {
    const root = createRoot(el);
    root.render(
      <Suspense fallback={null}>
        <CockpitBlock src={src} doc={doc} scope={scope} onConfigure={onConfigure} />
      </Suspense>
    );
    // Not while React renders the editor's parent
    return () => setTimeout(() => root.unmount(), 0);
  },
  cockpitEnabled: () => vault.features().cockpit.enabled && !vault.standalone,
  // Fenced blocks of build-time plugins (docs/PLUGINS.md)
  pluginBlock: (lang: string) => {
    const found = pluginBlockFor(lang);
    return found ? (found.block.height ?? 160) : null;
  },
  mountPluginBlock,
  pluginSlashBlocks: () => pluginSlashBlocks(getLang()),
  // /cockpit and a block's settings: the cockpit's widget editor in its own React root, removed when it closes
  editCockpit: (src: string | null, doc: string, scope: Parameters<typeof editorHost.editCockpit>[2], onSave: (block: string) => void) => {
    const el = document.createElement('div');
    document.body.append(el);
    const root = createRoot(el);
    const close = () =>
      setTimeout(() => {
        root.unmount();
        el.remove();
      }, 0);
    root.render(
      <Suspense fallback={null}>
        <CockpitBlockEditor
          src={src}
          doc={doc}
          scope={scope}
          onClose={close}
          onSave={(block) => {
            close();
            onSave(block);
          }}
        />
      </Suspense>
    );
  },
  // Only through the link index (title, frontmatter id, Zettel id); the vault only holds notes this reader may see
  resolveEmbed: (target: string) => {
    const id = vault.online ? vault.resolveLink(target) : vault.links().resolve(target);
    const note = id ? vault.get(id) : undefined;
    if (!note || note.deleted) return null;
    const full = vault.full(note.id);
    // Online mode: only the catalog entry until the text is loaded (read-only meanwhile)
    if (!full) vault.prefetch(note.id);
    return { id: note.id, title: vault.linkTitleOf(note.id) || target, content: full?.content ?? '', canWrite: note.access !== 'read' && !isReadOnly() && !!full, variables: variablesOfNote(note) };
  },
  loadRemote: loadRemoteEmbed,
  remoteHosts,
  onRemoteHosts,
  loadGitlabCard,
  newRemoteNote: (besideId: string, onCreated: (title: string) => void) => {
    const beside = vault.get(besideId);
    const folder = beside ? splitPath(beside.path).folder : undefined;
    const shared = beside && !beside.group && beside.access !== 'owner' ? vault.sharedFolderOf(beside) : undefined;
    openDialog({ kind: 'remote', onCreated, ...(beside?.group ? { group: beside.group, folder } : shared?.canCreate ? { shared } : beside?.access === 'owner' ? { folder } : {}) });
  },
  runQuery: (src: string) => {
    // Online mode: over every note on the server (the device has the texts of only the notes it loaded)
    if (vault.online) return onlineQueries.get(src);
    try {
      const full = vault.list().map((n) => vault.full(n.id)).filter((n): n is LocalNote => !!n);
      return runQuery(src, full, new Date(), { defaultDue: vault.taskDueResolver() });
    } catch (e) {
      return { error: (e as Error).message };
    }
  },
  loadMoreQuery: (src: string) => {
    if (vault.online) onlineQueries.loadMore(src);
  },
  queryTableView: (src: string) => (vault.online ? onlineQueries.tableView(src) : undefined),
  toggleTask: (id: string, line: number) => void vault.toggleTask(id, line),
  openTask: (id: string, line: number) => openNoteLink(id, `?line=${line + 1}`),
  setFrontmatter: (id: string, updates: Record<string, string | null>) => void vault.setFrontmatter(id, updates),
  noteTitles: () => {
    const rc = vault.roleConfig();
    return vault
      .list()
      .filter((n) => !isHiddenPath(n.path))
      .map((n) => projectTitleOfMeta(n.path, n.meta, rc));
  },
  tags: () => vault.tagCounts(),
  people: (noteId: string) => (vault.features().mentions.enabled ? vault.peopleOf(noteId) : []),
  autoLinkTargets: (excludeId?: string) =>
    vault.online ? autoLinkTargetsOf(excludeId) : vault.links().autoLinkTargets(excludeId),
  autoLinkCandidates: () => autoLinkCandidatesOf(),
  autoLinkIndexStamp: () => vault.getAutoLinkStamp(),
  autoLinkHints: (noteId: string, version?: number) => {
    const v = version ?? vault.get(noteId)?.version;
    return v !== undefined ? vault.linkHints(noteId, v) : undefined;
  },
  noteVersion: (noteId: string) => vault.get(noteId)?.version ?? 0,
  ticketKeys: () => projectKeys(),
  ticket: (id: string) => {
    const tk = ticketById(id);
    return tk ? { noteId: tk.note.id, title: tk.title, status: tk.meta.status, category: tk.category, blocked: tk.blockedBy.length > 0 && tk.category !== 'done' } : null;
  },
  // Offline (or on a network error) the file waits on this device and the note links it as kladde-pending:<id> (#28)
  upload: (file: File) => (vault.standalone ? uploadFile(file) : uploads.upload(file)),
  pendingUrl: (id: string) => uploads.objectUrl(id),
  pickAttachment: (onPick: (file: UploadedFile) => void) => openDialog({ kind: 'attachment', onPick }),
  recordVoice,
});

let candidateCache: { stamp: number; items: AutoLinkCandidate[] } | null = null;

/** Titles and Zettel ids of all notes, built from the catalog once per path/title change (not per call) */
function autoLinkCandidatesOf(excludeId?: string): AutoLinkCandidate[] {
  const stamp = vault.getAutoLinkStamp();
  if (!candidateCache || candidateCache.stamp !== stamp) {
    const items: AutoLinkCandidate[] = [];
    const rc = vault.roleConfig();
    for (const n of vault.list()) {
      if (isHiddenPath(n.path)) continue;
      const { name } = splitPath(n.path);
      const title = projectTitleOfMeta(n.path, n.meta, rc).trim();
      if (title.length >= 2) items.push({ noteId: n.id, name: title, target: title });
      const zettel = ZETTEL_ID_PATTERN.exec(name)?.[1];
      if (zettel && zettel !== title) items.push({ noteId: n.id, name: zettel, target: title });
    }
    candidateCache = { stamp, items };
  }
  return excludeId ? candidateCache.items.filter((c) => c.noteId !== excludeId) : candidateCache.items;
}

function autoLinkTargetsOf(excludeId?: string): { name: string; target: string }[] {
  const seen = new Map<string, { name: string; target: string }>();
  for (const c of autoLinkCandidatesOf(excludeId)) if (!seen.has(c.name.toLowerCase())) seen.set(c.name.toLowerCase(), { name: c.name, target: c.target });
  return [...seen.values()].sort((a, b) => b.name.length - a.name.length);
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function App() {
  const path = usePath();
  const search = useSearch();
  // The account from the last visit shows the app at once (also after an update reload); /auth/me confirms it below
  const [me, setMe] = useState<Me | null | undefined>(() => {
    const cached = cachedMe();
    if (cached) {
      applyAccentOf(cached);
      vault.standalone = !!cached.standalone;
      vault.online = !!cached.online;
      vault.ownOnline = cached.ownOnline ?? !!cached.online;
      vault.defaultOnline = !!cached.defaultOnline;
      vault.defaultFeatures = cached.defaultFeatures ?? {};
      vault.allowedPlugins = cached.plugins;
      vault.actorName = cached.username;
      void vault.open(cached.id);
    }
    return cached ?? undefined;
  });

  const signedIn = useCallback((user: Me) => {
    applyAccentOf(user);
    vault.standalone = !!user.standalone;
    vault.defaultFeatures = user.defaultFeatures ?? {};
    vault.allowedPlugins = user.plugins;
    vault.defaultOnline = !!user.defaultOnline;
    // An open vault reconciles mode changes after flushing its local writes.
    const cached = cachedMe();
    if (cached?.id !== user.id) {
      vault.online = !!user.online;
      vault.ownOnline = user.ownOnline ?? !!user.online;
    }
    // Voice notes: the server transcribes when its admin set up a speech-to-text service
    editorHost.transcribe = user.transcription
      ? (url: string) =>
          api<{ text: string }>(`${url.replace(/^\/api/, '')}/transcribe`, { method: 'POST', json: { lang: getLang() } }).then((r) => r.text)
      : null;
    try {
      localStorage.setItem(ME_KEY, JSON.stringify({ ...user, online: vault.online, ownOnline: vault.ownOnline }));
    } catch {
      // ignore
    }
    setMe(user);
    vault.actorName = user.username;
    void vault.open(user.id);
  }, []);

  const signedOut = useCallback(() => {
    vault.standalone = false;
    vault.defaultFeatures = {};
    vault.allowedPlugins = undefined;
    try {
      localStorage.removeItem(ME_KEY);
    } catch {
      // ignore
    }
    vault.close();
    setMe(null);
  }, []);

  // A click on a reminder opens its note in this window (public/push.js)
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: unknown } | null;
      if (data?.type === 'kladde:navigate' && typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//')) navigate(data.url);
    };
    sw.addEventListener('message', onMessage);
    return () => sw.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    vault.onUnauthorized = signedOut;
    vault.onModeInfo = (mode) => {
      const current = cachedMe();
      if (!current || (current.online === mode.online && current.ownOnline === mode.ownOnline &&
        current.onlineMode === mode.onlineMode && current.defaultOnline === mode.defaultOnline)) return;
      const updated = { ...current, ...mode };
      try {
        localStorage.setItem(ME_KEY, JSON.stringify(updated));
      } catch {
        // The current session can still use the server's settings.
      }
      setMe(updated);
    };
    vault.onBeforeFlush = () => {
      window.dispatchEvent(new CustomEvent('kladde:flush-note'));
      editorHost.flush();
    };
    api<Me>('/auth/me').then(signedIn, (err) => {
      // Offline: keep working with the account and notes stored on this device
      const cached = cachedMe();
      if (!(err instanceof ApiError) && cached) signedIn(cached);
      else signedOut();
    });
  }, [signedIn, signedOut]);

  // Routes without an account
  // Folder websites: /site/<slug>/<path of the note without .md>
  const site = /^\/site\/([^/]+)(?:\/(.*))?$/.exec(path);
  if (site && !me?.standalone) return <PublicSite slug={safeDecode(site[1])} rest={(site[2] ?? '').split('/').map(safeDecode).join('/')} />;
  const pub = match(path, '/s/:token');
  if (pub && !me?.standalone) return <PublicNote token={pub.token} />;
  const invite = match(path, '/invite/:code');
  if (invite && !me?.standalone) return <Invite code={invite.code} onDone={signedIn} />;
  if (path === '/register' && me === null) return <Invite onDone={signedIn} />;
  const link = match(path, '/link/:code');
  if (link && !me?.standalone) return <LinkDevice code={link.code} onDone={signedIn} />;

  if (me === undefined) return <div className="flex h-full items-center justify-center text-on-surface-variant">…</div>;
  if (me === null) return <Login onDone={signedIn} />;
  // An AI assistant asks for access (OAuth): after the login above, without the app around it
  if (path === '/oauth/authorize')
    return (
      <Suspense fallback={<PageLoading />}>
        <OAuthConsent me={me} />
      </Suspense>
    );

  setPluginUser(me);
  const renderPage = (path: string, search: string): React.ReactNode => {
    let page: React.ReactNode;
    const note = match(path, '/n/:id');
    const dailyDate = match(path, '/daily/:date');
    const weekDate = match(path, '/week/:date');
    const monthDate = match(path, '/month/:date');
    const tagRoute = match(path, '/tags/:tag');
    const groupRoute = match(path, '/g/:id') ?? match(path, '/g/:id/:folder');
    const groupManage = match(path, '/groups/:id');
    const jira = match(path, '/jira/:key');
    if (note) page = <NoteView key={note.id} id={note.id} isNew={new URLSearchParams(search).get('new') === '1'} />;
    else if (path === '/daily') page = <DailyNoteEmptyView key="today" />;
    else if (dailyDate) page = <DailyNoteEmptyView key={dailyDate.date} date={dailyDate.date} />;
    else if (weekDate) page = <PeriodicEmptyView key={`w${weekDate.date}`} kind="week" date={weekDate.date} />;
    else if (monthDate) page = <PeriodicEmptyView key={`m${monthDate.date}`} kind="month" date={monthDate.date} />;
    else if (path === '/calendar') page = <CalendarView />;
    else if (path === '/habits') page = <HabitsView />;
    else if (path === '/cockpit' || path.startsWith('/cockpit/')) page = <CockpitView id={match(path, '/cockpit/:id')?.id} />;
    // A Jira ticket opened by a click: a note that is never saved
    else if (jira && /^[A-Z][A-Z0-9_]*-\d+$/.test(jira.key)) page = <JiraTicketPage key={path} ticketKey={jira.key} />;
    else if (path === '/processes' || path.startsWith('/processes/')) page = <ProcessesView path={path} />;
    else if (path.startsWith('/p/')) page = <PluginRoute path={path} />;
    else if (path === '/notifications' && !me.standalone) page = <NotificationsView />;
    else if (path === '/activity' && !me.standalone) {
      const q = new URLSearchParams(search);
      const group = q.get('group');
      page = group ? <ActivityView key={`g${group}`} scope={{ group }} /> : <ActivityView key={search} scope={{ owner: q.get('owner') ?? '', folder: q.get('folder') ?? '' }} />;
    }
    else if (path === '/inbox' || path === `/f/${encodeURIComponent(INBOX_FOLDER)}`) page = <InboxView />;
    // "Share → Kladde" from another app (PWA share target)
    else if (path === '/share') page = <ShareCaptureView key={search} />;
    // The web clipper bookmarklet: opens the clip dialog for the page it came from
    else if (path === '/clip') page = <ClipRoute key={search} />;
    else if (path === '/tasks') page = <TasksView />;
    else if (path === '/projects') page = <ProjectsView />;
    else if (path === '/graph') page = <GraphView />;
    else if (path === '/tags') page = <TagsView />;
    else if (tagRoute) page = <TagsView key={tagRoute.tag} tag={tagRoute.tag} />;
    else if (path === '/review') page = <ReviewView />;
    else if (path.startsWith('/f/')) page = <NoteList key={path} mode="folder" folder={decodeURIComponent(path.slice(3))} />;
    else if (path === '/notes') page = <NoteList mode="all" />;
    else if (path === '/shared' && !me.standalone) page = <NoteList mode="shared" />;
    else if (path === '/groups' && !me.standalone) page = <GroupsView />;
    else if (groupManage && !me.standalone) page = <GroupManageView key={path} groupId={groupManage.id} onMe={signedIn} />;
    else if (groupRoute && !me.standalone) page = <GroupView key={path} groupId={groupRoute.id} folder={groupRoute.folder ?? ''} />;
    else if (path === '/search') {
      const id = new URLSearchParams(search).get('saved');
      page = id ? <SavedSearchPage key={id} id={id} /> : <SearchView />;
    }
    else if (isAdminPath(path) && !me.standalone) page = <AdminView me={me} />;
    else if (path === '/settings/home') page = <HomeSettingsView />;
    else if (path === '/settings/types') page = <NoteTypesView />;
    else if (path === '/settings/templates') page = <TemplatesView />;
    else if (path === '/settings/export') page = <AccountExportView />;
    else if (path === '/settings/mcp') page = <McpSettingsView />;
    else if (path === '/settings/credentials' && !me.standalone) page = <CredentialsSettingsView />;
    else if (path === '/settings/confluence') page = <ConfluenceSettingsView />;
    else if (path === '/settings/import' && !me.standalone) page = <ImportSettingsView />;
    else if (path === '/settings/calendar' && !me.standalone) page = <CalendarSettingsView />;
    else if (path === '/settings/webhooks' && !me.standalone) page = <WebhookSettingsView />;
    else if (path === '/settings/shortcuts' && !me.standalone) page = <ShortcutsSettingsView />;
    else if (path === '/settings/notifications' && !me.standalone) page = <NotificationSettingsView />;
    else if (path === '/files' || path === '/settings/files') page = <FilesView />;
    else if (path === '/trash' || path === '/settings/trash') page = <TrashView />;
    else if (settingsSectionOf(path))
      page = (
        <SettingsView
          section={settingsSectionOf(path)}
          me={me}
          onMe={signedIn}
          onLogout={async () => {
            await api('/auth/logout', { method: 'POST', json: {} }).catch(() => {});
            signedOut();
            navigate('/', true);
          }}
        />
      );
    else page = <HomeView />;
    return page;
  };

  const renderSideRoute = (href: string) => {
    const url = new URL(href, location.origin);
    const route = { path: url.pathname, search: url.search };
    return <PaneRouteContext.Provider key={href} value={route}>{renderPage(route.path, route.search)}</PaneRouteContext.Provider>;
  };

  const page = renderPage(path, search);
  const mainNote = match(path, '/n/:id');
  const content = mainNote || path === '/'
    ? <SplitContent mainId={mainNote?.id} renderRoute={renderSideRoute}>{page}</SplitContent>
    : page;

  return (
    <Shell me={me} isAdmin={!me.standalone && me.isAdmin}>
      <Suspense fallback={<PageLoading />}>{content}</Suspense>
    </Shell>
  );
}

function SavedSearchPage({ id }: { id: string }) {
  useVault();
  const saved = vault.savedSearches().find((item) => item.id === id);
  if (!saved) return <p className="p-5 text-body-m text-muted">{t('quickLinks.missingSearch')}</p>;
  if (saved.kind === 'tasks') return <TasksView filters={saved.filters ?? {}} />;
  return <SearchView initialQuery={saved.q} />;
}

/** Shown for a moment while a page loads on first use */
function PageLoading() {
  return <div className="py-16 text-center text-on-surface-variant" role="status" aria-label="…" />;
}
