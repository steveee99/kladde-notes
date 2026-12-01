import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { AdminAtlassianInstance, CockpitConnections, ConfluenceOverview, Me, UserCredentials } from '@kladde/shared';
import { createKladdeApp } from '../src/app';
import { openDatabase } from '../src/db';
import type { HttpRequest, HttpResponse } from '../src/confluence/ConfluenceClient';

const CLOUD_TOKEN = 'atlassian-cloud-secret-token';
const DC_JIRA_TOKEN = 'dc-jira-pat-token';
const DC_CONF_TOKEN = 'dc-conf-pat-token';

const fakeJiraTransport = async (req: HttpRequest): Promise<HttpResponse> => {
  const json = (status: number, body: unknown): HttpResponse => ({ status, body: Buffer.from(JSON.stringify(body)) });
  if (req.url.host === 'acme.atlassian.net') {
    const expected = `Basic ${Buffer.from(`anna@acme.org:${CLOUD_TOKEN}`).toString('base64')}`;
    if (req.headers.Authorization !== expected) return json(401, {});
    if (req.url.pathname === '/rest/api/3/myself') return json(200, { accountId: 'acc-1', displayName: 'Anna Cloud' });
  }
  if (req.url.host === 'jira.internal') {
    if (req.headers.Authorization !== `Bearer ${DC_JIRA_TOKEN}`) return json(401, {});
    if (req.url.pathname === '/rest/api/2/myself') return json(200, { name: 'anna', displayName: 'Anna DC Jira' });
  }
  return json(404, {});
};

const fakeConfluenceTransport = async (req: HttpRequest): Promise<HttpResponse> => {
  const json = (status: number, body: unknown): HttpResponse => ({ status, body: Buffer.from(JSON.stringify(body)) });
  if (req.url.host === 'acme.atlassian.net') {
    const expected = `Basic ${Buffer.from(`anna@acme.org:${CLOUD_TOKEN}`).toString('base64')}`;
    if (req.headers.Authorization !== expected) return json(401, {});
    if (req.url.pathname === '/wiki/rest/api/user/current') return json(200, { displayName: 'Anna Cloud', type: 'known' });
  }
  if (req.url.host === 'wiki.internal') {
    if (req.headers.Authorization !== `Bearer ${DC_CONF_TOKEN}`) return json(401, {});
    if (req.url.pathname === '/rest/api/user/current') return json(200, { displayName: 'Anna DC Wiki', type: 'known' });
  }
  return json(404, {});
};

const JENKINS_TOKEN = 'jenkins-secret-token-99';
const fakeJenkinsTransport = async (req: HttpRequest): Promise<HttpResponse> => {
  const json = (status: number, body: unknown): HttpResponse => ({ status, body: Buffer.from(JSON.stringify(body)) });
  if (req.url.origin === 'http://jenkins.internal:8080') {
    const expected = `Basic ${Buffer.from(`anna:${JENKINS_TOKEN}`).toString('base64')}`;
    if (req.headers.Authorization !== expected) return json(401, {});
    if (req.url.pathname === '/me/api/json') return json(200, { id: 'anna', fullName: 'Anna CI' });
  }
  return json(404, {});
};

let server: Server;
let base: string;
let tmpDir: string;
let adminCookie: string;
let userCookie: string;

