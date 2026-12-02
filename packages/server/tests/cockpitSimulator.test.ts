import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { blankWidget, type CockpitResult } from '@kladde/shared';
import { DataCipher } from '../src/crypto';
import { openDatabase } from '../src/db';
import { UserStore } from '../src/UserStore';
import { ServerSettings } from '../src/ServerSettings';
import { RemoteInstances } from '../src/remote/RemoteInstances';
import { RemoteFetcher } from '../src/remote/RemoteFetcher';
import { CockpitStore } from '../src/cockpit/CockpitStore';
import { CockpitService, cockpitHosts } from '../src/cockpit/CockpitService';
import { startCockpitSimulator, type CockpitSimulator } from '../src/cockpit/simulator';

describe('cockpit dev simulator', () => {
  let sim: CockpitSimulator;
  let service: CockpitService;
  let userId: string;

  beforeAll(async () => {
    sim = await startCockpitSimulator({ port: 0 });
    const db = openDatabase(':memory:');
    const cipher = new DataCipher(crypto.randomBytes(32));
    const users = new UserStore(db);
    userId = users.createUser('anna').id;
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
