import crypto from 'node:crypto';
import net from 'node:net';
import {
  applyWidget,
  COCKPIT_SOURCES,
  MR_REVIEW_FIELDS,
  normalizeSourceParams,
  normalizeRemoteHost,
  PLUGIN_SOURCE_RE,
  relateTickets,
  resolveFilters,
  resolveJenkinsInstance,
  resolveParams,
  sourceDef,
  trimChar,
  widgetUsesField,
  type AtlassianInstanceInfo,
  type CockpitConnections,
  type CockpitParamValue,
  type CockpitResult,
  type CockpitRow,
  type CockpitSourceDef,
  type CockpitWidget,
  type JenkinsCredentialInfo,
  type TicketMatchMode,
  type RelateOptions,
  type CockpitTicketDetail,
  type TicketBranch,
  DEFAULT_RELEASE_BRANCHES,
  type TicketMergeRequest,
} from '@kladde/shared';
import type { RemoteFetcher } from '../remote/RemoteFetcher.js';
import type { RemoteInstance } from '../remote/RemoteInstances.js';
import { httpOrHttpsTransport, type HttpTransport } from '../confluence/ConfluenceClient.js';
import { isPrivateAddress } from '../RecipeImport.js';
import type { CockpitStore, GitlabConnection, JenkinsConnection, JiraConnection } from './CockpitStore.js';
import type { CockpitSimulator } from './simulator.js';
import { CockpitError, gitlabBranches, gitlabCompare, gitlabGroups, gitlabJobs, gitlabMergeRequests, gitlabPackages, gitlabProjects, gitlabRegistry, gitlabTags, gitlabReleaseBranches, gitlabTicketBranches, gitlabTicketMergeRequests, gitlabUnlinkedMergeRequests, gitlabWhoAmI, buildAfter, jenkinsJobFor, pool, JenkinsClient, JiraClient, type GitlabAccess, type JenkinsJobBuilds } from './sources.js';

/** A source's rows are read again after this long (all widgets of a dashboard with the same source share one read) */
const FRESH_MS = 60_000;
/**
 * Answers kept: least recently used go first. An answer older than FRESH_MS is never served, so those are dropped
 * before anything else; the bounds only matter while many people ask within the same minute
 */
const CACHE_ENTRIES = 2_000;
const CACHE_ROWS = 100_000;
/** Repositories read one by one when a quick filter picks several for a source that reads one */
const MAX_FANOUT = 10;

/** A GitLab the cockpit may read with personal tokens */
export interface CockpitHost {
  id: string;
  url: string;
  apiBase: string;
}

export interface PluginCockpitHost {
  sourcesFor: (userId: string) => CockpitSourceDef[];
  fetch: (userId: string, kind: string, params: Record<string, CockpitParamValue>) => Promise<{ rows: CockpitRow[]; partial: boolean }>;
}

export interface CockpitServiceOptions {
  /** Hosts: the instances of remote notes, the GitLab of the sign-in and `COCKPIT_GITLAB_URL` */
  gitlabHosts: () => CockpitHost[];
  /** Admin-configured Atlassian servers (optional; selecting one avoids entering the URL) */
  atlassianInstances?: () => AtlassianInstanceInfo[];
  /** Optional admin-configured default Jenkins URL (`JENKINS_URL`) */
  jenkinsDefaultUrl?: string;
  fetcher: RemoteFetcher;
  jiraTransport: HttpTransport;
  /** Optional per-URL Jira transport (e.g. allowing admin-configured private Atlassian instances) */
  jiraTransportForUrl?: (url: string) => HttpTransport;
  /** JIRA_ALLOW_PRIVATE: a Jira Data Center in the intranet */
  jiraAllowPrivate: boolean;
  /** Optional custom Jenkins transport (tests) */
  jenkinsTransport?: HttpTransport;
  /** Wraps the Jenkins transports (request counts of the admin dashboard) */
  measure?: (transport: HttpTransport) => HttpTransport;
  /** JENKINS_ALLOW_PRIVATE: a Jenkins in the intranet (allows private IPs and http://) */
  jenkinsAllowPrivate?: boolean;
  /** Active plugin data sources (`PluginHost`) */
  pluginSources?: PluginCockpitHost;
  /** Local dev-only GitLab/Jira/Jenkins simulator */
  simulator?: CockpitSimulator;
}

