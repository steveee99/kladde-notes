import { searchNotes, searchTerms, searchableText, isHiddenPath, projectTitleOf } from '@kladde/shared';
import { api } from './api';
import { pollOnline } from '../data/online';
import { vault, type SavedSearch } from '../data/vault';
import type { LocalNote } from '../data/db';
import { navigate } from './router';
import { openSearch } from '../views/SearchDialog';

/** Event the task page listens to: a saved task view (#78) was opened */
export const TASK_VIEW_EVENT = 'kladde:task-view';
/** Where the task page keeps its filters (views/TasksView.tsx) */
export const TASK_PREFS_KEY = 'kladde.tasksPage';

/** Opens a saved search (#78): the search overlay with its query, or the task page with its filters */
export function openSavedSearch(saved: SavedSearch): void {
  if (saved.kind === 'tasks') {
    try {
      localStorage.setItem(TASK_PREFS_KEY, JSON.stringify(saved.filters ?? {}));
    } catch {
      // the event below still applies them
    }
    navigate('/tasks');
    window.dispatchEvent(new CustomEvent(TASK_VIEW_EVENT, { detail: saved.filters ?? {} }));
    return;
  }
  openSearch(saved.q);
}

const onlineCountCache = new Map<string, { syncKey: string; ids: string[] }>();
const onlineCountInflight = new Map<string, string>();

/** How many notes a saved search finds on this device, or via the server's search index in online mode */
export function savedSearchCount(saved: SavedSearch): number | null {
  if (saved.kind !== 'notes') return null;
  const terms = searchTerms(saved.q);
  if (!terms.length) return null;
  const rc = vault.roleConfig();
  if (!vault.online) {
    const list = vault
      .list()
      .filter((n) => !isHiddenPath(n.path))
      .map((n) => vault.full(n.id))
      .filter((n): n is LocalNote => !!n);
    return searchNotes(list, terms, (n) => projectTitleOf(n.path, n.content, rc), undefined, searchableText).length;
  }
  const syncKey = `${vault.lastSync ?? 'init'}|${vault.getPathStamp()}`;
  const cached = onlineCountCache.get(saved.q);
  if (cached?.syncKey === syncKey) {
    const local = vault
      .list()
      .filter((n) => !isHiddenPath(n.path))
      .map((n) => vault.full(n.id))
      .filter((n): n is LocalNote => !!n && n.dirty);
    const localIds = new Set(searchNotes(local, terms, (n) => projectTitleOf(n.path, n.content, rc), undefined, searchableText).map((n) => n.id));
    for (const id of cached.ids) {
      const n = vault.get(id);
      if (n && !isHiddenPath(n.path) && !vault.full(id)?.dirty) localIds.add(id);
    }
    return localIds.size;
  }
  if (onlineCountInflight.get(saved.q) !== syncKey) {
    onlineCountInflight.set(saved.q, syncKey);
    pollOnline(() => api<{ hits: { id: string }[] } | { building: true; progress: number }>(`/online/search?q=${encodeURIComponent(terms.join(' '))}`))
      .then((res) => {
        onlineCountCache.set(saved.q, { syncKey, ids: res.hits.map((h) => h.id) });
        vault.refreshViews();
      })
      .catch(() => {})
      .finally(() => {
        if (onlineCountInflight.get(saved.q) === syncKey) onlineCountInflight.delete(saved.q);
      });
  }
  return null;
}
