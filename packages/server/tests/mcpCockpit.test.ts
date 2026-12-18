import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import {
  COCKPIT_MAX_WIDGETS,
  isDashboardPath,
  isLayoutWidget,
  parseCockpitBlock,
  parseDashboardNote,
  repoDashboard,
  shareDashboard,
  shareWidget,
  blankWidget,
  type CockpitConnections,
  type CockpitResult,
  type CockpitSourceDef,
  type CockpitWidget,
} from '@kladde/shared';
import { openDatabase } from '../src/db';
import { DataCipher } from '../src/crypto';
import { UserStore } from '../src/UserStore';
import { NoteStore } from '../src/NoteStore';
import { GroupStore } from '../src/GroupStore';
import { handleMessage } from '../src/mcp/protocol';
import type { ToolContext } from '../src/mcp/tools';

// MCP tools for cockpit dashboards: discovery, building dashboards tile by tile with version checks, warnings for
// what normalization drops, previews with a fake connection

const db = openDatabase(':memory:');
const users = new UserStore(db);
const notes = new NoteStore(db, new DataCipher(crypto.randomBytes(32)));
const groups = new GroupStore(db);
const anna = users.createUser('anna');
const ben = users.createUser('ben');
const cara = users.createUser('cara');
const dora = users.createUser('dora');

const pluginDef: CockpitSourceDef = {
  kind: 'plugin:logbook:entries',
  provider: 'plugin',
  label: { de: 'Logbuch', en: 'Logbook' },
  description: { de: 'Einträge', en: 'Entries' },
  params: [{ key: 'topic', label: { de: 'Thema', en: 'Topic' }, type: 'text' }],
  fields: [
    { key: 'title', label: { de: 'Titel', en: 'Title' }, type: 'text' },
    { key: 'at', label: { de: 'Zeit', en: 'At' }, type: 'date' },
  ],
  defaultFields: ['title', 'at'],
  titleField: 'title',
};

const connections: CockpitConnections = {
  gitlab: { instanceId: 'gl', url: 'https://gitlab.example.com', username: 'anna', name: 'Anna', updatedAt: 1 },
  jira: { url: 'https://jira.example.com', kind: 'cloud', email: 'anna@secret.example', accountName: 'Anna', updatedAt: 1 },
  jenkinsInstances: [{ id: 'j1', name: 'CI', url: 'https://ci.example.com', username: 'anna', displayName: 'Anna', updatedAt: 1 }],
  instances: [{ id: 'gl', url: 'https://gitlab.example.com' }],
  atlassianInstances: [],
  simulator: { token: 'sim-secret' } as unknown as CockpitConnections['simulator'],
};

const calls: { widget: CockpitWidget; vars: Record<string, string> }[] = [];
const fakeCockpit: NonNullable<ToolContext['cockpit']> = {
  sourceDefsFor: (u) => (u === anna.id ? [pluginDef] : []),
  connections: () => connections,
  async run(_u, widget, vars = {}): Promise<CockpitResult> {
    calls.push({ widget, vars });
    if (JSON.stringify(widget.source.params).includes('{{') || (widget.source.params.project as string | undefined)?.includes('{{')) return { problem: 'missing_var', missing: ['repo'] };
    const rows = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, url: `https://x.example/${i}`, values: { title: `Row ${i}`, iid: `!${i}`, status: 'opened', extra: 'x' }, related: [] }));
    return { rows: rows as never, total: 12, fetchedAt: 0 };
  },
};

const settings = (userId: string, cockpit: boolean) => ({
  id: `syssettings-${userId}`,
  baseVersion: notes.ownedNotes(userId).find((n) => n.id === `syssettings-${userId}`)?.version ?? 0,
  path: '.kladde/settings.json',
  content: JSON.stringify({ features: { cockpit: { enabled: cockpit } } }),
  deleted: false,
  createdAt: 1,
  updatedAt: Date.now(),
});

