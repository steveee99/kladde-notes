/**
 * Central external credentials (`/settings/credentials`): GitLab and Atlassian (shared between Jira in Cockpit and
 * Confluence export). Users pick an admin-configured server (no URL typing needed) or enter a custom server, and
 * tokens stay encrypted on the server.
 */
import { useEffect, useState } from 'react';
import { safeUrl, trimChar, type AtlassianKind, type JenkinsCredentialInfo } from '@kladde/shared';
import { ConnectionProblem } from '../data/cockpit';
import { refreshCredentials, removeAtlassianCredential, removeGitlabCredential, removeJenkinsCredential, saveAtlassianCredential, saveGitlabCredential, saveJenkinsCredential, useCredentials } from '../data/credentials';
import { useConfluence } from '../lib/confluence';
import { Activity, Check, Cloud, ExternalLink, Merge, Pencil, Plus, Trash2, Zap } from '../lib/icons';
import { tl, useLang, type I18nKey, type Lang } from '../lib/i18n';
import { Dropdown } from './Dropdown';
import { SettingsPage } from './SettingsPage';
import { Switch } from './Switch';

const CUSTOM_SERVER = '__custom__';

function problemMessage(err: unknown, lang: Lang, provider?: 'jenkins'): string {
  if (!(err instanceof ConnectionProblem)) return (err as Error).message;
  const key: Record<string, I18nKey> = {
    no_access: 'cockpit.conn.noAccess',
    unreachable: 'cockpit.conn.unreachable',
    not_found: 'cockpit.conn.notFound',
    upstream_limit: 'cockpit.problem.busy',
    confluence_auth: 'credentials.confluenceAuthHint',
  };
  if (err.problem === 'invalid') {
    if (err.detail === 'token' || err.detail === 'confluence_token') return tl(lang, 'cockpit.conn.badToken');
    if (err.detail === 'email') return tl(lang, 'cockpit.conn.badEmail');
    if (err.detail === 'username') return tl(lang, 'credentials.jenkinsBadUser');
    if (err.detail === 'limit') return tl(lang, 'credentials.jenkinsLimit');
    if (err.detail === 'http') return tl(lang, 'credentials.jenkinsBadHttp');
    if (err.detail === 'private') return tl(lang, provider === 'jenkins' ? 'credentials.jenkinsPrivate' : 'cockpit.conn.private');
    if (err.detail && err.detail !== 'url') return err.detail;
    return tl(lang, 'cockpit.conn.badUrl');
  }
  if (err.problem === 'confluence_unreachable' && err.detail) return err.detail;
  return tl(lang, key[err.problem] ?? 'cockpit.conn.unreachable');
}

function useAct(provider?: 'jenkins') {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const lang = useLang();
  const act = async (what: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    setError('');
    setMessage('');
    try {
      await fn();
      if (done) setMessage(done);
    } catch (err) {
      setError(problemMessage(err, lang, provider));
    } finally {
      setBusy('');
    }
  };
  return { busy, error, message, act };
}

