/**
 * A project whose tickets come from Jira (`project.source: jira`): shown live with the user's own Jira connection and
 * read only. The views are cockpit widgets the project builds from its settings (board by status, tickets with their
 * merge requests, tickets by release and branch), so they read, cache and explain problems like every widget.
 */
import { useState } from 'react';
import { blankWidget, jiraProjectJql, normalizeWidget, type CockpitWidget, type JiraProjectSource } from '@kladde/shared';
import { saveProject, type ProjectInfo } from '../data/tickets';
import { useReadOnly } from '../lib/readOnly';
import { navigate } from '../lib/router';
import { t, useLang } from '../lib/i18n';
import { Flag, GitBranch, Kanban, Settings, Ticket } from '../lib/icons';
import { WidgetCard } from './CockpitWidget';
import { Sheet } from './Dialogs';

type JiraTab = 'board' | 'git' | 'releases';

const hasGit = (jira: JiraProjectSource) => jira.repos.length > 0 || jira.gitGroups.length > 0;

/** The widget behind one tab: tickets with their merge requests when repositories are named, plain Jira tickets else */
export function jiraProjectWidget(project: Pick<ProjectInfo, 'id' | 'config'>, tab: JiraTab): CockpitWidget | null {
  const jira = project.config.jira;
  if (!jira) return null;
  const git = hasGit(jira);
  const kind = git ? 'jira.git' : 'jira.issues';
  const base = blankWidget(kind);
  const params = {
    ...base.source.params,
    jql: jiraProjectJql(project.config.key, jira),
    ...(git ? { projects: jira.repos, groups: jira.gitGroups, since: '180d', ...(jira.jenkins.length ? { jenkins: jira.jenkins } : {}), ...(jira.releaseBranches.length ? { releaseBranches: jira.releaseBranches } : {}) } : {}),
  };
  const view = tab === 'board' ? 'board' : tab === 'releases' ? 'releases' : git ? 'relations' : 'list';
  const fields = tab === 'board' ? ['key', 'title', 'assignee', ...(git ? ['gitState', 'hygiene'] : ['priority'])] : base.fields.concat(git ? ['hygiene'] : []);
  return normalizeWidget({
    ...base,
    id: `jira-project-${project.id}-${tab}`,
    title: `${project.config.key} · ${t(tab === 'board' ? 'tickets.jiraBoard' : tab === 'releases' ? 'tickets.jiraReleases' : 'tickets.jiraGit')}`,
    source: { kind, params },
    view,
    fields,
    ...(tab === 'board' ? { groupBy: 'status' } : {}),
    limit: 300,
    width: 4,
  });
}

export function JiraProjectView({ project }: { project: ProjectInfo }) {
  useLang();
  const readOnly = useReadOnly();
  const canEdit = project.canWrite && !readOnly;
  const jira = project.config.jira!;
  const git = hasGit(jira);
  const [tab, setTab] = useState<JiraTab>(() => {
    try {
      const saved = localStorage.getItem(`kladde_project_tab_${project.id}`);
      return saved === 'git' || saved === 'releases' ? saved : 'board';
    } catch {
      return 'board';
    }
  });
  const [settings, setSettings] = useState(false);
  const choose = (next: JiraTab) => {
    setTab(next);
    try {
      localStorage.setItem(`kladde_project_tab_${project.id}`, next);
    } catch {
      // per-device convenience only
    }
  };
  const tabs: { id: JiraTab; label: string; Icon: typeof Kanban }[] = [
    { id: 'board', label: t('tickets.jiraBoard'), Icon: Kanban },
    { id: 'git', label: t('tickets.jiraGit'), Icon: GitBranch },
    { id: 'releases', label: t('tickets.jiraReleases'), Icon: Flag },
  ];
  const widget = jiraProjectWidget(project, tab);
  return (
    <section className="mb-6 space-y-3" aria-label={t('tickets.projectLabel', { key: project.config.key })} data-project={project.config.key} data-project-source="jira">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line2 bg-raised px-2 font-mono text-label-m text-strong">
          <Ticket size={16} /> {project.config.key}
        </span>
        <span className="pill bg-blue-bg text-blue" title={t('tickets.jiraReadOnly')}>
          {t('tickets.jiraBadge')}
        </span>
        <div className="segmented" role="tablist" aria-label={t('tickets.views')}>
          {tabs.map(({ id, label, Icon }) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => choose(id)} data-project-tab={id}>
              <Icon size={16} /> <span className="phone:hidden">{label}</span>
            </button>
          ))}
        </div>
        <span className="flex-1" />
        {canEdit && (
          <button className="btn-icon" onClick={() => setSettings(true)} title={t('tickets.jiraSettings')} aria-label={t('tickets.jiraSettings')} data-jira-settings>
            <Settings size={18} />
          </button>
        )}
      </div>
      {!git && tab === 'git' && <p className="text-body-s text-muted">{t('cockpit.problem.scope')}</p>}
      {widget && <WidgetCard key={widget.id} widget={widget} vars={{}} onConnect={() => navigate('/cockpit')} />}
      {settings && <JiraSourceSheet project={project} onClose={() => setSettings(false)} />}
    </section>
  );
}

