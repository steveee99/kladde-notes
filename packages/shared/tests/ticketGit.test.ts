import { describe, expect, it } from 'vitest';
import { blankWidget, buildStateOf, gitStateOf, mentionsTicket, namesAnyTicket, normalizeWidget, relateTickets, releaseBranchMatcher, releaseCoverage, ticketMatch, viewsOf, type CockpitRow, type TicketMergeRequest } from '../src';

const mr = (over: Partial<TicketMergeRequest> & { id: string }): TicketMergeRequest => ({
  url: undefined,
  ref: '!1',
  project: 'team/api',
  title: '',
  branch: '',
  target: 'main',
  state: 'opened',
  draft: false,
  conflicts: false,
  author: 'anna',
  created: null,
  updated: 1000,
  merged: null,
  ...over,
});
const ticket = (key: string): CockpitRow => ({ id: `jira:${key}`, values: { key, title: `Ticket ${key}`, status: 'In Arbeit' } });

describe('ticket keys in merge requests', () => {
  it('finds a key in titles and branches that carry the title too', () => {
    expect(mentionsTicket('PAY-412 Rechnungsnummern', 'PAY-412')).toBe(true);
    expect(mentionsTicket('feat(PAY-412): Rundung', 'PAY-412')).toBe(true);
    expect(mentionsTicket('feature/PAY-412-rechnungsnummern', 'PAY-412')).toBe(true);
    expect(mentionsTicket('feature/pay-412_rechnungsnummern', 'PAY-412')).toBe(true);
    expect(mentionsTicket('PAY-412', 'PAY-412')).toBe(true);
  });

  it('does not take a longer number or a longer project key for the key', () => {
    expect(mentionsTicket('PAY-4120 Export', 'PAY-412')).toBe(false);
    expect(mentionsTicket('PAY-41 Export', 'PAY-412')).toBe(false);
    expect(mentionsTicket('XPAY-412 Export', 'PAY-412')).toBe(false);
    expect(mentionsTicket('PAY-412', 'AY-412')).toBe(false);
    expect(mentionsTicket('', 'PAY-412')).toBe(false);
  });

  it('prefers the title and honours the match mode', () => {
    const both = { title: 'PAY-1 Fix', branch: 'feature/PAY-1-fix' };
    expect(ticketMatch('PAY-1', both)).toBe('title');
    expect(ticketMatch('PAY-1', both, 'branch')).toBe('branch');
    expect(ticketMatch('PAY-1', { title: 'Fix', branch: 'pay-1-fix' })).toBe('branch');
    expect(ticketMatch('PAY-1', { title: 'Fix', branch: 'pay-1-fix' }, 'title')).toBeNull();
    expect(ticketMatch('PAY-1', { title: 'PAY-1 Fix', branch: 'x' }, 'branch')).toBeNull();
  });
});

describe('relateTickets', () => {
  const mrs: TicketMergeRequest[] = [
    mr({ id: 'a', ref: '!12', title: 'PAY-412 Rechnungsnummern', branch: 'feature/PAY-412-rechnungsnummern', state: 'merged', merged: 5000, updated: 5000 }),
    mr({ id: 'b', ref: '!16', title: 'PAY-412 Backport', branch: 'cherry-pick-4f2a', target: '10.101', state: 'merged', merged: 7000, updated: 7000 }),
    mr({ id: 'c', ref: '!9', project: 'team/web', title: 'Rechnungsnummer im PDF', branch: 'feature/pay-412-pdf', state: 'opened', updated: 6000 }),
    mr({ id: 'd', ref: '!4', title: 'PAY-4120 Anderes', branch: 'x', state: 'opened' }),
    mr({ id: 'e', ref: '!5', title: 'WIP: PAY-421 Export', branch: 'feature/PAY-421-csv', draft: true }),
    mr({ id: 'f', ref: '!6', title: 'PAY-398 Alt', branch: 'feature/PAY-398', state: 'closed' }),
  ];

  it('links each ticket to the merge requests that name it', () => {
    const [pay412, pay421, pay398, none] = relateTickets([ticket('PAY-412'), ticket('PAY-421'), ticket('PAY-398'), ticket('PAY-999')], mrs);
    expect(pay412.related?.map((m) => [m.ref, m.match])).toEqual([
      ['!9', 'branch'],
      ['!16', 'title'],
      ['!12', 'title'],
    ]);
    expect(pay412.values).toMatchObject({ mrs: 3, openMrs: 1, mergedMrs: 2, gitState: 'open', mergedInto: ['10.101', 'main'], repos: ['team/web', 'team/api'], lastMerge: 7000 });
    expect(pay412.values.title).toBe('Ticket PAY-412');
    expect(pay421.values).toMatchObject({ mrs: 1, gitState: 'draft', mergedInto: [] });
    expect(pay398.values).toMatchObject({ gitState: 'closed' });
    expect(none.related).toEqual([]);
    expect(none.values).toMatchObject({ mrs: 0, gitState: 'none', lastMerge: null });
  });

  it('only uses titles or branches when asked to', () => {
    const [byTitle] = relateTickets([ticket('PAY-412')], mrs, 'title');
    expect(byTitle.related?.map((m) => m.ref)).toEqual(['!16', '!12']);
    const [byBranch] = relateTickets([ticket('PAY-412')], mrs, 'branch');
    expect(byBranch.related?.map((m) => [m.ref, m.match])).toEqual([
      ['!9', 'branch'],
      ['!12', 'branch'],
    ]);
  });

  it('sums up the git state', () => {
    expect(gitStateOf([])).toBe('none');
    const rel = (state: string, draft = false) => ({ ...mr({ id: state + draft, state, draft }), match: 'title' as const });
    expect(gitStateOf([rel('merged'), rel('opened')])).toBe('open');
    expect(gitStateOf([rel('merged'), rel('opened', true)])).toBe('draft');
    expect(gitStateOf([rel('merged'), rel('closed')])).toBe('merged');
  });
});

