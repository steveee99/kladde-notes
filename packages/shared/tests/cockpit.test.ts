import { assert, describe, expect, it } from 'vitest';
import {
  applyWidget,
  blankLayoutWidget,
  blankWidget,
  builtInWidgetActions,
  cockpitBlockMarkdown,
  defaultDashboard,
  highlightOf,
  isDashboardPath,
  isHiddenPath,
  isLayoutWidget,
  matchFilter,
  normalizeFeatures,
  normalizeDashboard,
  normalizeLayoutWidget,
  normalizeWidget,
  parseCockpitBlock,
  parseDashboardNote,
  parseSpan,
  readShared,
  resolveJenkinsInstance,
  resolveFilters,
  resolveHighlights,
  resolveParams,
  dashboardVariables,
  resolveWidgetActionUrl,
  serializeDashboard,
  shareDashboard,
  shareWidget,
  stateLabel,
  stateOf,
  widgetVariables,
  type CockpitRow,
  type CockpitWidget,
  MR_REVIEW_FIELDS,
  mrPhase,
  mrTodo,
  pieSlices,
  repoDashboard,
  timelineBuckets,
  widgetUsesField,
  normalizeDashboardItem,
  isFilterWidget,
  normalizeSourceParams,
  resolveDashboardVars,
  definedVariables,
  toggleFilterValue,
  type CockpitFilterField,
} from '../src/index';

const NOW = Date.UTC(2026, 10, 26, 12);
const row = (id: string, values: CockpitRow['values']): CockpitRow => ({ id, values });

