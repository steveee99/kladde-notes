import { Component, Suspense, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { noteMeta, normalizeQuickLinks, splitPath, type CockpitPluginViewDef, type FeatureSettings, type Me } from '@kladde/shared';
import { KladdeHostContext, localize, PluginRequestError, type KladdeHost, type PluginBlock, type PluginClientNote, type PluginCockpitView, type PluginHomeWidget, type PluginIconProps, type PluginInspectorPanel, type PluginQuickLink } from '@kladde/plugin-api/client';
import { api, ApiError } from '../lib/api';
import { getLang, tl, type Lang } from '../lib/i18n';
import type { Icon, IconProps } from '../lib/icons';
import { openNoteLink } from '../lib/panes';
import { match, navigate } from '../lib/router';
import { showToast } from '../lib/toast';
import { isLocalNote, useVault, vault } from '../data/vault';
import type { CatalogNote, LocalNote } from '../data/db';
import { DEMO } from '../demo/demoApi';
import { PageBody, PageHeader, Panel } from '../views/PageHeader';
import { Switch } from '../views/Switch';
import { installedPlugins } from './installed';
import { Badge, Bars, Count, Empty, Line, Loading, Pie, Segments, Trend } from './PluginCharts';
import { useCockpitSource, viewDefOf } from './PluginCockpit';
import { PluginTable } from './PluginTable';
import type { InstalledClientPlugin } from './types';

// The plugins `npm run plugins` built into this app (docs/PLUGINS.md); tests replace them
let plugins: InstalledClientPlugin[] = installedPlugins;

/** Replaces the installed plugins (tests) */
export function setInstalledPlugins(list: InstalledClientPlugin[]): void {
  plugins = list;
  hosts.clear();
}

/** Every plugin of this build (none in the browser-only demo, which has no server for their routes) */
/** The plugins of this build the account may use (admins: all; Settings → Administration → Permissions) */
export function allPlugins(): InstalledClientPlugin[] {
  if (DEMO) return [];
  const allowed = vault.allowedPlugins;
  return plugins.filter((p) => p.id === p.plugin.id && (!allowed || allowed.includes(p.plugin.id)));
}

/** Every plugin of this build, also those the account may not use (the admin area's permissions) */
export function buildPlugins(): InstalledClientPlugin[] {
  return DEMO ? [] : plugins.filter((p) => p.id === p.plugin.id);
}

/** A plugin of this build by its id */
export function pluginById(id: string): InstalledClientPlugin | undefined {
  return allPlugins().find((p) => p.plugin.id === id);
}

/** A plugin of this build by its id, also when the account may not use it */
export function buildPluginById(id: string): InstalledClientPlugin | undefined {
  return buildPlugins().find((p) => p.plugin.id === id);
}

export function isPluginEnabled(entry: InstalledClientPlugin, features: FeatureSettings = vault.features()): boolean {
  return features.plugins[entry.plugin.id] ?? vault.defaultFeatures[`plugin:${entry.plugin.id}`] ?? entry.defaultEnabled;
}

/** The plugins the user switched on */
export function enabledPlugins(features: FeatureSettings = vault.features()): InstalledClientPlugin[] {
  return allPlugins().filter((p) => isPluginEnabled(p, features));
}

/** Switches a plugin for this account; synced right away, because the server checks the switch on every request */
export async function setPluginEnabled(id: string, on: boolean): Promise<void> {
  const f = vault.features();
  await vault.updateFeatures({ ...f, plugins: { ...f.plugins, [id]: on } });
  void vault.sync().catch(() => {});
}

/** Whether the server refused a plugin request because the user's switch has not reached it yet */
const notYetOn = (err: unknown) => err instanceof ApiError && err.status === 403 && (err.data as { code?: string } | null)?.code === 'plugin_disabled';

/** App path of a plugin page */
export function pluginHref(id: string, sub = ''): string {
  const clean = sub && !sub.startsWith('/') ? `/${sub}` : sub;
  return `/p/${id}${clean === '/' ? '' : clean}`;
}

/** The plugin and page of an app path `/p/<id>/…`; `page` is null when the plugin has no page there */
export function resolvePluginPath(path: string) {
  const m = /^\/p\/([a-z0-9-]+)(\/.*)?$/.exec(path);
  if (!m) return null;
  const entry = allPlugins().find((p) => p.plugin.id === m[1]);
  if (!entry) return null;
  const sub = (m[2] ?? '').replace(/\/+$/, '');
  for (const page of entry.plugin.pages) {
    const pattern = page.path.replace(/\/+$/, '');
    const params = pattern === '' ? (sub === '' ? {} : null) : match(sub, pattern.startsWith('/') ? pattern : `/${pattern}`);
    if (params) return { entry, page, params, sub };
  }
  return { entry, page: null, params: {}, sub };
}

// Plugin icons as the app's icon type (NavItem, command palette); one adapter per component
const adapters = new WeakMap<ComponentType<PluginIconProps>, Icon>();
export function appIcon(PluginIconComponent: ComponentType<PluginIconProps>): Icon {
  let adapted = adapters.get(PluginIconComponent);
  if (!adapted) {
    adapted = ({ size, className, filled }: IconProps) => <PluginIconComponent size={size} className={className} filled={filled} />;
    adapters.set(PluginIconComponent, adapted);
  }
  return adapted;
}

/** Navigation destinations of the plugins that are on */
export function pluginNavItems(lang: Lang = getLang()): { key: string; to: string; label: string; Icon: Icon; bottomBar: boolean }[] {
  return enabledPlugins().flatMap((p) =>
    (p.plugin.nav ?? []).map((n, i) => ({
      key: `${p.plugin.id}-${i}`,
      to: pluginHref(p.plugin.id, n.path),
      label: localize(n.label, lang),
      Icon: appIcon(n.icon ?? p.plugin.icon),
      bottomBar: !!n.bottomBar,
    }))
  );
}

/** Command palette entries of the plugins that are on: one per destination and their own commands */
export function pluginCommands(lang: Lang = getLang()): { id: string; label: string; icon: ReactNode; keywords?: string; run: () => void }[] {
  return enabledPlugins().flatMap((p) => {
    const PluginIconComponent = p.plugin.icon;
    const icon = <PluginIconComponent size={16} />;
    const host = hostFor(p);
    return [
      ...(p.plugin.nav ?? []).map((n, i) => ({ id: `plugin-${p.plugin.id}-nav-${i}`, label: localize(n.label, lang), icon, keywords: localize(p.plugin.name, lang), run: () => navigate(pluginHref(p.plugin.id, n.path)) })),
      ...(p.plugin.commands ?? []).map((c) => ({
        id: `plugin-${p.plugin.id}-${c.id}`,
        label: localize(c.label, lang),
        icon,
        keywords: [localize(p.plugin.name, lang), c.keywords].filter(Boolean).join(' '),
        run: () => (c.run ? c.run(host) : navigate(pluginHref(p.plugin.id, c.path))),
      })),
    ];
  });
}

// ------------------------------------------------------------------ editor blocks

/** A block's info string must be the plugin's id or start with `<id>-`: plugins never take each other's (or Kladde's) */
const ownLang = (id: string, lang: string) => (lang === id || lang.startsWith(`${id}-`)) && /^[a-z0-9-]+$/.test(lang);

/** The block of an enabled plugin that renders ```` ```<lang> ```` */
export function pluginBlockFor(lang: string, features?: FeatureSettings): { entry: InstalledClientPlugin; block: PluginBlock } | null {
  if (!lang) return null;
  for (const entry of enabledPlugins(features)) {
    const block = entry.plugin.blocks?.find((b) => b.lang === lang && ownLang(entry.plugin.id, b.lang));
    if (block) return { entry, block };
  }
  return null;
}

/** Slash menu entries for the blocks of the plugins that are on */
export function pluginSlashBlocks(lang: Lang = getLang()): { label: string; detail: string; keywords: string; template: string }[] {
  return enabledPlugins().flatMap((entry) =>
    (entry.plugin.blocks ?? [])
      .filter((b) => ownLang(entry.plugin.id, b.lang))
      .map((b) => ({
        label: localize(b.label, lang),
        detail: b.lang,
        keywords: [entry.plugin.id, localize(entry.plugin.name, lang), b.keywords].filter(Boolean).join(' ').toLowerCase(),
        template: `\`\`\`${b.lang}\n${b.template ? b.template.replace(/\n?$/, '\n') : ''}\`\`\``,
      }))
  );
}

/**
 * Mounts a plugin block into the editor's frame `el` (its own React root with the plugin's host and error
 * boundary); returns the unmount
 */
export function mountPluginBlock(el: HTMLElement, lang: string, props: { source: string; noteId: string; setSource?: (next: string) => void }): () => void {
  const found = pluginBlockFor(lang);
  if (!found) return () => {};
  const { entry, block } = found;
  const Block = block.component;
  const root = createRoot(el);
  root.render(
    <WithPluginHost entry={entry}>
      <Suspense fallback={null}>
        <Block source={props.source} lang={lang} noteId={props.noteId} setSource={props.setSource} />
      </Suspense>
    </WithPluginHost>
  );
  // Not while React renders the editor's parent
  return () => setTimeout(() => root.unmount(), 0);
}

// ------------------------------------------------------------------ inspector panels

/** A plugin's tab in a note's inspector, ready for `NoteInspectorPane` */
export interface PluginInspectorTab {
  /** `plugin:<plugin id>:<panel id>`, also the remembered tab */
  key: `plugin:${string}`;
  entry: InstalledClientPlugin;
  panel: PluginInspectorPanel;
  label: string;
  Icon: Icon;
  count?: number;
  note: PluginClientNote;
}

const panelId = /^[a-z0-9-]{1,32}$/;

/** Calls a plugin's function; an error counts as "no" and is logged once per call site */
function guarded<T>(entry: InstalledClientPlugin, what: string, run: () => T, fallback: T): T {
  try {
    return run();
  } catch (err) {
    console.error(`Plugin ${entry.plugin.id} (${what}):`, err);
    return fallback;
  }
}

/** The inspector tabs of the plugins that are on, for an open (fully loaded) note */
export function pluginInspectorTabs(note: LocalNote, lang: Lang = getLang(), features?: FeatureSettings): PluginInspectorTab[] {
  if (note.partial || note.deleted) return [];
  const plain = toNote(note);
  const seen = new Set<string>();
  return enabledPlugins(features).flatMap((entry) =>
    (entry.plugin.inspector ?? []).flatMap((panel): PluginInspectorTab[] => {
      const key = `plugin:${entry.plugin.id}:${panel.id}` as const;
      if (!panelId.test(panel.id) || seen.has(key)) return [];
      if (panel.types?.length && !(plain.type && panel.types.includes(plain.type))) return [];
      if (panel.when && !guarded(entry, `inspector ${panel.id}`, () => panel.when!(plain) === true, false)) return [];
      seen.add(key);
      const count = panel.count ? guarded(entry, `inspector ${panel.id}`, () => panel.count!(plain), undefined) : undefined;
      return [
        {
          key,
          entry,
          panel,
          label: localize(panel.label, lang),
          Icon: appIcon(panel.icon ?? entry.plugin.icon),
          ...(typeof count === 'number' && Number.isFinite(count) && count > 0 ? { count: Math.floor(count) } : {}),
          note: plain,
        },
      ];
    })
  );
}

/** Renders a plugin's inspector panel with its host and error boundary */
export function PluginInspectorContent({ tab, canEdit }: { tab: PluginInspectorTab; canEdit: boolean }) {
  const Panel = tab.panel.component;
  return (
    <WithPluginHost entry={tab.entry}>
      <Suspense fallback={null}>
        <Panel note={tab.note} canEdit={canEdit && tab.note.access !== 'read'} />
      </Suspense>
    </WithPluginHost>
  );
}

// ------------------------------------------------------------------ home screen boxes

/** A plugin's box on the home screen, ready for `Home` */
export interface PluginHomeEntry {
  /** `plugin:<plugin id>:<box id>`, also the key in the home layout setting */
  key: `plugin:${string}:${string}`;
  entry: InstalledClientPlugin;
  widget: PluginHomeWidget;
  label: string;
  Icon: Icon;
  weight: number;
  href?: string;
}

/** The home boxes of the plugins that are on and want to show now */
export function pluginHomeWidgets(lang: Lang = getLang(), features?: FeatureSettings): PluginHomeEntry[] {
  const seen = new Set<string>();
  return enabledPlugins(features).flatMap((entry) =>
    (entry.plugin.home ?? []).flatMap((widget): PluginHomeEntry[] => {
      const key = `plugin:${entry.plugin.id}:${widget.id}` as const;
      if (!panelId.test(widget.id) || seen.has(key) || typeof widget.component !== 'function' && typeof widget.component !== 'object') return [];
      seen.add(key);
      return [{ key, entry, widget, label: localize(widget.label, lang), Icon: appIcon(widget.icon ?? entry.plugin.icon), weight: 1, href: undefined }];
    })
  );
}

/** Home boxes that show now: `when` passed, weight and link checked */
export function visiblePluginHomeWidgets(lang: Lang = getLang(), features?: FeatureSettings): PluginHomeEntry[] {
  return pluginHomeWidgets(lang, features)
    .filter((item) => !item.widget.when || guarded(item.entry, `home ${item.widget.id}`, () => item.widget.when!(hostFor(item.entry)) === true, false))
    .map((item) => {
      const w = item.widget;
      const weight = typeof w.weight === 'number' && Number.isFinite(w.weight) ? Math.min(4, Math.max(0.3, w.weight)) : 1;
      const own = pluginHref(item.entry.plugin.id);
      const href = typeof w.href === 'string' && (w.href === own || w.href.startsWith(`${own}/`) || /^\/n\/[A-Za-z0-9_-]+$/.test(w.href)) ? w.href : undefined;
      return { ...item, weight, ...(href ? { href } : {}) };
    });
}

export function pluginQuickLinkSources(lang: Lang, checkVisibility: boolean) {
  return enabledPlugins().flatMap((entry) => {
    const { plugin } = entry;
    const definitions = new Map<string, PluginQuickLink>();
    for (const link of plugin.quickLinks ?? []) {
      if (!definitions.has(link.id)) definitions.set(link.id, link);
    }
    const links = normalizeQuickLinks([...definitions.values()].map((link) => ({ ...link, label: localize(link.label, lang) })))
      .filter((link) => {
        const definition = definitions.get(link.id);
        return !checkVisibility || !definition?.when || guarded(entry, `quick link ${link.id}`, () => definition.when!(hostFor(entry)) === true, false);
      });
    return links.length ? [{ key: `plugin:${plugin.id}`, name: localize(plugin.name, lang), links }] : [];
  });
}

/** The content of a plugin's home box with its host and an error state inside the box */
export function PluginHomeContent({ item, compact }: { item: PluginHomeEntry; compact: boolean }) {
  const Content = item.widget.component;
  return (
    <WithPluginHost entry={item.entry} inline>
      <Suspense fallback={<Loading />}>
        <Content compact={compact} />
      </Suspense>
    </WithPluginHost>
  );
}

// ------------------------------------------------------------------ cockpit views

const viewName = /^[a-z][a-z0-9_-]{0,39}$/;

export interface PluginViewEntry {
  def: CockpitPluginViewDef;
  entry: InstalledClientPlugin;
  view: PluginCockpitView;
}

/** The cockpit views of the plugins that are on */
export function pluginCockpitViews(features?: FeatureSettings): PluginViewEntry[] {
  const seen = new Set<string>();
  return enabledPlugins(features).flatMap((entry) =>
    (entry.plugin.cockpitViews ?? []).flatMap((view): PluginViewEntry[] => {
      if (!viewName.test(view.name)) return [];
      const def = viewDefOf(entry, view);
      if (seen.has(def.view)) return [];
      seen.add(def.view);
      return [{ def, entry, view }];
    })
  );
}

export const pluginViewDefs = (features?: FeatureSettings): CockpitPluginViewDef[] => pluginCockpitViews(features).map((x) => x.def);

/** The plugin view a widget's `plugin:<id>:<name>` names, only while its plugin is on and allowed */
export function pluginViewFor(view: string, features?: FeatureSettings): PluginViewEntry | null {
  return pluginCockpitViews(features).find((x) => x.def.view === view) ?? null;
}

/** Name of the plugin behind a view (also when it is off or not allowed); the id when it is not in this build */
export function pluginNameOf(view: string): string {
  const id = view.split(':')[1] ?? '';
  const entry = buildPluginById(id);
  return entry ? localize(entry.plugin.name, getLang()) : id;
}

// ------------------------------------------------------------------ host

let me: Me | null = null;
const hosts = new Map<string, KladdeHost>();

/** The signed-in account plugins see (`useKladde().me`) */
export function setPluginUser(next: Me): void {
  if (me?.id === next.id && me.username === next.username && me.displayName === next.displayName && me.isAdmin === next.isAdmin) return;
  me = next;
  hosts.clear();
}

const toNote = (n: CatalogNote | LocalNote): PluginClientNote => {
  const full = isLocalNote(n) ? n : vault.full(n.id);
  const meta = full?.meta ?? n.meta ?? (full ? noteMeta(full.path, full.content, { updatedAt: full.updatedAt }) : undefined);
  return {
    id: n.id,
    path: n.path,
    title: meta?.title ?? splitPath(n.path).name,
    content: full?.content ?? '',
    version: n.version,
    updatedAt: n.updatedAt,
    access: n.access === 'owner' && !n.group ? 'owner' : n.access === 'read' ? 'read' : 'write',
    ...(n.group ? { group: n.group } : {}),
    ...(meta?.type ? { type: meta.type } : {}),
    ...(meta?.kind ? { kind: meta.kind } : {}),
    ...(meta?.tags?.length ? { tags: meta.tags } : {}),
    ...(meta?.aliases?.length ? { aliases: meta.aliases } : {}),
    ...(meta?.status ? { status: meta.status } : {}),
    ...(meta?.due ? { due: meta.due } : {}),
    ...(meta?.icon ? { icon: meta.icon } : {}),
    ...(meta?.excerpt ? { excerpt: meta.excerpt } : {}),
    ...(meta?.tasks ? { tasks: meta.tasks } : {}),
    ...(full ? {} : { partial: true }),
  };
};

// Built when first needed: the chart components load the cockpit views, which load this module
const buildUi = (): KladdeHost['ui'] => ({ PageHeader, PageBody, Panel, Switch, Table: PluginTable, Pie, Bars, Line, Trend, Count, Segments, Badge, Empty, Loading });

/** What a plugin's components get from `useKladde()`; one per plugin and language */
export function hostFor(entry: InstalledClientPlugin): KladdeHost {
  const lang = getLang();
  const id = entry.plugin.id;
  const key = `${id}:${lang}`;
  const cached = hosts.get(key);
  if (cached) return cached;
  const host: KladdeHost = {
    pluginId: id,
    lang,
    me: { id: me?.id ?? '', username: me?.username ?? '', displayName: me?.displayName ?? null, isAdmin: !!me?.isAdmin },
    t: (value) => localize(value, lang),
    href: (sub) => pluginHref(id, sub),
    navigate,
    openNote: (noteId) => openNoteLink(noteId),
    toast: (text, tone = 'ok') => showToast(text, tone === 'error' ? 'danger' : 'ok'),
    api: async <T,>(path: string, init: { method?: string; json?: unknown; signal?: AbortSignal } = {}) => {
      const request = () => api<T>(`/p/${id}${path.startsWith('/') ? path : `/${path}`}`, { method: init.method, json: init.json, signal: init.signal });
      try {
        try {
          return await request();
        } catch (err) {
          // Switched on here but not synced yet (just now, or while offline): push the setting, then ask once more
          if (!notYetOn(err) || !isPluginEnabled(entry)) throw err;
          await vault.sync();
          await vault.sync();
          return await request();
        }
      } catch (err) {
        if (err instanceof ApiError) throw new PluginRequestError(err.status, err.message);
        throw err;
      }
    },
    notes: {
      list: (filter = {}) => {
        const folder = filter.folder?.replace(/^\/+|\/+$/g, '');
        return vault
          .list()
          .filter((n) => !folder || n.path.startsWith(`${folder}/`))
          .map(toNote)
          .filter((n) => !filter.type || n.type === filter.type);
      },
      get: (noteId) => {
        const n = vault.get(noteId);
        return n ? toNote(n) : undefined;
      },
      load: async (noteId) => {
        const n = await vault.ensureFull(noteId);
        return n && !n.deleted ? toNote(n) : undefined;
      },
      create: async (folder, title, content) => toNote(await vault.create(folder, title, content)),
      update: (noteId, patch) => vault.update(noteId, patch),
      remove: (noteId) => vault.remove(noteId),
    },
    useNotesVersion: useVault,
    ui: buildUi(),
    useCockpitSource,
  };
  hosts.set(key, host);
  return host;
}

/** Keeps a plugin's error inside its own area */
class PluginBoundary extends Component<{ name: string; inline?: boolean; children: ReactNode }, { error: boolean }> {
  state = { error: false };

  static getDerivedStateFromError() {
    return { error: true };
  }

  componentDidCatch(err: unknown) {
    console.error(`Plugin ${this.props.name}:`, err);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const lang = getLang();
    if (this.props.inline) {
      return (
        <div role="alert" className="flex items-center gap-2 px-3.5 py-3 text-body-s text-amber">
          <span className="min-w-0 flex-1">{tl(lang, 'plugins.failed', { name: this.props.name })}</span>
          <button type="button" className="btn-text" onClick={() => this.setState({ error: false })}>
            {tl(lang, 'plugins.reload')}
          </button>
        </div>
      );
    }
    return (
      <div className="card m-4 p-4 text-body-m" role="alert">
        <p>{tl(lang, 'plugins.failed', { name: this.props.name })}</p>
        <button type="button" className="btn-outlined mt-3" onClick={() => this.setState({ error: false })}>
          {tl(lang, 'plugins.reload')}
        </button>
      </div>
    );
  }
}

/** Renders plugin components with their host and an error boundary */
export function WithPluginHost({ entry, inline, children }: { entry: InstalledClientPlugin; inline?: boolean; children: ReactNode }) {
  return (
    <KladdeHostContext.Provider value={hostFor(entry)}>
      <PluginBoundary name={localize(entry.plugin.name, getLang())} inline={inline}>{children}</PluginBoundary>
    </KladdeHostContext.Provider>
  );
}
