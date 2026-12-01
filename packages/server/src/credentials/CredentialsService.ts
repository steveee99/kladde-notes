import { trimChar, type AtlassianCredentialInfo, type AtlassianKind, type UserCredentials } from '@kladde/shared';
import type { AtlassianInstances } from '../atlassian/AtlassianInstances.js';
import { CockpitService, normalizeJiraUrl } from '../cockpit/CockpitService.js';
import type { JiraConnection } from '../cockpit/CockpitStore.js';
import { JiraClient } from '../cockpit/sources.js';
import { ConfluenceClient, ConfluenceError, normalizeConfluenceUrl, type HttpTransport } from '../confluence/ConfluenceClient.js';
import type { ConfluenceAccount } from '../confluence/ConfluenceStore.js';
import type { ConfluenceSync } from '../confluence/ConfluenceSync.js';

export class CredentialsError extends Error {
  constructor(
    readonly problem: string,
    readonly detail?: string,
    readonly status = 400
  ) {
    super(detail || problem);
  }
}

export interface CredentialsServiceOptions {
  cockpit: CockpitService;
  confluence: ConfluenceSync;
  atlassianInstances: AtlassianInstances;
  jiraAllowPrivate: boolean;
  confluenceAllowPrivate: boolean;
  isSimulatorJira?: (url: string) => boolean;
  simulatorJiraUrl?: string;
}

const isToken = (token: string) => /^[\x21-\x7e]{8,2000}$/.test(token);

/**
 * Coordinates external user credentials across GitLab (Cockpit) and Atlassian (Jira in Cockpit + Confluence export).
 * Stores credentials encrypted in the existing `cockpit_connections` and `confluence_accounts` tables so every
 * downstream feature (Cockpit queries, Cockpit watch, Confluence sync) keeps working seamlessly.
 */
export class CredentialsService {
  constructor(private readonly opts: CredentialsServiceOptions) {}

  private atlassianInfo(userId: string): AtlassianCredentialInfo | null {
    const jira = this.opts.cockpit.store.connection(userId, 'jira');
    const conf = this.opts.confluence.store.account(userId);
    if (!jira && !conf) return null;
    const instanceId = jira?.instanceId ?? conf?.instanceId;
    const inst = instanceId ? this.opts.atlassianInstances.get(instanceId) : undefined;
    return {
      ...(instanceId ? { instanceId } : {}),
      ...(inst ? { instanceName: inst.name } : {}),
      kind: jira?.kind ?? conf?.kind ?? 'cloud',
      jiraUrl: jira?.url ?? '',
      confluenceUrl: conf?.url ?? '',
      email: jira?.email || conf?.email || '',
      jiraAccountName: jira?.accountName ?? null,
      confluenceAccountName: conf?.accountName ?? null,
      hasSeparateConfluenceToken: !!(jira && conf && jira.token !== conf.token),
      updatedAt: Math.max(jira?.updatedAt ?? 0, conf?.updatedAt ?? 0),
    };
  }

  get(userId: string): UserCredentials {
    const cockpit = this.opts.cockpit.connections(userId);
    return {
      gitlab: cockpit.gitlab,
      atlassian: this.atlassianInfo(userId),
      jenkins: cockpit.jenkins ?? null,
      ...(cockpit.jenkinsInstances?.length ? { jenkinsInstances: cockpit.jenkinsInstances } : {}),
      gitlabInstances: cockpit.instances,
      atlassianInstances: this.opts.atlassianInstances.active(),
      ...(cockpit.jenkinsDefaultUrl ? { jenkinsDefaultUrl: cockpit.jenkinsDefaultUrl } : {}),
      ...(cockpit.simulator ? { simulator: cockpit.simulator } : {}),
    };
  }

  async connectJenkins(userId: string, input: { id?: unknown; name?: unknown; url?: unknown; username?: unknown; token?: unknown }): Promise<UserCredentials> {
    await this.opts.cockpit.connectJenkins(userId, input);
    return this.get(userId);
  }

  disconnectJenkins(userId: string, id?: string): { removed: boolean; credentials: UserCredentials } {
    const removed = this.opts.cockpit.disconnectJenkins(userId, id);
    return { removed, credentials: this.get(userId) };
  }