describe('cockpit model', () => {
  it('is an opt-in feature', () => {
    expect(normalizeFeatures({}).cockpit.enabled).toBe(false);
    expect(normalizeFeatures({ cockpit: { enabled: true } }).cockpit.enabled).toBe(true);
  });

  it('hides dashboard notes', () => {
    expect(isDashboardPath('_dashboard-0f9c3a2e-1111-4222-8333-444455556666.md')).toBe(true);
    expect(isDashboardPath('Team/_dashboard-0f9c3a2e-1111.md')).toBe(true);
    expect(isDashboardPath('dashboard.md')).toBe(false);
    expect(isHiddenPath('_dashboard-0f9c3a2e-1111.md')).toBe(true);
  });

  it('normalizes untrusted widgets', () => {
    expect(normalizeWidget({ source: { kind: 'shell.exec' } })).toBeNull();
    const w = normalizeWidget({
      title: 'x'.repeat(500),
      source: { kind: 'gitlab.mrs', params: { scope: 'nope', labels: 'a, b', evil: 'drop me', project: 'team/api' } },
      fields: ['title', 'token', 'title'],
      filters: [{ field: 'title', op: 'contains', value: 'fix' }, { field: 'secret', op: 'eq', value: '1' }],
      limit: 9999,
      view: 'kanban',
      width: 2,
    })!;
    expect(w.title).toHaveLength(120);
    expect(w.source.params).toEqual({ scope: 'authored', state: 'opened', draft: 'any', labels: ['a', 'b'], project: 'team/api' });
    expect(w.fields).toEqual(['title']);
    expect(w.filters).toEqual([{ field: 'title', op: 'contains', value: 'fix' }]);
    expect(w.limit).toBe(300);
    expect(w.view).toBe('list');
    expect(w.width).toBe(2);
  });

  it('round-trips a dashboard through its note', () => {
    const d = defaultDashboard('de');
    expect(d.widgets.length).toBeGreaterThanOrEqual(5);
    expect(d.widgets.some((w) => !isLayoutWidget(w) && w.source.kind === 'gitlab.jobs' && w.notify)).toBe(true);
    const note = serializeDashboard(d);
    expect(note.startsWith('---\ntype: dashboard\n---')).toBe(true);
    expect(parseDashboardNote(note)).toEqual(d);
    expect(parseDashboardNote('# Just a note')).toBeNull();
    expect(parseDashboardNote('---\ntype: habits\n---\n```cockpit-dashboard\n{}\n```')).toBeNull();
  });

  it('shares widgets and dashboards without ids or variable values', () => {
    const d = { ...defaultDashboard('en'), vars: { repo: 'secret/project' } };
    const shared = readShared(shareDashboard(d));
    expect(shared?.kind).toBe('dashboard');
    if (shared?.kind !== 'dashboard') return;
    expect(shared.dashboard.vars).toEqual({ repo: '' });
    expect(shared.dashboard.widgets.map((w) => w.id)).not.toEqual(d.widgets.map((w) => w.id));
    expect(shared.dashboard.widgets.map((w) => w.title)).toEqual(d.widgets.map((w) => w.title));

    const w = d.widgets[0];
    const json = shareWidget(w);
    expect(json).not.toContain(w.id);
    const back = readShared(json);
    expect(back?.kind === 'widgets' && !isLayoutWidget(back.widgets[0]) && !isLayoutWidget(w) && back.widgets[0].source).toEqual(!isLayoutWidget(w) && w.source);
    // A fenced paste and a list work too
    expect(readShared('```json\n' + json + '\n```')?.kind).toBe('widgets');
    const two = readShared(JSON.stringify([JSON.parse(json), JSON.parse(json)]));
    expect(two?.kind === 'widgets' && two.widgets.length).toBe(2);
    expect(readShared('hello')).toBeNull();
  });

  it('reads the short YAML form of a block', () => {
    const w = parseCockpitBlock('source: gitlab.mrs\ntitle: Zum Ticket\nproject: {{this.repo}}\nsearch: {{this.jira}}\nscope: all\nfields: [iid, title, status]\nsort: -updated')!;
    assert(w && !isLayoutWidget(w));
    expect(w.title).toBe('Zum Ticket');
    expect(w.source).toEqual({ kind: 'gitlab.mrs', params: { scope: 'all', project: '{{this.repo}}', state: 'opened', draft: 'any', search: '{{this.jira}}' } });
    expect(w.fields).toEqual(['iid', 'title', 'status']);
    expect(w.sort).toEqual({ field: 'updated', dir: 'desc' });
    expect(widgetVariables(w).sort()).toEqual(['this.jira', 'this.repo']);
    expect(parseCockpitBlock('source: nope')).toBeNull();
    expect(parseCockpitBlock(JSON.stringify(blankWidget('jira.issues')))).toMatchObject({ source: { kind: 'jira.issues' } });
  });

  it('knows repositories and groups of GitLab', () => {
    expect(blankWidget('gitlab.projects').source.params).toEqual({ subgroups: true, archived: 'no' });
    expect(blankWidget('gitlab.groups').source.params).toEqual({ descendants: false });
    const w = parseCockpitBlock('source: gitlab.groups\ngroup: {{this.team}}\ndescendants: true\nfields: [name, parent]')!;
    assert(w && !isLayoutWidget(w));
    expect(w.source).toEqual({ kind: 'gitlab.groups', params: { group: '{{this.team}}', descendants: true } });
    expect(w.fields).toEqual(['name', 'parent']);
    expect(parseCockpitBlock('source: gitlab.projects\narchived: maybe')).toMatchObject({ source: { params: { archived: 'no' } } });
  });

  it('compares releases and shows a count as a state', () => {
    expect(blankWidget('gitlab.compare').source.params).toEqual({ cherryPicks: 'match', merges: false });
    const w = parseCockpitBlock(
      'source: gitlab.compare\nproject: team/api\nfrom: "10.100"\nto: "10.101"\nview: count\nwidth: 3\nstates:\n  - when: "= 0"\n    label: Vollständig\n    icon: check\n    tone: green\n  - when: "> 0"\n    label: "{{count}} fehlen"\n    icon: warning\n    tone: red\n  - when: "~ 3"\n    label: nope'
    )!;
    assert(w && !isLayoutWidget(w));
    expect(w.source.params).toEqual({ project: 'team/api', from: '10.100', to: '10.101', cherryPicks: 'match', merges: false });
    expect(w.width).toBe(3);
    expect(w.states).toEqual([
      { op: 'eq', value: 0, label: 'Vollständig', icon: 'check', tone: 'green' },
      { op: 'gt', value: 0, label: '{{count}} fehlen', icon: 'warning', tone: 'red' },
    ]);
    expect(stateOf(0, w.states)?.tone).toBe('green');
    expect(stateLabel(stateOf(4, w.states)!, 4)).toBe('4 fehlen');
    expect(stateOf(-1, w.states)).toBeNull();
    expect(stateOf(5, [{ op: 'ge', value: 5, label: '', icon: 'none', tone: 'neutral' }])?.op).toBe('ge');
    expect(normalizeWidget({ source: { kind: 'gitlab.mrs' }, states: [{ op: 'le', value: '2', tone: 'chartreuse', icon: 'skull' }] })!.states).toEqual([{ op: 'le', value: 2, label: '', icon: 'none', tone: 'neutral' }]);
  });

  it('keeps the columns of a dashboard and the widths of its widgets in bounds', () => {
    expect(normalizeDashboard({}).columns).toBe(2);
    const d = normalizeDashboard({ columns: 9, widgets: [{ source: { kind: 'gitlab.mrs' }, width: 4 }, { source: { kind: 'gitlab.mrs' }, width: 0 }] });
    expect(d.columns).toBe(6);
    expect(d.widgets.map((w) => w.width)).toEqual([4, 1]);
    expect(parseDashboardNote(serializeDashboard({ ...d, columns: 4 }))?.columns).toBe(4);
    expect(readShared(shareDashboard({ ...d, columns: 3 }))).toMatchObject({ kind: 'dashboard', dashboard: { columns: 3 } });
  });

  it('writes a widget as a block that reads back the same', () => {
    const w = { ...blankWidget('gitlab.jobs', 'en'), title: 'Red deploys', notify: true, filters: [{ field: 'name', op: 'contains' as const, value: 'deploy' }] };
    const md = cockpitBlockMarkdown(w);
    expect(md.startsWith('```cockpit\n{')).toBe(true);
    expect(md.endsWith('\n```')).toBe(true);
    expect(md).not.toContain(w.id);
    const body = md.slice('```cockpit\n'.length, -'\n```'.length);
    expect({ ...parseCockpitBlock(body)!, id: w.id }).toEqual(w);
    expect(readShared(md)?.kind).toBe('widgets');
  });

  it('fills variables and reports missing ones', () => {
    const { params, missing } = resolveParams({ project: '{{var:repo}}', group: '{{var:team|platform}}', labels: ['{{this.area}}', 'x'], search: '{{me}}' }, { 'this.area': 'billing' });
    expect(params).toEqual({ project: '', group: 'platform', labels: ['billing', 'x'], search: '{{me}}' });
    expect(missing).toEqual(['repo']);
  });

  it('fills variables in filters and highlights', () => {
    const filters = [
      { field: 'author', op: 'eq' as const, value: '{{me}}' },
      { field: 'ref', op: 'eq' as const, value: '{{var:branch|main}}' },
      { field: 'project', op: 'contains' as const, value: '{{var:repo}}' },
    ];
    expect(resolveFilters(filters, { repo: 'api' }, 'anna')).toEqual({
      filters: [
        { field: 'author', op: 'eq', value: 'anna' },
        { field: 'ref', op: 'eq', value: 'main' },
        { field: 'project', op: 'contains', value: 'api' },
      ],
      missing: [],
    });
    expect(resolveFilters(filters, {}).missing.sort()).toEqual(['me', 'repo']);
    const kept = resolveHighlights(
      [
        { when: { field: 'ref', op: 'eq', value: '{{this.branch}}' }, tone: 'red' },
        { when: { field: 'ref', op: 'eq', value: '{{var:nope}}' }, tone: 'amber' },
      ],
      { 'this.branch': 'feature/x' }
    );
    expect(kept).toEqual([{ when: { field: 'ref', op: 'eq', value: 'feature/x' }, tone: 'red' }]);

    const w = { ...blankWidget('gitlab.mrs'), filters: [filters[2]], highlight: [{ when: { field: 'ref', op: 'eq' as const, value: '{{var:hot}}' }, tone: 'red' as const }] };
    expect(widgetVariables(w).sort()).toEqual(['hot', 'repo']);
    expect(dashboardVariables([w, blankLayoutWidget('divider')])).toEqual(expect.arrayContaining(['hot', 'repo']));
  });

  it('shares a dashboard with its variable values only on request', () => {
    const w = { ...blankWidget('gitlab.mrs'), filters: [{ field: 'project', op: 'contains' as const, value: '{{var:repo}}' }] };
    const d = { ...defaultDashboard('en'), vars: { team: 'platform' }, widgets: [w] };
    const plain = readShared(shareDashboard(d));
    expect(plain?.kind === 'dashboard' && plain.dashboard.vars).toEqual({ team: '', repo: '' });
    const full = readShared(shareDashboard(d, { withValues: true }));
    expect(full?.kind === 'dashboard' && full.dashboard.vars).toEqual({ team: 'platform', repo: '' });
  });

  it('filters, sorts, cuts and highlights rows generically', () => {
    const rows = [
      row('a', { name: 'deploy-prod', ref: 'main', finished: NOW - 2 * 3_600_000, labels: ['ops'] }),
      row('b', { name: 'unit-tests', ref: 'feature/x', finished: NOW - 30 * 3_600_000, labels: [] }),
      row('c', { name: 'deploy-stage', ref: 'main', finished: NOW - 5 * 3_600_000, labels: ['ops', 'stage'] }),
    ];
    const res = applyWidget(rows, { filters: [{ field: 'name', op: 'contains', value: 'DEPLOY' }], sort: { field: 'finished', dir: 'desc' }, limit: 1 }, NOW);
    expect(res).toEqual({ rows: [rows[0]], total: 2 });
    expect(matchFilter(rows[1], { field: 'finished', op: 'older_than', value: '1d' }, NOW)).toBe(true);
    expect(matchFilter(rows[0], { field: 'finished', op: 'newer_than', value: '3h' }, NOW)).toBe(true);
    expect(matchFilter(rows[2], { field: 'labels', op: 'eq', value: 'stage' }, NOW)).toBe(true);
    expect(matchFilter(rows[1], { field: 'labels', op: 'empty', value: '' }, NOW)).toBe(true);
    expect(matchFilter(rows[0], { field: 'ref', op: 'matches', value: '^(main|master)$' }, NOW)).toBe(true);
    // Patterns that could backtrack for long are refused (built at run time: the literal alone is no regex here)
    const nested = ['(a', '+)', '+$'].join('');
    expect(matchFilter(rows[0], { field: 'ref', op: 'matches', value: nested }, NOW)).toBe(false);
    expect(highlightOf(rows[0], { highlight: [{ when: { field: 'ref', op: 'eq', value: 'main' }, tone: 'red' }] }, NOW)).toBe('red');
    expect(highlightOf(rows[1], { highlight: [{ when: { field: 'ref', op: 'eq', value: 'main' }, tone: 'red' }] }, NOW)).toBeNull();
    // Own colors and whole-row tints survive normalizing; anything but #rrggbb is dropped
    const tinted = normalizeWidget({
      source: { kind: 'gitlab.jobs', params: {} },
      highlight: [
        { when: { field: 'ref', op: 'eq', value: 'main' }, tone: 'blue', color: '#FF8800', fill: true },
        { when: { field: 'ref', op: 'eq', value: 'dev' }, tone: 'orange', color: 'red;background:url(x)' },
      ],
    })!;
    expect(tinted.highlight[0]).toMatchObject({ tone: 'blue', color: '#ff8800', fill: true });
    expect(tinted.highlight[1]).toEqual({ when: { field: 'ref', op: 'eq', value: 'dev' }, tone: 'orange' });
  });

  it('reads time spans', () => {
    expect(parseSpan('24h')).toBe(86_400_000);
    expect(parseSpan('3d')).toBe(3 * 86_400_000);
    expect(parseSpan('2w')).toBe(14 * 86_400_000);
    expect(parseSpan('90m')).toBe(90 * 60_000);
    expect(parseSpan('soon')).toBeNull();
  });

  it('supports layout widgets for headings and dividers', () => {
    expect(normalizeLayoutWidget({ kind: 'heading', title: '' })).toBeNull();
    const h = { ...blankLayoutWidget('heading', 4, 'de'), title: 'Release 10.101', subtitle: 'Offene Punkte' };
    const div = blankLayoutWidget('divider', 4, 'de');
    const dash = normalizeDashboard({ title: 'Team', columns: 4, widgets: [h, div, blankWidget('gitlab.mrs')] });
    expect(dash.widgets).toHaveLength(3);
    expect(isLayoutWidget(dash.widgets[0])).toBe(true);
    expect(isLayoutWidget(dash.widgets[1])).toBe(true);
    expect(isLayoutWidget(dash.widgets[2])).toBe(false);
    expect(parseDashboardNote(serializeDashboard(dash))).toEqual(dash);
    const sharedHeading = readShared(shareWidget(h));
    expect(sharedHeading?.kind === 'widgets' && isLayoutWidget(sharedHeading.widgets[0]) && sharedHeading.widgets[0].title).toBe('Release 10.101');
  });

  it('builds source actions and custom action links with placeholders', () => {
    const cmp = normalizeWidget({
      source: { kind: 'gitlab.compare', params: { project: '{{var:repo}}', from: '10.100', to: '10.101' } },
      actions: [{ label: 'Pipeline', url: 'https://git.example.com/{{var:repo}}/-/pipelines?ref={{me}}' }],
    })!;
    expect(widgetVariables(cmp)).toEqual(['repo']);
    expect(builtInWidgetActions(cmp, {}, { gitlabUrl: 'https://git.example.com' })).toEqual([]);
    const actions = builtInWidgetActions(cmp, { repo: 'team/api' }, { gitlabUrl: 'https://git.example.com/' });
    expect(actions.map((a) => [a.id, a.url])).toEqual([
      ['compare', 'https://git.example.com/team/api/-/compare/10.101...10.100'],
      ['create-mr', 'https://git.example.com/team/api/-/merge_requests/new?merge_request%5Bsource_branch%5D=10.100&merge_request%5Btarget_branch%5D=10.101'],
    ]);
    expect(resolveWidgetActionUrl(cmp.actions![0].url, { repo: 'team/api' }, 'anna')).toBe('https://git.example.com/team/api/-/pipelines?ref=anna');
    expect(resolveWidgetActionUrl(cmp.actions![0].url, {}, 'anna')).toBeNull();
    // Hostile nested braces stay linear and keep literal unmatched prefixes
    const t = Date.now();
    expect(resolveWidgetActionUrl(`{{{{var:-||`.repeat(2000) + '{{var:repo}}', { repo: 'team/api' })).toContain('team/api');
    expect(Date.now() - t).toBeLessThan(200);

    const mrs = normalizeWidget({ source: { kind: 'gitlab.mrs', params: { scope: 'review_requested', state: 'opened' } } })!;
    expect(builtInWidgetActions(mrs, {}, { gitlabUrl: 'https://git.example.com', gitlabUser: 'anna' })[0].url).toBe(
      'https://git.example.com/dashboard/merge_requests?state=opened&reviewer_username=anna'
    );
    const hidden = normalizeWidget({ ...mrs, hideBuiltInActions: true })!;
    expect(builtInWidgetActions(hidden, {}, { gitlabUrl: 'https://git.example.com', gitlabUser: 'anna' })).toEqual([]);

    const jira = normalizeWidget({ source: { kind: 'jira.issues', params: { jql: 'project = PAY' } } })!;
    expect(builtInWidgetActions(jira, {}, { jiraUrl: 'https://jira.example.com/' })[0].url).toBe('https://jira.example.com/issues/?jql=project%20%3D%20PAY');

    const jenkins = normalizeWidget({ source: { kind: 'jenkins.builds', params: { folder: 'team/api', view: 'Prod' } } })!;
    expect(builtInWidgetActions(jenkins, {}, { jenkinsUrl: 'https://jenkins.example.com/' })[0].url).toBe('https://jenkins.example.com/job/team/job/api/view/Prod');
  });

  it('migrates legacy gitlab.jobs widgets to an explicit failed filter once', () => {
    const legacy = normalizeWidget({ source: { kind: 'gitlab.jobs', params: { since: '24h' } } })!;
    expect(legacy.v).toBe(2);
    expect(legacy.source.params.latestOnly).toBe(true);
    expect(legacy.filters).toEqual([{ field: 'status', op: 'eq', value: 'failed' }]);

    // Once migrated (or created with blankWidget), removing the filter sticks
    const edited = normalizeWidget({ ...legacy, filters: [] })!;
    expect(edited.filters).toEqual([]);
    expect(blankWidget('gitlab.jobs').filters).toEqual([]);
    expect(blankWidget('gitlab.jobs').source.params.latestOnly).toBe(false);
  });

  it('supports vertical heatmap view, jenkins builds and plugin sources', () => {
    const hm = normalizeWidget({
      source: { kind: 'jenkins.builds', params: { perJob: 10 } },
      view: 'heatmap',
      groupBy: 'job',
      heatmapRuns: 15,
    })!;
    expect(hm.view).toBe('heatmap');
    expect(hm.heatmapRuns).toBe(15);
    expect(hm.groupBy).toBe('job');

    const plugin = normalizeWidget({
      title: 'Logbuch',
      source: { kind: 'plugin:logbook:entries', params: { mood: 'good' } },
      view: 'heatmap',
      fields: ['text', 'mood', 'at'],
      filters: [{ field: 'mood', op: 'eq', value: 'good' }],
    })!;
    expect(plugin.source).toEqual({ kind: 'plugin:logbook:entries', params: { mood: 'good' } });
    expect(plugin.fields).toEqual(['text', 'mood', 'at']);
    expect(plugin.filters).toEqual([{ field: 'mood', op: 'eq', value: 'good' }]);
    const dash = serializeDashboard({ title: 'T', refreshMinutes: 5, vars: {}, columns: 2, widgets: [plugin] });
    expect(parseDashboardNote(dash)?.widgets).toHaveLength(1);
  });

  it('normalizes action icons and header positions, jenkins job links and instance matching', () => {
    const w = normalizeWidget({
      title: 'Jenkins Prod',
      source: { kind: 'jenkins.builds', params: { instance: 'jk-prod', folder: 'team', job: 'api-deploy' } },
      fields: ['job', 'number', 'status', 'parameters'],
      builtInActionsPosition: 'header',
      actions: [
        { id: 'logs', label: 'Logs', url: 'https://logs.example.com', icon: 'code', position: 'header' },
        { id: 'docs', label: 'Docs', url: 'https://docs.example.com', icon: 'invalid-icon', position: 'footer' },
      ],
    })!;
    // The header is the default and stays implicit; only the footer is written out
    expect(w.builtInActionsPosition).toBeUndefined();
    expect(normalizeWidget({ source: { kind: 'jenkins.builds', params: {} }, builtInActionsPosition: 'footer' })!.builtInActionsPosition).toBe('footer');
    expect(w.fields).toContain('parameters');
    expect(w.actions).toEqual([
      { id: 'logs', label: 'Logs', url: 'https://logs.example.com', icon: 'code', position: 'header' },
      { id: 'docs', label: 'Docs', url: 'https://docs.example.com' },
    ]);
    const round = parseCockpitBlock(cockpitBlockMarkdown(w).slice('```cockpit\n'.length, -'\n```'.length))!;
    assert(round && !isLayoutWidget(round));
    expect(round.builtInActionsPosition).toBeUndefined();
    expect(round.actions).toEqual(w.actions);

    const jobActions = builtInWidgetActions(w, {}, { jenkinsUrl: 'https://jenkins.example.com/' });
    expect(jobActions.map((a) => [a.id, a.url])).toEqual([
      ['open-jenkins-job', 'https://jenkins.example.com/job/team/job/api-deploy/'],
      ['open-jenkins', 'https://jenkins.example.com/job/team'],
    ]);

    const list = [
      { id: 'jk-1', name: 'Dev Jenkins', url: 'https://ci-dev.example.com' },
      { id: 'jk-2', name: 'Prod Jenkins', url: 'https://ci-prod.example.com' },
    ];
    expect(resolveJenkinsInstance(list, '')?.id).toBe('jk-1');
    expect(resolveJenkinsInstance(list, 'jk-2')?.id).toBe('jk-2');
    expect(resolveJenkinsInstance(list, 'prod jenkins')?.id).toBe('jk-2');
    expect(resolveJenkinsInstance(list, 'ci-prod.example.com')?.id).toBe('jk-2');
    expect(resolveJenkinsInstance(list, 'missing')).toBeNull();
  });
});