let id = 0;
async function call(userId: string, name: string, args: Record<string, unknown> = {}) {
  const answer = (await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, { userId, canWrite: true, notes, agent: 'claude', cockpit: fakeCockpit })) as {
    result: { isError?: boolean; content: { text: string }[]; structuredContent?: any };
  };
  return answer.result;
}
async function ok(userId: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call(userId, name, args);
  if (r.isError) throw new Error(r.content[0].text);
  return r.structuredContent;
}
async function fail(userId: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call(userId, name, args);
  expect(r.isError, JSON.stringify(r.structuredContent)).toBe(true);
  return r.content[0].text;
}
const noteOf = (userId: string, noteId: string) => notes.ownedNotes(userId).find((n) => n.id === noteId)!;

beforeAll(() => {
  for (const u of [anna, cara, dora]) notes.push(u.id, [settings(u.id, true)]);
  notes.push(ben.id, [settings(ben.id, false)]);
});
afterAll(() => db.close());

describe('cockpit tools: access and discovery', () => {
  it('need the cockpit; instructions mention them; read-only connections do not see write tools', async () => {
    expect(await fail(ben.id, 'dashboard_list')).toContain('Cockpit');
    const init = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { userId: anna.id, canWrite: true, notes })) as { result: { instructions: string } };
    expect(init.result.instructions).toContain('cockpit_sources');
    const list = (await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { userId: anna.id, canWrite: false, notes })) as { result: { tools: { name: string }[] } };
    const names = list.result.tools.map((t) => t.name);
    expect(names).toContain('dashboard_list');
    expect(names).not.toContain('dashboard_create');
    expect(names).not.toContain('dashboard_add_widget');
  });

  it('explains the format from the constants and lists sources, connections and templates', async () => {
    const guide = await ok(anna.id, 'cockpit_guide');
    expect(guide.format).toContain(`at most ${COCKPIT_MAX_WIDGETS} tiles`);
    expect(guide.format).toContain('older_than');
    expect(guide.limits.widgets).toBe(COCKPIT_MAX_WIDGETS);

    const sources = await ok(anna.id, 'cockpit_sources');
    expect(sources.sources.find((s: { kind: string }) => s.kind === 'gitlab.mrs')).toMatchObject({ provider: 'gitlab', connected: true });
    expect(sources.sources.some((s: { kind: string }) => s.kind === 'plugin:logbook:entries')).toBe(true);
    expect((await ok(cara.id, 'cockpit_sources')).sources.some((s: { kind: string }) => s.kind === 'plugin:logbook:entries')).toBe(false);
    expect((await ok(anna.id, 'cockpit_sources', { provider: 'jenkins' })).sources.every((s: { provider: string }) => s.provider === 'jenkins')).toBe(true);
    const one = await ok(anna.id, 'cockpit_sources', { kind: 'gitlab.mrs' });
    expect(one.params.length).toBeGreaterThan(0);
    expect(one.fields.length).toBeGreaterThan(0);
    expect(one.defaultFields.length).toBeGreaterThan(0);
    expect(one.titleField).toBeTruthy();
    expect(one.views).toContain('board');
    expect(await fail(anna.id, 'cockpit_sources', { kind: 'nope' })).toContain('gibt es nicht');

    const conn = JSON.stringify(await ok(anna.id, 'cockpit_connections'));
    expect(conn).toContain('gitlab.example.com');
    expect(conn).toContain('"id":"j1"');
    for (const secret of ['email', 'secret', 'token', 'simulator']) expect(conn).not.toContain(secret);

    const templates = await ok(anna.id, 'cockpit_templates');
    expect(templates.templates.map((t: { id: string }) => t.id)).toEqual(['default', 'repo', 'review', 'jira']);
  });
});

