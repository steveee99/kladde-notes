/**
 * Which boxes the home screen shows and in which order: the synced setting `homeLayout`. Pure functions, so the
 * view and its tests share them. Keys are the boxes' keys (`tasks`, `mrs`, … and `plugin:<id>:<box>`).
 */
import type { I18nKey } from './i18n';

export const HOME_LAYOUT_SETTING = 'homeLayout';

export interface HomeLayout {
  /** Keys in the order the user chose; boxes not listed follow in their default order */
  order: string[];
  hidden: string[];
  wide?: string[];
  narrow?: string[];
}

const KEY_RE = /^[a-z][a-z0-9:_-]{0,80}$/;
const keys = (raw: unknown): string[] => [...new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string' && KEY_RE.test(k)) : [])].slice(0, 100);

/** The setting as stored (anything else gives the default layout) */
export function normalizeHomeLayout(raw: unknown): HomeLayout {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return { order: keys(o.order), hidden: keys(o.hidden), wide: keys(o.wide), narrow: keys(o.narrow) };
}

/** Drops hidden boxes; chosen keys come first in their order, the rest keeps its incoming order (Kladde's own, then plugins) */
export function arrangeHome<T extends { key: string }>(entries: T[], layout: HomeLayout): T[] {
  const visible = entries.filter((e) => !layout.hidden.includes(e.key));
  const rank = (k: string) => {
    const i = layout.order.indexOf(k);
    return i === -1 ? Infinity : i;
  };
  return visible
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (rank(a.e.key) === rank(b.e.key) ? a.i - b.i : rank(a.e.key) - rank(b.e.key)))
    .map((x) => x.e);
}

/** Moves a key one step in the full order (`allKeys` is the order shown now, hidden boxes included) */
export function moveHomeKey(layout: HomeLayout, allKeys: string[], key: string, dir: -1 | 1): HomeLayout {
  const order = [...allKeys];
  const from = order.indexOf(key);
  const to = from + dir;
  if (from === -1 || to < 0 || to >= order.length) return layout;
  [order[from], order[to]] = [order[to], order[from]];
  return { ...layout, order };
}

export function setHomeHidden(layout: HomeLayout, key: string, hidden: boolean): HomeLayout {
  const rest = layout.hidden.filter((k) => k !== key);
  return { ...layout, hidden: hidden ? [...rest, key] : rest };
}

export function isHomeWide(layout: HomeLayout, key: string, preferred = false): boolean {
  return layout.wide?.includes(key) || (!layout.narrow?.includes(key) && preferred);
}

export function setHomeWide(layout: HomeLayout, key: string, wide: boolean): HomeLayout {
  const update = (list: string[] | undefined, include: boolean) => [
    ...(list ?? []).filter((item) => item !== key),
    ...(include ? [key] : []),
  ];
  return { ...layout, wide: update(layout.wide, wide), narrow: update(layout.narrow, !wide) };
}

/** The box order of the settings page: every key in the user's order, hidden ones included */
export function orderedHomeKeys(allKeys: string[], layout: HomeLayout): string[] {
  return arrangeHome(
    allKeys.map((key) => ({ key })),
    { order: layout.order, hidden: [] }
  ).map((e) => e.key);
}

export interface HomeBalanceEntry<N> {
  weight: number;
  node: N;
}

/** Distributes boxes evenly over the left and right column by their approximate height; the first goes top left */
export function balanceColumns<N>(entries: HomeBalanceEntry<N>[]): { left: N[]; right: N[] } {
  const left: N[] = [];
  const right: N[] = [];
  let leftWeight = 0;
  let rightWeight = 0;
  entries.forEach((item, i) => {
    if (i === 0 || rightWeight > leftWeight) {
      left.push(item.node);
      leftWeight += item.weight;
    } else {
      right.push(item.node);
      rightWeight += item.weight;
    }
  });
  return { left, right };
}

export function homeRows<T extends HomeBalanceEntry<unknown> & { key: string; wide?: boolean }>(entries: T[], layout: HomeLayout, singleColumn = false) {
  const rows: ({ key: string; columns: T[][] })[] = [];
  let section: T[] = [];
  const flush = () => {
    if (!section.length) return;
    const { left, right } = balanceColumns(section.map((entry) => ({ weight: entry.weight, node: entry })));
    rows.push({ key: section[0].key, columns: [left, right] });
    section = [];
  };
  if (singleColumn) return entries.map((entry) => ({ key: entry.key, columns: [[entry]] }));
  for (const entry of entries) {
    if (isHomeWide(layout, entry.key, entry.wide)) {
      flush();
      rows.push({ key: entry.key, columns: [[entry]] });
    } else section.push(entry);
  }
  flush();
  return rows;
}

/** Kladde's own boxes in their default order, for the settings page */
export const BUILTIN_HOME_BOXES: { key: string; label: I18nKey; feature?: 'cockpit' | 'habits' | 'heatmap' | 'minigame' | 'para' }[] = [
  { key: 'quick-links', label: 'quickLinks.title' },
  { key: 'tasks', label: 'home.tasksTitle' },
  { key: 'mrs', label: 'home.mr.title', feature: 'cockpit' },
  { key: 'week', label: 'home.weekTitle' },
  { key: 'inbox', label: 'nav.inbox' },
  { key: 'habits', label: 'habits.title', feature: 'habits' },
  { key: 'heatmap', label: 'heatmap.title', feature: 'heatmap' },
  { key: 'minigame', label: 'minigame.title', feature: 'minigame' },
  { key: 'projects', label: 'home.projectsTitle', feature: 'para' },
  { key: 'recent', label: 'home.recentTitle' },
];