const H = 3_600_000;
const NOW = 1_000 * H;
const issue = (key: string, values: CockpitRow['values'] = {}): CockpitRow => ({ id: `jira:${key}`, values: { key, title: key, status: 'x', category: 'active', ...values } });

describe('what stands out about a ticket', () => {
  it('names the most urgent finding', () => {
    const mrs = [
      mr({ id: '1', title: 'A-1 open', updated: NOW - 10 * 24 * H }),
      mr({ id: '2', title: 'A-2 merged', state: 'merged', merged: NOW - H }),
      mr({ id: '3', title: 'A-3 conflicts', conflicts: true, updated: NOW - 10 * 24 * H }),
      mr({ id: '4', title: 'A-4 merged', state: 'merged', merged: NOW - H }),
    ];
    const rows = relateTickets([issue('A-1', { category: 'done' }), issue('A-2'), issue('A-3'), issue('A-4', { category: 'done' }), issue('A-5', { category: 'done' }), issue('A-6')], mrs, { now: NOW, staleAfter: 7 });
    expect(rows.map((r) => r.values.hygiene)).toEqual(['done_open_mr', 'merged_not_done', 'conflicts', null, 'done_no_mr', null]);
    expect(rows[0].values.staleDays).toBe(10);
    // Without conflicts the same stale merge request only counts as stale
    const [stale] = relateTickets([issue('A-3')], [{ ...mrs[2], conflicts: false }], { now: NOW, staleAfter: 7 });
    expect(stale.values).toMatchObject({ hygiene: 'stale', conflicts: 0, staleDays: 10 });
    expect(relateTickets([issue('A-3')], [{ ...mrs[2], conflicts: false }], { now: NOW, staleAfter: 14 })[0].values.hygiene).toBeNull();
  });

  it('times the merge requests of a ticket', () => {
    const [merged, open, done] = relateTickets(
      [issue('B-1'), issue('B-2'), issue('B-3', { category: 'done', resolved: NOW - 2 * H })],
      [
        mr({ id: '1', title: 'B-1', state: 'merged', created: NOW - 50 * H, merged: NOW - 20 * H }),
        mr({ id: '2', title: 'B-1 follow-up', state: 'merged', created: NOW - 30 * H, merged: NOW - 10 * H }),
        mr({ id: '3', title: 'B-2', created: NOW - 5 * H }),
        mr({ id: '4', title: 'B-3', state: 'merged', created: NOW - 9 * H, merged: NOW - 6 * H }),
      ],
      { now: NOW }
    );
    expect(merged.values).toMatchObject({ firstMr: NOW - 50 * H, cycleTime: 40 * 3600, openFor: null, mergeToDone: null });
    expect(open.values).toMatchObject({ cycleTime: null, openFor: 5 * 3600 });
    expect(done.values).toMatchObject({ mergeToDone: 4 * 3600 });
  });
});

