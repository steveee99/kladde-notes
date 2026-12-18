import { safeUrl } from './util.js';

export interface QuickLink {
  id: string;
  label: string;
  href: string;
  icon?: string;
}

export const MAX_QUICK_LINKS = 40;
export const QUICK_LINK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function quickLinkUrl(raw: unknown): string | null {
  const href = safeUrl(raw);
  // eslint-disable-next-line no-control-regex
  if (!href || href.length > 2000 || /[\\\s\x00-\x1f\x7f]/.test(href)) return null;
  try {
    if (/^https?:\/\/[^/]/i.test(href)) return new URL(href).href.length <= 2000 ? href : null;
    if (!href.startsWith('/') || href.startsWith('//')) return null;
    const url = new URL(href, 'https://kladde.invalid');
    if (url.pathname !== href.split(/[?#]/, 1)[0]) return null;
    decodeURIComponent(url.pathname);
    return href;
  } catch {
    return null;
  }
}

export function normalizeQuickLinks(raw: unknown): QuickLink[] {
  if (!Array.isArray(raw)) return [];
  const links = new Map<string, QuickLink>();
  for (const item of raw) {
    if (!item || typeof item.id !== 'string' || !QUICK_LINK_ID.test(item.id) || links.has(item.id)) continue;
    const href = quickLinkUrl(item.href);
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 100) : '';
    if (!href || !label) continue;
    const icon = typeof item.icon === 'string' && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(item.icon) ? item.icon : undefined;
    links.set(item.id, { id: item.id, label, href, ...(icon ? { icon } : {}) });
    if (links.size === MAX_QUICK_LINKS) break;
  }
  return [...links.values()];
}
