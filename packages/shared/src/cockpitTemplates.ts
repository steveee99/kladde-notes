import { cockpitNavTarget, defaultDashboard, normalizeDashboard, type CockpitDashboard, type CockpitParamValue, type CockpitProvider, type Localized } from './cockpit.js';

/*
 * The gallery of dashboard templates: each asks for a few values (a repository, a GitLab group, a Jira project),
 * which become the dashboard's variables, so the widgets keep `{{var:…}}` and the values can be changed later in the
 * dashboard's settings. Optional values that are left empty leave out the widgets that need them.
 */

export type DashboardTemplateId = 'default' | 'repo' | 'review' | 'jira';

export interface DashboardTemplateParam {
  /** The dashboard variable it sets */
  var: string;
  label: Localized;
  hint?: Localized;
  placeholder?: string;
  required?: boolean;
  /** How it is checked: a GitLab path, a Jira project key, a comma-separated list of refs or paths, or free text */
  kind: 'path' | 'jiraKey' | 'list' | 'text' | 'url';
}

export interface DashboardTemplate {
  id: DashboardTemplateId;
  title: Localized;
  description: Localized;
  /** Connections the widgets read (the gallery says which are missing) */
  providers: CockpitProvider[];
  params: DashboardTemplateParam[];
  build(values: Record<string, string>, lang: 'de' | 'en'): CockpitDashboard;
}

const L = (de: string, en: string): Localized => ({ de, en });

/** Without leading and trailing slashes (a loop: a regex with both anchors is slow on long runs of `/`) */
function trimSlashes(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s[a] === '/') a++;
  while (b > a && s[b - 1] === '/') b--;
  return s.slice(a, b);
}

const PATH_RE = /^[A-Za-z0-9_.][A-Za-z0-9_./-]{0,250}$/;
const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}$/;
const REF_RE = /^[A-Za-z0-9_][A-Za-z0-9_./+-]{0,199}$/;