  async connectGitlab(userId: string, instanceId: string, token: string): Promise<UserCredentials> {
    await this.opts.cockpit.connectGitlab(userId, instanceId, token);
    return this.get(userId);
  }

  disconnectGitlab(userId: string): { removed: boolean; credentials: UserCredentials } {
    const removed = this.opts.cockpit.disconnect(userId, 'gitlab');
    return { removed, credentials: this.get(userId) };
  }

  async connectAtlassian(
    userId: string,
    input: {
      instanceId?: unknown;
      kind?: unknown;
      url?: unknown;
      jiraUrl?: unknown;
      confluenceUrl?: unknown;
      email?: unknown;
      token?: unknown;
      confluenceToken?: unknown;
      separateConfluenceToken?: unknown;
      useJira?: unknown;
      useConfluence?: unknown;
    }
  ): Promise<UserCredentials> {
    const instanceId = typeof input.instanceId === 'string' && input.instanceId.trim() ? input.instanceId.trim() : undefined;
    let kind: AtlassianKind;
    let jiraUrl = '';
    let confluenceUrl = '';
    const wantJira = input.useJira !== false;
    const wantConf = input.useConfluence !== false;

    if (instanceId) {
      const inst = this.opts.atlassianInstances.get(instanceId);
      if (!inst) throw new CredentialsError('not_found', 'instance', 400);
      kind = inst.kind;
      jiraUrl = wantJira ? inst.jiraUrl : '';
      confluenceUrl = wantConf ? inst.confluenceUrl : '';
    } else {
      kind = input.kind === 'datacenter' ? 'datacenter' : 'cloud';
      const site = typeof input.url === 'string' ? input.url.trim() : '';
      const rawJira = typeof input.jiraUrl === 'string' ? input.jiraUrl.trim() : '';
      const rawConf = typeof input.confluenceUrl === 'string' ? input.confluenceUrl.trim() : '';
      if (kind === 'cloud') {
        const base = trimChar(site || rawJira || rawConf, '/');
        if (this.opts.isSimulatorJira?.(base) && this.opts.simulatorJiraUrl) {
          jiraUrl = wantJira ? this.opts.simulatorJiraUrl : '';
          confluenceUrl = '';
        } else {
          if (wantJira) jiraUrl = normalizeJiraUrl(base, 'cloud', this.opts.jiraAllowPrivate);
          if (wantConf) {
            try {
              confluenceUrl = normalizeConfluenceUrl(base, 'cloud', this.opts.confluenceAllowPrivate);
            } catch (err) {
              throw new CredentialsError('invalid', err instanceof ConfluenceError ? err.message : 'url', 400);
            }
          }
        }
      } else {
        const j = rawJira || (!rawConf ? site : '');
        const c = rawConf;
        if (wantJira && j) {
          const clean = trimChar(j, '/');
          jiraUrl = this.opts.isSimulatorJira?.(clean) && this.opts.simulatorJiraUrl
            ? this.opts.simulatorJiraUrl
            : normalizeJiraUrl(clean, 'datacenter', this.opts.jiraAllowPrivate);
        }
        if (wantConf && c) {
          try {
            confluenceUrl = normalizeConfluenceUrl(c, 'datacenter', this.opts.confluenceAllowPrivate);
          } catch (err) {
            throw new CredentialsError('invalid', err instanceof ConfluenceError ? err.message : 'url', 400);
          }
        }
      }
    }

    if (!jiraUrl && !confluenceUrl) throw new CredentialsError('invalid', 'url', 400);
    const email = kind === 'cloud' ? String(input.email ?? '').trim().slice(0, 200) : '';
    if (kind === 'cloud' && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new CredentialsError('invalid', 'email', 400);

    const savedJira = this.opts.cockpit.store.connection(userId, 'jira');
    const savedConf = this.opts.confluence.store.account(userId);
    const typedToken = typeof input.token === 'string' ? input.token.trim() : '';
    const typedConfToken = typeof input.confluenceToken === 'string' ? input.confluenceToken.trim() : '';
    const separate = input.separateConfluenceToken === true;

    const mainSaved =
      (savedJira && (!jiraUrl || (savedJira.url === jiraUrl && savedJira.kind === kind)) ? savedJira.token : '') ||
      (savedConf && (!confluenceUrl || (savedConf.url === confluenceUrl && savedConf.kind === kind)) ? savedConf.token : '');

    const jiraToken = jiraUrl ? typedToken || (savedJira && savedJira.url === jiraUrl && savedJira.kind === kind ? savedJira.token : '') || mainSaved : '';
    const confToken = confluenceUrl
      ? separate
        ? typedConfToken || (savedConf && savedConf.url === confluenceUrl && savedConf.kind === kind ? savedConf.token : '') || typedToken
        : typedToken || (savedConf && savedConf.url === confluenceUrl && savedConf.kind === kind ? savedConf.token : '') || jiraToken
      : '';

    if (jiraUrl && !isToken(jiraToken)) throw new CredentialsError('invalid', 'token', 400);
    if (confluenceUrl && !isToken(confToken)) throw new CredentialsError('invalid', separate ? 'confluence_token' : 'token', 400);

    let jiraResult: { accountName: string; accountId: string } | null = null;
    let confResult: string | null = null;

    const checkJira = async () => new JiraClient({ url: jiraUrl, kind, email, token: jiraToken }, this.opts.cockpit.jiraTransportFor(jiraUrl)).myself();
    const checkConf = async () => new ConfluenceClient({ url: confluenceUrl, kind, email, token: confToken }, this.confluenceTransportFor(confluenceUrl)).currentUser();

    if (kind === 'cloud' && jiraUrl && confluenceUrl) {
      const [jr, cr] = await Promise.allSettled([checkJira(), checkConf()]);
      if (jr.status === 'fulfilled') jiraResult = jr.value;
      if (cr.status === 'fulfilled') confResult = cr.value;
      if (!jiraResult && !confResult) {
        if (jr.status === 'rejected') throw jr.reason;
        throw new CredentialsError('no_access', cr.status === 'rejected' ? String((cr.reason as Error).message) : undefined, 502);
      }
    } else {
      if (jiraUrl) jiraResult = await checkJira();
      if (confluenceUrl) {
        try {
          confResult = await checkConf();
        } catch (err) {
          if (err instanceof ConfluenceError) {
            const problem = err.status === 401 || err.status === 403 ? (jiraResult ? 'confluence_auth' : 'no_access') : err.status === 404 ? 'not_found' : 'unreachable';
            throw new CredentialsError(problem, err.message, err.status === 401 || err.status === 403 || err.status >= 500 ? 502 : 400);
          }
          throw err;
        }
      }
    }

    const now = Date.now();
    if (jiraResult) {
      const conn: JiraConnection = {
        ...(instanceId ? { instanceId } : {}),
        url: jiraUrl,
        kind,
        email,
        token: jiraToken,
        ...jiraResult,
      };
      this.opts.cockpit.store.saveConnection(userId, 'jira', conn, now);
    } else {
      this.opts.cockpit.store.removeConnection(userId, 'jira');
    }

    if (confResult) {
      const account: Omit<ConfluenceAccount, 'updatedAt'> = {
        ...(instanceId ? { instanceId } : {}),
        url: confluenceUrl,
        kind,
        email,
        token: confToken,
        accountName: confResult,
      };
      this.opts.confluence.store.saveAccount(userId, account, now);
    } else if (savedConf && (!confluenceUrl || savedConf.url !== confluenceUrl)) {
      // Remove stale Confluence credentials only when Confluence was disabled or switched to a site without Confluence
      this.opts.confluence.store.removeAccount(userId);
    }

    this.opts.cockpit.forget(userId);
    return this.get(userId);
  }

  disconnectAtlassian(userId: string): { removed: boolean; credentials: UserCredentials } {
    const jiraRemoved = this.opts.cockpit.disconnect(userId, 'jira');
    const confRemoved = this.opts.confluence.store.removeAccount(userId);
    return { removed: jiraRemoved || confRemoved, credentials: this.get(userId) };
  }

  private confluenceTransportFor(url: string): HttpTransport {
    return this.opts.confluence.transportFor(url);
  }
}
