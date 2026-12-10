import { describe, expect, it } from 'vitest';
import {
  agingOf,
  barGroups,
  buildFromTemplate,
  calendarOf,
  chainPairs,
  chainRefs,
  DASHBOARD_TEMPLATES,
  isLayoutWidget,
  linePoints,
  matrixKey,
  matrixOf,
  median,
  SEGMENT_OTHER,
  segmentsOf,
  sumOf,
  newestPerGroup,
  normalizeWidget,
  parseCockpitBlock,
  parseDashboardNote,
  serializeDashboard,
  templateProblems,
  trendOf,
  widgetUsesField,
  type CockpitRow,
  type CockpitValue,
  type CockpitWidget,
} from '../src';

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 3, 12, 0).getTime();
let n = 0;
const row = (values: Record<string, CockpitValue>): CockpitRow => ({ id: `r${++n}`, values });

describe('cockpit chart views', () => {
  it('counts the last bucket against the one before', () => {
    const rows = [row({ merged: NOW }), row({ merged: NOW - DAY }), row({ merged: NOW - 7 * DAY }), row({ merged: NOW - 30 * DAY })];
    const t = trendOf(rows, 'merged', 'day', 8, NOW);
    expect(t).toMatchObject({ current: 1, previous: 1, delta: 0 });
    expect(t.series).toHaveLength(8);
    expect(trendOf(rows, 'merged', 'week', 8, NOW).series.reduce((s, b) => s + b.count, 0)).toBe(4);
  });

  it('sorts rows into age classes', () => {
    const rows = [row({ created: NOW - 2 * 3_600_000 }), row({ created: NOW - 2 * DAY }), row({ created: NOW - 5 * DAY }), row({ created: NOW - 40 * DAY }), row({ created: null })];
    expect(agingOf(rows, 'created', NOW).map((c) => c.count)).toEqual([1, 1, 1, 1]);
  });

  it('counts bars by a list field and splits them by a second field', () => {
    const rows = [row({ reviewers: ['ben', 'cara'], reviewState: 'unreviewed' }), row({ reviewers: ['ben'], reviewState: 'approved' }), row({ reviewers: [], reviewState: 'none' })];
    const { groups, splits } = barGroups(rows, 'reviewers', 'reviewState');
    expect(splits).toEqual(['unreviewed', 'approved', 'none']);
    expect(groups[0]).toEqual({ value: 'ben', total: 2, parts: [{ value: 'unreviewed', count: 1 }, { value: 'approved', count: 1 }] });
    expect(groups.map((g) => g.value)).toEqual(['ben', '', 'cara']);
  });

  it('keeps the newest row of each matrix cell', () => {
    const old = row({ name: 'test', ref: 'main', status: 'failed', finished: NOW - DAY });
    const fresh = row({ name: 'test', ref: 'main', status: 'success', finished: NOW });
    const m = matrixOf([old, fresh, row({ name: 'build', ref: '10.1', status: 'success', finished: NOW })], 'name', 'ref', 'finished');
    expect(m.rows).toEqual(['test', 'build']);
    expect(m.cols).toEqual(['main', '10.1']);
    expect(m.cells.get(matrixKey('test', 'main'))).toBe(fresh);
    expect(m.cells.has(matrixKey('build', 'main'))).toBe(false);
  });

  it('orders line points by date and takes the median', () => {
    const pts = linePoints([row({ duration: 300, finished: NOW }), row({ duration: 100, finished: NOW - DAY }), row({ duration: 'x', finished: NOW })], 'duration', 'finished');
    expect(pts.map((p) => p.value)).toEqual([100, 300]);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('takes the first row per group for cards', () => {
    const rows = [row({ image: 'api', tag: 'v2' }), row({ image: 'api', tag: 'v1' }), row({ image: 'web', tag: 'v9' })];
    expect(newestPerGroup(rows, 'image').map((c) => `${c.group}:${c.row.values.tag}`)).toEqual(['api:v2', 'web:v9']);
    expect(newestPerGroup(rows, undefined, 2)).toHaveLength(2);
  });

  it('lays out the days ahead and the overdue rows', () => {
    const rows = [row({ due: NOW - 3 * DAY }), row({ due: NOW }), row({ due: NOW + 2 * DAY }), row({ due: NOW + 30 * DAY })];
    const c = calendarOf(rows, 'due', 14, NOW);
    expect(c.overdue).toHaveLength(1);
    expect(c.days).toHaveLength(14);
    expect(c.days[0].ids).toHaveLength(1);
    expect(c.days[2].ids).toHaveLength(1);
    expect(c.days.reduce((s, d) => s + d.ids.length, 0)).toBe(2);
  });

  it('reads a branch chain and pairs its rows', () => {
    expect(chainRefs(['10.99, 10.100', '10.100', 'main', '', 'a', 'b', 'c', 'd'])).toEqual(['10.99', '10.100', 'main', 'a', 'b', 'c']);
    const pairs = chainPairs(['10.99', '10.100', 'main'], [row({ from: '10.100', to: 'main', title: 'x' })]);
    expect(pairs.map((p) => `${p.from}>${p.to}:${p.rows.length}`)).toEqual(['10.99>10.100:0', '10.100>main:1']);
  });

  it('splits rows into segments by the sum of a field', () => {
    const rows = [
      { team: 'a', points: 3 },
      { team: 'a', points: 2 },
      { team: 'b', points: 5 },
      { team: 'c', points: 'x' },
      { team: ['d', 'e'], points: 1 },
    ].map((values, i) => ({ id: String(i), values })) as never[];
    const r = segmentsOf(rows, 'team', 'points');
    expect(r.total).toBe(11);
    expect(r.segments.map((s) => [s.value, s.sum])).toEqual([['a', 5], ['b', 5], ['d', 1]]);
    const counted = segmentsOf(rows, 'team');
    expect(counted.total).toBe(5);
    expect(counted.segments.map((s) => [s.value, s.sum])).toEqual([['a', 2], ['b', 1], ['c', 1], ['d', 1]]);
    const many = Array.from({ length: 14 }, (_, i) => ({ id: String(i), values: { g: `g${String(i).padStart(2, '0')}`, n: 14 - i } })) as never[];
    const m = segmentsOf(many, 'g', 'n');
    expect(m.segments).toHaveLength(12);
    expect(m.segments[11].value).toBe(SEGMENT_OTHER);
    expect(m.segments[11].sum).toBe(3 + 2 + 1);
    expect(m.total).toBe(Array.from({ length: 14 }, (_, i) => 14 - i).reduce((a, b) => a + b));
    expect(sumOf(rows, 'points')).toBe(11);
  });

  it('keeps the new view settings only where they apply', () => {
    const base = { title: 'T', source: { kind: 'gitlab.mrs', params: {} } };
    expect(normalizeWidget({ ...base, view: 'bars', groupBy: 'reviewers', splitBy: 'reviewState' })).toMatchObject({ view: 'bars', groupBy: 'reviewers', splitBy: 'reviewState' });
    expect(normalizeWidget({ ...base, view: 'list', splitBy: 'reviewState' })).not.toHaveProperty('splitBy');
    expect(normalizeWidget({ ...base, view: 'trend', groupBy: 'merged', bucket: 'week', buckets: 8 })).toMatchObject({ bucket: 'week', buckets: 8 });
    // The chain is a view of the missing commits only
    expect(normalizeWidget({ ...base, view: 'chain' })?.view).toBe('list');
    expect(normalizeWidget({ title: 'C', source: { kind: 'gitlab.compare', params: { project: 'a/b', chain: '10.1, main' } }, view: 'chain' })).toMatchObject({ view: 'chain', source: { params: { chain: ['10.1', 'main'] } } });
    expect(normalizeWidget({ title: 'J', source: { kind: 'gitlab.jobs', params: {} }, view: 'line', valueField: 'duration', groupBy: 'finished' })).toMatchObject({ valueField: 'duration' });
    const seg = { title: 'R', source: { kind: 'gitlab.registry', params: {} }, groupBy: 'image', valueField: 'size', mainField: 'image', fields: ['image', 'size'] };
    expect(normalizeWidget({ ...seg, view: 'segments' })).toMatchObject({ view: 'segments', valueField: 'size', mainField: 'image' });
    const listed = normalizeWidget({ ...seg, view: 'list' })!;
    expect(listed).not.toHaveProperty('mainField');
    expect(listed).not.toHaveProperty('valueField');
    expect(parseCockpitBlock('source: gitlab.registry\nview: segments\ngroupBy: image\nvalueField: size\nmainField: tag')).toMatchObject({ view: 'segments', mainField: 'tag', valueField: 'size' });
    expect(parseCockpitBlock('source: gitlab.jobs\nview: matrix\ngroupBy: name\nsplitBy: ref')).toMatchObject({ view: 'matrix', splitBy: 'ref' });
  });
});

describe('widgetUsesField for segments', () => {
  it('knows the segment fields', () => {
    const w = { fields: [], filters: [], highlight: [], view: 'segments', valueField: 'x' } as never;
    expect(widgetUsesField(w, ['x'])).toBe(true);
    expect(widgetUsesField(w, ['y'])).toBe(false);
  });
});

describe('dashboard templates', () => {
  const widgets = (id: Parameters<typeof buildFromTemplate>[0], values: Record<string, string>) => {
    const d = buildFromTemplate(id, values, 'en')!;
    expect(parseDashboardNote(serializeDashboard(d))).toEqual(d);
    return { d, list: d.widgets.filter((w): w is CockpitWidget => !isLayoutWidget(w)) };
  };

  it('checks the values a template asks for', () => {
    const repo = DASHBOARD_TEMPLATES.find((t) => t.id === 'repo')!;
    expect(templateProblems(repo, {})).toEqual({ repo: 'required' });
    expect(templateProblems(repo, { repo: '../x' })).toEqual({ repo: 'invalid' });
    expect(templateProblems(repo, { repo: '/team/api/', branches: '10.1, main' })).toEqual({});
    expect(templateProblems(repo, { repo: 'team/api', branches: '10..1' })).toEqual({ branches: 'invalid' });
    const jira = DASHBOARD_TEMPLATES.find((t) => t.id === 'jira')!;
    expect(templateProblems(jira, { project: 'pay' })).toEqual({});
    expect(templateProblems(jira, { project: 'PAY = 1 OR x' })).toEqual({ project: 'invalid' });
    expect(buildFromTemplate('repo', {})).toBeNull();
  });

  it('builds the repository dashboard with its variables and the optional widgets', () => {
    const plain = widgets('repo', { repo: '/team/api/' });
    expect(plain.d.vars).toEqual({ repo: 'team/api' });
    expect(plain.list.map((w) => w.view)).toEqual(expect.arrayContaining(['trend', 'aging', 'bars', 'matrix', 'cards', 'pie', 'timeline', 'table', 'heatmap']));
    expect(plain.list.some((w) => w.view === 'line' || w.view === 'chain')).toBe(false);
    const full = widgets('repo', { repo: 'team/api', job: 'deploy', branches: '10.100,10.101, main' });
    expect(full.d.vars).toEqual({ repo: 'team/api', job: 'deploy', branches: '10.100, 10.101, main' });
    expect(full.list.find((w) => w.view === 'line')?.source.params).toMatchObject({ name: '{{var:job}}' });
    expect(full.list.find((w) => w.view === 'chain')?.source.params).toMatchObject({ chain: ['{{var:branches}}'] });
    expect(full.d.widgets.length).toBeLessThanOrEqual(30);
  });

  it('builds the review and the Jira dashboards', () => {
    const all = widgets('review', {});
    expect(all.d.vars).toEqual({});
    expect(all.list.every((w) => !('group' in w.source.params))).toBe(true);
    const group = widgets('review', { group: 'team' });
    expect(group.d.vars).toEqual({ group: 'team' });
    expect(group.list.some((w) => w.source.params.group === '{{var:group}}')).toBe(true);
    const jira = widgets('jira', { project: 'pay' });
    expect(jira.d.vars).toEqual({ project: 'PAY' });
    expect(jira.list.map((w) => w.view)).toEqual(expect.arrayContaining(['trend', 'progress', 'calendar', 'aging', 'bars']));
    expect(jira.list.every((w) => String(w.source.params.jql).startsWith('project = {{var:project}}'))).toBe(true);
    expect(jira.list.some((w) => w.source.kind === 'jira.git')).toBe(false);
    expect(widgets('jira', { project: 'PAY', repos: 'team/api' }).list.find((w) => w.source.kind === 'jira.git')?.view).toBe('relations');
  });
});
