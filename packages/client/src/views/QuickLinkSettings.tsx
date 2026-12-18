import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_QUICK_LINKS, quickLinkUrl, type QuickLink } from '@kladde/shared';
import { quickLinkSettings, quickLinkSources, saveGroupQuickLinks, saveQuickLinkSettings } from '../data/quickLinks';
import { vault } from '../data/vault';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from '../lib/icons';
import { t, useLang } from '../lib/i18n';
import { quickLinkIcon, quickLinkIcons, type QuickLinkSettings } from '../lib/quickLinks';
import { isReadOnly, useReadOnly } from '../lib/readOnly';
import { showToast } from '../lib/toast';
import { newUuid } from '../lib/uuid';
import { Panel } from './PageHeader';
import { Switch } from './Switch';

const savedPrefix = '/search?saved=';
const toggleHidden = (keys: string[], key: string, shown: boolean) => shown ? keys.filter((item) => item !== key) : [...keys, key];

function LinkForm({ link, personal, disabled, save, cancel }: {
  link?: QuickLink;
  personal: boolean;
  disabled: boolean;
  save: (link: QuickLink) => Promise<void>;
  cancel: () => void;
}) {
  const saved = personal ? vault.savedSearches() : [];
  const [label, setLabel] = useState(link?.label ?? '');
  const [href, setHref] = useState(link?.href ?? '');
  const [icon, setIcon] = useState(link?.icon ?? '');
  const [isSaved, setIsSaved] = useState(personal && !!link?.href.startsWith(savedPrefix));
  const [search, setSearch] = useState(link?.href.startsWith(savedPrefix) ? link.href.slice(savedPrefix.length) : '');
  const [invalid, setInvalid] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const url = quickLinkUrl(isSaved ? savedPrefix + search : href);
    if (!url || !label.trim()) {
      setInvalid(true);
      return;
    }
    void save({ id: link?.id ?? newUuid(), label: label.trim(), href: url, ...(icon ? { icon } : {}) });
  };

  return (
    <form className="card mx-3.5 my-3 space-y-3 p-3" onSubmit={submit}>
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-body-s">
          {t('quickLinks.label')}
          <input className="input w-full" required maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="grid gap-1 text-body-s">
          {t('quickLinks.icon')}
          <select className="input w-full" value={icon} onChange={(e) => setIcon(e.target.value)}>
            <option value="">{t('quickLinks.auto')}</option>
            {Object.keys(quickLinkIcons).map((name) => <option key={name}>{name}</option>)}
          </select>
        </label>
        {personal && (saved.length > 0 || isSaved) && (
          <label className="grid gap-1 text-body-s">
            {t('quickLinks.destination')}
            <select className="input w-full" value={isSaved ? 'saved' : 'route'} onChange={(e) => { setIsSaved(e.target.value === 'saved'); setInvalid(false); }}>
              <option value="route">{t('quickLinks.route')}</option>
              <option value="saved">{t('quickLinks.saved')}</option>
            </select>
          </label>
        )}
        {isSaved ? (
          <label className="grid gap-1 text-body-s">
            {t('quickLinks.saved')}
            <select className="input w-full" required value={search} onChange={(e) => setSearch(e.target.value)}>
              <option value="" />
              {search && !saved.some((item) => item.id === search) && <option value={search}>{t('quickLinks.missingSearch')}</option>}
              {saved.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        ) : (
          <label className="grid gap-1 text-body-s">
            {t('quickLinks.route')}
            <input className="input w-full" required maxLength={2000} placeholder="/tasks" value={href} aria-invalid={invalid} onChange={(e) => { setHref(e.target.value); setInvalid(false); }} />
          </label>
        )}
      </fieldset>
      {invalid && <p role="alert" className="text-body-s text-red">{t('quickLinks.invalid')}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn-tonal" disabled={disabled}>{t('common.save')}</button>
        <button type="button" className="btn-text" disabled={disabled} onClick={cancel}>{t('common.cancel')}</button>
      </div>
    </form>
  );
}

export function QuickLinkSettingsPanel() {
  const lang = useLang();
  const locked = useReadOnly();
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (location.hash === '#quick-links-settings') panel.current?.scrollIntoView();
  }, []);
  const [edit, setEdit] = useState<{ source: string; id?: string } | null>(null);
  const settings = quickLinkSettings();
  const sources = quickLinkSources(lang);
  const off = busy || locked;

  const run = async (action: () => Promise<void>) => {
    if (busy || isReadOnly()) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'danger');
    } finally {
      setBusy(false);
    }
  };
  const save = (patch: Partial<QuickLinkSettings>) => run(() => saveQuickLinkSettings({ ...settings, ...patch }));

  return (
    <div ref={panel}><Panel label={t('quickLinks.title')} labelId="quick-links-settings" className="mt-8">
      {sources.map((source) => {
        const personal = source.key === 'personal';
        const group = source.group;
        const writable = personal || group?.role === 'owner';
        const shown = !settings.hiddenSources.includes(source.key);
        const editing = edit?.source === source.key ? edit : null;
        const editedLink = source.links.find((link) => link.id === editing?.id);
        const write = async (links: QuickLink[]) => {
          if (personal) await saveQuickLinkSettings({ ...settings, links });
          else if (group?.role === 'owner') await saveGroupQuickLinks(group, links);
        };
        return (
          <section key={source.key} className="border-b border-line py-2">
            <div className="flex flex-wrap items-center gap-3 px-3.5 py-2">
              <h3 className="min-w-0 flex-1 break-words text-title-s">{source.name}</h3>
              {writable && <button type="button" className="btn-text" disabled={off || source.links.length >= MAX_QUICK_LINKS} onClick={() => setEdit({ source: source.key })}>
                <Plus size={16} /> {t('quickLinks.add')}
              </button>}
              <Switch checked={shown} disabled={off} label={t('quickLinks.showSource', { name: source.name })} onChange={(on) => void save({ hiddenSources: toggleHidden(settings.hiddenSources, source.key, on) })} />
            </div>
            {editing && (!editing.id || editedLink) && (
              <LinkForm key={editing.id ?? 'new'} link={editedLink} personal={personal} disabled={off} cancel={() => setEdit(null)} save={(link) => run(async () => {
                await write(editing.id ? source.links.map((item) => item.id === link.id ? link : item) : [...source.links, link]);
                setEdit(null);
              })} />
            )}
            {source.links.length === 0 && !editing && <p className="px-3.5 py-1 text-body-s text-muted">{t('quickLinks.empty')}</p>}
            {source.links.length > 0 && <ul>
              {source.links.map((link, index) => {
                const Icon = quickLinkIcon(link);
                const key = `${source.key}:${link.id}`;
                const move = (delta: number) => run(() => {
                  const next = [...source.links];
                  [next[index], next[index + delta]] = [next[index + delta], next[index]];
                  return write(next);
                });
                const name = link.label;
                return (
                  <li key={link.id} className="flex flex-wrap items-center gap-1 border-t border-line px-3.5 py-2">
                    <Icon size={16} className="shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate px-1 text-body-m" title={name}>{name}</span>
                    {writable && <>
                      <button type="button" className="btn-icon h-8 w-8" disabled={off || index === 0} aria-label={t('home.settings.moveUp', { name })} onClick={() => void move(-1)}><ArrowUp size={16} /></button>
                      <button type="button" className="btn-icon h-8 w-8" disabled={off || index + 1 === source.links.length} aria-label={t('home.settings.moveDown', { name })} onClick={() => void move(1)}><ArrowDown size={16} /></button>
                      <button type="button" className="btn-icon h-8 w-8" disabled={off} aria-label={t('quickLinks.edit', { name })} onClick={() => setEdit({ source: source.key, id: link.id })}><Pencil size={16} /></button>
                      <button type="button" className="btn-icon h-8 w-8" disabled={off} aria-label={t('quickLinks.remove', { name })} onClick={() => void run(() => write(source.links.filter((item) => item.id !== link.id)))}><Trash2 size={16} /></button>
                    </>}
                    <Switch checked={!settings.hiddenLinks.includes(key)} disabled={off} label={t('quickLinks.showTile', { name, source: source.name })} onChange={(on) => void save({ hiddenLinks: toggleHidden(settings.hiddenLinks, key, on) })} />
                  </li>
                );
              })}
            </ul>}
          </section>
        );
      })}
    </Panel></div>
  );
}
