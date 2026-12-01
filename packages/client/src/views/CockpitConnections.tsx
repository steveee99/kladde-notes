/**
 * The cockpit's connections: reuses the central credential cards (GitLab + unified Atlassian for Jira & Confluence)
 * so changes here and under Settings → Credentials stay in sync.
 */
import { useEffect } from 'react';
import { refreshCredentials, useCredentials } from '../data/credentials';
import { tl, useLang } from '../lib/i18n';
import { navigate } from '../lib/router';
import { AtlassianCredentialCard, GitlabCredentialCard, JenkinsCredentialCard, SimulatorCredentialCard } from './CredentialsSettings';

/** All connections; in the features dialog's settings tab and in the cockpit's connections sheet */
export function CockpitConnectionsView() {
  const lang = useLang();
  const { error } = useCredentials();
  useEffect(() => void refreshCredentials(), []);
  return (
    <div className="space-y-4" data-cockpit-connections>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-body-s text-muted">{tl(lang, 'cockpit.conn.intro')}</p>
        <a
          href="/settings/credentials"
          className="text-body-s text-acc-hi hover:underline"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            navigate('/settings/credentials');
          }}
        >
          {tl(lang, 'credentials.openSettings')}
        </a>
      </div>
      {error && <p className="text-body-s text-red">{error}</p>}
      <SimulatorCredentialCard />
      <GitlabCredentialCard />
      <AtlassianCredentialCard />
      <JenkinsCredentialCard />
    </div>
  );
}
