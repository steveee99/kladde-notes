import crypto from 'crypto';
import { trimChar, type AdminAtlassianInstance, type AtlassianInstanceInfo, type AtlassianKind } from '@kladde/shared';
import type { DataCipher } from '../crypto.js';
import type { ServerSettings } from '../ServerSettings.js';
import { AccountError } from '../UserStore.js';

interface StoredAtlassianInstance {
  id: string;
  name: string;
  kind: AtlassianKind;
  jiraUrl: string;
  confluenceUrl: string;
}

export interface AtlassianInstance extends AtlassianInstanceInfo {
  fromEnv: boolean;
}

const SETTING = 'atlassian_instances';
const AAD = 'server_settings:atlassian_instances';
const MAX_INSTANCES = 20;

function normalizeJiraBase(raw: string, kind: AtlassianKind): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (kind === 'cloud' || host.endsWith('.atlassian.net')) return `https://${url.host}`;
  const path = trimChar(url.pathname.replace(/\/(browse|secure|projects|rest|issues|plugins|login\.jsp|jira\/software)(\/.*)?$/, ''), '/');
  return `https://${url.host}${path}`;
}

function normalizeConfluenceBase(raw: string, kind: AtlassianKind): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (kind === 'cloud' || host.endsWith('.atlassian.net')) return `https://${url.host}/wiki`;
  const path = trimChar(url.pathname.replace(/\/(spaces|display|pages|rest|plugins|dashboard\.action|homepage\.action)(\/.*)?$/, ''), '/');
  return `https://${url.host}${path}`;
}

function cleanName(raw: unknown, fallbackUrl: string): string {
  const s = typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) : '';
  if (s) return s;
  try {
    return new URL(fallbackUrl).hostname;
  } catch {
    return fallbackUrl;
  }
}