const MAX_JENKINS_INSTANCES = 20;
/** Whether an issue address (`…/browse/KEY`) lives on the connected Jira (same origin and base path) */
export function sameJira(url: string, base: string): boolean {
  try {
    const u = new URL(url);
    const b = new URL(base);
    const prefix = b.pathname.replace(/\/+$/, '');
    return u.origin === b.origin && u.pathname.startsWith(`${prefix}/browse/`);
  } catch {
    return false;
  }
}

/** Jenkins jobs read per ticket widget to find the builds after the merges */
const MAX_BUILD_JOBS = 30;

const jenkinsHostLabel = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const toJenkinsInfo = (j: JenkinsConnection & { updatedAt: number }): JenkinsCredentialInfo => ({
  id: j.id,
  name: j.name || jenkinsHostLabel(j.url),
  url: j.url,
  username: j.username,
  displayName: j.displayName,
  updatedAt: j.updatedAt,
});

const isPrivateHost = (host: string): boolean => (net.isIP(host) && isPrivateAddress(host)) || host === 'localhost' || /\.(localhost|local|internal)$/.test(host);

/** Settings → Cockpit/Credentials takes the Jenkins base address as the user copies it from the browser */
export function normalizeJenkinsUrl(raw: string, allowPrivate: boolean): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new CockpitError('invalid', 'url');
  }
  const proto = url.protocol;
  if ((proto !== 'https:' && !(allowPrivate && proto === 'http:')) || url.username || url.password) {
    throw new CockpitError('invalid', proto === 'http:' ? 'http' : 'url');
  }
  const host = trimChar(url.hostname, '[').replace(/\]+$/, '').toLowerCase();
  if (!allowPrivate && isPrivateHost(host)) throw new CockpitError('invalid', 'private');
  const path = trimChar(url.pathname.replace(/\/(job|view|api|blue|manage|user|me)(\/.*)?$/, ''), '/');
  return `${proto}//${url.host}${path ? `/${path}` : ''}`;
}

/** Settings → Cockpit takes the Jira address as the user copies it from the browser */
export function normalizeJiraUrl(raw: string, kind: 'cloud' | 'datacenter', allowPrivate: boolean): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new CockpitError('invalid', 'url');
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new CockpitError('invalid', 'url');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!allowPrivate && ((net.isIP(host) && isPrivateAddress(host)) || host === 'localhost' || /\.(localhost|local|internal)$/.test(host))) throw new CockpitError('invalid', 'private');
  if (kind === 'cloud' || host.endsWith('.atlassian.net')) return `https://${url.host}`;
  // Data Center may live below a context path (/jira); cut what the browser shows after it
  const path = url.pathname.replace(/\/(browse|secure|projects|rest|issues|plugins|login\.jsp|jira\/software)(\/.*)?$/, '').replace(/\/+$/, '');
  return `https://${url.host}${path}`;
}

/** Every GitLab the cockpit may read: hosts of remote notes, the sign-in's GitLab and `COCKPIT_GITLAB_URL`, each address once */
export function cockpitHosts(instances: () => RemoteInstance[], env: NodeJS.ProcessEnv, signin: { url: string; internalUrl: string } | null): () => CockpitHost[] {
  const extra: CockpitHost[] = [];
  const add = (id: string, url: string | null, internal?: string | null) => {
    if (url) extra.push({ id, url, apiBase: `${internal ?? url}/api/v4` });
  };
  if (signin) add('signin-gitlab', normalizeRemoteHost(signin.url), normalizeRemoteHost(signin.internalUrl));
  const raw = env.COCKPIT_GITLAB_URL?.trim();
  if (raw) {
    const url = normalizeRemoteHost(raw);
    if (url) add('env-cockpit', url, env.COCKPIT_GITLAB_INTERNAL_URL?.trim() ? normalizeRemoteHost(env.COCKPIT_GITLAB_INTERNAL_URL.trim()) : null);
    else console.error(`COCKPIT_GITLAB_URL ist keine gültige Adresse: ${raw}`);
  }
  return () => {
    const out: CockpitHost[] = [];
    for (const h of [...instances().map((i) => ({ id: i.id, url: i.url, apiBase: i.apiBase })), ...extra]) if (!out.some((o) => o.url === h.url)) out.push(h);
    return out;
  };
}

/**
 * Runs cockpit widgets for a user with their own connections. Rows of a source (with its resolved parameters) are kept
 * a minute per user, so a dashboard with several widgets on the same source reads it once.
 */