export function GitlabCredentialCard() {
  const lang = useLang();
  const { credentials } = useCredentials();
  const gl = credentials?.gitlab ?? null;
  const instances = credentials?.gitlabInstances ?? [];
  const [instanceId, setInstanceId] = useState('');
  const [token, setToken] = useState('');
  const { busy, error, message, act } = useAct();
  useEffect(() => setInstanceId(gl?.instanceId ?? instances[0]?.id ?? ''), [gl?.instanceId, instances.length]);
  const host = instances.find((i) => i.id === instanceId);
  const tokenPage = host ? safeUrl(`${host.url}/-/user_settings/personal_access_tokens?name=Kladde%20Cockpit&scopes=read_api`) : '';

  return (
    <section className="card space-y-3 p-5" aria-labelledby="credentials-gitlab" data-cockpit-connection="gitlab">
      <div className="flex items-center gap-2">
        <Merge size={18} className="text-amber" />
        <h3 id="credentials-gitlab" className="flex-1 text-title-m text-strong">
          GitLab
        </h3>
        {gl ? <span className="pill bg-green-bg text-green">{tl(lang, 'cockpit.conn.as', { name: `@${gl.username}` })}</span> : <span className="pill bg-raised text-muted">{tl(lang, 'cockpit.conn.none')}</span>}
      </div>
      {instances.length === 0 ? (
        <p className="text-body-s text-muted">{tl(lang, 'cockpit.conn.noInstances')}</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act('save', async () => {
              await saveGitlabCredential(instanceId, token);
              setToken('');
            }, tl(lang, 'cockpit.conn.saved'));
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.conn.instance')}</span>
              <Dropdown aria-label={tl(lang, 'cockpit.conn.instance')} value={instanceId} options={instances.map((i) => ({ value: i.id, label: i.url.replace(/^https?:\/\//, '') }))} onChange={setInstanceId} />
            </label>
            <label className="block">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.conn.gitlabToken')}</span>
              <input
                className="input font-mono text-body-s"
                type="password"
                autoComplete="off"
                placeholder={gl ? tl(lang, 'cockpit.conn.keepToken') : 'glpat-…'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required={!gl || gl.instanceId !== instanceId}
                data-cockpit-gitlab-token
              />
            </label>
          </div>
          <p className="text-caption text-faint">
            {tl(lang, 'cockpit.conn.gitlabHint')}{' '}
            {tokenPage && (
              <a className="inline-flex items-center gap-1 text-acc-hi hover:underline" href={tokenPage} target="_blank" rel="noopener noreferrer">
                {tl(lang, 'cockpit.conn.createToken')} <ExternalLink size={12} />
              </a>
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="btn-tonal" disabled={!!busy}>
              <Check size={16} /> {tl(lang, 'cockpit.conn.check')}
            </button>
            {gl && (
              <button type="button" className="btn-text" disabled={!!busy} onClick={() => void act('remove', () => removeGitlabCredential())}>
                <Trash2 size={16} /> {tl(lang, 'cockpit.conn.remove')}
              </button>
            )}
            {message && <span className="text-body-s text-green">{message}</span>}
            {error && (
              <span className="text-body-s text-red" role="alert">
                {error}
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

export function AtlassianCredentialCard() {
  const lang = useLang();
  const { credentials } = useCredentials();
  const confluence = useConfluence();
  const atlassian = credentials?.atlassian ?? null;
  const instances = credentials?.atlassianInstances ?? [];

  const [serverId, setServerId] = useState<string>(CUSTOM_SERVER);
  const [kind, setKind] = useState<AtlassianKind>('cloud');
  const [cloudUrl, setCloudUrl] = useState('');
  const [jiraUrl, setJiraUrl] = useState('');
  const [confluenceUrl, setConfluenceUrl] = useState('');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [separateToken, setSeparateToken] = useState(false);
  const [confluenceToken, setConfluenceToken] = useState('');
  const { busy, error, message, act } = useAct();

  useEffect(() => {
    if (atlassian) {
      if (atlassian.instanceId && instances.some((i) => i.id === atlassian.instanceId)) setServerId(atlassian.instanceId);
      else setServerId(CUSTOM_SERVER);
      setKind(atlassian.kind);
      setCloudUrl(atlassian.kind === 'cloud' ? atlassian.jiraUrl || atlassian.confluenceUrl.replace(/\/wiki$/, '') : '');
      setJiraUrl(atlassian.jiraUrl);
      setConfluenceUrl(atlassian.confluenceUrl);
      setEmail(atlassian.email);
      setSeparateToken(atlassian.hasSeparateConfluenceToken);
    } else if (instances.length > 0) {
      setServerId((prev) => (prev !== CUSTOM_SERVER && instances.some((i) => i.id === prev) ? prev : instances[0].id));
    } else {
      setServerId(CUSTOM_SERVER);
    }
  }, [atlassian?.updatedAt, instances.length]);

  const selectedInstance = serverId !== CUSTOM_SERVER ? instances.find((i) => i.id === serverId) ?? null : null;
  const effectiveKind: AtlassianKind = selectedInstance ? selectedInstance.kind : kind;
  const hasBothDcServices =
    effectiveKind === 'datacenter' &&
    (selectedInstance ? !!selectedInstance.jiraUrl && !!selectedInstance.confluenceUrl : !!jiraUrl.trim() && !!confluenceUrl.trim());
  const sameSavedTarget =
    !!atlassian &&
    (selectedInstance
      ? atlassian.instanceId === selectedInstance.id
      : !atlassian.instanceId &&
        atlassian.kind === effectiveKind &&
        (effectiveKind === 'cloud' ? atlassian.jiraUrl === trimChar(cloudUrl.trim(), '/') : atlassian.jiraUrl === trimChar(jiraUrl.trim(), '/') && atlassian.confluenceUrl === trimChar(confluenceUrl.trim(), '/')));

  const submit = async () => {
    const payload: Record<string, unknown> = selectedInstance
      ? {
          instanceId: selectedInstance.id,
          email: effectiveKind === 'cloud' ? email : '',
          token,
          ...(hasBothDcServices && separateToken ? { separateConfluenceToken: true, confluenceToken } : {}),
        }
      : effectiveKind === 'cloud'
        ? { kind: 'cloud', url: cloudUrl, email, token }
        : {
            kind: 'datacenter',
            jiraUrl,
            confluenceUrl,
            token,
            ...(hasBothDcServices && separateToken ? { separateConfluenceToken: true, confluenceToken } : {}),
          };
    try {
      await saveAtlassianCredential(payload);
      setToken('');
      setConfluenceToken('');
    } catch (err) {
      if (err instanceof ConnectionProblem && err.problem === 'confluence_auth') setSeparateToken(true);
      throw err;
    }
  };

  return (
    <section className="card space-y-3 p-5" aria-labelledby="credentials-atlassian" data-cockpit-connection="jira" data-credential="atlassian">
      <div className="flex flex-wrap items-center gap-2">
        <Cloud size={18} className="text-acc" />
        <h3 id="credentials-atlassian" className="min-w-0 flex-1 text-title-m text-strong">
          {tl(lang, 'credentials.atlassianTitle')}
        </h3>
        {atlassian ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {atlassian.jiraAccountName && <span className="pill bg-green-bg text-green">{tl(lang, 'credentials.jiraActive', { name: atlassian.jiraAccountName })}</span>}
            {atlassian.confluenceAccountName && <span className="pill bg-green-bg text-green">{tl(lang, 'credentials.confluenceActive', { name: atlassian.confluenceAccountName })}</span>}
          </div>
        ) : (
          <span className="pill bg-raised text-muted">{tl(lang, 'cockpit.conn.none')}</span>
        )}
      </div>

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void act('save', submit, tl(lang, 'cockpit.conn.saved'));
        }}
      >
        {instances.length > 0 && (
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.server')}</span>
            <Dropdown
              aria-label={tl(lang, 'credentials.server')}
              value={serverId}
              onChange={setServerId}
              options={[
                ...instances.map((i) => ({ value: i.id, label: `${i.name} (${i.kind === 'cloud' ? 'Cloud' : 'Data Center'})` })),
                { value: CUSTOM_SERVER, label: tl(lang, 'credentials.customServer') },
              ]}
            />
          </label>
        )}

        {selectedInstance ? (
          <p className="font-mono text-caption text-muted">
            {selectedInstance.kind === 'cloud'
              ? tl(lang, 'credentials.serverSummaryCloud', { jira: selectedInstance.jiraUrl })
              : [selectedInstance.jiraUrl && `Jira: ${selectedInstance.jiraUrl}`, selectedInstance.confluenceUrl && `Confluence: ${selectedInstance.confluenceUrl}`]
                  .filter(Boolean)
                  .join(' · ')}
          </p>
        ) : (
          <>
            <div className="segmented" role="group" aria-label={tl(lang, 'cockpit.conn.kind')}>
              <button type="button" aria-pressed={kind === 'cloud'} onClick={() => setKind('cloud')}>
                Cloud
              </button>
              <button type="button" aria-pressed={kind === 'datacenter'} onClick={() => setKind('datacenter')}>
                Data Center
              </button>
            </div>
            {kind === 'cloud' ? (
              <label className="block">
                <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.conn.url')}</span>
                <input className="input font-mono text-body-s" type="url" required placeholder="https://firma.atlassian.net" value={cloudUrl} onChange={(e) => setCloudUrl(e.target.value)} data-atlassian-url />
              </label>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.jiraUrl')}</span>
                  <input className="input font-mono text-body-s" type="url" placeholder="https://jira.firma.de" value={jiraUrl} onChange={(e) => setJiraUrl(e.target.value)} data-atlassian-jira-url />
                </label>
                <label className="block">
                  <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.confluenceUrl')}</span>
                  <input className="input font-mono text-body-s" type="url" placeholder="https://wiki.firma.de" value={confluenceUrl} onChange={(e) => setConfluenceUrl(e.target.value)} data-atlassian-confluence-url />
                </label>
              </div>
            )}
          </>
        )}

        <div className={`grid gap-3 ${effectiveKind === 'cloud' ? 'sm:grid-cols-2' : ''}`}>
          {effectiveKind === 'cloud' && (
            <label className="block">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.conn.email')}</span>
              <input className="input" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} data-atlassian-email />
            </label>
          )}
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{effectiveKind === 'cloud' ? tl(lang, 'cockpit.conn.apiToken') : tl(lang, 'cockpit.conn.pat')}</span>
            <input
              className="input font-mono text-body-s"
              type="password"
              autoComplete="off"
              placeholder={sameSavedTarget ? tl(lang, 'cockpit.conn.keepToken') : ''}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              required={!sameSavedTarget}
              data-atlassian-token
            />
          </label>
        </div>

        {hasBothDcServices && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="atlassian-separate-confluence-token" className="cursor-pointer text-body-s text-muted">
                {tl(lang, 'credentials.separateConfluenceToken')}
              </label>
              <Switch
                id="atlassian-separate-confluence-token"
                checked={separateToken}
                label={tl(lang, 'credentials.separateConfluenceToken')}
                onChange={setSeparateToken}
              />
            </div>
            {separateToken && (
              <label className="block">
                <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.confluenceToken')}</span>
                <input
                  className="input font-mono text-body-s"
                  type="password"
                  autoComplete="off"
                  placeholder={sameSavedTarget && atlassian?.hasSeparateConfluenceToken ? tl(lang, 'cockpit.conn.keepToken') : ''}
                  value={confluenceToken}
                  onChange={(e) => setConfluenceToken(e.target.value)}
                  required={!(sameSavedTarget && atlassian?.hasSeparateConfluenceToken)}
                  data-atlassian-confluence-token
                />
              </label>
            )}
          </div>
        )}

        <p className="text-caption text-faint">
          {effectiveKind === 'cloud' ? (
            <a className="inline-flex items-center gap-1 text-acc-hi hover:underline" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noopener noreferrer">
              {tl(lang, 'cockpit.conn.createToken')} <ExternalLink size={12} />
            </a>
          ) : (
            tl(lang, 'cockpit.conn.patHint')
          )}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="btn-tonal" disabled={!!busy}>
            <Check size={16} /> {tl(lang, 'credentials.saveAndCheck')}
          </button>
          {atlassian && (
            <button
              type="button"
              className="btn-text"
              disabled={!!busy}
              onClick={() => {
                if (confluence?.syncs.length && !confirm(tl(lang, 'credentials.atlassianRemoveSyncsConfirm'))) return;
                void act('remove', async () => {
                  await removeAtlassianCredential();
                  setToken('');
                  setConfluenceToken('');
                });
              }}
            >
              <Trash2 size={16} /> {tl(lang, 'cockpit.conn.remove')}
            </button>
          )}
          {message && <span className="text-body-s text-green">{message}</span>}
          {error && (
            <span className="text-body-s text-red" role="alert">
              {error}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

export function JenkinsCredentialCard() {
  const lang = useLang();
  const { credentials } = useCredentials();
  const instances: JenkinsCredentialInfo[] = credentials?.jenkinsInstances ?? (credentials?.jenkins ? [credentials.jenkins] : []);
  const defaultUrl = credentials?.jenkinsDefaultUrl ?? '';
  const [editing, setEditing] = useState<'new' | string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const { busy, error, message, act } = useAct('jenkins');

  const formOpen = editing !== null || instances.length === 0;
  const activeInstance = editing && editing !== 'new' ? instances.find((i) => i.id === editing) ?? null : null;

  useEffect(() => {
    if (editing === null && instances.length === 0) {
      setName('');
      setUrl(defaultUrl);
      setUsername('');
    }
  }, [instances.length, defaultUrl, editing]);

  const startAdd = () => {
    setEditing('new');
    setName('');
    setUrl(defaultUrl);
    setUsername('');
    setToken('');
  };

  const startEdit = (inst: JenkinsCredentialInfo) => {
    setEditing(inst.id);
    setName(inst.name);
    setUrl(inst.url);
    setUsername(inst.username);
    setToken('');
  };

  const sameAccount = !!activeInstance && trimChar(url, '/') === activeInstance.url && username.trim() === activeInstance.username;

  return (
    <section className="card space-y-3 p-5" aria-labelledby="credentials-jenkins" data-cockpit-connection="jenkins">
      <div className="flex flex-wrap items-center gap-2">
        <Activity size={18} className="text-acc" />
        <h3 id="credentials-jenkins" className="min-w-0 flex-1 text-title-m text-strong">
          {tl(lang, 'credentials.jenkinsTitle')}
        </h3>
        {instances.length === 1 ? (
          <span className="pill bg-green-bg text-green">{tl(lang, 'cockpit.conn.as', { name: instances[0].displayName || instances[0].username })}</span>
        ) : instances.length > 1 ? (
          <span className="pill bg-green-bg text-green">{tl(lang, 'credentials.jenkinsCount', { n: instances.length })}</span>
        ) : (
          <span className="pill bg-raised text-muted">{tl(lang, 'cockpit.conn.none')}</span>
        )}
      </div>

      {instances.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-bg/50" data-cockpit-jenkins-list>
          {instances.map((inst) => (
            <li key={inst.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-cockpit-jenkins-item={inst.id}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-label-l text-strong">{inst.name}</span>
                  <span className="pill bg-green-bg text-green">{inst.displayName || inst.username}</span>
                </div>
                <div className="truncate font-mono text-caption text-muted">{inst.url}</div>
              </div>
              <button
                type="button"
                className="btn-icon h-8 w-8"
                onClick={() => startEdit(inst)}
                title={tl(lang, 'credentials.jenkinsEdit')}
                aria-label={`${tl(lang, 'credentials.jenkinsEdit')}: ${inst.name}`}
                data-cockpit-jenkins-edit={inst.id}
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                className="btn-icon h-8 w-8 text-red"
                disabled={!!busy}
                onClick={() =>
                  void act('rm', async () => {
                    await removeJenkinsCredential(inst.id);
                    if (editing === inst.id) setEditing(null);
                  })
                }
                title={tl(lang, 'cockpit.conn.remove')}
                aria-label={`${tl(lang, 'cockpit.conn.remove')}: ${inst.name}`}
                data-cockpit-jenkins-remove={inst.id}
              >
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {!formOpen ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-outlined" onClick={startAdd} data-cockpit-jenkins-add>
            <Plus size={16} /> {tl(lang, 'credentials.jenkinsAdd')}
          </button>
          {message && <span className="text-body-s text-green">{message}</span>}
          {error && (
            <span className="text-body-s text-red" role="alert">
              {error}
            </span>
          )}
        </div>
      ) : (
        <form
          className="space-y-3"
          data-cockpit-jenkins-form
          onSubmit={(e) => {
            e.preventDefault();
            void act('save', async () => {
              await saveJenkinsCredential({ name: name.trim(), url: url.trim(), username: username.trim(), token }, activeInstance?.id);
              setToken('');
              setEditing(null);
            }, tl(lang, 'cockpit.conn.saved'));
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.jenkinsName')}</span>
              <input
                className="input text-body-s"
                type="text"
                maxLength={80}
                placeholder="Prod Jenkins"
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-cockpit-jenkins-name
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.jenkinsUrl')}</span>
              <input
                className="input font-mono text-body-s"
                type="url"
                placeholder={defaultUrl || 'https://jenkins.example.com'}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                required={!defaultUrl}
                data-cockpit-jenkins-url
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.jenkinsUser')}</span>
              <input
                className="input text-body-s"
                type="text"
                autoComplete="username"
                placeholder="anna"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                data-cockpit-jenkins-username
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'credentials.jenkinsToken')}</span>
              <input
                className="input font-mono text-body-s"
                type="password"
                autoComplete="off"
                placeholder={sameAccount ? tl(lang, 'cockpit.conn.keepToken') : '••••••••'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required={!sameAccount}
                data-cockpit-jenkins-token
              />
            </label>
          </div>
          <p className="text-caption text-faint">
            {tl(lang, 'credentials.jenkinsHint')}
            {defaultUrl ? ` · ${tl(lang, 'credentials.jenkinsDefaultHint', { url: defaultUrl })}` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="btn-tonal" disabled={!!busy} data-cockpit-jenkins-save>
              <Check size={16} /> {busy === 'save' ? tl(lang, 'cockpit.loading') : tl(lang, 'credentials.saveAndCheck')}
            </button>
            {instances.length > 0 && (
              <button type="button" className="btn-text" disabled={!!busy} onClick={() => setEditing(null)}>
                {tl(lang, 'common.cancel')}
              </button>
            )}
            {message && <span className="text-body-s text-green">{message}</span>}
            {error && (
              <span className="text-body-s text-red" role="alert">
                {error}
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

export function SimulatorCredentialCard() {
  const lang = useLang();
  const { credentials } = useCredentials();
  const sim = credentials?.simulator;
  const { busy, error, message, act } = useAct();
  if (!sim) return null;

  const connectGitlab = () => saveGitlabCredential(sim.gitlabInstanceId, sim.gitlabToken);
  const connectAtlassian = () => saveAtlassianCredential({ kind: sim.jiraKind, url: sim.jiraUrl, email: sim.jiraEmail, token: sim.jiraToken, useConfluence: false });
  const connectJenkins = () => saveJenkinsCredential({ name: 'Simulator', url: sim.jenkinsUrl, username: sim.jenkinsUser, token: sim.jenkinsToken });

  return (
    <section className="card space-y-2.5 border-acc-line bg-acc-bg/40 p-4" aria-labelledby="credentials-simulator" data-cockpit-simulator>
      <div className="flex items-center gap-2">
        <Zap size={17} className="text-acc" />
        <h3 id="credentials-simulator" className="text-title-s text-strong">
          {tl(lang, 'cockpit.sim.title')}
        </h3>
      </div>
      <p className="text-body-s text-muted">{tl(lang, 'cockpit.sim.desc')}</p>
      <p className="font-mono text-caption text-soft">{tl(lang, 'cockpit.sim.creds')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-tonal"
          disabled={!!busy}
          onClick={() =>
            void act('all', async () => {
              await connectGitlab();
              await connectAtlassian();
              await connectJenkins();
            }, tl(lang, 'cockpit.conn.saved'))
          }
          data-cockpit-sim-both
        >
          <Zap size={15} /> {tl(lang, 'cockpit.sim.connectBoth')}
        </button>
        <button type="button" className="btn-outlined" disabled={!!busy} onClick={() => void act('gitlab', connectGitlab, tl(lang, 'cockpit.conn.saved'))}>
          {tl(lang, 'cockpit.sim.connectGitlab')}
        </button>
        <button type="button" className="btn-outlined" disabled={!!busy} onClick={() => void act('jira', connectAtlassian, tl(lang, 'cockpit.conn.saved'))}>
          {tl(lang, 'cockpit.sim.connectJira')}
        </button>
        <button type="button" className="btn-outlined" disabled={!!busy} onClick={() => void act('jenkins', connectJenkins, tl(lang, 'cockpit.conn.saved'))} data-cockpit-sim-jenkins>
          {tl(lang, 'cockpit.sim.connectJenkins')}
        </button>
        {message && <span className="text-body-s text-green">{message}</span>}
        {error && (
          <span className="text-body-s text-red" role="alert">
            {error}
          </span>
        )}
      </div>
    </section>
  );
}

/** Settings → Credentials: central GitLab, Atlassian (Jira & Confluence) and Jenkins credentials */
export function CredentialsSettingsView() {
  const lang = useLang();
  const { error } = useCredentials();
  useEffect(() => void refreshCredentials(), []);

  return (
    <SettingsPage title={tl(lang, 'settings.credentialsTitle')}>
      <div className="space-y-4" data-credentials-settings>
        <p className="text-body-s text-muted">{tl(lang, 'credentials.intro')}</p>
        {error && <p className="text-body-s text-red">{error}</p>}
        <SimulatorCredentialCard />
        <GitlabCredentialCard />
        <AtlassianCredentialCard />
        <JenkinsCredentialCard />
      </div>
    </SettingsPage>
  );
}