describe('dashboards and widgets', () => {
  it('builds a dashboard from scratch tile by tile, with warnings, and round-trips through the client parser', async () => {
    const created = await ok(anna.id, 'dashboard_create', { title: 'Team' });
    expect(created.dashboard.widgets).toEqual([]);
    const dash = created.id as string;
    let version = created.version as number;

    const added = await ok(anna.id, 'dashboard_add_widget', {
      dashboard: dash,
      version,
      source: { kind: 'gitlab.mrs', params: { project: 'team/api', foo: 'bar' } },
      view: 'board',
      limit: 999,
      fields: ['title', 'nope'],
    });
    expect(added.version).toBeGreaterThan(version);
    version = added.version;
    expect(added.warnings.join('\n')).toContain('foo');
    expect(added.warnings.join('\n')).toContain('groupBy');
    expect(added.warnings.join('\n')).toContain('limit');
    expect(added.warnings.join('\n')).toContain('nope');
    const mr = added.widget as string;
    expect((await ok(anna.id, 'dashboard_read', { dashboard: dash })).dashboard.widgets[0].limit).toBe(300);

    const head = await ok(anna.id, 'dashboard_add_widget', { dashboard: dash, version, type: 'heading', title: 'Überblick', position: 0 });
    version = head.version;
    const div = await ok(anna.id, 'dashboard_add_widget', { dashboard: dash, version, type: 'divider', position: { after: mr } });
    version = div.version;
    const order = async () => (await ok(anna.id, 'dashboard_read', { dashboard: dash })).dashboard.widgets.map((w: { id: string }) => w.id);
    expect(await order()).toEqual([head.widget, mr, div.widget]);

    const upd = await ok(anna.id, 'dashboard_update_widget', { dashboard: dash, version, widget: mr, title: 'Offene MRs', view: 'list', position: 0, source: { params: { foo: null, state: 'merged' } } });
    version = upd.version;
    expect(await order()).toEqual([mr, head.widget, div.widget]);
    const read = await ok(anna.id, 'dashboard_read', { dashboard: dash });
    expect(read.dashboard.widgets[0]).toMatchObject({ title: 'Offene MRs', view: 'list', source: { params: { project: 'team/api', state: 'merged' } } });
    expect(await fail(anna.id, 'dashboard_update_widget', { dashboard: dash, version, widget: mr, position: { after: mr } })).toContain('hinter sich selbst');

    const rem = await ok(anna.id, 'dashboard_remove_widget', { dashboard: dash, version, widget: div.widget });
    expect(rem.version).toBeGreaterThan(version);
    version = rem.version;
    expect(await order()).toEqual([mr, head.widget]);
    expect(await fail(anna.id, 'dashboard_remove_widget', { dashboard: dash, version, widget: 'weg' })).toContain('gibt es nicht');

    const upd2 = await ok(anna.id, 'dashboard_update', { dashboard: dash, version, title: 'Team Board', columns: 3, vars: { repo: 'team/api' } });
    version = upd2.version;
    const stored = noteOf(anna.id, dash);
    expect(stored.version).toBe(version);
    expect(isDashboardPath(stored.path)).toBe(true);
    expect(stored.path.includes('/')).toBe(false);
    const parsed = parseDashboardNote(stored.content, [pluginDef]);
    expect(parsed).toEqual((await ok(anna.id, 'dashboard_read', { dashboard: dash })).dashboard);
    expect(parsed).toMatchObject({ title: 'Team Board', columns: 3, vars: { repo: 'team/api' } });

    const list = await ok(anna.id, 'dashboard_list');
    expect(list.dashboards.find((d: { id: string }) => d.id === dash)).toMatchObject({ title: 'Team Board', widgets: 2, columns: 3 });
  });

  it('creates from a template and from shared JSON', async () => {
    expect(await fail(anna.id, 'dashboard_create', { title: 'Repo', template: 'repo', params: {} })).toContain('repo: required');
    const t = await ok(anna.id, 'dashboard_create', { title: 'Repo', template: 'repo', params: { repo: 'team/api' } });
    expect(t.dashboard.widgets.length).toBeGreaterThan(0);
    expect(t.dashboard.vars.repo).toBe('team/api');
    expect(t.dashboard.title).toBe('Repo');

    const shared = shareDashboard(repoDashboard('team/api'), { withValues: true });
    const s = await ok(anna.id, 'dashboard_create', { title: 'Geteilt', shared });
    expect(s.dashboard.widgets.length).toBe(t.dashboard.widgets.length);
    const ids = new Set([...t.dashboard.widgets, ...s.dashboard.widgets].map((w: { id: string }) => w.id));
    expect(ids.size).toBe(t.dashboard.widgets.length * 2);

    const one = await ok(anna.id, 'dashboard_create', { title: 'Ein Widget', shared: shareWidget(blankWidget('gitlab.mrs')) });
    expect(one.dashboard.widgets).toHaveLength(1);
    expect(await fail(anna.id, 'dashboard_create', { title: 'x', shared: 'kein json' })).toContain('weder');
    expect(await fail(anna.id, 'dashboard_create', { title: 'x', template: 'repo', shared })).toContain('höchstens eines');

    const list = await ok(anna.id, 'dashboard_create', { title: 'Liste', columns: 9, widgets: [{ source: { kind: 'gitlab.mrs', params: {} } }, { kind: 'heading', title: 'H' }] });
    expect(list.dashboard.widgets).toHaveLength(2);
    expect(list.dashboard.columns).toBeLessThanOrEqual(6);
    expect(list.warnings.join('\n')).toContain('columns');
    expect(isLayoutWidget(list.dashboard.widgets[1])).toBe(true);
  });

  it('adds and updates navigation widgets and reports normalization warnings', async () => {
    const d = await ok(anna.id, 'dashboard_create', { title: 'Release links', vars: { ref: 'main' } });
    const button = { label: 'MRs', destination: 'https://gitlab.example.com/project/-/merge_requests?target_branch={{var:ref}}', color: '#8877AA' };
    const added = await ok(anna.id, 'dashboard_add_widget', {
      dashboard: d.id, version: d.version, type: 'nav', layout: 'grid', buttons: [button, { label: 'Broken', destination: 'data:text/plain,no' }],
    });
    expect(added.warnings).toContainEqual(expect.stringContaining('Navigation buttons were dropped'));
    const updated = await ok(anna.id, 'dashboard_update_widget', {
      dashboard: d.id, version: added.version, widget: added.widget, size: 'large', buttons: [{ ...button, style: 'filled', extra: 'ignored' }],
    });
    expect(updated.warnings).toContainEqual(expect.stringContaining('fields were adjusted'));
    const dashboard = await ok(anna.id, 'dashboard_read', { dashboard: d.id });
    expect(dashboard.dashboard.widgets).toMatchObject([{ kind: 'nav', layout: 'grid', size: 'large', buttons: [{ ...button, color: '#8877aa', style: 'filled' }] }]);
    expect(dashboard.dashboard.widgets[0].buttons[0]).not.toHaveProperty('extra');

    const block = await ok(anna.id, 'cockpit_block', { type: 'nav', buttons: [button] });
    expect(parseCockpitBlock(block.markdown.slice('```cockpit\n'.length, -'\n```'.length))).toMatchObject({ kind: 'nav', buttons: [{ label: 'MRs' }] });
  });

  it('refuses stale versions', async () => {
    const d = await ok(anna.id, 'dashboard_create', { title: 'Konflikt' });
    await ok(anna.id, 'dashboard_add_widget', { dashboard: d.id, version: d.version, type: 'divider' });
    const before = noteOf(anna.id, d.id);
    expect(await fail(anna.id, 'dashboard_add_widget', { dashboard: d.id, version: d.version, type: 'divider' })).toContain('gerade geändert');
    expect(await fail(anna.id, 'dashboard_update', { dashboard: d.id, title: 'x' })).toContain('"version" fehlt');
    expect(noteOf(anna.id, d.id).version).toBe(before.version);
  });

  it('lets group owners and editors write, refuses readers and hides the dashboard from others', async () => {
    const team = groups.create(anna.id, 'Team');
    groups.setMember(anna.id, team.id, cara.id, 'reader');
    const d = await ok(anna.id, 'dashboard_create', { title: 'Gruppe', group: 'Team' });
    expect(noteOf(anna.id, d.id)).toBeUndefined();
    expect(notes.groupNotes(anna.id).some((n) => n.id === d.id)).toBe(true);

    expect(await fail(cara.id, 'dashboard_add_widget', { dashboard: d.id, version: d.version, type: 'divider' })).toContain('nur lesen');
    expect(await fail(cara.id, 'dashboard_delete', { dashboard: d.id, version: d.version })).toContain('nur lesen');
    expect(await fail(cara.id, 'dashboard_create', { title: 'x', group: 'Team' })).toContain('nur lesen');
    expect((await ok(cara.id, 'dashboard_read', { dashboard: d.id })).read_only).toBe(true);
    expect((await ok(cara.id, 'dashboard_list')).dashboards.map((x: { id: string }) => x.id)).toContain(d.id);
    expect((await ok(dora.id, 'dashboard_list')).dashboards.map((x: { id: string }) => x.id)).not.toContain(d.id);

    groups.setMember(anna.id, team.id, dora.id, 'editor');
    expect((await ok(dora.id, 'dashboard_add_widget', { dashboard: d.id, version: d.version, type: 'divider' })).widget).toBeTruthy();
  });

  it('rejects what would be useless and reports unset variables', async () => {
    const d = await ok(anna.id, 'dashboard_create', { title: 'Streng' });
    const base = { dashboard: d.id, version: d.version };
    expect(await fail(anna.id, 'dashboard_add_widget', { ...base, source: { kind: 'gitlab.nope', params: {} } })).toContain('Unbekannte Quelle');
    expect(await fail(anna.id, 'dashboard_add_widget', { ...base, source: { kind: 'gitlab.mrs' }, actions: [{ label: 'Böse', url: 'javascript:alert(1)' }] })).toContain('http');
    expect(await fail(anna.id, 'dashboard_add_widget', { ...base, type: 'heading', title: ' ' })).toContain('title');
    expect(await fail(anna.id, 'dashboard_add_widget', { ...base, type: 'kachel' })).toContain('Unbekannter type');
    expect(await fail(anna.id, 'dashboard_add_widget', base)).toContain('"source"');
    expect(await fail(anna.id, 'dashboard_add_widget', { ...base, dashboard: 'gibtsnicht', type: 'divider' })).toContain('gibt es nicht');

    const w = await ok(anna.id, 'dashboard_add_widget', { ...base, source: { kind: 'gitlab.mrs', params: { project: '{{var:repo}}' } }, view: 'bars', splitBy: 'author', notify: true });
    expect(w.warnings.join('\n')).toContain('repo');
    expect(w.warnings.join('\n')).toContain('notify');
    expect(w.warnings.join('\n')).toContain('groupBy');
    expect((await ok(anna.id, 'dashboard_list')).dashboards.find((x: { id: string }) => x.id === d.id).unset).toEqual(['repo']);
    const dflt = await ok(anna.id, 'dashboard_add_widget', { dashboard: d.id, version: w.version, source: { kind: 'gitlab.mrs', params: {} } });
    expect((await ok(anna.id, 'dashboard_read', { dashboard: d.id })).dashboard.widgets[1].notify).toBe(false);
    expect(dflt.widget).toBeTruthy();
    const wide = await ok(anna.id, 'dashboard_add_widget', { dashboard: d.id, version: dflt.version, type: 'divider', width: 6 });
    expect(wide.warnings.join('\n')).toContain('Spalten');
  });

  it('keeps plugin sources to the users who may use them', async () => {
    const d = await ok(cara.id, 'dashboard_create', { title: 'Plugin' });
    const args = { dashboard: d.id, version: d.version, source: { kind: 'plugin:logbook:entries', params: {} } };
    expect(await fail(cara.id, 'dashboard_add_widget', args)).toContain('steht dir nicht zur Verfügung');
    const a = await ok(anna.id, 'dashboard_create', { title: 'Plugin' });
    const added = await ok(anna.id, 'dashboard_add_widget', { ...args, dashboard: a.id, version: a.version });
    expect(added.widget).toBeTruthy();
    expect((await ok(anna.id, 'dashboard_read', { dashboard: a.id })).dashboard.widgets[0].fields).toEqual(['title', 'at']);
    expect(await fail(cara.id, 'dashboard_create', { title: 'x', widgets: [{ source: { kind: 'plugin:logbook:entries' } }] })).toContain('steht dir nicht zur Verfügung');
  });

  it('shares a dashboard and deletes it into the trash', async () => {
    const d = await ok(anna.id, 'dashboard_create', { title: 'Weg', template: 'repo', params: { repo: 'team/api' } });
    const shared = await ok(anna.id, 'dashboard_read', { dashboard: d.id, format: 'share' });
    expect(JSON.parse(shared.shared).vars.repo).toBe('');
    expect(JSON.parse((await ok(anna.id, 'dashboard_read', { dashboard: d.id, format: 'share', with_values: true })).shared).vars.repo).toBe('team/api');
    expect(await fail(anna.id, 'dashboard_delete', { dashboard: d.id, version: d.version + 5 })).toContain('gerade geändert');
    expect((await ok(anna.id, 'dashboard_delete', { dashboard: d.id, version: d.version })).trashed).toBe(true);
    expect(noteOf(anna.id, d.id)).toBeUndefined();
    expect((await ok(anna.id, 'dashboard_list')).dashboards.map((x: { id: string }) => x.id)).not.toContain(d.id);
  });
});

