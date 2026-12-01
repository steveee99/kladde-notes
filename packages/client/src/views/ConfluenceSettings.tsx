import { useEffect, useState } from 'react';
import type { ConfluenceOverview } from '@kladde/shared';
import { ExternalLink, Folder, FileText, RefreshCw, Trash2 } from '../lib/icons';
import { api } from '../lib/api';
import { refreshCredentials } from '../data/credentials';
import { refreshConfluence, setConfluenceOverview, useConfluence } from '../lib/confluence';
import { locale, tl, useLang } from '../lib/i18n';
import { SettingsPage } from './SettingsPage';
import { navigate } from '../lib/router';
import { AtlassianCredentialCard } from './CredentialsSettings';
import { ConfluenceStatus } from './ConfluenceDialog';

/** Settings → Confluence (#48): shared Atlassian connection and the Confluence syncs set up with it */
export function ConfluenceSettingsView({ embedded }: { embedded?: boolean } = {}) {
  const lang = useLang();
  const overview = useConfluence();
  const connection = overview?.connection ?? null;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void refreshConfluence();
    void refreshCredentials();
  }, []);

  const act = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString(locale(lang), { dateStyle: 'medium', timeStyle: 'short' }) : tl(lang, 'confluence.never'));

  return (
    <SettingsPage title={tl(lang, 'confluence.settingsTitle')} embedded={embedded}>
      <p className="text-sm text-on-surface-variant anim-fade-up">{tl(lang, 'confluence.intro')}</p>

      <AtlassianCredentialCard />

      {error && <p className="text-sm text-error">{error}</p>}

      {connection && (
        <section className="card divide-y divide-outline-variant anim-fade-up">
          <div className="p-5 pb-3">
            <h2 className="text-title-m text-strong">{tl(lang, 'confluence.syncsTitle')}</h2>
            <p className="mt-1 text-sm text-on-surface-variant">{tl(lang, 'confluence.syncsHint')}</p>
          </div>
          {!overview?.syncs.length && <p className="p-5 pt-3 text-sm text-on-surface-variant">{tl(lang, 'confluence.syncsEmpty')}</p>}
          {overview?.syncs.map((s) => {
            const status = s.conflicts ? 'conflict' : s.errors ? 'error' : s.lastSyncAt ? 'ok' : 'pending';
            return (
              <div key={s.id} className="space-y-2 p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
                    {s.kind === 'folder' ? <Folder size={18} /> : <FileText size={18} />}
                  </span>
                  <button
                    className="min-w-0 flex-1 text-left"
                    onClick={() => (s.kind === 'folder' ? navigate(`/f/${encodeURIComponent(s.folder ?? '')}`) : s.noteId && navigate(`/n/${s.noteId}`))}
                  >
                    <div className="truncate font-medium">{s.label}</div>
                    <div className="truncate text-xs text-on-surface-variant">
                      {s.spaceKey}
                      {s.parentTitle ? ` › ${s.parentTitle}` : ''} · {tl(lang, 'confluence.lastSync')} {when(s.lastSyncAt)}
                      {s.kind === 'folder' ? ` · ${tl(lang, 'confluence.pagesCount', { n: s.notes })}` : ''}
                    </div>
                  </button>
                  {s.pageUrl && (
                    <a className="btn-icon h-8 w-8 shrink-0" href={s.pageUrl} target="_blank" rel="noopener noreferrer" title={tl(lang, 'confluence.openPage')}>
                      <ExternalLink size={15} />
                    </a>
                  )}
                  <button
                    className="btn-icon h-8 w-8 shrink-0"
                    disabled={!!busy}
                    title={tl(lang, 'confluence.syncNow')}
                    onClick={() => void act(s.id, async () => setConfluenceOverview(await api<ConfluenceOverview>(`/confluence/syncs/${s.id}/run`, { method: 'POST', json: {} })))}
                  >
                    <RefreshCw size={15} className={busy === s.id ? 'animate-spin' : ''} />
                  </button>
                  <button
                    className="btn-icon h-8 w-8 shrink-0"
                    disabled={!!busy}
                    title={tl(lang, 'confluence.stop')}
                    onClick={() => {
                      if (!confirm(tl(lang, s.kind === 'folder' ? 'confluence.stopFolderConfirm' : 'confluence.stopNoteConfirm'))) return;
                      void act(s.id, async () => setConfluenceOverview(await api<ConfluenceOverview>(`/confluence/syncs/${s.id}`, { method: 'DELETE' })));
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
                {status !== 'ok' && (
                  <ConfluenceStatus status={status} error={s.errors || s.conflicts ? tl(lang, 'confluence.folderProblems', { errors: s.errors, conflicts: s.conflicts }) : null} lang={lang} />
                )}
              </div>
            );
          })}
        </section>
      )}
    </SettingsPage>
  );
}
