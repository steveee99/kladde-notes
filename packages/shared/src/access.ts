/**
 * Access rules: who may use a protected area of Kladde (today the build-time plugins, `plugin:<id>`). A rule lists
 * grants to everyone signed in, to single people, or to the members of a group (optionally from a role in the group
 * on). Admins may always use every area and cannot be taken out; without a rule an area is open to admins only,
 * unless the server's default says otherwise. Admins add other people in Settings → Administration → Permissions.
 */
import { GROUP_ROLES } from './groups.js';
import type { GroupRole } from './types.js';

export type AccessGrantKind = 'everyone' | 'user' | 'group';
export const ACCESS_GRANT_KINDS: readonly AccessGrantKind[] = ['everyone', 'user', 'group'];

export interface AccessGrant {
  kind: AccessGrantKind;
  /** user or group id */
  id?: string;
  /** group: members with at least this role (owner > editor > reader); none: every member */
  role?: GroupRole;
}

/** A protected area as the admin area lists it */
export interface AccessResource {
  /** `plugin:<id>` */
  id: string;
  kind: 'plugin';
  name: { de: string; en: string };
  description?: { de: string; en: string };
  grants: AccessGrant[];
  /** No stored rule: the server's default applies (`grants` shows it) */
  isDefault: boolean;
  updatedAt?: number;
}

/** What the permissions page needs besides the areas: the people and groups to pick from */
export interface AccessOverview {
  resources: AccessResource[];
  users: { id: string; username: string; displayName?: string | null; isAdmin: boolean }[];
  groups: { id: string; name: string }[];
}

export const MAX_ACCESS_GRANTS = 200;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
export const ACCESS_RESOURCE_RE = /^plugin:[a-z][a-z0-9-]{0,39}$/;

export const pluginResource = (pluginId: string): string => `plugin:${pluginId}`;

const RANK: Record<GroupRole, number> = { owner: 3, editor: 2, reader: 1 };

/** Grants from untrusted input: known kinds, valid ids, no duplicates; `everyone` makes the others superfluous */
export function normalizeGrants(raw: unknown): AccessGrant[] {
  if (!Array.isArray(raw)) return [];
  const out: AccessGrant[] = [];
  const seen = new Set<string>();
  for (const r of raw.slice(0, MAX_ACCESS_GRANTS * 2)) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const kind = ACCESS_GRANT_KINDS.includes(o.kind as AccessGrantKind) ? (o.kind as AccessGrantKind) : null;
    if (!kind) continue;
    if (kind === 'everyone') return [{ kind: 'everyone' }];
    const id = typeof o.id === 'string' && ID_RE.test(o.id) ? o.id : '';
    if (!id) continue;
    const role = kind === 'group' && GROUP_ROLES.includes(o.role as GroupRole) && o.role !== 'reader' ? (o.role as GroupRole) : undefined;
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, id, ...(role ? { role } : {}) });
    if (out.length >= MAX_ACCESS_GRANTS) break;
  }
  return out;
}

/**
 * Whether the grants let a person in. Admins always; `roleIn(groupId)` is the person's role in a group, or null
 * when they are no member.
 */
export function grantsAllow(grants: readonly AccessGrant[], user: { id: string; isAdmin: boolean }, roleIn: (groupId: string) => GroupRole | null): boolean {
  if (user.isAdmin) return true;
  for (const g of grants) {
    if (g.kind === 'everyone') return true;
    if (g.kind === 'user' && g.id === user.id) return true;
    if (g.kind === 'group' && g.id) {
      const role = roleIn(g.id);
      if (role && RANK[role] >= RANK[g.role ?? 'reader']) return true;
    }
  }
  return false;
}
