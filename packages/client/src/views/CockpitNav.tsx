import { useEffect, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { isCockpitColor, resolveNavButton, type CockpitLayoutWidget, type CockpitNavTarget } from '@kladde/shared';
import { ensureConnections, useConnections } from '../data/cockpit';
import { vault } from '../data/vault';
import { FileText, Link2 } from '../lib/icons';
import { tl, useLang } from '../lib/i18n';
import { openNoteLink } from '../lib/panes';
import { appUrl, match, navigate } from '../lib/router';
import { openSavedSearch } from '../lib/savedSearch';
import { ACTION_ICONS } from './cockpitIcons';

const tokens = new Map([
  ['accent', '--acc'], ['green', '--green'], ['amber', '--amber'],
  ['red', '--red'], ['violet', '--violet'], ['neutral', '--text'],
]);

/** Black or white, whichever has the higher WCAG contrast ratio against the custom fill. */
function onColor(hex: string): string {
  const channels = [1, 3, 5].map((start) => {
    const s = parseInt(hex.slice(start, start + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  return luminance >= Math.sqrt(0.0525) - 0.05 ? '#000' : '#fff';
}

function internalRoute(target: CockpitNavTarget): string | null {
  if (target.kind === 'route') return target.value;
  const id = target.kind === 'note' ? target.value : vault.online ? vault.resolveLink(target.value) : vault.links().resolve(target.value);
  return id ? `/n/${encodeURIComponent(id)}` : null;
}

function openRoute(route: string) {
  const { pathname, search, hash } = new URL(route, location.origin);
  const note = match(pathname, '/n/:id');
  const saved = pathname === '/search' && new URLSearchParams(search).get('saved');
  const searchEntry = saved && vault.savedSearches().find((entry) => entry.id === saved || entry.name === saved);
  if (note?.id) openNoteLink(note.id, search + hash);
  else if (searchEntry) openSavedSearch(searchEntry);
  else navigate(route);
}

const emptyVars = {};

export function CockpitNav({ widget, vars = emptyVars, actions, className, style }: {
  widget: CockpitLayoutWidget;
  vars?: Record<string, string>;
  actions?: ReactNode;
  className: string;
  style?: CSSProperties;
}) {
  const lang = useLang();
  const { connections } = useConnections();
  useSyncExternalStore(vault.subscribe, vault.getAutoLinkStamp);
  useEffect(() => void ensureConnections(), []);
  const me = connections?.gitlab?.username ?? vault.actorName;
  return (
    <nav aria-label={widget.title || tl(lang, 'cockpit.layout.nav')} data-cockpit-layout="nav" className={`min-w-0 py-2 ${className}`} style={style}>
      {(widget.title || actions) && (
        <div className="mb-2 flex items-center justify-between gap-2">
          {widget.title && <h2 className="panel-title">{widget.title}</h2>}
          {actions && <div className="ml-auto flex shrink-0 items-center">{actions}</div>}
        </div>
      )}
      <div className="cockpit-nav-buttons" data-layout={widget.layout ?? 'row'} data-size={widget.size ?? 'normal'}>
        {(widget.buttons ?? []).map((button, index) => {
          const { label, tooltip, target, hidden } = resolveNavButton(button, vars, me);
          if (hidden) return null;
          const external = target?.kind === 'external';
          const route = target && !external ? internalRoute(target) : null;
          const custom = isCockpitColor(button.color);
          const colors = {
            '--nav-tone': custom ? button.color : `rgb(var(${tokens.get(button.color) ?? '--acc'}))`,
            '--nav-on-tone': custom ? onColor(button.color) : button.color === 'neutral' ? 'rgb(var(--bg))' : 'rgb(var(--on-acc))',
          } as CSSProperties;
          const Icon = (button.icon && ACTION_ICONS[button.icon]) || (external ? ACTION_ICONS.link : target?.kind === 'note' || target?.kind === 'wiki' ? FileText : Link2);
          const content = <><Icon size={18} /><span className="min-w-0 break-words">{label}</span></>;
          const props = { className: 'cockpit-nav-button', 'data-style': button.style, style: colors, title: tooltip || undefined };
          const href = external ? target.value : route ? appUrl(route) : null;
          if (!href) return <span key={index} {...props} aria-disabled="true">{content}</span>;
          return (
            <a key={index} {...props} href={href}
              target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}
              onClick={route ? (event) => {
                if (event.altKey || event.shiftKey || ((event.ctrlKey || event.metaKey) && !route.startsWith('/n/'))) return;
                event.preventDefault();
                openRoute(route);
              } : undefined}
            >
              {content}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
