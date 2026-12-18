import { normalizeQuickLinks, type GroupInfo, type QuickLink } from '@kladde/shared';
import { vault } from './vault';
import { api } from '../lib/api';
import { t, tl, type Lang } from '../lib/i18n';
import { isReadOnly } from '../lib/readOnly';
import { normalizeQuickLinkSettings, QUICK_LINKS_SETTING, type QuickLinkSettings } from '../lib/quickLinks';
import { pluginQuickLinkSources } from '../plugins/registry';

interface QuickLinkSource {
  key: string;
  name: string;
  links: QuickLink[];
  group?: GroupInfo;
}

export function quickLinkSettings(): QuickLinkSettings {
  return normalizeQuickLinkSettings(vault.setting(QUICK_LINKS_SETTING));
}

export async function saveQuickLinkSettings(settings: QuickLinkSettings) {
  if (isReadOnly()) throw new Error(t('vault.readOnlyError'));
  await vault.setSetting(QUICK_LINKS_SETTING, normalizeQuickLinkSettings(settings));
}

export function quickLinkSources(lang: Lang, home = false): QuickLinkSource[] {
  return [
    { key: 'personal', name: tl(lang, 'quickLinks.personal'), links: quickLinkSettings().links },
    ...vault.groups.map((group) => ({ key: `group:${group.id}`, name: group.name, links: normalizeQuickLinks(group.quickLinks), group })),
    ...pluginQuickLinkSources(lang, home),
  ];
}

export async function saveGroupQuickLinks(group: GroupInfo, links: QuickLink[]) {
  // Always pull, including on conflict, so a retry can use the current list and revision.
  try {
    await api(`/groups/${encodeURIComponent(group.id)}/quick-links`, { method: 'PUT', json: { links, version: group.quickLinksVersion ?? 0 } });
  } finally {
    await vault.sync();
  }
}