export class CockpitService {
  private readonly cache = new Map<string, { at: number; rows: CockpitRow[]; partial: boolean }>();
  private readonly running = new Map<string, Promise<{ rows: CockpitRow[]; partial: boolean }>>();
  private cachedRows = 0;
  readonly jenkinsDefaultUrl: string;
  private readonly jenkinsPublicTransport: HttpTransport;
  private readonly jenkinsPrivateTransport: HttpTransport;

  constructor(
    readonly store: CockpitStore,
    private readonly opts: CockpitServiceOptions
  ) {
    let normalized = '';
    if (opts.jenkinsDefaultUrl?.trim()) {
      try {
        normalized = normalizeJenkinsUrl(opts.jenkinsDefaultUrl, true);
      } catch {
        console.error(`JENKINS_URL ist keine gültige Adresse: ${opts.jenkinsDefaultUrl}`);
      }
    }
    this.jenkinsDefaultUrl = normalized;
    const allow = !!opts.jenkinsAllowPrivate;
    const measure = opts.measure ?? ((t: HttpTransport) => t);
    this.jenkinsPublicTransport = measure(opts.jenkinsTransport ?? httpOrHttpsTransport({ allowPrivate: allow, allowHttp: allow, label: 'Jenkins' }));
    this.jenkinsPrivateTransport = measure(opts.jenkinsTransport ?? httpOrHttpsTransport({ allowPrivate: true, allowHttp: true, label: 'Jenkins' }));
  }

  private isDefaultJenkinsUrl(url: string): boolean {
    if (!this.jenkinsDefaultUrl || !url) return false;
    try {
      const a = new URL(this.jenkinsDefaultUrl);
      const b = new URL(url.trim());
      return a.origin === b.origin;
    } catch {
      return false;
    }
  }

  private isSimulatorJenkins(url: string): boolean {
    const sim = this.opts.simulator?.jenkinsUrl;
    return !!sim && (url === sim || url.startsWith(`${sim}/`));
  }

  jenkinsTransportFor(url: string): HttpTransport {
    return this.isDefaultJenkinsUrl(url) || this.isSimulatorJenkins(url) ? this.jenkinsPrivateTransport : this.jenkinsPublicTransport;
  }

  sourceDefsFor(userId: string): CockpitSourceDef[] {
    return this.opts.pluginSources ? this.opts.pluginSources.sourcesFor(userId) : [];
  }

  hosts(): CockpitHost[] {
    const base = this.opts.gitlabHosts();
    const sim = this.opts.simulator;
    if (!sim || base.some((h) => h.id === sim.credentials.gitlabInstanceId)) return base;
    return [...base, { id: sim.credentials.gitlabInstanceId, url: sim.gitlabUrl, apiBase: `${sim.gitlabUrl}/api/v4` }];
  }

  private host(id: string): RemoteInstance | null {
    const h = this.hosts().find((x) => x.id === id);
    return h ? { ...h, kind: 'gitlab', token: '', anonymous: false, allowedPaths: [], fromEnv: false } : null;
  }

  private isSimulatorJira(url: string): boolean {
    const sim = this.opts.simulator?.jiraUrl;
    return !!sim && (url === sim || url.startsWith(`${sim}/`));
  }

  jiraTransportFor(url: string): HttpTransport {
    if (this.isSimulatorJira(url) && this.opts.simulator) return this.opts.simulator.jiraTransport;
    return this.opts.jiraTransportForUrl ? this.opts.jiraTransportForUrl(url) : this.opts.jiraTransport;
  }

  atlassianInstances(): AtlassianInstanceInfo[] {
    return this.opts.atlassianInstances ? this.opts.atlassianInstances() : [];
  }

  connections(userId: string): CockpitConnections {
    const gl = this.store.connection(userId, 'gitlab');
    const jira = this.store.connection(userId, 'jira');
    const jenkinsList = this.store.jenkinsList(userId).map(toJenkinsInfo);
    const host = gl ? this.hosts().find((h) => h.id === gl.instanceId) : undefined;
    const atlassian = this.atlassianInstances();
    const pluginSources = this.sourceDefsFor(userId);
    return {
      gitlab: gl && host ? { instanceId: gl.instanceId, url: host.url, username: gl.username, name: gl.name, updatedAt: gl.updatedAt } : null,
      jira: jira ? { ...(jira.instanceId ? { instanceId: jira.instanceId } : {}), url: jira.url, kind: jira.kind, email: jira.email, accountName: jira.accountName, updatedAt: jira.updatedAt } : null,
      jenkins: jenkinsList[0] ?? null,
      ...(jenkinsList.length ? { jenkinsInstances: jenkinsList } : {}),
      ...(this.jenkinsDefaultUrl ? { jenkinsDefaultUrl: this.jenkinsDefaultUrl } : {}),
      instances: this.hosts().map((h) => ({ id: h.id, url: h.url })),
      ...(atlassian.length ? { atlassianInstances: atlassian } : {}),
      ...(pluginSources.length ? { pluginSources } : {}),
      ...(this.opts.simulator ? { simulator: this.opts.simulator.credentials } : {}),
    };
  }

