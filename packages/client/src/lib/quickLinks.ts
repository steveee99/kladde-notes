import { normalizeQuickLinks, type QuickLink } from '@kladde/shared';
import { Activity, Briefcase, CalendarDays, Code, ExternalLink, FileText, Folder, GitBranch, Globe, Kanban, Link2, ListChecks, Search, Users } from './icons';

export const QUICK_LINKS_SETTING = 'quickLinks';

export const quickLinkIcons = { Activity, Briefcase, CalendarDays, Code, ExternalLink, FileText, Folder, GitBranch, Globe, Kanban, Link2, ListChecks, Search, Users };

export function quickLinkIcon(link: QuickLink) {
  if (link.icon && Object.hasOwn(quickLinkIcons, link.icon)) return quickLinkIcons[link.icon as keyof typeof quickLinkIcons];
  return link.href.startsWith('/') ? Link2 : ExternalLink;
}

export interface QuickLinkSettings {
  links: QuickLink[];
  hiddenSources: string[];
  hiddenLinks: string[];
}

function visibilityKeys(value: unknown): string[] {
  return [...new Set(Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string' && /^[a-z0-9][a-z0-9:_-]{0,135}$/.test(key)) : [])].slice(0, 1000);
}

export function normalizeQuickLinkSettings(value: unknown): QuickLinkSettings {
  const raw = value && typeof value === 'object' ? value as Partial<QuickLinkSettings> : {};
  return {
    links: normalizeQuickLinks(raw.links),
    hiddenSources: visibilityKeys(raw.hiddenSources),
    hiddenLinks: visibilityKeys(raw.hiddenLinks),
  };
}
