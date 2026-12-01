/**
 * A group's mark: its logo when the owners set one (PNG, JPEG, SVG, … from `/api/avatars/…`), the people icon otherwise.
 * Logos keep their shape inside a square, so wide wordmarks and round icons both fit.
 */
import { safeUrl } from '@kladde/shared';
import { Users } from '../lib/icons';

export function GroupIcon({ group, size = 16, filled, className = '' }: { group?: { logoUrl?: string } | null; size?: number; filled?: boolean; className?: string }) {
  const src = group?.logoUrl ? safeUrl(group.logoUrl) : '';
  if (src)
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        draggable={false}
        className={`shrink-0 rounded-[3px] object-contain ${className}`}
        style={{ width: size, height: size }}
        data-group-logo
      />
    );
  return <Users size={size} filled={filled} className={`shrink-0 ${className}`} />;
}