async function req<T>(p: string, cookie: string, init?: RequestInit & { json?: unknown }): Promise<{ status: number; data: T }> {
  const res = await fetch(`${base}/api${p}`, {
    ...init,
    headers: {
      Cookie: cookie,
      ...(init?.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    ...(init?.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  return { status: res.status, data: (await res.json()) as T };
}

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-creds-'));
  const db = openDatabase(':memory:');
  const ctx = createKladdeApp({
    db,
    dataDir: tmpDir,
    standalone: false,
    isProduction: false,
    publicUrl: null,
    trustProxy: false,
    env: { ...process.env, DEFAULT_FEATURES: 'cockpit,-para', JENKINS_URL: 'http://jenkins.internal:8080/', DATA_KEY: crypto.randomBytes(32).toString('base64') },
    jiraTransport: fakeJiraTransport,
    confluenceTransport: fakeConfluenceTransport,
    jenkinsTransport: fakeJenkinsTransport,
  });
  // First user is admin, second is regular user
  const anna = ctx.users.createUser('anna');
  const ben = ctx.users.createUser('ben');
  adminCookie = `kladde_session=${ctx.users.createSession(anna.id)}`;
  userCookie = `kladde_session=${ctx.users.createSession(ben.id)}`;
  server = ctx.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('DEFAULT_FEATURES, Admin Atlassian servers and central credentials', () => {
  it('exposes DEFAULT_FEATURES overrides on /api/auth/me', async () => {
    const res = await req<Me>('/auth/me', userCookie);
    expect(res.status).toBe(200);
    expect(res.data.defaultFeatures).toEqual({ cockpit: true, para: false });
  });

  it('restricts /api/admin/atlassian to admins and manages Cloud and Data Center servers', async () => {
    const denied = await req('/admin/atlassian', userCookie);
    expect(denied.status).toBe(403);

    const cloud = await req<AdminAtlassianInstance[]>('/admin/atlassian', adminCookie, {
      method: 'POST',
      json: { kind: 'cloud', name: 'Acme Cloud', url: 'https://acme.atlassian.net/jira/software/projects/PAY' },
    });
    expect(cloud.status).toBe(200);
    expect(cloud.data).toHaveLength(1);
    expect(cloud.data[0]).toMatchObject({
      name: 'Acme Cloud',
      kind: 'cloud',
      jiraUrl: 'https://acme.atlassian.net',
      confluenceUrl: 'https://acme.atlassian.net/wiki',
      fromEnv: false,
    });

    const dup = await req<{ error: string }>('/admin/atlassian', adminCookie, {
      method: 'POST',
      json: { kind: 'cloud', url: 'https://acme.atlassian.net' },
    });
    expect(dup.status).toBe(409);

    const dc = await req<AdminAtlassianInstance[]>('/admin/atlassian', adminCookie, {
      method: 'POST',
      json: { kind: 'datacenter', name: 'Intranet DC', jiraUrl: 'https://jira.internal/browse/PAY-1', confluenceUrl: 'https://wiki.internal/spaces/DOC' },
    });
    expect(dc.status).toBe(200);
    expect(dc.data).toHaveLength(2);
    expect(dc.data[1]).toMatchObject({
      name: 'Intranet DC',
      kind: 'datacenter',
      jiraUrl: 'https://jira.internal',
      confluenceUrl: 'https://wiki.internal',
    });
  });

  it('shares an Atlassian Cloud credential between Cockpit Jira and Confluence export without typing a URL', async () => {
    const initial = await req<UserCredentials>('/credentials', userCookie);
    expect(initial.status).toBe(200);
    expect(initial.data.atlassian).toBeNull();
    expect(initial.data.atlassianInstances).toHaveLength(2);

    const cloudId = initial.data.atlassianInstances[0].id;
    const saved = await req<UserCredentials>('/credentials/atlassian', userCookie, {
      method: 'PUT',
      json: { instanceId: cloudId, email: 'anna@acme.org', token: CLOUD_TOKEN },
    });
    expect(saved.status).toBe(200);
    expect(saved.data.atlassian).toMatchObject({
      instanceId: cloudId,
      instanceName: 'Acme Cloud',
      kind: 'cloud',
      jiraUrl: 'https://acme.atlassian.net',
      confluenceUrl: 'https://acme.atlassian.net/wiki',
      jiraAccountName: 'Anna Cloud',
      confluenceAccountName: 'Anna Cloud',
      hasSeparateConfluenceToken: false,
    });

    // Both Cockpit Jira and Confluence export immediately see the shared connection
    const cockpit = await req<CockpitConnections>('/cockpit/connections', userCookie);
    expect(cockpit.data.jira).toMatchObject({ instanceId: cloudId, url: 'https://acme.atlassian.net', accountName: 'Anna Cloud' });
    const confluence = await req<ConfluenceOverview>('/confluence', userCookie);
    expect(confluence.data.connection).toMatchObject({ instanceId: cloudId, url: 'https://acme.atlassian.net/wiki', accountName: 'Anna Cloud' });

    // Removing the central Atlassian credential disconnects both
    const removed = await req<UserCredentials>('/credentials/atlassian', userCookie, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(removed.data.atlassian).toBeNull();
    expect((await req<CockpitConnections>('/cockpit/connections', userCookie)).data.jira).toBeNull();
    expect((await req<ConfluenceOverview>('/confluence', userCookie)).data.connection).toBeNull();
  });

  it('supports Data Center with separate Confluence token when Jira succeeds and Confluence rejects the shared token', async () => {
    const creds = await req<UserCredentials>('/credentials', userCookie);
    const dcId = creds.data.atlassianInstances.find((i) => i.kind === 'datacenter')!.id;

    const needsSeparate = await req<{ problem: string }>('/credentials/atlassian', userCookie, {
      method: 'PUT',
      json: { instanceId: dcId, token: DC_JIRA_TOKEN },
    });
    expect(needsSeparate.status).toBe(502);
    expect(needsSeparate.data.problem).toBe('confluence_auth');

    const ok = await req<UserCredentials>('/credentials/atlassian', userCookie, {
      method: 'PUT',
      json: { instanceId: dcId, token: DC_JIRA_TOKEN, separateConfluenceToken: true, confluenceToken: DC_CONF_TOKEN },
    });
    expect(ok.status).toBe(200);
    expect(ok.data.atlassian).toMatchObject({
      instanceId: dcId,
      kind: 'datacenter',
      jiraAccountName: 'Anna DC Jira',
      confluenceAccountName: 'Anna DC Wiki',
      hasSeparateConfluenceToken: true,
    });
  });

  it('deletes an admin Atlassian server cleanly', async () => {
    const list = await req<AdminAtlassianInstance[]>('/admin/atlassian', adminCookie);
    const dcId = list.data.find((i) => i.kind === 'datacenter')!.id;
    const after = await req<AdminAtlassianInstance[]>(`/admin/atlassian/${dcId}`, adminCookie, { method: 'DELETE' });
    expect(after.status).toBe(200);
    expect(after.data).toHaveLength(1);
  });

  it('connects and disconnects Jenkins in /api/credentials with JENKINS_URL default', async () => {
    const initial = await req<UserCredentials>('/credentials', userCookie);
    expect(initial.data.jenkins).toBeNull();
    expect(initial.data.jenkinsDefaultUrl).toBe('http://jenkins.internal:8080');

    const bad = await req<{ problem: string }>('/credentials/jenkins', userCookie, {
      method: 'PUT',
      json: { username: 'anna', token: 'wrong-token' },
    });
    expect(bad.status).toBe(502);

    const saved = await req<UserCredentials>('/credentials/jenkins', userCookie, {
      method: 'PUT',
      json: { username: 'anna', token: JENKINS_TOKEN },
    });
    expect(saved.status).toBe(200);
    expect(saved.data.jenkins).toMatchObject({ url: 'http://jenkins.internal:8080', username: 'anna', displayName: 'Anna CI' });
    expect((await req<CockpitConnections>('/cockpit/connections', userCookie)).data.jenkins).toMatchObject({ url: 'http://jenkins.internal:8080', username: 'anna' });

    // Re-saving without token keeps the encrypted token
    const kept = await req<UserCredentials>('/credentials/jenkins', userCookie, {
      method: 'PUT',
      json: { url: 'http://jenkins.internal:8080', username: 'anna', token: '' },
    });
    expect(kept.status).toBe(200);

    const removed = await req<UserCredentials>('/credentials/jenkins', userCookie, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(removed.data.jenkins).toBeNull();
  });
});
