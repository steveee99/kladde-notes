import type { DatabaseSync } from 'node:sqlite';
import { grantsAllow, normalizeGrants, type AccessGrant, type AccessOverview, type AccessResource, type GroupRole } from '@kladde/shared';
import type { UserStore } from '../UserStore.js';

/** A protected area some part of Kladde registers (today: every loaded plugin) */
export interface AccessArea {
  id: string;
  kind: AccessResource['kind'];
  name: AccessResource['name'];
  description?: AccessResource['description'];
}

export interface AccessControlOptions {
  db: DatabaseSync;
  users: UserStore;
  /** The person's role in a group, null when they are no member */
  roleIn: (groupId: string, userId: string) => GroupRole | null;
  /** Every group, for the permissions page */
  groups: () => { id: string; name: string }[];
  /** The areas to manage */
  areas: () => AccessArea[];
  /** Grants of an area without a stored rule; empty: admins only */
  defaultGrants?: AccessGrant[];
  /** Single-user desktop mode: the one person may use everything */
  standalone?: boolean;
}

export class AccessError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

interface Row {
  resource: string;
  grants: string;
  updated_at: number;
}

/**
 * The general permissions of Kladde: per protected area the people, groups (from a role on) or everyone who may use
 * it besides the admins, who always may. Rules live in `access_rules`; an area without a rule follows
 * `defaultGrants` (admins only unless `PLUGIN_ACCESS_DEFAULT=everyone`). Checked on every request of an area, so a
 * change applies at once.
 */
export class AccessControl {
  constructor(private readonly opts: AccessControlOptions) {}

  private rule(resource: string): { grants: AccessGrant[]; updatedAt: number } | null {
    const row = this.opts.db.prepare('SELECT resource, grants, updated_at FROM access_rules WHERE resource = ?').get(resource) as Row | undefined;
    if (!row) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(row.grants);
    } catch {
      raw = [];
    }
    return { grants: normalizeGrants(raw), updatedAt: row.updated_at };
  }

  grantsOf(resource: string): AccessGrant[] {
    return this.rule(resource)?.grants ?? this.opts.defaultGrants ?? [];
  }

  /** Whether the person may use the area: admins always, others by the area's grants */
  allows(userId: string, resource: string): boolean {
    if (this.opts.standalone) return true;
    const user = this.opts.users.getUser(userId);
    if (!user || user.bannedAt) return false;
    return grantsAllow(this.grantsOf(resource), user, (groupId) => this.opts.roleIn(groupId, userId));
  }

  overview(): AccessOverview {
    const resources = this.opts.areas().map((a): AccessResource => {
      const rule = this.rule(a.id);
      return {
        id: a.id,
        kind: a.kind,
        name: a.name,
        ...(a.description ? { description: a.description } : {}),
        grants: rule?.grants ?? this.opts.defaultGrants ?? [],
        isDefault: !rule,
        ...(rule ? { updatedAt: rule.updatedAt } : {}),
      };
    });
    return {
      resources,
      users: this.opts.users.listUsers().map((u) => ({ id: u.id, username: u.username, displayName: u.displayName ?? null, isAdmin: u.isAdmin })),
      groups: this.opts.groups(),
    };
  }

  /** Stores the grants of an area; people and groups that do not exist are dropped */
  setGrants(resource: string, raw: unknown, byUserId: string, now = Date.now()): AccessGrant[] {
    if (!this.opts.areas().some((a) => a.id === resource)) throw new AccessError('Diesen Bereich gibt es nicht.', 404);
    const groups = new Set(this.opts.groups().map((g) => g.id));
    const grants = normalizeGrants(raw).filter((g) => g.kind === 'everyone' || (g.kind === 'user' ? !!this.opts.users.getUser(g.id!) : groups.has(g.id!)));
    this.opts.db
      .prepare(
        `INSERT INTO access_rules (resource, grants, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(resource) DO UPDATE SET grants = excluded.grants, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
      )
      .run(resource, JSON.stringify(grants), now, byUserId);
    return grants;
  }

  /** Back to the server's default for the area */
  reset(resource: string): void {
    this.opts.db.prepare('DELETE FROM access_rules WHERE resource = ?').run(resource);
  }
}

/** `PLUGIN_ACCESS_DEFAULT`: `admins` (default) or `everyone` for areas without a rule */
export function defaultGrantsFromEnv(env: NodeJS.ProcessEnv): AccessGrant[] {
  const v = env.PLUGIN_ACCESS_DEFAULT?.trim().toLowerCase();
  if (v && v !== 'admins' && v !== 'everyone') console.warn(`PLUGIN_ACCESS_DEFAULT="${v}" is unknown – only admins may use plugins without a rule.`);
  return v === 'everyone' ? [{ kind: 'everyone' }] : [];
}
