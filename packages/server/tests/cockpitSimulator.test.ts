import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { blankWidget, isLayoutWidget, repoDashboard, type CockpitResult, type CockpitWidget } from '@kladde/shared';
import { DataCipher } from '../src/crypto';
import { openDatabase } from '../src/db';
import { UserStore } from '../src/UserStore';
import { ServerSettings } from '../src/ServerSettings';
import { RemoteInstances } from '../src/remote/RemoteInstances';
import { RemoteFetcher } from '../src/remote/RemoteFetcher';
import { CockpitStore } from '../src/cockpit/CockpitStore';
import { CockpitService, cockpitHosts } from '../src/cockpit/CockpitService';
import { NoteStore } from '../src/NoteStore';
import { TOOLS } from '../src/mcp/tools';
import { startCockpitSimulator, type CockpitSimulator } from '../src/cockpit/simulator';

describe('cockpit dev simulator', () => {
  let sim: CockpitSimulator;
  let service: CockpitService;
  let userId: string;
  let notes: NoteStore;

  beforeAll(async () => {
    sim = await startCockpitSimulator({ port: 0 });
    const db = openDatabase(':memory:');
    const cipher = new DataCipher(crypto.randomBytes(32));
    const users = new UserStore(db);
    userId = users.createUser('anna').id;
    notes = new NoteStore(db, cipher);
    notes.push(userId, [{ id: `syssettings-${userId}`, baseVersion: 0, path: '.kladde/settings.json', content: JSON.stringify({ features: { cockpit: { enabled: true } } }), deleted: false, createdAt: 1, updatedAt: Date.now() }]);
    const instances = new RemoteInstances({}, new ServerSettings(db), cipher);
    service = new CockpitService(new CockpitStore(db, cipher), {
      gitlabHosts: cockpitHosts(() => instances.gitlabHosts(), {}, null),
      fetcher: new RemoteFetcher(instances, { timeoutMs: 2000 }),
      jiraTransport: sim.jiraTransport,
      jiraAllowPrivate: false,
      simulator: sim,
    });
  });

  afterAll(async () => {
    await sim.close();
  });

  it('connects GitLab and Jira through CockpitService and serves every source', async () => {
    expect(service.connections(userId).simulator).toEqual(sim.credentials);

    await expect(service.connectGitlab(userId, sim.credentials.gitlabInstanceId, 'wrong-token-123')).rejects.toMatchObject({ problem: 'no_access' });

    const gl = await service.connectGitlab(userId, sim.credentials.gitlabInstanceId, sim.credentials.gitlabToken);
    expect(gl.username).toBe('anna');

    const jira = await service.connectJira(userId, {
      kind: sim.credentials.jiraKind,
      url: sim.credentials.jiraUrl,
      email: sim.credentials.jiraEmail,
      token: sim.credentials.jiraToken,
    });
    expect(jira.accountName).toBe('Anna Berg');

    await expect(service.connectJenkins(userId, { url: sim.credentials.jenkinsUrl, username: 'anna', token: 'wrong-token' })).rejects.toMatchObject({ problem: 'no_access' });
    const jenkins = await service.connectJenkins(userId, { url: sim.credentials.jenkinsUrl, username: sim.credentials.jenkinsUser, token: sim.credentials.jenkinsToken });
    expect(jenkins.displayName).toBe('Anna Berg');

    const sources = [
      blankWidget('gitlab.mrs'),
      blankWidget('gitlab.jobs'),
      { ...blankWidget('gitlab.compare'), source: { kind: 'gitlab.compare' as const, params: { project: 'team/api', from: '10.100', to: '10.101', cherryPicks: 'match', merges: false } } },
      blankWidget('gitlab.projects'),
      blankWidget('gitlab.groups'),
      { ...blankWidget('gitlab.branches'), source: { kind: 'gitlab.branches' as const, params: { project: 'team/api' } } },
      { ...blankWidget('gitlab.tags'), source: { kind: 'gitlab.tags' as const, params: { project: 'team/api' } } },
      { ...blankWidget('gitlab.registry'), source: { kind: 'gitlab.registry' as const, params: { project: 'team/api' } } },
      { ...blankWidget('gitlab.packages'), source: { kind: 'gitlab.packages' as const, params: { group: 'team' } } },
      blankWidget('jira.issues'),
      blankWidget('jenkins.builds'),
      { ...blankWidget('jenkins.builds'), source: { kind: 'jenkins.builds' as const, params: { view: 'Release', latestOnly: true } } },
      { ...blankWidget('jenkins.builds'), source: { kind: 'jenkins.builds' as const, params: { folder: 'team/api' } } },
      { ...blankWidget('jenkins.builds'), source: { kind: 'jenkins.builds' as const, params: { job: 'infra/deploy-staging' } } },
    ];
    for (const w of sources) {
      const res: CockpitResult = await service.run(userId, w, {}, true);
      expect('rows' in res && res.rows.length).toBeGreaterThan(0);
    }
  });

  it('previews a widget for the MCP tools through the real service', async () => {
    await service.connectGitlab(userId, sim.credentials.gitlabInstanceId, sim.credentials.gitlabToken);
    const preview = TOOLS.find((t) => t.name === 'cockpit_preview')!;
    const ctx = {
      userId,
      canWrite: false,
      notes,
      cockpit: {
        run: (u: string, w: CockpitWidget, v?: Record<string, string>) => service.run(u, w, v ?? {}),
        sourceDefsFor: (u: string) => service.sourceDefsFor(u),
        connections: (u: string) => service.connections(u),
      },
    };
    const res = (await preview.run({ source: { kind: 'gitlab.branches', params: { project: 'team/api' } } }, ctx)) as { total: number; rows: unknown[] };
    expect(res.total).toBeGreaterThan(0);
    expect(res.rows.length).toBeGreaterThan(0);
  });

  it('serves every widget of a repository dashboard, with review states and merges per day', async () => {
    await service.connectGitlab(userId, sim.credentials.gitlabInstanceId, sim.credentials.gitlabToken);
    const d = repoDashboard('team/api');
    for (const w of d.widgets) {
      if (isLayoutWidget(w)) continue;
      const res = await service.run(userId, w, d.vars, true);
      expect('rows' in res, `${w.title}: ${JSON.stringify(res)}`).toBe(true);
    }
    const table = d.widgets.find((w): w is CockpitWidget => !isLayoutWidget(w) && w.view === 'table')!;
    const res = await service.run(userId, { ...table, limit: 100 }, d.vars, true);
    const byIid = new Map('rows' in res ? res.rows.map((r) => [r.values.iid, r.values]) : []);
    expect(byIid.get('!14')).toMatchObject({ reviewed: true, reviewState: 'approved', approvedBy: ['cara'], phase: 'ready' });
    expect(byIid.get('!12')).toMatchObject({ reviewed: true, reviewState: 'requested_changes', phase: 'reviewed' });
    expect(byIid.get('!15')).toMatchObject({ reviewed: false, phase: 'draft' });
    const merges = d.widgets.find((w): w is CockpitWidget => !isLayoutWidget(w) && w.view === 'timeline')!;
    const merged = await service.run(userId, merges, d.vars, true);
    expect('rows' in merged && merged.rows.length).toBeGreaterThan(10);
    expect('rows' in merged && merged.rows.every((r) => typeof r.values.merged === 'number')).toBe(true);
  });

  it('links Jira tickets to the merge requests of the listed repositories and groups', async () => {
    await service.connectGitlab(userId, sim.credentials.gitlabInstanceId, sim.credentials.gitlabToken);
    await service.connectJira(userId, { kind: sim.credentials.jiraKind, url: sim.credentials.jiraUrl, email: sim.credentials.jiraEmail, token: sim.credentials.jiraToken });
    const base = blankWidget('jira.git');
    const w = { ...base, limit: 50, source: { kind: 'jira.git' as const, params: { ...base.source.params, jql: 'project = PAY', projects: ['team/api'], groups: ['team/web'] } } };
    const res = await service.run(userId, w, {}, true);
    if (!('rows' in res)) throw new Error(JSON.stringify(res));
    const pay412 = res.rows.find((r) => r.values.key === 'PAY-412');
    expect(pay412?.related?.map((m) => `${m.project}${m.ref}:${m.match}`).sort()).toEqual(['team/api!12:title', 'team/api!16:title', 'team/web!9:branch']);
    expect(pay412?.values.mergedInto).toEqual(['10.101']);
    expect(res.rows.find((r) => r.values.key === 'PAY-398')?.values.gitState).toBe('merged');

    const noScope = await service.run(userId, { ...w, source: { kind: 'jira.git' as const, params: { jql: 'project = PAY' } } }, {}, true);
    expect(noScope).toMatchObject({ problem: 'invalid', detail: 'scope' });
    const missing = await service.run(userId, { ...w, source: { kind: 'jira.git' as const, params: { jql: 'project = PAY', projects: ['team/nope'] } } }, {}, true);
    expect(missing).toMatchObject({ problem: 'not_found', provider: 'gitlab' });
  });

  it('flags what stands out, checks releases, times the merge requests and finds the builds after the merges', async () => {
    await service.connectJenkins(userId, { url: sim.credentials.jenkinsUrl, username: sim.credentials.jenkinsUser, token: sim.credentials.jenkinsToken });
    const base = blankWidget('jira.git');
    const params = { ...base.source.params, jql: 'project = PAY', projects: ['team/api'], groups: ['team/web'], jenkins: ['{project}/{branch}', '{project}/release-{branch}'] };
    const res = await service.run(userId, { ...base, limit: 50, source: { kind: 'jira.git' as const, params } }, {}, true);
    if (!('rows' in res)) throw new Error(JSON.stringify(res));
    const byKey = (k: string) => res.rows.find((r) => r.values.key === k)!;

    // 10.101 went in by the backport, 10.102 is unreleased and its merge request into main is still open
    expect(byKey('PAY-412').values).toMatchObject({ fixVersions: ['10.101', '10.102'], expectedIn: ['10.101', 'release/10.102'], missingIn: [], hygiene: null, buildState: 'unstable' });
    expect(byKey('PAY-412').related?.find((m) => m.ref === '!16')?.build).toMatchObject({ job: 'team/api/release-10.101', number: 14, status: 'unstable' });
    // Done, merged into main only, but released as 10.100: the backport is missing
    expect(byKey('PAY-398').values).toMatchObject({ hygiene: 'missing_release', missingIn: ['10.100'], expectedIn: ['10.100'], mergeToDone: 30 * 3600, buildState: 'failed' });
    // Done in Jira while its merge request is still open (and stale for 12 days)
    expect(byKey('PAY-430').values).toMatchObject({ hygiene: 'done_open_mr', staleDays: 12, openFor: 380 * 3600 });
    // Merged into main (covers the unreleased 10.102), but the ticket is still in progress
    expect(byKey('PAY-425').values).toMatchObject({ hygiene: 'merged_not_done', expectedIn: ['release/10.102'], missingIn: [], cycleTime: 47 * 3600, buildState: 'success' });

    // The detail of one ticket: description from Jira, merge requests with builds, branches that carry the key
    const detail = await service.ticketDetail(userId, 'PAY-412', params);
    expect(detail.description).toContain('- Präfix und Zähler pro Mandant');
    expect(detail.row.related?.map((m) => `${m.project}${m.ref}`).sort()).toEqual(['team/api!12', 'team/api!16', 'team/web!9']);
    expect(detail.branches.map((b) => [b.name, b.hasMr])).toEqual([
      ['feature/PAY-412-rechnungsnummern', true],
      ['bugfix/pay-412-rundung', false],
    ]);
    const jiraOnly = await service.ticketDetail(userId, 'PAY-412', { jql: 'x' });
    expect(jiraOnly).toMatchObject({ gitMissing: 'scope', branches: [] });
    await expect(service.ticketDetail(userId, 'PAY-9999', params)).rejects.toMatchObject({ problem: 'not_found' });
    await expect(service.ticketDetail(userId, 'pay 1', params)).rejects.toMatchObject({ problem: 'invalid' });

    const unlinked = await service.run(userId, { ...blankWidget('gitlab.unlinked'), source: { kind: 'gitlab.unlinked' as const, params: { projects: ['team/api'], groups: ['team/web'], keys: ['PAY', 'SHOP'] } } }, {}, true);
    if (!('rows' in unlinked)) throw new Error(JSON.stringify(unlinked));
    const refs = unlinked.rows.map((r) => r.values.iid);
    expect(refs).toContain('team/web!10');
    expect(unlinked.rows.every((r) => !/PAY-\d|SHOP-\d/i.test(`${r.values.title} ${r.values.branch}`) && r.values.state === 'opened')).toBe(true);
  });

  it('serves Jenkins builds with masked secrets, running builds and views', async () => {
    await service.connectJenkins(userId, { url: sim.credentials.jenkinsUrl, username: sim.credentials.jenkinsUser, token: sim.credentials.jenkinsToken });
    const all = await service.run(userId, blankWidget('jenkins.builds'), {}, true);
    if (!('rows' in all)) throw new Error('no rows');
    const statuses = new Set(all.rows.map((r) => r.values.status));
    expect(statuses).toEqual(new Set(['running', 'success', 'failed', 'unstable', 'aborted']));
    expect(JSON.stringify(all.rows)).not.toContain('sim-secret');
    const view = await service.run(userId, { ...blankWidget('jenkins.builds'), source: { kind: 'jenkins.builds' as const, params: { view: 'Nightly', latestOnly: true } } }, {}, true);
    expect('rows' in view && view.rows.map((r) => r.values.job).sort()).toEqual(['infra/nightly-backup', 'team/web/e2e-nightly']);
    const page = await fetch(`${sim.jenkinsUrl}/job/team/job/api/job/main/481/`);
    expect(page.status).toBe(200);
  });

  it('allows creating a simulated merge request via the HTML form', async () => {
    const res = await fetch(`${sim.gitlabUrl}/team/api/-/merge_requests/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ source_branch: '10.100', target_branch: '10.101', title: 'Release 10.100 -> 10.101' }).toString(),
      redirect: 'manual',
    });
    expect(res.status).toBe(303);

    const mrWidget = { ...blankWidget('gitlab.mrs'), source: { kind: 'gitlab.mrs' as const, params: { scope: 'all', project: 'team/api', state: 'opened' } } };
    const result = await service.run(userId, mrWidget, {}, true);
    expect('rows' in result && result.rows.some((r) => r.values.title === 'Release 10.100 -> 10.101')).toBe(true);
  });
});
