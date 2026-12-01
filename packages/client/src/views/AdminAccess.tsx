/**
 * Settings → Administration → Permissions: who may use the protected areas (the plugins of this build) besides the
 * admins, who always may. Grants go to everyone signed in, to single people or to the members of a group (from a
 * role on); every change is saved at once and applies to the next request.
 */
import { useEffect, useMemo, useState } from 'react';
import { localize } from '@kladde/plugin-api/client';
import type { AccessGrant, AccessOverview, AccessResource, GroupRole } from '@kladde/shared';
import { api } from '../lib/api';
import { Extension, Plus, RotateCcw, ShieldCheck, Users, X } from '../lib/icons';
import { tl, useLang, type I18nKey, type Lang } from '../lib/i18n';
import { buildPluginById } from '../plugins/registry';
import { Dropdown } from './Dropdown';

const A = (lang: Lang, key: string, vars?: Record<string, string | number>) => tl(lang, `access.${key}` as I18nKey, vars);

type AddKind = 'user' | 'group' | 'everyone';

function nameOf(r: AccessResource, lang: Lang): { title: string; detail: string } {
  const pluginId = r.id.startsWith('plugin:') ? r.id.slice('plugin:'.length) : '';
  const entry = pluginId ? buildPluginById(pluginId) : undefined;
  return {
    title: entry ? localize(entry.plugin.name, lang) : r.name[lang],
    detail: entry ? localize(entry.plugin.summary, lang) : (r.description?.[lang] ?? ''),
  };
}

function GrantChip({ grant, data, lang, onRemove }: { grant: AccessGrant; data: AccessOverview; lang: Lang; onRemove: () => void }) {
  let label: string;
  if (grant.kind === 'everyone') label = A(lang, 'everyone');
  else if (grant.kind === 'user') {
    const u = data.users.find((x) => x.id === grant.id);
    label = u ? u.displayName || u.username : A(lang, 'unknownUser');
  } else {
    const g = data.groups.find((x) => x.id === grant.id);
    label = `${g?.name ?? A(lang, 'unknownGroup')}${grant.role ? ` · ${A(lang, `from.${grant.role}`)}` : ''}`;
  }
  const Icon = grant.kind === 'user' ? null : Users;
  return (
    <span className="chip gap-1.5 pr-1" data-access-grant={grant.kind === 'everyone' ? 'everyone' : `${grant.kind}:${grant.id}`}>
      {Icon && <Icon size={14} className="text-muted" />}
      <span className="max-w-[16rem] truncate">{label}</span>
      <button type="button" className="btn-icon h-6 w-6" onClick={onRemove} title={A(lang, 'remove')} aria-label={`${A(lang, 'remove')}: ${label}`}>
        <X size={13} />
      </button>
    </span>
  );
}

