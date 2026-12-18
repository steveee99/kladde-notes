import { useEffect, useState } from 'react';
import { Search as SearchIcon } from '../lib/icons';
import { isHiddenPath, projectTitleOfMeta } from '@kladde/shared';
import { api } from '../lib/api';
import { pollOnline } from '../data/online';
import { LoadBar } from './LoadBar';
import { useVault, vault } from '../data/vault';
import type { CatalogNote } from '../data/db';
import { t, tl, useLang } from '../lib/i18n';
import { navigate, useSearch } from '../lib/router';
import { NoteCollection, ViewSwitch } from './NoteList';
import { AttachmentHitList, useAttachmentSearch } from './AttachmentHits';
import { PageBody } from './PageHeader';
import { TasksView } from './TasksView';

export function SearchView() {
  const search = useSearch();
  useVault();
  const id = new URLSearchParams(search).get('saved');
  const saved = id ? vault.savedSearches().find((entry) => entry.id === id || entry.name === id) : undefined;
  if (id && !saved) return <p className="p-5 text-body-m text-muted">{t('quickLinks.missingSearch')}</p>;
  if (saved?.kind === 'tasks') return <TasksView key={saved.id} filters={saved.filters ?? {}} />;
  const query = saved?.kind === 'notes' ? saved.q : '';
  return <NoteSearch key={`${search}:${query}`} initialQuery={query} />;
}

function NoteSearch({ initialQuery }: { initialQuery: string }) {
  const version = useVault();
  const lang = useLang();
  const [q, setQ] = useState(initialQuery);
  const [serverHits, setServerHits] = useState<{ q: string; ids: string[] } | null>(null);
  const [serverLoading, setServerLoading] = useState(false);
  const [buildingProgress, setBuildingProgress] = useState<number | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const attachmentHits = useAttachmentSearch(q);
  const rc = vault.roleConfig();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const queryKey = terms.join(' ');
  useEffect(() => {
    if (!vault.online || !terms.length) {
      setServerLoading(false);
      setBuildingProgress(null);
      setServerError(null);
      return;
    }
    let cancelled = false;
    const ctrl = new AbortController();
    setServerLoading(true);
    setBuildingProgress(null);
    setServerError(null);
    const timer = setTimeout(() => {
      pollOnline(
        () => api<{ hits: { id: string }[] } | { building: true; progress: number }>(`/online/search?q=${encodeURIComponent(queryKey)}`),
        (p) => !cancelled && setBuildingProgress(p),
        ctrl.signal
      )
        .then((res) => {
          if (!cancelled) {
            setBuildingProgress(null);
            setServerHits({ q: queryKey, ids: res.hits.map((h) => h.id) });
          }
        })
        .catch((err) => {
          if (!cancelled && (err as { name?: string })?.name !== 'AbortError') {
            setBuildingProgress(null);
            setServerError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          if (!cancelled) setServerLoading(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [queryKey, terms.length, version]);

  const results: CatalogNote[] = [];
  if (terms.length) {
    const seen = new Set<string>();
    if (vault.online && serverHits?.q === queryKey) {
      for (const id of serverHits.ids) {
        const n = vault.get(id);
        if (n && !isHiddenPath(n.path) && !seen.has(n.id)) {
          seen.add(n.id);
          results.push(n);
        }
      }
    }
    const local = vault
      .locallySearchable()
      .filter((n) => {
        if (isHiddenPath(n.path) || seen.has(n.id)) return false;
        const full = vault.full(n.id);
        const text = full ? full.content : [n.meta.title, ...(n.meta.aliases ?? []), ...(n.meta.tags ?? []), n.meta.excerpt ?? ''].join('\n');
        const hay = `${projectTitleOfMeta(n.path, n.meta, rc)}\n${n.path}\n${text}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    for (const n of local) {
      if (results.length >= 100) break;
      results.push(n);
    }
  }
  return (
    <PageBody>
      <div className="mb-4 flex h-10 min-w-0 items-center gap-2 rounded-md border border-line2 bg-panel px-3 focus-within:border-acc focus-within:shadow-[0_0_0_1px_rgb(var(--acc))]">
        <SearchIcon size={16} className="shrink-0 text-muted" />
        <input
          autoFocus
          data-search-input
          className="min-w-0 flex-1 bg-transparent text-body-l outline-none placeholder:text-muted"
          placeholder={tl(lang, 'search.placeholder')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-body-m text-muted">
          {terms.length > 0
            ? serverLoading && results.length === 0
              ? '…'
              : `${tl(lang, 'search.resultsCount', { n: results.length })}${serverLoading ? ' …' : ''}`
            : ''}
        </p>
        <ViewSwitch />
      </div>
      {buildingProgress !== null && (
        <LoadBar label={tl(lang, 'online.buildingIndex')} value={buildingProgress} className="mb-3" />
      )}
      {serverError && (
        <p className="mb-3 text-body-s text-error" role="alert">
          {serverError}
        </p>
      )}
      <NoteCollection notes={results} cols="sm:grid-cols-2" />
      <AttachmentHitList hits={attachmentHits} onOpen={(id) => navigate(`/n/${id}`)} />
    </PageBody>
  );
}
