import { useCallback, useEffect, useState } from 'react';
import type { AdminAtlassianInstance, AtlassianKind } from '@kladde/shared';
import { Check, Cloud, Loader2, Lock, Pencil, Plus, Trash2 } from '../lib/icons';
import { api } from '../lib/api';
import { t, useLang } from '../lib/i18n';
import { Sheet } from './Dialogs';

function AtlassianServerDialog({
  entry,
  onSaved,
  onClose,
}: {
  entry: AdminAtlassianInstance | null;
  onSaved: (list: AdminAtlassianInstance[]) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<AtlassianKind>(entry?.kind ?? 'cloud');
  const [name, setName] = useState(entry?.name ?? '');
  const [cloudUrl, setCloudUrl] = useState(entry?.kind === 'cloud' ? entry.jiraUrl || entry.confluenceUrl.replace(/\/wiki$/, '') : '');
  const [jiraUrl, setJiraUrl] = useState(entry?.jiraUrl ?? '');
  const [confluenceUrl, setConfluenceUrl] = useState(entry?.confluenceUrl ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = 'mb-1 block text-label-l text-text';

  return (
    <Sheet title={entry ? t('atlassian.admin.edit') : t('atlassian.admin.add')} onClose={onClose}>
      <form
        className="space-y-4"
        data-atlassian-server-form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          api<AdminAtlassianInstance[]>(`/admin/atlassian${entry ? `/${encodeURIComponent(entry.id)}` : ''}`, {
            method: entry ? 'PUT' : 'POST',
            json:
              kind === 'cloud'
                ? { kind, name: name.trim(), url: cloudUrl.trim() }
                : { kind, name: name.trim(), jiraUrl: jiraUrl.trim(), confluenceUrl: confluenceUrl.trim() },
          })
            .then(onSaved)
            .catch((err: Error) => {
              setError(err.message);
              setBusy(false);
            });
        }}
      >
        <div className="segmented" role="group" aria-label={t('atlassian.admin.kind')}>
          {(['cloud', 'datacenter'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === 'cloud' ? 'Cloud' : 'Data Center'}
            </button>
          ))}
        </div>

        <label className="block">
          <span className={field}>{t('atlassian.admin.name')}</span>
          <input className="input" placeholder={t('atlassian.admin.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </label>

        {kind === 'cloud' ? (
          <label className="block">
            <span className={field}>{t('atlassian.admin.cloudUrl')}</span>
            <input className="input font-mono text-body-s" type="url" inputMode="url" required placeholder="https://firma.atlassian.net" value={cloudUrl} onChange={(e) => setCloudUrl(e.target.value)} autoComplete="off" />
            <span className="mt-1 block text-body-s text-muted">{t('atlassian.admin.cloudHint')}</span>
          </label>
        ) : (
          <div className="space-y-3">
            <label className="block">
              <span className={field}>{t('atlassian.admin.jiraUrl')}</span>
              <input className="input font-mono text-body-s" type="url" inputMode="url" placeholder="https://jira.firma.de" value={jiraUrl} onChange={(e) => setJiraUrl(e.target.value)} autoComplete="off" />
            </label>
            <label className="block">
              <span className={field}>{t('atlassian.admin.confluenceUrl')}</span>
              <input className="input font-mono text-body-s" type="url" inputMode="url" placeholder="https://wiki.firma.de" value={confluenceUrl} onChange={(e) => setConfluenceUrl(e.target.value)} autoComplete="off" />
            </label>
            <p className="text-body-s text-muted">{t('atlassian.admin.dcHint')}</p>
          </div>
        )}

        {error && (
          <p role="alert" className="text-body-m text-red">
            {error}
          </p>
        )}

        <button className="btn-primary w-full py-2.5" disabled={busy}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />} {t('common.save')}
        </button>
      </form>
    </Sheet>
  );
}

/** Admin tab: Atlassian Cloud / Data Center servers users can pick in Settings → Credentials */
export function AtlassianTab({ onError }: { onError: (msg: string) => void }) {
  useLang();
  const [list, setList] = useState<AdminAtlassianInstance[] | null>(null);
  const [editing, setEditing] = useState<AdminAtlassianInstance | 'new' | null>(null);
  const load = useCallback(() => api<AdminAtlassianInstance[]>('/admin/atlassian').then(setList, (e: Error) => onError(e.message)), [onError]);
  useEffect(() => void load(), [load]);

  const remove = (entry: AdminAtlassianInstance) => {
    if (!confirm(t('atlassian.admin.deleteConfirm', { name: entry.name }))) return;
    api<AdminAtlassianInstance[]>(`/admin/atlassian/${encodeURIComponent(entry.id)}`, { method: 'DELETE' }).then(setList, (e: Error) => onError(e.message));
  };

  return (
    <>
      <p className="mb-4 text-body-m text-muted">{t('atlassian.admin.intro')}</p>
      {list === null ? (
        <div className="py-10 text-center text-muted">…</div>
      ) : (
        <ul className="card mb-4 divide-y divide-line" data-atlassian-list>
          {list.length === 0 && <li className="px-4 py-8 text-center text-body-m text-muted">{t('atlassian.admin.empty')}</li>}
          {list.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3" data-atlassian-instance={i.name}>
              <Cloud size={18} className="shrink-0 text-muted" />
              <div className="min-w-0 flex-1 basis-52">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-body-m text-text">{i.name}</span>
                  <span className="chip">{i.kind === 'cloud' ? 'Cloud' : 'Data Center'}</span>
                  {i.fromEnv && (
                    <span className="chip">
                      <Lock size={12} /> {t('remote.admin.fromEnv')}
                    </span>
                  )}
                  {i.overridden && <span className="chip text-amber">{t('remote.admin.overridden')}</span>}
                </div>
                <div className="truncate font-mono text-body-s text-muted">
                  {[i.jiraUrl && `Jira: ${i.jiraUrl}`, i.confluenceUrl && `Confluence: ${i.confluenceUrl}`].filter(Boolean).join(' · ')}
                </div>
              </div>
              {!i.fromEnv && (
                <>
                  <button type="button" className="btn-icon" title={t('atlassian.admin.edit')} aria-label={`${t('atlassian.admin.edit')}: ${i.name}`} onClick={() => setEditing(i)}>
                    <Pencil size={18} />
                  </button>
                  <button type="button" className="btn-icon hover:text-red" title={t('common.delete')} aria-label={`${t('common.delete')}: ${i.name}`} onClick={() => remove(i)}>
                    <Trash2 size={18} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn-primary" onClick={() => setEditing('new')} data-atlassian-add>
        <Plus size={16} /> {t('atlassian.admin.add')}
      </button>
      {editing && (
        <AtlassianServerDialog
          entry={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setList(next);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}
