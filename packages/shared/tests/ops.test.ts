import { describe, expect, it } from 'vitest';
import { setFrontmatter } from '../src/markdown.js';
import { applyOnlineOpContent, applyTaskToggleOp, resolveTaskLine, validateOnlineOp } from '../src/ops.js';

describe('validateOnlineOp', () => {
  it('accepts valid ops of all five kinds', () => {
    expect(validateOnlineOp({ kind: 'task.toggle', noteId: 'note-1234', line: 2, text: 'Buy milk' })).toEqual({
      kind: 'task.toggle',
      noteId: 'note-1234',
      line: 2,
      text: 'Buy milk',
    });
    expect(validateOnlineOp({ kind: 'ticket.set', noteId: 'note-1234', fields: { status: 'done', estimate: 3 } })).toEqual({
      kind: 'ticket.set',
      noteId: 'note-1234',
      fields: { status: 'done', estimate: 3 },
    });
    expect(validateOnlineOp({ kind: 'db.setCell', noteId: 'note-1234', property: 'Pages', propertyType: 'number', value: 42 })).toEqual({
      kind: 'db.setCell',
      noteId: 'note-1234',
      property: 'Pages',
      propertyType: 'number',
      value: 42,
    });
    expect(validateOnlineOp({ kind: 'frontmatter.set', noteId: 'note-1234', updates: { status: 'active', old: null } })).toEqual({
      kind: 'frontmatter.set',
      noteId: 'note-1234',
      updates: { status: 'active', old: null },
    });
    expect(validateOnlineOp({ kind: 'tag.rename', from: '#OldTag', to: 'new-tag' })).toEqual({
      kind: 'tag.rename',
      from: 'oldtag',
      to: 'new-tag',
    });
  });

  it('rejects malformed or unsafe payloads', () => {
    expect(validateOnlineOp(null)).toBeNull();
    expect(validateOnlineOp({ kind: 'task.toggle', noteId: '', line: 0, text: 'a' })).toBeNull();
    expect(validateOnlineOp({ kind: 'task.toggle', noteId: 'note-1234', line: -1, text: 'a' })).toBeNull();
    expect(validateOnlineOp({ kind: 'task.toggle', noteId: 'note-1234', line: 1.5, text: 'a' })).toBeNull();
    expect(validateOnlineOp({ kind: 'ticket.set', noteId: 'note-1234', fields: { unknown: 'x' } })).toBeNull();
    expect(validateOnlineOp({ kind: 'ticket.set', noteId: 'note-1234', fields: {} })).toBeNull();
    expect(validateOnlineOp({ kind: 'frontmatter.set', noteId: 'note-1234', updates: { 'bad.key': '1' } })).toBeNull();
    expect(validateOnlineOp({ kind: 'frontmatter.set', noteId: 'note-1234', updates: { title: 'line1\nline2' } })).toBeNull();
    expect(validateOnlineOp({ kind: 'tag.rename', from: 'same', to: 'same' })).toBeNull();
    expect(validateOnlineOp({ kind: 'tag.rename', from: 'bad tag!', to: 'ok' })).toBeNull();
  });

  it('rejects reserved and line-breaking property names', () => {
    const noteId = 'note-1234';
    // JSON.parse makes `__proto__` an own key, as in a request body
    const proto: unknown = JSON.parse('{"__proto__":"x"}');
    expect(validateOnlineOp({ kind: 'frontmatter.set', noteId, updates: proto })).toBeNull();
    expect(validateOnlineOp({ kind: 'frontmatter.set', noteId, updates: { constructor: 'x' } })).toBeNull();
    expect(validateOnlineOp({ kind: 'ticket.set', noteId, fields: proto })).toBeNull();
    expect(validateOnlineOp({ kind: 'db.setCell', noteId, property: 'a\nb', value: 'x' })).toBeNull();
    expect(validateOnlineOp({ kind: 'db.setCell', noteId, property: '__proto__', value: 'x' })).toBeNull();
  });

  it('copies ticket fields whatever order the request has', () => {
    expect(validateOnlineOp({ kind: 'ticket.set', noteId: 'note-1234', fields: { estimate: 3, status: 'done' } })).toMatchObject({
      fields: { status: 'done', estimate: 3 },
    });
  });
});