describe('merge request phases, timelines, pies and the repository dashboard', () => {
  it('derives the phase of a merge request', () => {
    expect(mrPhase({ state: 'opened', draft: true, status: 'mergeable' })).toBe('draft');
    expect(mrPhase({ state: 'opened', draft: false, status: 'mergeable' })).toBe('ready');
    expect(mrPhase({ state: 'opened', draft: false, status: 'not_approved' })).toBe('review');
    expect(mrPhase({ state: 'opened', draft: false, status: 'not_approved', review: 'requested_changes' })).toBe('reviewed');
    expect(mrPhase({ state: 'opened', draft: false, status: 'not_approved', review: 'unreviewed' })).toBe('review');
    expect(mrPhase({ state: 'merged', draft: false, status: 'merged' })).toBe('merged');
    expect(mrPhase({ state: 'closed', draft: true, status: null })).toBe('closed');
  });

  it('says what the connected person has to do with a merge request', () => {
    const open = { state: 'opened', draft: false };
    // As a reviewer: until their own review is done
    expect(mrTodo({ ...open, myReview: 'unreviewed' }, 'reviewer')).toBe('review');
    expect(mrTodo({ ...open, myReview: null }, 'reviewer')).toBe('review');
    expect(mrTodo({ ...open, myReview: 'approved' }, 'reviewer')).toBeNull();
    expect(mrTodo({ ...open, myReview: 'requested_changes' }, 'reviewer')).toBeNull();
    expect(mrTodo({ ...open, draft: true, myReview: 'unreviewed' }, 'reviewer')).toBeNull();
    // As the author: add a reviewer, merge once reviewed, rework when changes are asked for, else wait
    expect(mrTodo({ ...open, reviewers: [] }, 'author')).toBe('reviewer');
    expect(mrTodo({ ...open, reviewers: ['ben'], reviewState: 'approved' }, 'author')).toBe('merge');
    expect(mrTodo({ ...open, reviewers: ['ben'], reviewState: 'unreviewed', phase: 'ready' }, 'author')).toBeNull();
    expect(mrTodo({ ...open, reviewers: ['ben'], reviewState: 'requested_changes' }, 'author')).toBe('changes');
    expect(mrTodo({ ...open, reviewers: ['ben'], reviewState: 'unreviewed', phase: 'review' }, 'author')).toBeNull();
    expect(mrTodo({ state: 'merged', draft: false, reviewers: [] }, 'author')).toBeNull();
    expect(mrTodo({ ...open, draft: true, reviewers: [] }, 'author')).toBeNull();
  });

  it('knows when a widget uses the review fields', () => {
    const w = blankWidget('gitlab.mrs');
    expect(widgetUsesField(w, MR_REVIEW_FIELDS)).toBe(false);
    expect(widgetUsesField({ ...w, fields: [...w.fields, 'reviewed'] }, MR_REVIEW_FIELDS)).toBe(true);
    expect(widgetUsesField({ ...w, filters: [{ field: 'reviewState', op: 'eq', value: 'approved' }] }, MR_REVIEW_FIELDS)).toBe(true);
    expect(widgetUsesField({ ...w, view: 'pie', groupBy: 'reviewState' }, MR_REVIEW_FIELDS)).toBe(true);
  });

  it('counts rows per day and per week, ending today', () => {
    const now = new Date(2026, 11, 3, 15).getTime(); // Thursday
    const day = (d: number, h = 10) => new Date(2026, 11, d, h).getTime();
    const rows = [day(3), day(3, 1), day(1), day(20 - 19), day(25 - 30)].map((t, i) => ({ id: String(i), values: { merged: t } }));
    rows.push({ id: 'x', values: { merged: null as unknown as number } });
    const days = timelineBuckets(rows, 'merged', 'day', 5, now);
    expect(days.map((b) => b.count)).toEqual([0, 0, 2, 0, 2]);
    expect(days[4].start).toBe(new Date(2026, 11, 3).getTime());
    const weeks = timelineBuckets(rows, 'merged', 'week', 2, now);
    expect(weeks.map((b) => [new Date(b.start).getDate(), b.count])).toEqual([
      [23, 1],
      [30, 4],
    ]);
  });

  it('counts pie slices, largest first, lists once per entry', () => {
    const rows = [{ phase: 'draft' }, { phase: 'ready' }, { phase: 'ready' }, { phase: null }, { phase: ['a', 'b'] }].map((values, i) => ({ id: String(i), values }));
    expect(pieSlices(rows, 'phase')).toEqual([
      { value: 'ready', count: 2 },
      { value: '', count: 1 },
      { value: 'a', count: 1 },
      { value: 'b', count: 1 },
      { value: 'draft', count: 1 },
    ]);
  });

  it('keeps timeline settings only on timelines', () => {
    const base = { title: 'T', source: { kind: 'gitlab.mrs', params: {} } };
    expect(normalizeWidget({ ...base, view: 'timeline', groupBy: 'merged', bucket: 'week', buckets: 500 })).toMatchObject({ view: 'timeline', groupBy: 'merged', bucket: 'week', buckets: 90 });
    expect(normalizeWidget({ ...base, view: 'list', bucket: 'week', buckets: 10 })).not.toHaveProperty('bucket');
    expect(normalizeWidget({ ...base, view: 'pie', groupBy: 'phase' })).toMatchObject({ view: 'pie', groupBy: 'phase' });
    expect(parseCockpitBlock('source: gitlab.mrs\nview: timeline\ngroupBy: merged\nbucket: day\nbuckets: 30\nstate: merged')).toMatchObject({ bucket: 'day', buckets: 30, source: { params: { state: 'merged' } } });
  });

  it('builds a repository dashboard that survives a round trip', () => {
    const d = repoDashboard('/team/api/', 'en');
    expect(d.title).toBe('Repo · api');
    expect(d.vars).toEqual({ repo: 'team/api' });
    const kinds = d.widgets.filter((w): w is CockpitWidget => !isLayoutWidget(w)).map((w) => `${w.source.kind}:${w.view}`);
    expect(kinds).toEqual(expect.arrayContaining(['gitlab.mrs:pie', 'gitlab.mrs:timeline', 'gitlab.mrs:table', 'gitlab.tags:cards', 'gitlab.registry:cards', 'gitlab.packages:cards', 'gitlab.jobs:heatmap', 'gitlab.jobs:matrix']));
    expect(parseDashboardNote(serializeDashboard(d))).toEqual(d);
    const table = d.widgets.find((w): w is CockpitWidget => !isLayoutWidget(w) && w.view === 'table')!;
    expect(table.fields).toContain('reviewed');
  });
});

