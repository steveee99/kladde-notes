import { quickLinkUrl, type QuickLink } from '@kladde/shared';
import { ExternalLink } from '../lib/icons';
import { t } from '../lib/i18n';
import { openInSide, splitAvailable } from '../lib/panes';
import { quickLinkIcon } from '../lib/quickLinks';
import { appUrl, navigate } from '../lib/router';

export function QuickLinks({ links }: { links: (QuickLink & { key: string; source?: string })[] }) {
  if (!links.length) return <p className="px-3.5 py-4 text-body-s text-muted">{t('quickLinks.empty')}</p>;
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-2 p-3.5" aria-labelledby="home-quick-links-heading">
      {links.map((link) => {
        const url = quickLinkUrl(link.href);
        if (!url) return null;
        const external = !url.startsWith('/');
        const Icon = quickLinkIcon(link);
        const note = /^\/n\/([a-z0-9_-]+)$/i.exec(url);
        return (
          <li key={link.key} className="min-w-0">
            <a className="card group flex h-full min-h-[72px] items-center gap-2.5 px-3 py-2.5 text-text hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-acc"
              href={external ? url : appUrl(url)}
              target={external ? '_blank' : undefined}
              rel={external ? 'noopener noreferrer' : undefined}
              onClick={(event) => {
                if (external || event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey) return;
                event.preventDefault();
                if ((event.ctrlKey || event.metaKey) && splitAvailable()) openInSide(note?.[1] ?? url);
                else navigate(url);
              }}>
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-acc-bg text-acc-hi"><Icon size={18} /></span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-label-m">{link.label}</span>
                {link.source && <span className="block break-words text-caption text-muted">{link.source}</span>}
                {external && <span className="sr-only"> {t('quickLinks.newTab')}</span>}
              </span>
              {external && Icon !== ExternalLink && <ExternalLink size={13} className="shrink-0 text-muted" />}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