describe('setFrontmatter keys', () => {
  it('matches a key case-insensitively and writes the new spelling', () => {
    expect(setFrontmatter('---\nStatus: a\n---\nbody', { status: 'b' })).toBe('---\nstatus: b\n---\nbody');
  });

  it('takes regex characters in a key literally', () => {
    expect(setFrontmatter('---\naxb: 1\n---\n', { 'a.b': '2' })).toBe('---\naxb: 1\na.b: 2\n---\n');
    expect(setFrontmatter('---\na: 1\n---\n', { 'a(': '2' })).toBe('---\na: 1\na(: 2\n---\n');
  });
});

describe('resolveTaskLine & applyTaskToggleOp', () => {
  const today = new Date(2026, 11, 15);

  it('matches exact line and falls back to closest shifted line with matching text', () => {
    const doc = ['# Title', '- [ ] Alpha', '- [ ] Beta', '- [ ] Alpha'].join('\n');
    expect(resolveTaskLine(doc, 1, 'Alpha', today)).toBe(1);
    expect(resolveTaskLine(doc, 0, 'Alpha', today)).toBe(1);
    expect(resolveTaskLine(doc, 4, 'Alpha', today)).toBe(3);
    expect(resolveTaskLine(doc, 2, 'Missing', today)).toBeNull();
  });

  it('toggles shifted task and completes parents when requested', () => {
    const doc = ['# Note', 'Inserted line', '- [ ] Parent', '  - [ ] Child'].join('\n');
    const res = applyTaskToggleOp(doc, { line: 2, text: 'Child', completeParents: true }, today);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.line).toBe(3);
      expect(res.content).toContain('- [x] Parent ✅ 2026-12-15');
      expect(res.content).toContain('  - [x] Child ✅ 2026-12-15');
    }
  });

  it('reports conflict when task text cannot be found', () => {
    const doc = '- [ ] Renamed task\n';
    expect(applyTaskToggleOp(doc, { line: 0, text: 'Original task' }, today)).toEqual({ ok: false, reason: 'conflict' });
  });
});

describe('applyOnlineOpContent', () => {
  it('guards remote notes against task.toggle and applies ticket/db/frontmatter ops', () => {
    const remote = '---\ntype: remote\nsource: https://gitlab.example.com/group/repo/-/blob/main/README.md\n---\n- [ ] Remote task\n';
    expect(applyOnlineOpContent(remote, { kind: 'task.toggle', noteId: 'r1', line: 4, text: 'Remote task' })).toEqual({
      ok: false,
      reason: 'invalid',
    });

    const ticket = '---\ntype: ticket\nid: APP-1\nstatus: open\n---\nBody\n';
    const tRes = applyOnlineOpContent(ticket, { kind: 'ticket.set', noteId: 't1', fields: { status: 'doing', estimate: 5 } });
    expect(tRes.ok).toBe(true);
    if (tRes.ok) {
      expect(tRes.content).toContain('status: doing');
      expect(tRes.content).toContain('estimate: 5');
    }

    expect(applyOnlineOpContent('# Plain note', { kind: 'ticket.set', noteId: 'p1', fields: { status: 'done' } })).toEqual({
      ok: false,
      reason: 'conflict',
    });

    const dbRow = '---\nPages: 100\n---\nBook\n';
    const dRes = applyOnlineOpContent(
      dbRow,
      { kind: 'db.setCell', noteId: 'd1', property: 'Pages', propertyType: 'number', value: 250 },
      { dbProperty: { name: 'Pages', type: 'number', options: [], default: '' } }
    );
    expect(dRes.ok).toBe(true);
    if (dRes.ok) expect(dRes.content).toContain('Pages: 250');

    const fmRes = applyOnlineOpContent('---\nstatus: open\nkeep: yes\n---\nBody\n', {
      kind: 'frontmatter.set',
      noteId: 'f1',
      updates: { status: 'done', keep: null },
    });
    expect(fmRes.ok).toBe(true);
    if (fmRes.ok) {
      expect(fmRes.content).toContain('status: done');
      expect(fmRes.content).not.toContain('keep:');
    }
  });
});
