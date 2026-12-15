// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EMPTY_META, PARA, type CatalogNote } from '@kladde/shared';
import type { LocalNote } from '../src/data/db';
import { SearchDialogHost, openSearch } from '../src/views/SearchDialog';
import { vault } from '../src/data/vault';
import * as apiMod from '../src/lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

let root: Root | null = null;
let el: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  el?.remove();
  el = null;
  vi.restoreAllMocks();
});

describe('SearchDialog online mode', () => {
  it('never filters vault.list() locally, shows cached matches while pending, and displays server hits once resolved', async () => {
    const cachedNote: LocalNote = {
      id: 'cached-1',
      path: 'Inbox/Cached Alpha.md',
      content: 'Contains alpha keyword locally',
      version: 1,
      createdAt: 100,
      updatedAt: 200,
      deleted: false,
      access: 'owner',
      canDelete: true,
      dirty: false,
      partial: false,
      cachedAt: 200,
      meta: { ...EMPTY_META, title: 'Cached Alpha', titled: true },
    };
    const unloadedNote: CatalogNote = {
      id: 'unloaded-1',
      path: 'Projects/Server Alpha.md',
      version: 1,
      createdAt: 100,
      updatedAt: 300,
      deleted: false,
      access: 'owner',
      canDelete: true,
      dirty: false,
      partial: true,
      meta: { ...EMPTY_META, title: 'Server Alpha', titled: true, excerpt: 'Server-side alpha snippet' },
    };

    const byId = new Map<string, CatalogNote>([
      [cachedNote.id, cachedNote],
      [unloadedNote.id, unloadedNote],
    ]);

    vi.spyOn(vault, 'online', 'get').mockReturnValue(true);
    vi.spyOn(vault, 'ready', 'get').mockReturnValue(true);
    vi.spyOn(vault, 'list').mockReturnValue([cachedNote, unloadedNote]);
    vi.spyOn(vault, 'cachedFullNotes').mockReturnValue([cachedNote]);
    vi.spyOn(vault, 'recentNotes').mockReturnValue([unloadedNote, cachedNote]);
    vi.spyOn(vault, 'get').mockImplementation((id) => byId.get(id));
    vi.spyOn(vault, 'savedSearches').mockReturnValue([]);
    vi.spyOn(vault, 'memoryFolder').mockReturnValue(null);
    vi.spyOn(vault, 'roleConfig').mockReturnValue(PARA);
    vi.spyOn(vault, 'isMemoryNote').mockReturnValue(false);
    vi.spyOn(vault, 'taskDueResolver').mockReturnValue(() => undefined);

    let resolveApi!: (val: { hits: { id: string; snippet: string }[] }) => void;
    const apiSpy = vi.spyOn(apiMod, 'api').mockImplementation((path: string) => {
      if (path.startsWith('/online/search')) {
        return new Promise((res) => {
          resolveApi = res;
        });
      }
      return Promise.resolve({ hits: [] } as never);
    });

    el = document.createElement('div');
    document.body.append(el);
    root = createRoot(el);
    act(() => root!.render(<SearchDialogHost />));

    act(() => openSearch('alpha'));

    // While server request is pending (and before debounce fires), only cached full note appears
    const initialOptions = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? '');
    expect(initialOptions.some((t) => t.includes('Cached Alpha'))).toBe(true);
    expect(initialOptions.some((t) => t.includes('Server Alpha'))).toBe(false);

    // Wait past the 120ms debounce so api('/online/search?...') is called
    await act(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });
    expect(apiSpy).toHaveBeenCalledWith(expect.stringContaining('/online/search?q=alpha'));

    // Resolve server search with the unloaded note
    await act(async () => {
      resolveApi({ hits: [{ id: 'unloaded-1', snippet: 'Server-side alpha snippet' }] });
      await Promise.resolve();
    });

    const finalOptions = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? '');
    expect(finalOptions.some((t) => t.includes('Server Alpha'))).toBe(true);
  });

  it('shows partial searching status without duplicate Searching text, and shows retry notice on failure', async () => {
    const cachedNote: LocalNote = {
      id: 'cached-1',
      path: 'Inbox/Cached Beta.md',
      content: 'Contains beta keyword locally',
      version: 1,
      createdAt: 100,
      updatedAt: 200,
      deleted: false,
      access: 'owner',
      canDelete: true,
      dirty: false,
      partial: false,
      cachedAt: 200,
      meta: { ...EMPTY_META, title: 'Cached Beta', titled: true },
    };

    vi.spyOn(vault, 'online', 'get').mockReturnValue(true);
    vi.spyOn(vault, 'ready', 'get').mockReturnValue(true);
    vi.spyOn(vault, 'list').mockReturnValue([cachedNote]);
    vi.spyOn(vault, 'cachedFullNotes').mockReturnValue([cachedNote]);
    vi.spyOn(vault, 'recentNotes').mockReturnValue([cachedNote]);
    vi.spyOn(vault, 'get').mockImplementation((id) => (id === 'cached-1' ? cachedNote : undefined));
    vi.spyOn(vault, 'savedSearches').mockReturnValue([]);
    vi.spyOn(vault, 'memoryFolder').mockReturnValue(null);
    vi.spyOn(vault, 'roleConfig').mockReturnValue(PARA);
    vi.spyOn(vault, 'isMemoryNote').mockReturnValue(false);
    vi.spyOn(vault, 'taskDueResolver').mockReturnValue(() => undefined);

    let failNext = true;
    const apiSpy = vi.spyOn(apiMod, 'api').mockImplementation((path: string) => {
      if (path.startsWith('/online/search')) {
        if (failNext) return Promise.reject(new Error('network error'));
        return Promise.resolve({ hits: [{ id: 'cached-1', snippet: 'Contains beta keyword locally' }] } as never);
      }
      return Promise.resolve({ hits: [] } as never);
    });

    el = document.createElement('div');
    document.body.append(el);
    root = createRoot(el);
    act(() => root!.render(<SearchDialogHost />));

    // When cached note matches while pending, status line indicates both count and searching
    act(() => openSearch('beta'));
    const statusText = document.querySelector('[aria-live="polite"]')?.textContent ?? '';
    expect(statusText).toContain('1');
    expect(statusText).toMatch(/Searching|Suche/);

    // Wait past debounce so the failing request resolves
    await act(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });
    const alert = document.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    const retryBtn = alert!.querySelector('button');
    expect(retryBtn).not.toBeNull();

    const onlineCalls = () => apiSpy.mock.calls.filter(([p]) => String(p).startsWith('/online/search')).length;
    expect(onlineCalls()).toBe(1);

    // Clicking retry triggers a fresh server search and clears the alert on success
    failNext = false;
    act(() => retryBtn!.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });
    expect(onlineCalls()).toBe(2);
    expect(document.querySelector('[role="alert"]')).toBeNull();

    // When no cached notes match and remote is searching, "Searching…" appears only once (not duplicated)
    failNext = true;
    vi.spyOn(apiMod, 'api').mockImplementation(() => new Promise(() => {}));
    act(() => openSearch('nomatchxyz'));
    const matches = (document.body.textContent ?? '').match(/Searching…|Suche läuft…/g) ?? [];
    expect(matches.length).toBe(1);
  });
});