describe('preview and blocks', () => {
  it('runs an unsaved widget and returns bounded rows with only its fields', async () => {
    const r = await ok(anna.id, 'cockpit_preview', { source: { kind: 'gitlab.mrs', params: { project: 'team/api' } }, fields: ['title', 'iid'] });
    expect(r.total).toBe(12);
    expect(r.rows).toHaveLength(10);
    expect(Object.keys(r.rows[0].values)).toEqual(['title', 'iid']);
    expect(r.rows[0].related).toBeUndefined();
    expect((await ok(anna.id, 'cockpit_preview', { source: { kind: 'gitlab.mrs', params: {} }, rows: 3 })).rows).toHaveLength(3);
    expect(await fail(anna.id, 'cockpit_preview', { source: { kind: 'gitlab.mrs' }, type: 'divider' })).toContain('Datenkacheln');
  });

  it('reports a missing variable of a saved widget and takes values from vars', async () => {
    const d = await ok(anna.id, 'dashboard_create', { title: 'Vorschau' });
    const w = await ok(anna.id, 'dashboard_add_widget', { dashboard: d.id, version: d.version, source: { kind: 'gitlab.mrs', params: { project: '{{var:repo}}' } } });
    const bad = await ok(anna.id, 'cockpit_preview', { dashboard: d.id, widget: w.widget });
    expect(bad.problem).toBe('missing_var');
    expect(bad.missing).toEqual(['repo']);
    expect(bad.hint).toContain('repo');
    calls.length = 0;
    await call(anna.id, 'cockpit_preview', { dashboard: d.id, widget: w.widget, vars: { repo: 'team/api' } });
    expect(calls.at(-1)!.vars.repo).toBe('team/api');
    expect(await fail(anna.id, 'cockpit_preview', { dashboard: d.id, widget: 'weg' })).toContain('gibt es nicht');
  });

  it('limits previews per user', async () => {
    const args = { source: { kind: 'gitlab.mrs', params: {} } };
    let refused = '';
    for (let i = 0; i < 70 && !refused; i++) {
      const r = await call(dora.id, 'cockpit_preview', args);
      if (r.isError) refused = r.content[0].text;
    }
    expect(refused).toContain('Zu viele Vorschauen');
  });

  it('makes a cockpit block that reads back', async () => {
    const r = await ok(anna.id, 'cockpit_block', { source: { kind: 'gitlab.mrs', params: { project: '{{this.repo}}' } }, title: 'MRs' });
    expect(r.markdown.startsWith('```cockpit\n')).toBe(true);
    const body = r.markdown.replace(/^```cockpit\n/, '').replace(/\n```$/, '');
    expect(parseCockpitBlock(body)).toMatchObject({ source: { kind: 'gitlab.mrs', params: { project: '{{this.repo}}' } } });
    expect(await fail(anna.id, 'cockpit_block', { source: { kind: 'gitlab.nope' } })).toContain('Unbekannte Quelle');
  });
});
