import { describe, expect, it } from 'vitest';
import { grantsAllow, normalizeGrants, type GroupRole } from '../src/index';

const member = (roles: Record<string, GroupRole>) => (groupId: string) => roles[groupId] ?? null;

describe('access rules', () => {
  it('always lets admins in, others only with a grant', () => {
    expect(grantsAllow([], { id: 'a', isAdmin: true }, member({}))).toBe(true);
    expect(grantsAllow([], { id: 'b', isAdmin: false }, member({}))).toBe(false);
    expect(grantsAllow([{ kind: 'everyone' }], { id: 'b', isAdmin: false }, member({}))).toBe(true);
    expect(grantsAllow([{ kind: 'user', id: 'b' }], { id: 'b', isAdmin: false }, member({}))).toBe(true);
    expect(grantsAllow([{ kind: 'user', id: 'c' }], { id: 'b', isAdmin: false }, member({}))).toBe(false);
  });

  it('lets members of a group in, from a role on', () => {
    const grants = [{ kind: 'group' as const, id: 'team', role: 'editor' as const }];
    expect(grantsAllow(grants, { id: 'b', isAdmin: false }, member({ team: 'owner' }))).toBe(true);
    expect(grantsAllow(grants, { id: 'b', isAdmin: false }, member({ team: 'editor' }))).toBe(true);
    expect(grantsAllow(grants, { id: 'b', isAdmin: false }, member({ team: 'reader' }))).toBe(false);
    expect(grantsAllow([{ kind: 'group', id: 'team' }], { id: 'b', isAdmin: false }, member({ team: 'reader' }))).toBe(true);
    expect(grantsAllow([{ kind: 'group', id: 'team' }], { id: 'b', isAdmin: false }, member({ other: 'owner' }))).toBe(false);
  });

  it('cleans grants from untrusted input', () => {
    expect(normalizeGrants('x')).toEqual([]);
    expect(
      normalizeGrants([{ kind: 'user', id: 'a' }, { kind: 'user', id: 'a' }, { kind: 'group', id: 'g', role: 'reader' }, { kind: 'group', id: 'h', role: 'owner' }, { kind: 'role', id: 'x' }, { kind: 'user', id: 'bad id!' }])
    ).toEqual([{ kind: 'user', id: 'a' }, { kind: 'group', id: 'g' }, { kind: 'group', id: 'h', role: 'owner' }]);
    expect(normalizeGrants([{ kind: 'user', id: 'a' }, { kind: 'everyone' }])).toEqual([{ kind: 'everyone' }]);
  });
});
