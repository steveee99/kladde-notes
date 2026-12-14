import { useEffect, useState } from 'react';
import { Search as SearchIcon } from '../lib/icons';
import { isHiddenPath, projectTitleOfMeta } from '@kladde/shared';
import { api } from '../lib/api';
import { useVault, vault } from '../data/vault';
import type { CatalogNote } from '../data/db';
import { tl, useLang } from '../lib/i18n';
import { navigate } from '../lib/router';
import { NoteCollection, ViewSwitch } from './NoteList';
import { AttachmentHitList, useAttachmentSearch } from './AttachmentHits';
import { PageBody } from './PageHeader';

export function SearchView() {
  const version = useVault();
  const lang = useLang();
  const [q, setQ] = useState('');
  const [serverHits, setServerHits] = useState<{ q: string; ids: string[] } | null>(null);
  const [serverLoading, setServerLoading] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const attachmentHits = useAttachmentSearch(q);
  const rc = vault.roleConfig();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const queryKey = terms.join(' ');
  useEffect(() => {
    if (!vault.online || !terms.length) {
      setServerLoading(false);
      setServerError(null);
      return;
    }
    let cancelled = false;
    setServerLoading(true);
    setServerError(null);
    const timer = setTimeout(() => {
      api<{ hits: { id: string }[] }>(`/online/search?q=${encodeURIComponent(queryKey)}`)
        .then((res) => {
          if (!cancelled) setServerHits({ q: queryKey, ids: res.hits.map((h) => h.id) });
        })
        .catch((err) => {
          if (!cancelled) setServerError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setServerLoading(false);
        });
    }, 120);
    return () => {
      cancelled = true;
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
      .list()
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