function ResourceCard({ resource, data, lang, onSave, onReset }: { resource: AccessResource; data: AccessOverview; lang: Lang; onSave: (grants: AccessGrant[]) => void; onReset: () => void }) {
  const [kind, setKind] = useState<AddKind>('user');
  const [target, setTarget] = useState('');
  const [role, setRole] = useState<'' | GroupRole>('');
  const { title, detail } = nameOf(resource, lang);
  const everyone = resource.grants.some((g) => g.kind === 'everyone');
  const has = (k: 'user' | 'group', id: string) => resource.grants.some((g) => g.kind === k && g.id === id);
  const userOptions = data.users.filter((u) => !u.isAdmin && !has('user', u.id)).map((u) => ({ value: u.id, label: u.displayName ? `${u.displayName} (${u.username})` : u.username }));
  const groupOptions = data.groups.filter((g) => !has('group', g.id)).map((g) => ({ value: g.id, label: g.name }));
  const admins = data.users.filter((u) => u.isAdmin);
  const add = () => {
    if (kind === 'everyone') return onSave([{ kind: 'everyone' }]);
    if (!target) return;
    onSave([...resource.grants, { kind, id: target, ...(kind === 'group' && role ? { role } : {}) }]);
    setTarget('');
  };
  return (
    <section className="card space-y-3 p-4" data-access-resource={resource.id}>
      <div className="flex flex-wrap items-start gap-3">
        <Extension size={18} className="mt-0.5 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <h2 className="text-title-m text-strong">{title}</h2>
          {detail && <p className="text-body-s text-muted">{detail}</p>}
        </div>
        {!resource.isDefault && (
          <button type="button" className="btn-text !h-8" onClick={onReset} data-access-reset>
            <RotateCcw size={15} /> {A(lang, 'reset')}
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="chip gap-1.5 bg-acc-bg text-acc-hi" title={admins.map((u) => u.username).join(', ')}>
          <ShieldCheck size={14} /> {A(lang, 'admins', { n: admins.length })}
        </span>
        {resource.grants.map((g, i) => (
          <GrantChip key={`${g.kind}:${g.id ?? ''}`} grant={g} data={data} lang={lang} onRemove={() => onSave(resource.grants.filter((_, j) => j !== i))} />
        ))}
        {resource.grants.length === 0 && <span className="text-body-s text-muted">{A(lang, 'onlyAdmins')}</span>}
      </div>
      {resource.isDefault && <p className="text-caption text-faint">{A(lang, 'isDefault')}</p>}
      {!everyone && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Dropdown
            aria-label={A(lang, 'addKind')}
            className="w-40"
            value={kind}
            options={[
              { value: 'user', label: A(lang, 'kind.user') },
              { value: 'group', label: A(lang, 'kind.group') },
              { value: 'everyone', label: A(lang, 'kind.everyone') },
            ]}
            onChange={(v) => {
              setKind(v as AddKind);
              setTarget('');
            }}
          />
          {kind !== 'everyone' && (
            <Dropdown
              aria-label={kind === 'user' ? A(lang, 'kind.user') : A(lang, 'kind.group')}
              className="w-56"
              value={target}
              placeholder={(kind === 'user' ? userOptions : groupOptions).length ? A(lang, 'pick') : A(lang, kind === 'user' ? 'noUsers' : 'noGroups')}
              options={kind === 'user' ? userOptions : groupOptions}
              onChange={setTarget}
            />
          )}
          {kind === 'group' && (
            <Dropdown
              aria-label={A(lang, 'role')}
              className="w-48"
              value={role}
              options={[
                { value: '', label: A(lang, 'from.all') },
                { value: 'editor', label: A(lang, 'from.editor') },
                { value: 'owner', label: A(lang, 'from.owner') },
              ]}
              onChange={(v) => setRole(v as '' | GroupRole)}
            />
          )}
          <button type="button" className="btn-tonal" disabled={kind !== 'everyone' && !target} onClick={add} data-access-add>
            <Plus size={15} /> {A(lang, 'add')}
          </button>
        </div>
      )}
    </section>
  );
}

export function AccessTab({ onError }: { onError: (msg: string) => void }) {
  const lang = useLang();
  const [data, setData] = useState<AccessOverview | null>(null);
  useEffect(() => {
    api<AccessOverview>('/admin/access')
      .then(setData)
      .catch((err) => onError((err as Error).message));
  }, [onError]);
  const save = (id: string, grants: AccessGrant[]) =>
    api<AccessOverview>(`/admin/access/${encodeURIComponent(id)}`, { method: 'PUT', json: { grants } })
      .then(setData)
      .catch((err) => onError((err as Error).message));
  const reset = (id: string) =>
    api<AccessOverview>(`/admin/access/${encodeURIComponent(id)}`, { method: 'DELETE' })
      .then(setData)
      .catch((err) => onError((err as Error).message));
  const sorted = useMemo(() => (data ? [...data.resources] : []), [data]);
  if (!data) return <p className="text-body-m text-muted">{tl(lang, 'common.loading' as I18nKey)}</p>;
  return (
    <div className="max-w-4xl space-y-4" data-admin-access>
      <p className="text-body-m text-muted">{A(lang, 'intro')}</p>
      {sorted.length === 0 ? (
        <p className="card p-4 text-body-m text-muted">{A(lang, 'none')}</p>
      ) : (
        sorted.map((r) => <ResourceCard key={r.id} resource={r} data={data} lang={lang} onSave={(g) => void save(r.id, g)} onReset={() => void reset(r.id)} />)
      )}
    </div>
  );
}