describe('quick filters and dynamic variables', () => {
  const mrs = (project: string): CockpitWidget => ({
    id: 'w1',
    title: 'MRs',
    source: { kind: 'gitlab.mrs', params: { project } },
    filters: [],
    limit: 10,
    view: 'list',
    fields: [],
    highlight: [],
    states: [],
    notify: false,
    width: 1,
  });

  it('keeps filter fields with unique variables and normalizes defaults', () => {
    const w = normalizeDashboardItem({
      kind: 'filter',
      title: 'Filter',
      fields: [
        { label: 'Repos', var: 'repos', type: 'multi', options: ['a', { value: 'b', label: 'B' }, 'a', 'x,y'], default: 'b, a ,b' },
        { label: 'Doppelt', var: 'repos', type: 'text' },
        { label: 'Nur meine', var: 'mine', type: 'toggle', default: 'yes' },
        { label: 'Bad', var: 'this.x' },
      ],
    });
    expect(w && isFilterWidget(w)).toBe(true);
    const fields = (w as { fields: CockpitFilterField[] }).fields;
    expect(fields.map((f) => f.var)).toEqual(['repos', 'mine']);
    expect(fields[0].options).toEqual([
      { value: 'a', label: 'a' },
      { value: 'b', label: 'B' },
    ]);
    expect(fields[0].default).toBe('b,a');
    expect(fields[1]).toMatchObject({ type: 'toggle', default: 'off', on: 'true', off: 'false' });
  });

  it('keeps placeholders in enum and bool parameters', () => {
    const w = normalizeWidget({ title: 'x', source: { kind: 'gitlab.mrs', params: { project: 'a', state: '{{var:state}}', since: '{{var:zeitraum}}' } } })!;
    expect(w.source.params.state).toBe('{{var:state}}');
    expect(normalizeSourceParams('gitlab.mrs', { project: 'a', state: 'nonsense' }).state).toBe('opened');
  });

  it('splits list items filled from a multi value', () => {
    expect(resolveParams({ projects: ['{{var:repos}}', 'c'] }, { repos: 'a,b' }).params.projects).toEqual(['a', 'b', 'c']);
  });

  it('resolves defaults, selections and cascading options', () => {
    const d = normalizeDashboard({
      title: 'D',
      vars: { team: 'kern' },
      computed: [
        { name: 'gruppe', from: 'map', input: 'bereich', map: [{ key: 'kern', value: 'team/kern' }], fallback: 'team' },
        { name: 'seit', from: 'since', input: 'zeitraum' },
      ],
      widgets: [
        {
          kind: 'filter',
          title: 'F',
          fields: [
            { var: 'bereich', type: 'select', options: ['kern', 'shop'], default: 'kern' },
            { var: 'repos', type: 'multi', source: { kind: 'gitlab.projects', params: { group: '{{var:gruppe}}' }, value: 'path' }, default: '*' },
            { var: 'zeitraum', type: 'select', options: ['7d', '14d'], default: '14d' },
          ],
        },
        mrs('{{var:repos}}'),
      ],
    });
    const now = new Date(2026, 11, 3, 12).getTime();
    const rowsBy: Record<string, string[]> = { 'team/kern': ['team/kern/api', 'team/kern/web'], team: ['team/x'] };
    const read = (w: CockpitWidget, vars: Record<string, string>) => {
      const g = resolveParams(w.source.params, vars).params.group as string;
      return (rowsBy[g] ?? []).map((path) => ({ id: path, values: { path } }));
    };
    const first = resolveDashboardVars(d, {}, () => null, now);
    expect(first.requests).toHaveLength(1);
    expect(first.pending).toContain('repos');
    expect(first.vars.seit).toBe('2026-11-19');

    const open = resolveDashboardVars(d, {}, read, now);
    expect(open.vars).toMatchObject({ team: 'kern', bereich: 'kern', gruppe: 'team/kern', repos: 'team/kern/api,team/kern/web' });
    expect(open.requests).toEqual([]);

    const picked = resolveDashboardVars(d, { bereich: 'shop', repos: 'team/kern/api' }, read, now);
    // the repo of the old area is no longer offered and drops out
    expect(picked.vars).toMatchObject({ gruppe: 'team', repos: '' });
    expect(definedVariables(d)).toEqual(new Set(['bereich', 'repos', 'zeitraum', 'gruppe', 'seit']));
    expect(dashboardVariables(d.widgets, d.computed)).toEqual([]);
  });

  it('takes a dynamic variable from the first row of a source', () => {
    const d = normalizeDashboard({ title: 'D', vars: {}, computed: [{ name: 'tag', from: 'source', source: { kind: 'gitlab.tags', params: { project: 'a' } }, field: 'name', sort: { field: 'name', dir: 'desc' } }], widgets: [] });
    const r = resolveDashboardVars(d, {}, () => [{ id: '1', values: { name: 'v1.0' } }, { id: '2', values: { name: 'v2.0' } }]);
    expect(r.vars.tag).toBe('v2.0');
  });

  it('switches multi values', () => {
    expect(toggleFilterValue('a,b', 'a')).toBe('b');
    expect(toggleFilterValue('b', 'c')).toBe('b,c');
  });
});
