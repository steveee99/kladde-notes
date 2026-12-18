import { useMemo, useState } from 'react';
import { localize } from '@kladde/plugin-api/client';
import { BUILTIN_HOME_BOXES, isHomeWide, moveHomeKey, orderedHomeKeys, setHomeHidden, setHomeWide, type HomeLayout } from '../lib/homeLayout';
import { ArrowDown, ArrowUp, Clock, Flame, Gamepad, Inbox, ListChecks, CalendarDays, Activity, Briefcase, Link2, Merge, WidthNormal } from '../lib/icons';
import type { Icon } from '../lib/icons';
import { tl, useLang, type I18nKey } from '../lib/i18n';
import { useReadOnly } from '../lib/readOnly';
import { showToast } from '../lib/toast';
import { useVault, vault } from '../data/vault';
import { pluginHomeWidgets } from '../plugins/registry';
import { PageBody, PageHeader, Panel } from './PageHeader';
import { QuickLinkSettingsPanel } from './QuickLinkSettings';
import { Switch } from './Switch';

const BUILTIN_ICONS: Record<string, Icon> = { 'quick-links': Link2, tasks: ListChecks, mrs: Merge, week: CalendarDays, inbox: Inbox, habits: Flame, heatmap: Activity, minigame: Gamepad, projects: Briefcase, recent: Clock };

/** Settings → Home screen: which boxes the home screen shows and in which order (the synced setting `homeLayout`) */
export function HomeSettingsView() {
  useVault();
  const lang = useLang();
  const locked = useReadOnly();
  const [busy, setBusy] = useState(false);
  const layout = vault.homeLayout();
  const features = vault.features();
  const plugins = pluginHomeWidgets(lang);

  const boxes = useMemo(() => {
    const own = BUILTIN_HOME_BOXES.map((b) => ({
      key: b.key,
      label: tl(lang, b.label as I18nKey),
      Icon: BUILTIN_ICONS[b.key] ?? ListChecks,
      wide: b.key === 'quick-links',
      caption: b.feature && !features[b.feature]?.enabled ? tl(lang, 'home.settings.needsFeature') : '',
    }));
    const extra = plugins.map((p) => ({ key: p.key as string, label: p.label, Icon: p.Icon, wide: p.widget.wide === true, caption: tl(lang, 'home.settings.plugin', { name: localize(p.entry.plugin.name, lang) }) }));
    const all = [...own, ...extra];
    const order = orderedHomeKeys(
      all.map((b) => b.key),
      layout
    );
    return order.map((k) => all.find((b) => b.key === k)!);
  }, [lang, layout, features, plugins]);
  const keys = boxes.map((b) => b.key);

  const save = async (next: HomeLayout) => {
    setBusy(true);
    try {
      await vault.setHomeLayout(next);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };
  const off = locked || busy;

  return (
    <div>
      <PageHeader title={tl(lang, 'settings.homeTitle')} subtitle={tl(lang, 'home.settings.intro')} />
      <PageBody>
        <Panel
          label={tl(lang, 'home.settings.list')}
          labelId="home-settings-heading"
          aside={
            <button type="button" className="btn-outlined" disabled={off || (!layout.order.length && !layout.hidden.length && !layout.wide?.length && !layout.narrow?.length)} onClick={() => void save({ order: [], hidden: [] })}>
              {tl(lang, 'home.settings.reset')}
            </button>
          }
        >
          <ul aria-labelledby="home-settings-heading" data-home-settings>
            {boxes.map((b, i) => {
              const shown = !layout.hidden.includes(b.key);
              return (
                <li key={b.key} className="flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0" data-home-box={b.key}>
                  <span className="shrink-0 text-muted">
                    <b.Icon size={18} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-body-m ${shown ? 'text-text' : 'text-muted'}`}>{b.label}</span>
                    {b.caption && <span className="block truncate text-caption text-muted">{b.caption}</span>}
                  </span>
                  <button type="button" className="btn-icon h-8 w-8" disabled={off || i === 0} aria-label={tl(lang, 'home.settings.moveUp', { name: b.label })} title={tl(lang, 'home.settings.moveUp', { name: b.label })} onClick={() => void save(moveHomeKey(layout, keys, b.key, -1))}>
                    <ArrowUp size={16} />
                  </button>
                  <button type="button" className="btn-icon h-8 w-8" disabled={off || i === boxes.length - 1} aria-label={tl(lang, 'home.settings.moveDown', { name: b.label })} title={tl(lang, 'home.settings.moveDown', { name: b.label })} onClick={() => void save(moveHomeKey(layout, keys, b.key, 1))}>
                    <ArrowDown size={16} />
                  </button>
                  <button type="button" className="btn-icon h-8 w-8 aria-pressed:bg-acc-bg aria-pressed:text-acc-hi" disabled={off}
                    aria-pressed={isHomeWide(layout, b.key, b.wide)}
                    aria-label={tl(lang, 'home.settings.wide', { name: b.label })} title={tl(lang, 'home.settings.wide', { name: b.label })}
                    onClick={() => void save(setHomeWide(layout, b.key, !isHomeWide(layout, b.key, b.wide)))}>
                    <WidthNormal size={17} />
                  </button>
                  <Switch checked={shown} disabled={off} label={`${tl(lang, 'home.settings.shown')}: ${b.label}`} onChange={(on) => void save(setHomeHidden(layout, b.key, !on))} />
                </li>
              );
            })}
          </ul>
        </Panel>
        <QuickLinkSettingsPanel />
      </PageBody>
    </div>
  );
}