describe('releases', () => {
  const known = new Set(['main', '10.100', 'release/10.99']);
  it('finds the branch of each release and what is missing', () => {
    expect(releaseCoverage(['10.100', '10.101'], ['10.101'], ['main'], known, { check: true })).toEqual({ expectedIn: ['10.100', '10.101'], missingIn: ['10.100'] });
    expect(releaseCoverage(['10.99'], [], ['release/10.99'], known, { check: true })).toEqual({ expectedIn: ['release/10.99'], missingIn: [] });
    // The release branch that exists is the one expected, even without a merge into it
    expect(releaseCoverage(['10.99'], [], ['main'], known, { check: true })).toEqual({ expectedIn: ['release/10.99'], missingIn: ['10.99'] });
    expect(releaseCoverage(['10.100'], [], [], known, { check: false }).missingIn).toEqual([]);
    // An open merge request into the release branch is on its way
    expect(releaseCoverage(['10.100'], [], ['main'], known, { check: true, openTargets: ['10.100'] }).missingIn).toEqual([]);
    expect(releaseCoverage(['R1'], [], [], new Set(), { check: true, releaseBranches: ['rel-{version}'] }).expectedIn).toEqual(['rel-R1']);
  });

  it('matches several patterns with wildcards against the branches GitLab has', () => {
    const fits = releaseBranchMatcher('release/{version}*', '10.1');
    expect(['release/10.1', 'release/10.1-hotfix', 'RELEASE/10.1'].every(fits)).toBe(true);
    expect(['release/10.10', 'release/10.1.5', 'xrelease/10.1', 'release/1031'].some(fits)).toBe(false);
    const patterns = ['hotfix/{version}*', 'release/{version}'];
    const branches = new Set(['main', 'release/10.1', 'hotfix/10.1-a', 'hotfix/10.1-b']);
    // The first pattern with a branch wins, its first branch in version order
    expect(releaseCoverage(['10.1'], [], [], branches, { check: true, releaseBranches: patterns })).toEqual({ expectedIn: ['hotfix/10.1-a'], missingIn: ['10.1'] });
    // A merge into any branch of any pattern covers the release
    expect(releaseCoverage(['10.1'], [], ['hotfix/10.1-b'], branches, { check: true, releaseBranches: patterns })).toEqual({ expectedIn: ['hotfix/10.1-b'], missingIn: [] });
    // Without a known branch: the name of the first pattern without a wildcard
    expect(releaseCoverage(['9.9'], [], [], new Set(), { check: false, releaseBranches: patterns }).expectedIn).toEqual(['release/9.9']);
    // Branches read from GitLab count like the targets of merge requests
    const [row] = relateTickets([issue('D-1', { fixVersions: ['10.1'], unreleased: [] })], [mr({ id: '1', title: 'D-1', state: 'merged', target: 'main', merged: NOW })], { now: NOW, releaseBranches: patterns, knownBranches: ['release/10.1'] });
    expect(row.values).toMatchObject({ expectedIn: ['release/10.1'], missingIn: ['10.1'] });
  });

  it('flags a ticket whose release lacks its merge', () => {
    const [row] = relateTickets([issue('C-1', { fixVersions: ['10.100'], unreleased: [] })], [mr({ id: '1', title: 'C-1', state: 'merged', target: 'main', merged: NOW })], { now: NOW });
    expect(row.values).toMatchObject({ hygiene: 'missing_release', missingIn: ['10.100'] });
  });
});

describe('builds and merge requests without tickets', () => {
  it('sums up the builds after the merges, the worst first', () => {
    const rel = (status: string) => ({ ...mr({ id: status, state: 'merged' }), match: 'title' as const, build: { status, job: 'j', number: 1 } });
    expect(buildStateOf([])).toBeNull();
    expect(buildStateOf([rel('success'), rel('pending')])).toBe('pending');
    expect(buildStateOf([rel('success'), rel('failed'), rel('running')])).toBe('failed');
  });

  it('tells merge requests that name a ticket from those that do not', () => {
    expect(namesAnyTicket({ title: 'PAY-12 Fix', branch: 'x' })).toBe(true);
    expect(namesAnyTicket({ title: 'Fix', branch: 'feature/pay-12-fix' })).toBe(true);
    expect(namesAnyTicket({ title: 'Release 10.101', branch: 'release-10.101' })).toBe(false);
    expect(namesAnyTicket({ title: 'Backport', branch: 'cherry-pick-4f2a9c1d' })).toBe(false);
    expect(namesAnyTicket({ title: 'Update deps', branch: 'renovate/deps' })).toBe(false);
    expect(namesAnyTicket({ title: 'OPS-3 Runner', branch: 'x' }, ['PAY'])).toBe(false);
    expect(namesAnyTicket({ title: 'x', branch: 'pay-7' }, ['PAY'])).toBe(true);
  });
});

describe('jira.git widgets', () => {
  it('start in the relations view, which only this source offers', () => {
    const w = blankWidget('jira.git');
    expect(w.view).toBe('relations');
    expect(w.source.params).toMatchObject({ match: 'both', since: '90d' });
    expect(viewsOf('jira.git')).toContain('relations');
    expect(viewsOf('gitlab.mrs')).not.toContain('relations');
    expect(viewsOf('jira.issues')).toEqual(expect.arrayContaining(['releases']));
    expect(viewsOf('gitlab.mrs')).not.toContain('releases');
    expect(normalizeWidget({ ...blankWidget('gitlab.mrs'), view: 'relations' })?.view).toBe('list');
    const parsed = normalizeWidget({ ...w, source: { kind: 'jira.git', params: { jql: 'project = PAY', projects: 'team/api, team/web', groups: ['team/shop'] } } });
    expect(parsed?.source.params).toMatchObject({ projects: ['team/api', 'team/web'], groups: ['team/shop'] });
  });
});
