import express from 'express';
import { CockpitError } from '../cockpit/sources.js';
import type { AuditLog } from '../security/AuditLog.js';
import { handle, rateLimit, requireUser } from '../http.js';
import type { UserRecord, UserStore } from '../UserStore.js';
import { CredentialsError, type CredentialsService } from './CredentialsService.js';

export interface CredentialsRouterOptions {
  users: UserStore;
  service: CredentialsService;
  audit: AuditLog;
  standaloneUser?: UserRecord;
}

/**
 * Central external credentials (`/api/credentials`): GitLab and Atlassian (shared between Jira in Cockpit and
 * Confluence export). Tokens stay encrypted on the server and never leave it again.
 */
export function credentialsRouter(opts: CredentialsRouterOptions): express.Router {
  const router = express.Router();
  const { service, audit } = opts;
  router.use(requireUser(opts.users, opts.standaloneUser));

  router.get('/', (req, res) => {
    res.json(service.get(req.user!.id));
  });

  const fail = (res: express.Response, err: unknown) => {
    if (err instanceof CredentialsError) {
      res.status(err.status).json({ problem: err.problem, ...(err.detail ? { detail: err.detail } : {}) });
      return;
    }
    if (err instanceof CockpitError) {
      const status = err.problem === 'invalid' || err.problem === 'not_found' ? 400 : 502;
      res.status(status).json({ problem: err.problem, ...(err.message !== err.problem ? { detail: err.message } : {}) });
      return;
    }
    throw err;
  };

  router.put(
    '/gitlab',
    rateLimit(30, 10 * 60_000),
    handle(async (req, res) => {
      try {
        const creds = await service.connectGitlab(req.user!.id, String(req.body?.instanceId ?? ''), typeof req.body?.token === 'string' ? req.body.token : '');
        audit.record('credentials_connected', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: `gitlab ${creds.gitlab?.username ?? ''}`.trim() });
        res.json(creds);
      } catch (err) {
        fail(res, err);
      }
    })
  );

  router.delete('/gitlab', (req, res) => {
    const { removed, credentials } = service.disconnectGitlab(req.user!.id);
    if (removed) audit.record('credentials_disconnected', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: 'gitlab' });
    res.json(credentials);
  });

  router.put(
    '/atlassian',
    rateLimit(30, 10 * 60_000),
    handle(async (req, res) => {
      try {
        const creds = await service.connectAtlassian(req.user!.id, req.body ?? {});
        const target = creds.atlassian?.instanceName || creds.atlassian?.jiraUrl || creds.atlassian?.confluenceUrl || 'atlassian';
        audit.record('credentials_connected', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: `atlassian ${target}` });
        res.json(creds);
      } catch (err) {
        fail(res, err);
      }
    })
  );

  router.delete('/atlassian', (req, res) => {
    const { removed, credentials } = service.disconnectAtlassian(req.user!.id);
    if (removed) audit.record('credentials_disconnected', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: 'atlassian' });
    res.json(credentials);
  });

  const saveJenkins = handle(async (req, res) => {
    try {
      const id = typeof req.params.id === 'string' && req.params.id.trim() ? req.params.id.trim() : undefined;
      const body = id ? { ...(req.body ?? {}), id } : (req.body ?? {});
      const creds = await service.connectJenkins(req.user!.id, body);
      const saved = (id ? creds.jenkinsInstances?.find((j) => j.id === id) : undefined) ?? creds.jenkins;
      let host = 'jenkins';
      try {
        if (saved?.url) host = new URL(saved.url).host;
      } catch {
        host = 'jenkins';
      }
      audit.record('credentials_connected', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: `jenkins ${host}` });
      res.json(creds);
    } catch (err) {
      fail(res, err);
    }
  });

  router.put('/jenkins', rateLimit(30, 10 * 60_000), saveJenkins);
  router.post('/jenkins', rateLimit(30, 10 * 60_000), saveJenkins);
  router.put('/jenkins/:id', rateLimit(30, 10 * 60_000), saveJenkins);

  router.delete('/jenkins', (req, res) => {
    const id = typeof req.query.id === 'string' && req.query.id.trim() ? req.query.id.trim() : undefined;
    const { removed, credentials } = service.disconnectJenkins(req.user!.id, id);
    if (removed) audit.record('credentials_disconnected', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: id ? `jenkins ${id}` : 'jenkins' });
    res.json(credentials);
  });

  router.delete('/jenkins/:id', (req, res) => {
    const id = req.params.id;
    const { removed, credentials } = service.disconnectJenkins(req.user!.id, id);
    if (removed) audit.record('credentials_disconnected', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: `jenkins ${id}` });
    res.json(credentials);
  });

  return router;
}