const serviceBase = (value: string): string => {
  const target = cockpitNavTarget(value.trim());
  return target?.kind === 'external' && !/[?#]/.test(target.value) ? target.value.replace(/\/$/, '') : '';
};

const splitList = (v: string) =>
  v
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** A value as the template stores it: paths without outer slashes, keys upper case, lists joined by ", " */
export function cleanTemplateValue(p: DashboardTemplateParam, raw: string): string {
  const v = (raw ?? '').trim();
  if (p.kind === 'path') return trimSlashes(v);
  if (p.kind === 'jiraKey') return v.toUpperCase();
  if (p.kind === 'list') return splitList(v).map(trimSlashes).join(', ');
  return v.slice(0, 500);
}

/** Problems of the values by variable: `required` or `invalid` */
export function templateProblems(t: DashboardTemplate, values: Record<string, string>): Record<string, 'required' | 'invalid'> {
  const out: Record<string, 'required' | 'invalid'> = {};
  for (const p of t.params) {
    const v = cleanTemplateValue(p, values[p.var] ?? '');
    if (!v) {
      if (p.required) out[p.var] = 'required';
      continue;
    }
    const ok =
      p.kind === 'path'
        ? PATH_RE.test(v) && !v.includes('..')
        : p.kind === 'jiraKey'
          ? JIRA_KEY_RE.test(v)
          : p.kind === 'list'
            ? splitList(v).length <= 10 && splitList(v).every((x) => REF_RE.test(x) && !x.includes('..'))
            : p.kind === 'url' ? serviceBase(v) !== '' : true;
    if (!ok) out[p.var] = 'invalid';
  }
  return out;
}

// ------------------------------------------------------------------ repository

const okTone = (label: string) => ({ op: 'eq', value: 0, label, icon: 'check', tone: 'green' });

/**
 * The dashboard of one repository: merge requests and reviews (trend, waiting time, review load), CI (pipelines per
 * branch, recent runs, build duration of one job), what is shipped (tags, images, packages) and branch hygiene,
 * with the missing commits along a chain of release branches when one is given.
 */
export function repoDashboard(project: string, lang: 'de' | 'en' = 'de', extra: { job?: string; branches?: string } = {}): CockpitDashboard {
  const de = lang === 'de';
  const repo = trimSlashes(project.trim());
  const name = repo.slice(repo.lastIndexOf('/') + 1) || repo;
  const job = (extra.job ?? '').trim();
  const branches = splitList(extra.branches ?? '');
  const p = { project: '{{var:repo}}' };
  const open = { kind: 'gitlab.mrs', params: { ...p, scope: 'all', state: 'opened' } };
  const openReady = { kind: 'gitlab.mrs', params: { ...p, scope: 'all', state: 'opened', draft: 'no' } };
  const jobs = (params: Record<string, CockpitParamValue>) => ({ kind: 'gitlab.jobs', params: { projects: ['{{var:repo}}'], ...params } });
  const raw = {
    title: `Repo · ${name || 'Repository'}`,
    refreshMinutes: 5,
    columns: 3,
    vars: { repo, ...(job ? { job } : {}), ...(branches.length ? { branches: branches.join(', ') } : {}) },
    widgets: [
      { kind: 'heading', title: de ? 'Merge Requests' : 'Merge requests', ...(repo ? { subtitle: repo } : {}) },
      {
        title: de ? 'Gemergt pro Woche' : 'Merged per week',
        source: { kind: 'gitlab.mrs', params: { ...p, scope: 'all', state: 'merged', since: '90d' } },
        view: 'trend',
        groupBy: 'merged',
        bucket: 'week',
        buckets: 8,
        fields: ['iid', 'title', 'merged'],
        limit: 300,
      },
      {
        title: de ? 'Offene Merge Requests' : 'Open merge requests',
        source: open,
        view: 'count',
        states: [okTone(de ? 'Nichts offen' : 'Nothing open'), { op: 'gt', value: 10, label: '', icon: 'warning', tone: 'amber' }],
      },
      {
        title: de ? 'Ohne Reviewer' : 'Without reviewer',
        source: openReady,
        filters: [{ field: 'reviewers', op: 'empty', value: '' }],
        view: 'count',
        states: [okTone(de ? 'Alle haben Reviewer' : 'All have reviewers'), { op: 'gt', value: 0, label: de ? '{{count}} ohne Reviewer' : '{{count}} without reviewer', icon: 'warning', tone: 'amber' }],
      },
      {
        title: de ? 'Wartezeit im Review' : 'Waiting for review',
        source: openReady,
        filters: [{ field: 'phase', op: 'eq', value: 'review' }],
        view: 'aging',
        groupBy: 'created',
        fields: ['iid', 'title', 'reviewState', 'created'],
        limit: 300,
      },
      {
        title: de ? 'Review-Last je Person' : 'Review load per person',
        source: openReady,
        view: 'bars',
        groupBy: 'reviewers',
        splitBy: 'reviewState',
        fields: ['iid', 'title', 'reviewers', 'reviewState'],
        limit: 300,
      },
      {
        title: de ? 'Offene MRs nach Phase' : 'Open MRs by phase',
        source: open,
        view: 'pie',
        groupBy: 'phase',
        fields: ['iid', 'title', 'phase'],
        limit: 300,
      },
      {
        title: de ? 'Merges pro Tag' : 'Merges per day',
        source: { kind: 'gitlab.mrs', params: { ...p, scope: 'all', state: 'merged', since: '30d' } },
        view: 'timeline',
        groupBy: 'merged',
        bucket: 'day',
        buckets: 30,
        fields: ['iid', 'title', 'merged'],
        limit: 300,
        width: 3,
      },
      {
        title: de ? 'Offene Merge Requests' : 'Open merge requests',
        source: open,
        view: 'table',
        fields: ['iid', 'title', 'author', 'reviewers', 'reviewed', 'phase', 'conflicts', 'updated'],
        sort: { field: 'updated', dir: 'desc' },
        highlight: [
          { when: { field: 'conflicts', op: 'eq', value: 'true' }, tone: 'red' },
          { when: { field: 'updated', op: 'older_than', value: '7d' }, tone: 'amber' },
        ],
        limit: 50,
        width: 3,
      },
      { kind: 'heading', title: 'CI' },
      {
        title: de ? 'Pipelines je Branch' : 'Pipelines per branch',
        source: jobs({ since: '3d', latestOnly: true }),
        view: 'matrix',
        groupBy: 'name',
        splitBy: 'ref',
        fields: ['name', 'status', 'ref', 'finished'],
        limit: 300,
        width: 2,
        v: 2,
      },
      {
        title: de ? 'Fehlgeschlagene Jobs' : 'Failed jobs',
        source: jobs({ since: '24h', latestOnly: true }),
        filters: [{ field: 'status', op: 'eq', value: 'failed' }],
        view: 'count',
        states: [okTone(de ? 'Alles grün' : 'All green'), { op: 'gt', value: 0, label: de ? '{{count}} fehlgeschlagen' : '{{count}} failed', icon: 'error', tone: 'red' }],
        v: 2,
      },
      {
        title: de ? 'CI-Jobs (letzte Läufe)' : 'CI jobs (recent runs)',
        source: jobs({ since: '3d', latestOnly: false }),
        view: 'heatmap',
        groupBy: 'name',
        heatmapRuns: 15,
        fields: ['name', 'status', 'ref', 'finished'],
        limit: 200,
        width: job ? 2 : 3,
        v: 2,
      },
      ...(job
        ? [
            {
              title: de ? `Build-Dauer · ${job}` : `Build duration · ${job}`,
              source: jobs({ name: '{{var:job}}', since: '7d', latestOnly: false }),
              view: 'line',
              valueField: 'duration',
              groupBy: 'finished',
              fields: ['name', 'status', 'ref', 'duration', 'finished'],
              limit: 100,
              v: 2,
            },
          ]
        : []),
      { kind: 'heading', title: de ? 'Stände und Artefakte' : 'Versions and artifacts' },
      {
        title: de ? 'Neueste Tags' : 'Latest tags',
        source: { kind: 'gitlab.tags', params: p },
        view: 'cards',
        fields: ['name', 'release', 'created'],
        limit: 3,
      },
      {
        title: de ? 'Container-Images' : 'Container images',
        source: { kind: 'gitlab.registry', params: p },
        view: 'cards',
        groupBy: 'image',
        fields: ['tag', 'size', 'created'],
        sort: { field: 'created', dir: 'desc' },
        limit: 50,
      },
      {
        title: de ? 'Pakete' : 'Packages',
        source: { kind: 'gitlab.packages', params: p },
        view: 'cards',
        groupBy: 'name',
        fields: ['version', 'type', 'created'],
        sort: { field: 'created', dir: 'desc' },
        limit: 50,
      },
      ...(branches.length >= 2
        ? [
            {
              title: de ? 'Branch-Abgleich' : 'Branch comparison',
              source: { kind: 'gitlab.compare', params: { ...p, chain: ['{{var:branches}}'] } },
              view: 'chain',
              fields: ['sha', 'title', 'jira', 'author'],
              limit: 300,
              width: 3,
            },
          ]
        : []),
      {
        title: de ? 'Gemergt, nicht gelöscht' : 'Merged, not deleted',
        source: { kind: 'gitlab.branches', params: p },
        filters: [
          { field: 'merged', op: 'eq', value: 'true' },
          { field: 'default', op: 'eq', value: 'false' },
          { field: 'protected', op: 'eq', value: 'false' },
        ],
        view: 'count',
        states: [okTone(de ? 'Aufgeräumt' : 'Tidy'), { op: 'gt', value: 10, label: '', icon: 'warning', tone: 'amber' }],
        limit: 300,
      },
      {
        title: de ? 'Seit 90 Tagen unverändert' : 'Unchanged for 90 days',
        source: { kind: 'gitlab.branches', params: p },
        filters: [
          { field: 'updated', op: 'older_than', value: '90d' },
          { field: 'protected', op: 'eq', value: 'false' },
        ],
        view: 'count',
        states: [okTone(de ? 'Keine alten Branches' : 'No old branches'), { op: 'gt', value: 0, label: '', icon: 'clock', tone: 'amber' }],
        limit: 300,
      },
      {
        title: de ? 'Zuletzt geänderte Branches' : 'Recently changed branches',
        source: { kind: 'gitlab.branches', params: p },
        fields: ['name', 'author', 'updated'],
        sort: { field: 'updated', dir: 'desc' },
        limit: 10,
      },
    ],
  };
  return normalizeDashboard(raw);
}

// ------------------------------------------------------------------ reviews

/** Reviews in general: what waits for me, my merge requests, and how the team's reviews flow (in a GitLab group or everything visible) */
export function reviewDashboard(group: string, lang: 'de' | 'en' = 'de'): CockpitDashboard {
  const de = lang === 'de';
  const g = trimSlashes(group.trim());
  const scope = g ? { group: '{{var:group}}' } : {};
  const team = { kind: 'gitlab.mrs', params: { ...scope, scope: 'all', state: 'opened', draft: 'no' } };
  const raw = {
    title: `Reviews${g ? ` · ${g}` : ''}`,
    refreshMinutes: 5,
    columns: 3,
    vars: g ? { group: g } : {},
    widgets: [
      { kind: 'heading', title: de ? 'Für mich' : 'For me' },
      {
        title: de ? 'Ich muss reviewen' : 'I have to review',
        source: { kind: 'gitlab.mrs', params: { scope: 'review_requested', state: 'opened', draft: 'no' } },
        filters: [
          { field: 'myReview', op: 'ne', value: 'approved' },
          { field: 'myReview', op: 'ne', value: 'reviewed' },
          { field: 'myReview', op: 'ne', value: 'requested_changes' },
        ],
        fields: ['iid', 'title', 'author', 'project', 'myReview', 'created'],
        sort: { field: 'created', dir: 'asc' },
        highlight: [{ when: { field: 'created', op: 'older_than', value: '2d' }, tone: 'amber' }],
        notify: true,
        width: 2,
      },
      {
        title: de ? 'Meine MRs mit Änderungswunsch' : 'My MRs with changes requested',
        source: { kind: 'gitlab.mrs', params: { scope: 'authored', state: 'opened', draft: 'no' } },
        filters: [{ field: 'reviewState', op: 'eq', value: 'requested_changes' }],
        view: 'count',
        states: [okTone(de ? 'Nichts zu überarbeiten' : 'Nothing to rework'), { op: 'gt', value: 0, label: de ? '{{count}} überarbeiten' : '{{count}} to rework', icon: 'warning', tone: 'amber' }],
      },
      {
        title: de ? 'Meine MRs nach Phase' : 'My MRs by phase',
        source: { kind: 'gitlab.mrs', params: { scope: 'authored', state: 'opened' } },
        view: 'board',
        groupBy: 'phase',
        fields: ['iid', 'title', 'reviewers', 'reviewState'],
        width: 3,
      },
      { kind: 'heading', title: de ? 'Team' : 'Team', subtitle: g || (de ? 'Alle sichtbaren Merge Requests' : 'All visible merge requests') },
      {
        title: de ? 'Gemergt pro Woche' : 'Merged per week',
        source: { kind: 'gitlab.mrs', params: { ...scope, scope: 'all', state: 'merged', since: '90d' } },
        view: 'trend',
        groupBy: 'merged',
        bucket: 'week',
        buckets: 8,
        fields: ['iid', 'title', 'merged'],
        limit: 300,
      },
      {
        title: de ? 'Wartezeit im Review' : 'Waiting for review',
        source: team,
        filters: [{ field: 'phase', op: 'eq', value: 'review' }],
        view: 'aging',
        groupBy: 'created',
        fields: ['iid', 'title', 'reviewState', 'created'],
        limit: 300,
      },
      {
        title: de ? 'Ohne Reviewer' : 'Without reviewer',
        source: team,
        filters: [{ field: 'reviewers', op: 'empty', value: '' }],
        view: 'count',
        states: [okTone(de ? 'Alle haben Reviewer' : 'All have reviewers'), { op: 'gt', value: 0, label: de ? '{{count}} ohne Reviewer' : '{{count}} without reviewer', icon: 'warning', tone: 'amber' }],
      },
      {
        title: de ? 'Review-Last je Person' : 'Review load per person',
        source: team,
        view: 'bars',
        groupBy: 'reviewers',
        splitBy: 'reviewState',
        fields: ['iid', 'title', 'reviewers', 'reviewState'],
        limit: 300,
        width: 2,
      },
      {
        title: de ? 'Offene MRs nach Phase' : 'Open MRs by phase',
        source: team,
        view: 'pie',
        groupBy: 'phase',
        fields: ['iid', 'title', 'phase', 'reviewState'],
        limit: 300,
      },
      {
        title: de ? 'Länger als 7 Tage offen' : 'Open for more than 7 days',
        source: team,
        filters: [{ field: 'created', op: 'older_than', value: '7d' }],
        view: 'table',
        fields: ['iid', 'title', 'project', 'author', 'reviewers', 'reviewState', 'created'],
        sort: { field: 'created', dir: 'asc' },
        highlight: [{ when: { field: 'created', op: 'older_than', value: '14d' }, tone: 'red' }],
        limit: 50,
        width: 3,
      },
    ],
  };
  return normalizeDashboard(raw);
}

// ------------------------------------------------------------------ Jira

/** A Jira project: throughput, release progress, what is due, open bugs, load per assignee; with repositories the tickets' merge requests */
export function jiraDashboard(projectKey: string, lang: 'de' | 'en' = 'de', extra: { repos?: string; jiraUrl?: string } = {}): CockpitDashboard {
  const de = lang === 'de';
  const key = projectKey.trim().toUpperCase();
  const base = serviceBase(extra.jiraUrl ?? '');
  const repos = splitList(extra.repos ?? '').map(trimSlashes);
  const pq = 'project = {{var:project}}';
  const jira = (jql: string) => ({ kind: 'jira.issues', params: { jql } });
  const raw = {
    title: `Jira · ${key || 'Projekt'}`,
    refreshMinutes: 10,
    columns: 3,
    vars: { project: key, ...(repos.length ? { repos: repos.join(', ') } : {}) },
    widgets: [
      ...(base ? [{
        kind: 'nav',
        title: de ? 'Jira öffnen' : 'Open Jira',
        buttons: [
          { label: '{{var:project}}', destination: `${base}/browse/{{var:project}}`, icon: 'jira', style: 'filled', hideWhenEmpty: true },
          { label: de ? 'Offene Tickets' : 'Open issues', destination: `${base}/issues/?jql=project%20%3D%20{{var:project}}%20AND%20statusCategory%20!%3D%20Done`, icon: 'link' },
        ],
      }] : []),
      { kind: 'heading', title: de ? 'Überblick' : 'Overview', ...(key ? { subtitle: key } : {}) },
      {
        title: de ? 'Erledigt pro Woche' : 'Done per week',
        source: jira(`${pq} AND statusCategory = Done AND resolved >= -56d ORDER BY resolved DESC`),
        view: 'trend',
        groupBy: 'resolved',
        bucket: 'week',
        buckets: 8,
        fields: ['key', 'title', 'resolved'],
        limit: 300,
      },
      {
        title: de ? 'Offene Bugs' : 'Open bugs',
        source: jira(`${pq} AND issuetype = Bug AND statusCategory != Done`),
        view: 'count',
        states: [okTone(de ? 'Keine offenen Bugs' : 'No open bugs'), { op: 'gt', value: 10, label: '', icon: 'warning', tone: 'amber' }],
        limit: 300,
      },
      {
        title: de ? 'Offen nach Status' : 'Open by status',
        source: jira(`${pq} AND statusCategory != Done`),
        view: 'pie',
        groupBy: 'status',
        fields: ['key', 'title', 'status'],
        limit: 300,
      },
      {
        title: de ? 'Release-Fortschritt' : 'Release progress',
        source: jira(`${pq} AND fixVersion in unreleasedVersions()`),
        view: 'progress',
        groupBy: 'fixVersions',
        splitBy: 'category',
        fields: ['key', 'title', 'status', 'fixVersions'],
        limit: 300,
        width: 2,
      },
      {
        title: de ? 'Alter offener Bugs' : 'Age of open bugs',
        source: jira(`${pq} AND issuetype = Bug AND statusCategory != Done`),
        view: 'aging',
        groupBy: 'created',
        fields: ['key', 'title', 'priority', 'created'],
        limit: 300,
      },
      {
        title: de ? 'Fällig in den nächsten 14 Tagen' : 'Due in the next 14 days',
        source: jira(`${pq} AND statusCategory != Done AND due <= 14d ORDER BY due ASC`),
        view: 'calendar',
        groupBy: 'due',
        buckets: 14,
        fields: ['key', 'title', 'assignee', 'due'],
        limit: 300,
        width: 2,
      },
      {
        title: de ? 'Last je Bearbeiter' : 'Load per assignee',
        source: jira(`${pq} AND statusCategory != Done`),
        view: 'bars',
        groupBy: 'assignee',
        splitBy: 'category',
        fields: ['key', 'title', 'assignee', 'category'],
        limit: 300,
      },
      { kind: 'heading', title: de ? 'Für mich' : 'For me' },
      {
        title: de ? 'Meine offenen Tickets' : 'My open issues',
        source: jira(`${pq} AND assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`),
        view: 'board',
        groupBy: 'status',
        fields: ['key', 'title', 'priority', 'due'],
        width: 3,
      },
      ...(repos.length
        ? [
            { kind: 'heading', title: de ? 'Tickets und Merge Requests' : 'Issues and merge requests', subtitle: repos.join(', ') },
            {
              title: de ? 'Aktive Tickets mit Merge Requests' : 'Active issues with merge requests',
              source: { kind: 'jira.git', params: { jql: `${pq} AND statusCategory = "In Progress" ORDER BY updated DESC`, projects: ['{{var:repos}}'] } },
              view: 'relations',
              fields: ['key', 'title', 'status', 'assignee'],
              limit: 30,
              width: 3,
            },
          ]
        : []),
    ],
  };
  return normalizeDashboard(raw);
}

// ------------------------------------------------------------------ gallery

export const DASHBOARD_TEMPLATES: DashboardTemplate[] = [
  {
    id: 'default',
    title: L('Mein Tag', 'My day'),
    description: L('Eigene Merge Requests und Reviews, fehlgeschlagene CI-Jobs und offene Jira-Tickets', 'Your merge requests and reviews, failed CI jobs and open Jira issues'),
    providers: ['gitlab', 'jira'],
    params: [],
    build: (_values, lang) => defaultDashboard(lang),
  },
  {
    id: 'repo',
    title: L('Repository', 'Repository'),
    description: L(
      'Merge Requests mit Trend, Wartezeit und Review-Last, Pipelines je Branch, Tags, Images, Pakete und Branch-Hygiene eines Repositorys',
      'Merge requests with trend, waiting time and review load, pipelines per branch, tags, images, packages and branch hygiene of one repository'
    ),
    providers: ['gitlab'],
    params: [
      { var: 'repo', label: L('Repository', 'Repository'), placeholder: 'gruppe/repo', required: true, kind: 'path', hint: L('Der Pfad wie in der Adresse: gruppe/untergruppe/repo', 'The path as in the address: group/subgroup/repo') },
      { var: 'job', label: L('Job für die Build-Dauer (optional)', 'Job for the build duration (optional)'), placeholder: 'deploy', kind: 'text', hint: L('Name oder Teil des Namens eines CI-Jobs', 'Name or part of the name of a CI job') },
      {
        var: 'branches',
        label: L('Release-Branches für den Abgleich (optional)', 'Release branches to compare (optional)'),
        placeholder: '10.100, 10.101, main',
        kind: 'list',
        hint: L('Älteste zuerst; zeigt, welche Commits im jeweils nächsten Branch fehlen', 'Oldest first; shows which commits the next branch lacks'),
      },
    ],
    build: (v, lang) => repoDashboard(v.repo ?? '', lang, { job: v.job, branches: v.branches }),
  },
  {
    id: 'review',
    title: L('Reviews', 'Reviews'),
    description: L(
      'Was auf dein Review wartet, deine MRs nach Phase und wie die Reviews im Team laufen: Wartezeit, Last je Person, lange offene MRs',
      'What waits for your review, your MRs by phase and how the team’s reviews flow: waiting time, load per person, long-open MRs'
    ),
    providers: ['gitlab'],
    params: [{ var: 'group', label: L('GitLab-Gruppe (optional)', 'GitLab group (optional)'), placeholder: 'gruppe', kind: 'path', hint: L('Leer: alle Merge Requests, die du sehen kannst', 'Empty: all merge requests you can see') }],
    build: (v, lang) => reviewDashboard(v.group ?? '', lang),
  },
  {
    id: 'jira',
    title: L('Jira-Projekt', 'Jira project'),
    description: L(
      'Erledigt pro Woche, Release-Fortschritt, fällige Tickets, offene Bugs nach Alter und Last je Bearbeiter; mit Repositories auch die Merge Requests der Tickets',
      'Done per week, release progress, due issues, open bugs by age and load per assignee; with repositories also the issues’ merge requests'
    ),
    providers: ['jira'],
    params: [
      { var: 'project', label: L('Jira-Projekt', 'Jira project'), placeholder: 'PAY', required: true, kind: 'jiraKey', hint: L('Der Projektschlüssel, z. B. PAY', 'The project key, e.g. PAY') },
      { var: 'jiraUrl', label: L('Jira-Basis-URL (optional)', 'Jira base URL (optional)'), placeholder: 'https://jira.example.com', kind: 'url', hint: L('Erstellt Navigationsbuttons zum Projekt und seinen offenen Tickets', 'Adds navigation buttons for the project and its open issues') },
      { var: 'repos', label: L('GitLab-Repositories (optional)', 'GitLab repositories (optional)'), placeholder: 'gruppe/api, gruppe/web', kind: 'list', hint: L('Für Tickets mit ihren Merge Requests', 'For issues with their merge requests') },
    ],
    build: (v, lang) => jiraDashboard(v.project ?? '', lang, { repos: v.repos, jiraUrl: v.jiraUrl }),
  },
];

export const dashboardTemplate = (id: string): DashboardTemplate | undefined => DASHBOARD_TEMPLATES.find((t) => t.id === id);

/** A dashboard from a template with the values cleaned; null when a required value is missing or one is invalid */
export function buildFromTemplate(id: DashboardTemplateId, values: Record<string, string>, lang: 'de' | 'en' = 'de'): CockpitDashboard | null {
  const t = dashboardTemplate(id);
  if (!t || Object.keys(templateProblems(t, values)).length) return null;
  const clean = Object.fromEntries(t.params.map((p) => [p.var, cleanTemplateValue(p, values[p.var] ?? '')]));
  return t.build(clean, lang);
}