  /** Checks the token against the instance and saves it with the account it belongs to */
  async connectGitlab(userId: string, instanceId: string, token: string): Promise<GitlabConnection> {
    const host = this.host(instanceId);
    if (!host) throw new CockpitError('not_found', 'instance');
    const typed = token.trim();
    const saved = this.store.connection(userId, 'gitlab');
    // An empty token keeps the saved one, but never for another instance
    const use = typed || (saved?.instanceId === instanceId ? saved.token : '');
    if (!/^[\x21-\x7e]{8,500}$/.test(use)) throw new CockpitError('invalid', 'token');
    const who = await gitlabWhoAmI({ fetcher: this.opts.fetcher, host, connection: { instanceId, token: use, username: '', userId: 0, name: '' } });
    const conn: GitlabConnection = { instanceId, token: use, ...who };
    this.store.saveConnection(userId, 'gitlab', conn);
    this.forget(userId);
    return conn;
  }

  async connectJira(userId: string, input: { instanceId?: unknown; url?: unknown; kind?: unknown; email?: unknown; token?: unknown }): Promise<JiraConnection> {
    const instanceId = typeof input.instanceId === 'string' && input.instanceId.trim() ? input.instanceId.trim() : undefined;
    let kind: 'cloud' | 'datacenter';
    let url: string;
    if (instanceId) {
      const inst = this.atlassianInstances().find((i) => i.id === instanceId);
      if (!inst || !inst.jiraUrl) throw new CockpitError('not_found', 'instance');
      kind = inst.kind;
      url = inst.jiraUrl;
    } else {
      kind = input.kind === 'datacenter' ? 'datacenter' : 'cloud';
      let rawUrl = String(input.url ?? '').trim();
      while (rawUrl.endsWith('/')) rawUrl = rawUrl.slice(0, -1);
      url = this.isSimulatorJira(rawUrl) ? this.opts.simulator!.jiraUrl : normalizeJiraUrl(rawUrl, kind, this.opts.jiraAllowPrivate);
    }
    const email = kind === 'cloud' ? String(input.email ?? '').trim().slice(0, 200) : '';
    if (kind === 'cloud' && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new CockpitError('invalid', 'email');
    const saved = this.store.connection(userId, 'jira');
    const typed = typeof input.token === 'string' ? input.token.trim() : '';
    const token = typed || (saved && saved.url === url && saved.kind === kind ? saved.token : '');
    if (!/^[\x21-\x7e]{8,2000}$/.test(token)) throw new CockpitError('invalid', 'token');
    const who = await new JiraClient({ url, kind, email, token }, this.jiraTransportFor(url)).myself();
    const conn: JiraConnection = { ...(instanceId ? { instanceId } : {}), url, kind, email, token, ...who };
    this.store.saveConnection(userId, 'jira', conn);
    this.forget(userId);
    return conn;
  }

  async connectJenkins(userId: string, input: { id?: unknown; name?: unknown; url?: unknown; username?: unknown; token?: unknown }): Promise<JenkinsConnection> {
    const rawId = typeof input.id === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(input.id.trim()) ? input.id.trim() : '';
    const hasName = input.name !== undefined;
    const rawName = hasName ? String(input.name ?? '').trim().slice(0, 80) : undefined;
    const rawUrl = String(input.url ?? '').trim() || this.jenkinsDefaultUrl;
    if (!rawUrl) throw new CockpitError('invalid', 'url');
    const allowPrivate = !!this.opts.jenkinsAllowPrivate || this.isDefaultJenkinsUrl(rawUrl) || this.isSimulatorJenkins(rawUrl);
    const url = normalizeJenkinsUrl(rawUrl, allowPrivate);
    const username = String(input.username ?? '').trim().slice(0, 120);
    if (!username || /[\r\n:]/.test(username)) throw new CockpitError('invalid', 'username');
    const list = this.store.jenkinsList(userId);
    const existing = rawId ? list.find((c) => c.id === rawId) : list.find((c) => c.url === url && c.username === username);
    if (!existing && list.length >= MAX_JENKINS_INSTANCES) throw new CockpitError('invalid', 'limit');
    const typed = typeof input.token === 'string' ? input.token.trim() : '';
    const token = typed || (existing && existing.url === url && existing.username === username ? existing.token : '');
    if (!/^[\x21-\x7e]{6,2000}$/.test(token)) throw new CockpitError('invalid', 'token');
    const who = await new JenkinsClient({ url, username, token }, this.jenkinsTransportFor(url)).myself();
    const id = rawId || existing?.id || crypto.randomUUID().slice(0, 12);
    const name = hasName ? rawName || undefined : existing?.name;
    const now = Date.now();
    const conn: JenkinsConnection = { id, ...(name ? { name } : {}), url, username, token, displayName: who.displayName, updatedAt: now };
    const nextList = existing ? list.map((c) => (c.id === existing.id ? conn : c)) : [...list, conn];
    this.store.saveJenkinsList(userId, nextList, now);
    this.forget(userId);
    return conn;
  }

  disconnectJenkins(userId: string, id?: string): boolean {
    if (!id) return this.disconnect(userId, 'jenkins');
    const list = this.store.jenkinsList(userId);
    const next = list.filter((c) => c.id !== id);
    if (next.length === list.length) return false;
    this.store.saveJenkinsList(userId, next);
    this.forget(userId);
    return true;
  }

  disconnect(userId: string, provider: 'gitlab' | 'jira' | 'jenkins'): boolean {
    this.forget(userId);
    return this.store.removeConnection(userId, provider);
  }

  forget(userId: string): void {
    for (const [key, v] of this.cache) {
      if (!key.startsWith(`${userId}\n`)) continue;
      this.cache.delete(key);
      this.cachedRows -= v.rows.length;
    }
  }

  /** The rows of a widget's source, before its filters (cached a minute; `fresh` reads again) */
  async rows(userId: string, w: CockpitWidget, vars: Record<string, string>, fresh = false): Promise<{ rows: CockpitRow[]; partial: boolean } | { missing: string[] }> {
    const { params: filled, missing } = resolveParams(w.source.params, vars);
    if (missing.length) return { missing };
    const kind = w.source.kind;
    // Filled-in placeholders are checked like typed values (an enum that is not offered falls back to its default)
    const params = PLUGIN_SOURCE_RE.test(kind) ? filled : normalizeSourceParams(kind, filled);
    // The reviewers' states cost two requests per merge request: only for widgets that use them
    const reviews = kind === 'gitlab.mrs' && widgetUsesField(w, MR_REVIEW_FIELDS);
    // Several repositories (a quick filter's multi choice) for a source that reads one: each is read on its own
    const projects = typeof params.project === 'string' && params.project.includes(',') && sourceDef(kind)?.params.some((p) => p.key === 'project' && p.type === 'text')
      ? [...new Set(params.project.split(',').map((x) => x.trim()).filter(Boolean))]
      : null;
    if (!projects) return this.cachedRead(userId, kind, params, fresh, reviews);
    const results = await Promise.allSettled(projects.slice(0, MAX_FANOUT).map((project) => this.cachedRead(userId, kind, { ...params, project }, fresh, reviews)));
    const ok = results.filter((r): r is PromiseFulfilledResult<{ rows: CockpitRow[]; partial: boolean }> => r.status === 'fulfilled').map((r) => r.value);
    if (!ok.length) throw (results[0] as PromiseRejectedResult).reason;
    const seen = new Set<string>();
    const rows = ok.flatMap((r) => r.rows).filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
    return { rows, partial: projects.length > MAX_FANOUT || ok.length < results.length || ok.some((r) => r.partial) };
  }

  /** One read of a source, cached a minute (`fresh` reads again); the same read running twice is shared */
  private cachedRead(userId: string, kind: CockpitWidget['source']['kind'], params: CockpitWidget['source']['params'], fresh: boolean, reviews: boolean): Promise<{ rows: CockpitRow[]; partial: boolean }> {
    const key = `${userId}\n${kind}\n${JSON.stringify(params)}${reviews ? '\nreviews' : ''}`;
    const hit = this.cache.get(key);
    if (hit && !fresh && Date.now() - hit.at < FRESH_MS) {
      // Most recently used goes to the end
      this.cache.delete(key);
      this.cache.set(key, hit);
      return Promise.resolve(hit);
    }
    let job = this.running.get(key);
    if (!job) {
      job = this.read(userId, kind, params, fresh, reviews)
        .then((value) => {
          this.remember(key, { ...value, at: Date.now() });
          return value;
        })
        .finally(() => this.running.delete(key));
      this.running.set(key, job);
    }
    return job;
  }

  private remember(key: string, entry: { at: number; rows: CockpitRow[]; partial: boolean }): void {
    const old = this.cache.get(key);
    if (old) this.cachedRows -= old.rows.length;
    this.cache.delete(key);
    this.cache.set(key, entry);
    this.cachedRows += entry.rows.length;
    const stale = Date.now() - FRESH_MS;
    for (const [k, v] of this.cache) {
      if (this.cache.size <= CACHE_ENTRIES && this.cachedRows <= CACHE_ROWS && v.at >= stale) break;
      if (k === key) continue;
      this.cache.delete(k);
      this.cachedRows -= v.rows.length;
    }
  }

  /** Size of the answer cache (metrics, tests) */
  cacheSize(): { entries: number; rows: number } {
    return { entries: this.cache.size, rows: this.cachedRows };
  }

  private async read(userId: string, kind: CockpitWidget['source']['kind'], params: CockpitWidget['source']['params'], fresh: boolean, reviews = false): Promise<{ rows: CockpitRow[]; partial: boolean }> {
    if (PLUGIN_SOURCE_RE.test(kind)) {
      if (!this.opts.pluginSources) throw new CockpitError('not_found', 'plugin');
      return this.opts.pluginSources.fetch(userId, kind, params);
    }
    const def = COCKPIT_SOURCES[kind as keyof typeof COCKPIT_SOURCES];
    if (kind === 'jira.git') return this.readTicketGit(userId, params, fresh);
    if (def.provider === 'jira') {
      const conn = this.store.connection(userId, 'jira');
      if (!conn) throw new CockpitError('not_connected');
      const jql = typeof params.jql === 'string' ? params.jql.trim() : '';
      if (!jql) throw new CockpitError('invalid', 'jql');
      return { rows: await new JiraClient(conn, this.jiraTransportFor(conn.url)).search(jql.slice(0, 2000)), partial: false };
    }
    if (def.provider === 'jenkins') {
      const list = this.store.jenkinsList(userId);
      if (!list.length) throw new CockpitError('not_connected');
      const conn = resolveJenkinsInstance(list, params.instance);
      if (!conn) throw new CockpitError('not_connected', typeof params.instance === 'string' ? params.instance : undefined);
      return { rows: await new JenkinsClient(conn, this.jenkinsTransportFor(conn.url)).builds(params), partial: false };
    }
    const conn = this.store.connection(userId, 'gitlab');
    const host = conn && this.host(conn.instanceId);
    if (!conn || !host) throw new CockpitError('not_connected');
    const access: GitlabAccess = { fetcher: this.opts.fetcher, host, connection: conn, fresh };
    if (kind === 'gitlab.jobs') return gitlabJobs(access, params);
    if (kind === 'gitlab.compare') return gitlabCompare(access, params);
    if (kind === 'gitlab.projects') return { rows: await gitlabProjects(access, params), partial: false };
    if (kind === 'gitlab.groups') return { rows: await gitlabGroups(access, params), partial: false };
    if (kind === 'gitlab.branches') return { rows: await gitlabBranches(access, params), partial: false };
    if (kind === 'gitlab.tags') return { rows: await gitlabTags(access, params), partial: false };
    if (kind === 'gitlab.registry') return gitlabRegistry(access, params);
    if (kind === 'gitlab.packages') return { rows: await gitlabPackages(access, params), partial: false };
    if (kind === 'gitlab.unlinked') return gitlabUnlinkedMergeRequests(access, params);
    return gitlabMergeRequests(access, params, { reviews });
  }

  /** Tickets from JQL with the merge requests of the listed repositories and groups that name them */
  private async readTicketGit(userId: string, params: CockpitWidget['source']['params'], fresh: boolean): Promise<{ rows: CockpitRow[]; partial: boolean }> {
    const jiraConn = this.store.connection(userId, 'jira');
    const glConn = this.store.connection(userId, 'gitlab');
    const host = glConn && this.host(glConn.instanceId);
    if (!jiraConn || !glConn || !host) throw new CockpitError('not_connected', !jiraConn ? 'jira' : 'gitlab');
    const jql = typeof params.jql === 'string' ? params.jql.trim() : '';
    if (!jql) throw new CockpitError('invalid', 'jql');
    const access: GitlabAccess = { fetcher: this.opts.fetcher, host, connection: glConn, fresh };
    // GitLab's problems are named as GitLab's (the source itself counts as Jira's)
    const fromGitlab = gitlabTicketMergeRequests(access, params).catch((err: unknown) => {
      throw err instanceof CockpitError && err.problem !== 'invalid' ? new CockpitError(err.problem, 'gitlab') : err;
    });
    const [tickets, git] = await Promise.all([new JiraClient(jiraConn, this.jiraTransportFor(jiraConn.url)).search(jql.slice(0, 2000)), fromGitlab]);
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const opts: RelateOptions = {
      mode: params.match === 'title' || params.match === 'branch' ? (params.match as TicketMatchMode) : 'both',
      releaseBranches: strings(params.releaseBranches),
      mainline: strings(params.mainline),
      staleAfter: typeof params.staleAfter === 'number' ? params.staleAfter : 7,
    };
    // Release branches as GitLab has them: in the listed repositories and those of the matched merge requests
    const versions = [...new Set(tickets.flatMap((t) => (Array.isArray(t.values.fixVersions) ? t.values.fixVersions : [])))];
    let partial = git.partial;
    if (versions.length) {
      const first = relateTickets(tickets, git.mrs, opts);
      const repos = [...strings(params.projects), ...first.flatMap((r) => (r.related ?? []).map((m) => m.project))];
      const releases = await gitlabReleaseBranches(access, [...new Set(repos)].slice(0, 20), versions, opts.releaseBranches?.length ? opts.releaseBranches : DEFAULT_RELEASE_BRANCHES).catch(
        (err: unknown) => {
          throw err instanceof CockpitError ? new CockpitError(err.problem, 'gitlab') : err;
        }
      );
      opts.knownBranches = releases.branches;
      partial ||= releases.partial;
    }
    const rows = relateTickets(tickets, git.mrs, opts);
    const jobs = strings(params.jenkins);
    if (!jobs.length) return { rows, partial };
    const built = await this.withBuilds(userId, rows, git.mrs, jobs, params.instance);
    return { rows: built.changed ? relateTickets(tickets, built.mrs, opts) : rows, partial: partial || built.partial };
  }

  /**
   * The Jenkins build that took each merge of the shown tickets in: the job of its repository and target branch comes
   * from the first pattern whose job exists. Each job is read once; at most `MAX_BUILD_JOBS` per read. Without a
   * Jenkins connection, or when Jenkins cannot be read, the tickets are shown without builds (`partial`).
   */
  private async withBuilds(userId: string, rows: CockpitRow[], mrs: TicketMergeRequest[], patterns: string[], instance: unknown): Promise<{ mrs: TicketMergeRequest[]; changed: boolean; partial: boolean }> {
    const conn = resolveJenkinsInstance(this.store.jenkinsList(userId), typeof instance === 'string' ? instance : undefined);
    if (!conn) return { mrs, changed: false, partial: true };
    const client = new JenkinsClient(conn, this.jenkinsTransportFor(conn.url));
    const wanted = new Set(rows.flatMap((r) => (r.related ?? []).filter((m) => m.state === 'merged' && m.merged !== null).map((m) => m.id)));
    const pairs = new Map<string, { project: string; target: string }>();
    for (const m of mrs) if (wanted.has(m.id) && m.target) pairs.set(`${m.project}\n${m.target}`, { project: m.project, target: m.target });
    const jobsOf = new Map<string, JenkinsJobBuilds | null>();
    let partial = pairs.size > MAX_BUILD_JOBS;
    try {
      await pool([...pairs.entries()].slice(0, MAX_BUILD_JOBS), 4, async ([key, { project, target }]) => {
        for (const pattern of patterns.slice(0, 5)) {
          const job = await client.jobBuilds(jenkinsJobFor(pattern, project, target));
          if (job) return void jobsOf.set(key, job);
        }
        jobsOf.set(key, null);
      });
    } catch {
      return { mrs, changed: false, partial: true };
    }
    const next = mrs.map((m) => {
      if (!wanted.has(m.id) || m.merged === null) return m;
      const job = jobsOf.get(`${m.project}\n${m.target}`);
      return job ? { ...m, build: buildAfter(job, m.merged) } : m;
    });
    return { mrs: next, changed: jobsOf.size > 0, partial };
  }

  /**
   * One ticket with everything Git knows about it (the detail view): its values and merge requests like a `jira.git`
   * row (with the widget's repositories, release patterns and Jenkins jobs), its description and its branches in the
   * listed repositories and those of its merge requests. Without repositories or a GitLab connection only Jira is read.
   */
  async ticketDetail(userId: string, key: string, params: CockpitWidget['source']['params'], url?: string): Promise<CockpitTicketDetail> {
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new CockpitError('invalid', 'key');
    const jiraConn = this.store.connection(userId, 'jira');
    if (!jiraConn) throw new CockpitError('not_connected', 'jira');
    // A note names its ticket by address: the same key on another Jira instance is another ticket
    if (url && !sameJira(url, jiraConn.url)) throw new CockpitError('invalid', 'jira_host');
    const jira = new JiraClient(jiraConn, this.jiraTransportFor(jiraConn.url));
    const jql = `key = ${key}`;
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const hasScope = strings(params.projects).length > 0 || strings(params.groups).length > 0;
    const glConn = this.store.connection(userId, 'gitlab');
    const host = glConn && this.host(glConn.instanceId);
    const gitMissing = !hasScope ? ('scope' as const) : !glConn || !host ? ('not_connected' as const) : undefined;
    const [read, description] = await Promise.all([
      gitMissing ? jira.search(jql, 1).then((rows) => ({ rows, partial: false })) : this.readTicketGit(userId, { ...params, jql, since: '365d' }, true),
      jira.description(key).catch(() => ''),
    ]);
    const row = read.rows.find((r) => r.values.key === key) ?? read.rows[0];
    if (!row) throw new CockpitError('not_found');
    let branches: TicketBranch[] = [];
    let partial = read.partial;
    if (!gitMissing && glConn && host) {
      const access: GitlabAccess = { fetcher: this.opts.fetcher, host, connection: glConn, fresh: true };
      const repos = [...strings(params.projects), ...(row.related ?? []).map((m) => m.project)];
      const found = await gitlabTicketBranches(access, [...new Set(repos)], key).catch(() => ({ branches: [] as TicketBranch[], partial: true }));
      const fromMr = new Set((row.related ?? []).map((m) => `${m.project}\n${m.branch}`));
      branches = found.branches.map((b) => ({ ...b, hasMr: fromMr.has(`${b.project}\n${b.name}`) }));
      partial ||= found.partial;
    }
    return { row, description, branches, ...(gitMissing ? { gitMissing } : {}), ...(partial ? { partial: true } : {}) };
  }

  /** The account `{{me}}` stands for in a widget's filters: the user name of the source's connection */
  private me(userId: string, w: CockpitWidget): string | undefined {
    if (PLUGIN_SOURCE_RE.test(w.source.kind)) return undefined;
    const provider = COCKPIT_SOURCES[w.source.kind as keyof typeof COCKPIT_SOURCES]?.provider;
    if (provider === 'jira') return this.store.connection(userId, 'jira')?.accountName;
    if (provider === 'jenkins') return resolveJenkinsInstance(this.store.jenkinsList(userId), w.source.params.instance)?.username;
    return this.store.connection(userId, 'gitlab')?.username;
  }

  /** A widget's filters with `{{var:}}`, `{{this.}}` and `{{me}}` filled in */
  filtersOf(userId: string, w: CockpitWidget, vars: Record<string, string>): ReturnType<typeof resolveFilters> {
    if (!w.filters.some((f) => f.value.includes('{{'))) return { filters: w.filters, missing: [] };
    return resolveFilters(w.filters, vars, this.me(userId, w));
  }

  /** A widget's result as the client shows it: the rows after its filters, sort order and limit */
  async run(userId: string, w: CockpitWidget, vars: Record<string, string>, fresh = false): Promise<CockpitResult> {
    const provider = sourceDef(w.source.kind, this.sourceDefsFor(userId))?.provider ?? (PLUGIN_SOURCE_RE.test(w.source.kind) ? 'plugin' : 'gitlab');
    try {
      const { filters, missing } = this.filtersOf(userId, w, vars);
      const got = await this.rows(userId, w, vars, fresh);
      if ('missing' in got || missing.length) return { problem: 'missing_var', missing: [...new Set([...('missing' in got ? got.missing : []), ...missing])] };
      const applied = applyWidget(got.rows, { ...w, filters });
      return { rows: applied.rows, total: applied.total, fetchedAt: Date.now(), ...(got.partial ? { partial: true } : {}) };
    } catch (err) {
      if (err instanceof CockpitError) {
        if (err.message === 'gitlab' || (err.problem === 'not_connected' && err.message === 'jira')) return { problem: err.problem, provider: err.message };
        return { problem: err.problem, provider, ...(err.message !== err.problem ? { detail: err.message.slice(0, 300) } : {}) };
      }
      throw err;
    }
  }
}