const splitList = (s: string): string[] =>
  s
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** The fields of a Jira source: query, repositories, groups and Jenkins job patterns */
export function JiraSourceFields({ value, onChange }: { value: JiraProjectSource; onChange: (next: JiraProjectSource) => void }) {
  const [repos, setRepos] = useState(value.repos.join(', '));
  const [groups, setGroups] = useState(value.gitGroups.join(', '));
  const [jenkins, setJenkins] = useState(value.jenkins.join(', '));
  const [branches, setBranches] = useState(value.releaseBranches.join(', '));
  return (
    <div className="space-y-3">
      <label className="block text-label-l text-muted">
        {t('tickets.jiraJql')}
        <textarea className="input mt-1 min-h-[3.5rem] font-mono text-body-s" value={value.jql} placeholder="project = PAY ORDER BY rank" onChange={(e) => onChange({ ...value, jql: e.target.value })} data-jira-jql />
        <span className="mt-1 block text-body-s">{t('tickets.jiraJqlHint')}</span>
      </label>
      <label className="block text-label-l text-muted">
        {t('tickets.jiraRepos')}
        <input
          className="input mt-1 font-mono"
          value={repos}
          placeholder="team/api, team/web"
          onChange={(e) => {
            setRepos(e.target.value);
            onChange({ ...value, repos: splitList(e.target.value) });
          }}
          data-jira-repos
        />
      </label>
      <label className="block text-label-l text-muted">
        {t('tickets.jiraGroups')}
        <input
          className="input mt-1 font-mono"
          value={groups}
          placeholder="team"
          onChange={(e) => {
            setGroups(e.target.value);
            onChange({ ...value, gitGroups: splitList(e.target.value) });
          }}
          data-jira-groups
        />
        <span className="mt-1 block text-body-s">{t('tickets.jiraScopeHint')}</span>
      </label>
      <label className="block text-label-l text-muted">
        {t('tickets.jiraReleaseBranches')}
        <input
          className="input mt-1 font-mono"
          value={branches}
          placeholder="{version}, release/{version}, release-{version}*"
          onChange={(e) => {
            setBranches(e.target.value);
            onChange({ ...value, releaseBranches: splitList(e.target.value) });
          }}
          data-jira-release-branches
        />
        <span className="mt-1 block text-body-s">{t('tickets.jiraReleaseBranchesHint')}</span>
      </label>
      <label className="block text-label-l text-muted">
        {t('tickets.jiraJenkins')}
        <input
          className="input mt-1 font-mono"
          value={jenkins}
          placeholder="{project}/{branch}"
          onChange={(e) => {
            setJenkins(e.target.value);
            onChange({ ...value, jenkins: splitList(e.target.value) });
          }}
          data-jira-jenkins
        />
        <span className="mt-1 block text-body-s">{t('tickets.jiraJenkinsHint')}</span>
      </label>
    </div>
  );
}

function JiraSourceSheet({ project, onClose }: { project: ProjectInfo; onClose: () => void }) {
  const [jira, setJira] = useState<JiraProjectSource>(project.config.jira!);
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await saveProject(project, { ...project.config, jira });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Sheet title={t('tickets.jiraSettings')} onClose={onClose}>
      <form
        className="space-y-3 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="text-body-m text-muted">{t('tickets.jiraIntro')}</p>
        <JiraSourceFields value={jira} onChange={setJira} />
        {error && <p className="text-sm text-red">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-text" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn-primary">
            {t('common.save')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