/** Reads `ATLASSIAN_URL` / `ATLASSIAN_JIRA_URL` / `ATLASSIAN_CONFLUENCE_URL` from the environment */
export function atlassianInstancesFromEnv(env: NodeJS.ProcessEnv): AtlassianInstance[] {
  const site = env.ATLASSIAN_URL?.trim() ?? '';
  const rawJira = env.ATLASSIAN_JIRA_URL?.trim() ?? '';
  const rawConf = env.ATLASSIAN_CONFLUENCE_URL?.trim() ?? '';
  if (!site && !rawJira && !rawConf) return [];
  const rawKind = env.ATLASSIAN_KIND?.trim().toLowerCase();
  const looksCloud = [site, rawJira, rawConf].some((u) => /\.atlassian\.net(?:[/:?#]|$)/i.test(u));
  const kind: AtlassianKind = rawKind === 'datacenter' ? 'datacenter' : rawKind === 'cloud' ? 'cloud' : looksCloud ? 'cloud' : 'datacenter';
  if (kind === 'cloud') {
    const base = normalizeJiraBase(site || rawJira || rawConf, 'cloud');
    if (!base) {
      console.error('ATLASSIAN_URL ist keine gültige https-Adresse – Atlassian-Server bleibt aus.');
      return [];
    }
    return [{ id: 'env-atlassian', name: cleanName(env.ATLASSIAN_NAME, base), kind: 'cloud', jiraUrl: base, confluenceUrl: `${base}/wiki`, fromEnv: true }];
  }
  const jiraUrl = rawJira || site ? normalizeJiraBase(rawJira || site, 'datacenter') : '';
  const confluenceUrl = rawConf ? normalizeConfluenceBase(rawConf, 'datacenter') : '';
  if (jiraUrl === null || confluenceUrl === null || (!jiraUrl && !confluenceUrl)) {
    console.error('ATLASSIAN_JIRA_URL / ATLASSIAN_CONFLUENCE_URL ist keine gültige https-Adresse – Atlassian-Server bleibt aus.');
    return [];
  }
  return [
    {
      id: 'env-atlassian',
      name: cleanName(env.ATLASSIAN_NAME, jiraUrl || confluenceUrl),
      kind: 'datacenter',
      jiraUrl,
      confluenceUrl,
      fromEnv: true,
    },
  ];
}

/**
 * Admin-configured Atlassian servers (Cloud or Data Center). Users pick an entry by id in Settings → Credentials
 * (and Cockpit / Confluence) without typing server URLs. Stored encrypted in `server_settings`.
 */
export class AtlassianInstances {
  private readonly env: AtlassianInstance[];

  constructor(
    env: NodeJS.ProcessEnv,
    private readonly settings: ServerSettings,
    private readonly cipher: DataCipher
  ) {
    this.env = atlassianInstancesFromEnv(env);
  }

  private stored(): StoredAtlassianInstance[] {
    const value = this.settings.get<{ enc?: string }>(SETTING);
    if (!value?.enc) return [];
    try {
      return this.cipher.decryptJson<StoredAtlassianInstance[]>(Buffer.from(value.enc, 'base64'), AAD);
    } catch {
      console.error('Die Atlassian-Server der Verwaltung sind mit diesem Schlüssel nicht lesbar.');
      return [];
    }
  }

  private save(list: StoredAtlassianInstance[]): void {
    this.settings.set(SETTING, { enc: this.cipher.encryptJson(list, AAD).toString('base64') });
  }

  private matchesSame(a: Pick<StoredAtlassianInstance, 'jiraUrl' | 'confluenceUrl'>, b: Pick<StoredAtlassianInstance, 'jiraUrl' | 'confluenceUrl'>): boolean {
    return (!!a.jiraUrl && a.jiraUrl === b.jiraUrl) || (!!a.confluenceUrl && a.confluenceUrl === b.confluenceUrl);
  }

  private overridden(s: StoredAtlassianInstance): boolean {
    return this.env.some((e) => this.matchesSame(e, s));
  }

  active(): AtlassianInstance[] {
    const own = this.stored()
      .filter((s) => !this.overridden(s))
      .map((s): AtlassianInstance => ({ ...s, fromEnv: false }));
    return [...this.env, ...own];
  }

  get(id: string): AtlassianInstance | undefined {
    return this.active().find((i) => i.id === id);
  }

  /** True when `url` belongs to an active admin-configured Jira or Confluence server */
  isAdminUrl(url: string): boolean {
    const clean = trimChar(url, '/');
    return this.active().some((i) => i.jiraUrl === clean || i.confluenceUrl === clean);
  }

  list(): AdminAtlassianInstance[] {
    return [
      ...this.env.map((e): AdminAtlassianInstance => ({ id: e.id, name: e.name, kind: e.kind, jiraUrl: e.jiraUrl, confluenceUrl: e.confluenceUrl, fromEnv: true })),
      ...this.stored().map((s): AdminAtlassianInstance => ({ ...s, fromEnv: false, ...(this.overridden(s) ? { overridden: true } : {}) })),
    ];
  }

  put(id: string | null, input: Record<string, unknown> | undefined): string {
    const list = this.stored();
    const before = id === null ? undefined : list.find((s) => s.id === id);
    if (id !== null && !before) throw new AccountError('Diesen Server gibt es nicht.', 404);
    const kind: AtlassianKind = input?.kind === 'datacenter' ? 'datacenter' : 'cloud';
    let jiraUrl = '';
    let confluenceUrl = '';
    if (kind === 'cloud') {
      const raw = typeof input?.url === 'string' ? input.url : typeof input?.jiraUrl === 'string' ? input.jiraUrl : '';
      const base = normalizeJiraBase(raw, 'cloud');
      if (!base) throw new AccountError('Bitte eine gültige Cloud-Adresse (https://firma.atlassian.net) eingeben.', 400);
      jiraUrl = base;
      confluenceUrl = `${base}/wiki`;
    } else {
      const rawJira = typeof input?.jiraUrl === 'string' ? input.jiraUrl.trim() : '';
      const rawConf = typeof input?.confluenceUrl === 'string' ? input.confluenceUrl.trim() : '';
      if (rawJira) {
        const parsed = normalizeJiraBase(rawJira, 'datacenter');
        if (!parsed) throw new AccountError('Die Jira-Adresse ist keine gültige https-Adresse.', 400);
        jiraUrl = parsed;
      }
      if (rawConf) {
        const parsed = normalizeConfluenceBase(rawConf, 'datacenter');
        if (!parsed) throw new AccountError('Die Confluence-Adresse ist keine gültige https-Adresse.', 400);
        confluenceUrl = parsed;
      }
      if (!jiraUrl && !confluenceUrl) throw new AccountError('Bitte mindestens eine Jira- oder Confluence-Adresse angeben.', 400);
    }
    const candidate = { jiraUrl, confluenceUrl };
    if (list.some((s) => s.id !== id && this.matchesSame(s, candidate)) || this.env.some((e) => this.matchesSame(e, candidate))) {
      throw new AccountError('Für diese Adresse gibt es schon einen Atlassian-Server.', 409);
    }
    if (id === null && list.length >= MAX_INSTANCES) throw new AccountError('Mehr Atlassian-Server sind nicht möglich.', 400);
    const entry: StoredAtlassianInstance = {
      id: before?.id ?? crypto.randomBytes(8).toString('hex'),
      name: cleanName(input?.name, jiraUrl || confluenceUrl),
      kind,
      jiraUrl,
      confluenceUrl,
    };
    this.save(before ? list.map((s) => (s.id === entry.id ? entry : s)) : [...list, entry]);
    return entry.id;
  }

  remove(id: string): string | null {
    const list = this.stored();
    const found = list.find((s) => s.id === id);
    if (!found) return null;
    this.save(list.filter((s) => s.id !== id));
    return found.name || found.jiraUrl || found.confluenceUrl;
  }
}
