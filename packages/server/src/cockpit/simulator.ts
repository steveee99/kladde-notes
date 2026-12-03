import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { HttpRequest, HttpResponse, HttpTransport } from '../confluence/ConfluenceClient.js';

export interface CockpitSimulator {
  port: number;
  gitlabUrl: string;
  jiraUrl: string;
  jenkinsUrl: string;
  credentials: {
    gitlabInstanceId: string;
    gitlabUrl: string;
    gitlabToken: string;
    jiraUrl: string;
    jiraKind: 'cloud' | 'datacenter';
    jiraEmail: string;
    jiraToken: string;
    jenkinsUrl: string;
    jenkinsUser: string;
    jenkinsToken: string;
  };
  /** HTTP transport only for the simulator's own local Jira endpoint */
  jiraTransport: HttpTransport;
  close(): Promise<void>;
}

interface SimUser {
  id: number;
  username: string;
  name: string;
}

interface SimProject {
  id: number;
  name: string;
  path: string;
  namespace: string;
  description: string;
  visibility: string;
  defaultBranch: string;
  topics: string[];
  archived: boolean;
  stars: number;
  forks: number;
  openIssues: number;
}

interface SimGroup {
  id: number;
  name: string;
  path: string;
  description: string;
  visibility: string;
}

interface SimBranch {
  project: string;
  name: string;
  default: boolean;
  protected: boolean;
  merged: boolean;
  commitTitle: string;
  author: string;
  updatedAgoHours: number;
}

interface SimMr {
  iid: number;
  projectId: number;
  project: string;
  title: string;
  author: string;
  assignees: string[];
  reviewers: string[];
  state: 'opened' | 'merged' | 'closed';
  status: string;
  draft: boolean;
  conflicts: boolean;
  labels: string[];
  branch: string;
  target: string;
  comments: number;
  createdAgoHours: number;
  updatedAgoHours: number;
}

interface SimIssue {
  key: string;
  summary: string;
  status: string;
  category: 'new' | 'indeterminate' | 'done';
  type: string;
  priority: string;
  assignee: string;
  reporter: string;
  project: string;
  parent?: string;
  labels: string[];
  dueOffsetDays?: number;
  /** Jira releases (fix versions) */
  versions?: { name: string; released: boolean }[];
  /** Plain text: paragraphs split by blank lines, `- ` lists */
  description?: string;
  resolvedAgoHours?: number;
  createdAgoHours: number;
  updatedAgoHours: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const isoAgo = (now: number, hours: number) => new Date(now - hours * HOUR).toISOString();
const dueDay = (now: number, days: number) => new Date(now + days * DAY).toISOString().slice(0, 10);

const USERS: Record<string, SimUser> = {
  'glpat-sim-anna': { id: 7, username: 'anna', name: 'Anna Berg' },
  'glpat-sim-dev': { id: 7, username: 'anna', name: 'Anna Berg' },
  'glpat-sim-ben': { id: 8, username: 'ben', name: 'Ben Weber' },
  'glpat-sim-cara': { id: 9, username: 'cara', name: 'Cara Lind' },
};

const GROUPS: SimGroup[] = [
  { id: 10, name: 'Team', path: 'team', description: 'Produktentwicklung & Services', visibility: 'internal' },
  { id: 11, name: 'Infra', path: 'team/infra', description: 'Plattform, Kubernetes und CI/CD', visibility: 'private' },
  { id: 12, name: 'Shop', path: 'team/shop', description: 'Checkout & Bezahlung', visibility: 'internal' },
  { id: 13, name: 'Kubernetes', path: 'team/infra/k8s', description: 'Cluster-Manifeste', visibility: 'private' },
  { id: 14, name: 'Platform', path: 'platform', description: 'Gemeinsame Bibliotheken', visibility: 'internal' },
];

const PROJECTS: SimProject[] = [
  { id: 1, name: 'API', path: 'team/api', namespace: 'team', description: 'Kern-API und Abrechnung', visibility: 'internal', defaultBranch: 'main', topics: ['billing', 'node'], archived: false, stars: 12, forks: 3, openIssues: 7 },
  { id: 2, name: 'Web', path: 'team/web', namespace: 'team', description: 'Weboberfläche in React', visibility: 'internal', defaultBranch: 'main', topics: ['react', 'ui'], archived: false, stars: 8, forks: 2, openIssues: 4 },
  { id: 3, name: 'Checkout', path: 'team/shop/checkout', namespace: 'team/shop', description: 'Warenkorb & Zahlungsarten', visibility: 'internal', defaultBranch: 'main', topics: ['payments', 'checkout'], archived: false, stars: 19, forks: 5, openIssues: 11 },
  { id: 4, name: 'Deploy', path: 'team/infra/deploy', namespace: 'team/infra', description: 'Deployment-Pipelines & Helm-Charts', visibility: 'private', defaultBranch: 'main', topics: ['k8s', 'ci'], archived: false, stars: 4, forks: 1, openIssues: 2 },
  { id: 5, name: 'Legacy', path: 'team/legacy', namespace: 'team', description: 'Alter Monolith (archiviert)', visibility: 'private', defaultBranch: 'master', topics: ['legacy'], archived: true, stars: 1, forks: 0, openIssues: 0 },
];

const INITIAL_BRANCHES: SimBranch[] = [
  { project: 'team/api', name: 'main', default: true, protected: true, merged: false, commitTitle: 'chore: release v10.101', author: 'Ben Weber', updatedAgoHours: 3 },
  { project: 'team/api', name: '10.100', default: false, protected: true, merged: false, commitTitle: 'fix(PAY-412): Rundung korrigiert', author: 'Anna Berg', updatedAgoHours: 14 },
  { project: 'team/api', name: '10.101', default: false, protected: true, merged: false, commitTitle: 'chore: release branch 10.101', author: 'Ben Weber', updatedAgoHours: 4 },
  { project: 'team/api', name: 'release/10.102', default: false, protected: true, merged: false, commitTitle: 'chore: release branch 10.102', author: 'Ben Weber', updatedAgoHours: 26 },
  { project: 'team/api', name: 'bugfix/pay-412-rundung', default: false, protected: false, merged: false, commitTitle: 'fix: Rundung der Zählerstände', author: 'Ben Weber', updatedAgoHours: 30 },
  { project: 'team/api', name: 'feature/PAY-412-rechnungsnummern', default: false, protected: false, merged: false, commitTitle: 'feat: Rechnungsnummern pro Mandant', author: 'Anna Berg', updatedAgoHours: 2 },
  { project: 'team/web', name: 'main', default: true, protected: true, merged: false, commitTitle: 'feat: neue Filterleiste', author: 'Ben Weber', updatedAgoHours: 5 },
  { project: 'team/web', name: 'feature/SHOP-412-gutschein', default: false, protected: false, merged: false, commitTitle: 'feat: Gutscheinfeld im Checkout', author: 'Ben Weber', updatedAgoHours: 6 },
  { project: 'team/shop/checkout', name: 'main', default: true, protected: true, merged: false, commitTitle: 'fix: Timeout bei 3DS', author: 'Cara Lind', updatedAgoHours: 8 },
  { project: 'team/shop/checkout', name: '10.100', default: false, protected: true, merged: false, commitTitle: 'fix: Rabattberechnung', author: 'Cara Lind', updatedAgoHours: 26 },
  { project: 'team/shop/checkout', name: '10.101', default: false, protected: true, merged: false, commitTitle: 'chore: bump 10.101', author: 'Cara Lind', updatedAgoHours: 8 },
  { project: 'team/infra/deploy', name: 'main', default: true, protected: true, merged: false, commitTitle: 'ci: cache node_modules', author: 'Cara Lind', updatedAgoHours: 12 },
];

const INITIAL_MRS: SimMr[] = [
  { iid: 12, projectId: 1, project: 'team/api', title: 'PAY-412 Rechnungsnummern pro Mandant', author: 'anna', assignees: ['anna'], reviewers: ['ben'], state: 'opened', status: 'not_approved', draft: false, conflicts: false, labels: ['billing', 'review'], branch: 'feature/PAY-412-rechnungsnummern', target: 'main', comments: 3, createdAgoHours: 100, updatedAgoHours: 80 },
  { iid: 14, projectId: 1, project: 'team/api', title: 'PAY-418 SEPA-Lastschrift validieren', author: 'anna', assignees: ['anna'], reviewers: ['cara'], state: 'opened', status: 'mergeable', draft: false, conflicts: false, labels: ['billing'], branch: 'feature/PAY-418-sepa', target: 'main', comments: 1, createdAgoHours: 18, updatedAgoHours: 4 },
  { iid: 15, projectId: 1, project: 'team/api', title: 'WIP: PAY-421 Export als CSV', author: 'anna', assignees: [], reviewers: [], state: 'opened', status: 'draft_status', draft: true, conflicts: false, labels: ['export'], branch: 'feature/PAY-421-csv', target: 'main', comments: 0, createdAgoHours: 10, updatedAgoHours: 5 },
  { iid: 3, projectId: 2, project: 'team/web', title: 'SHOP-412 Gutschein im Checkout einlösen', author: 'ben', assignees: ['ben'], reviewers: ['anna'], state: 'opened', status: 'not_approved', draft: false, conflicts: false, labels: ['frontend', 'review'], branch: 'feature/SHOP-412-gutschein', target: 'main', comments: 4, createdAgoHours: 36, updatedAgoHours: 28 },
  { iid: 7, projectId: 3, project: 'team/shop/checkout', title: 'SHOP-415 Zahlungsarten sortieren', author: 'cara', assignees: ['anna'], reviewers: ['anna'], state: 'opened', status: 'conflict', draft: false, conflicts: true, labels: ['checkout'], branch: 'feature/SHOP-415-sort', target: 'main', comments: 2, createdAgoHours: 12, updatedAgoHours: 3 },
  { iid: 16, projectId: 1, project: 'team/api', title: 'PAY-412 Rechnungsnummern pro Mandant (Backport 10.101)', author: 'anna', assignees: ['anna'], reviewers: ['ben'], state: 'merged', status: 'merged', draft: false, conflicts: false, labels: ['billing', 'backport'], branch: 'cherry-pick-4f2a9c1d', target: '10.101', comments: 1, createdAgoHours: 30, updatedAgoHours: 20 },
  { iid: 9, projectId: 2, project: 'team/web', title: 'Rechnungsnummer im PDF-Kopf anzeigen', author: 'ben', assignees: ['ben'], reviewers: ['anna'], state: 'opened', status: 'mergeable', draft: false, conflicts: false, labels: ['frontend'], branch: 'feature/pay-412-rechnungsnummer-pdf', target: 'main', comments: 2, createdAgoHours: 26, updatedAgoHours: 7 },
  { iid: 11, projectId: 1, project: 'team/api', title: 'PAY-398 Partitionierung der Buchungen', author: 'anna', assignees: ['anna'], reviewers: ['ben'], state: 'merged', status: 'merged', draft: false, conflicts: false, labels: ['db'], branch: 'feature/PAY-398-partition', target: 'main', comments: 5, createdAgoHours: 240, updatedAgoHours: 150 },
  { iid: 17, projectId: 1, project: 'team/api', title: 'PAY-430 Audit-Log schreiben', author: 'ben', assignees: ['ben'], reviewers: ['anna'], state: 'opened', status: 'not_approved', draft: false, conflicts: false, labels: ['billing'], branch: 'feature/PAY-430-audit', target: 'main', comments: 0, createdAgoHours: 380, updatedAgoHours: 300 },
  { iid: 18, projectId: 1, project: 'team/api', title: 'PAY-425 Mandatsreferenz prüfen', author: 'anna', assignees: ['anna'], reviewers: ['ben'], state: 'merged', status: 'merged', draft: false, conflicts: false, labels: ['billing'], branch: 'feature/PAY-425-mandat', target: 'main', comments: 2, createdAgoHours: 50, updatedAgoHours: 3 },
  { iid: 10, projectId: 2, project: 'team/web', title: 'Abhängigkeiten aktualisieren', author: 'cara', assignees: [], reviewers: ['ben'], state: 'opened', status: 'mergeable', draft: false, conflicts: false, labels: ['deps'], branch: 'renovate/deps', target: 'main', comments: 0, createdAgoHours: 20, updatedAgoHours: 9 },
];

/** Merged merge requests over the last weeks (timelines: merges per day) */
const HISTORY_MRS: SimMr[] = Array.from({ length: 36 }, (_, i): SimMr => {
  const project = i % 3 === 0 ? 'team/web' : 'team/api';
  const ago = 6 + ((i * 37) % 29) * 24 + (i % 5) * 3;
  return {
    iid: 200 + i,
    projectId: project === 'team/web' ? 2 : 1,
    project,
    title: `${i % 4 === 0 ? 'fix' : 'feat'}: Änderung ${200 + i}`,
    author: ['anna', 'ben', 'cara'][i % 3],
    assignees: [],
    reviewers: [['ben', 'cara', 'anna'][i % 3]],
    state: 'merged',
    status: 'merged',
    draft: false,
    conflicts: false,
    labels: [],
    branch: `feature/change-${200 + i}`,
    target: 'main',
    comments: i % 4,
    createdAgoHours: ago + 30,
    updatedAgoHours: ago,
  };
});

/** Reviewer states per merge request (`project!iid` → reviewer → state) */
const REVIEW_STATES: Record<string, Record<string, string>> = {
  'team/api!12': { ben: 'requested_changes' },
  'team/api!14': { cara: 'approved' },
  'team/web!3': { anna: 'reviewed' },
  'team/web!9': { anna: 'approved' },
  'team/web!10': { ben: 'unreviewed' },
};

const TAGS: Record<string, { name: string; message: string; commit: string; author: string; agoHours: number; release: boolean }[]> = {
  'team/api': [
    { name: 'v10.101.0', message: 'Release 10.101', commit: 'chore: release v10.101', author: 'Ben Weber', agoHours: 3, release: true },
    { name: 'v10.100.2', message: 'Hotfix Rundung', commit: 'fix(PAY-412): Rundung korrigiert', author: 'Anna Berg', agoHours: 50, release: true },
    { name: 'v10.100.1', message: '', commit: 'fix: Timeout', author: 'Cara Lind', agoHours: 200, release: false },
    { name: 'v10.100.0', message: 'Release 10.100', commit: 'chore: release v10.100', author: 'Ben Weber', agoHours: 400, release: true },
  ],
  'team/web': [{ name: 'v4.2.0', message: 'Release 4.2', commit: 'chore: release 4.2', author: 'Ben Weber', agoHours: 30, release: true }],
};

const IMAGES: Record<string, { id: number; name: string; tags: { name: string; agoHours: number; mb: number }[] }[]> = {
  'team/api': [
    { id: 31, name: '', tags: [{ name: 'latest', agoHours: 3, mb: 142.3 }, { name: 'v10.101.0', agoHours: 3, mb: 142.3 }, { name: 'v10.100.2', agoHours: 50, mb: 139.8 }] },
    { id: 32, name: 'migrations', tags: [{ name: 'latest', agoHours: 26, mb: 38.1 }] },
  ],
  'team/web': [{ id: 41, name: '', tags: [{ name: 'latest', agoHours: 30, mb: 61.7 }, { name: 'v4.2.0', agoHours: 30, mb: 61.7 }] }],
};

const PACKAGES: Record<string, { id: number; name: string; version: string; type: string; agoHours: number }[]> = {
  'team/api': [
    { id: 501, name: '@team/api-client', version: '10.101.0', type: 'npm', agoHours: 3 },
    { id: 502, name: 'api-chart', version: '10.101.0', type: 'helm', agoHours: 3 },
    { id: 503, name: '@team/api-client', version: '10.100.2', type: 'npm', agoHours: 50 },
  ],
  'team/web': [{ id: 601, name: '@team/ui-kit', version: '4.2.0', type: 'npm', agoHours: 30 }],
};

const ISSUES: SimIssue[] = [
  { key: 'PAY-412', summary: 'Rechnungsnummern pro Mandant konfigurierbar machen', status: 'In Review', category: 'indeterminate', type: 'Story', priority: 'High', assignee: 'Anna Berg', reporter: 'Ben Weber', project: 'PAY', parent: 'PAY-400', labels: ['billing', 'release-10.101'], dueOffsetDays: 4, description: 'Jeder Mandant soll sein eigenes Format für Rechnungsnummern festlegen können.\n\n- Präfix und Zähler pro Mandant\n- Jahreswechsel setzt den Zähler zurück\n- Rechnungsnummer im PDF-Kopf\n\nDer Backport nach 10.101 ist für Mandant Nord nötig.', versions: [{ name: '10.101', released: false }, { name: '10.102', released: false }], createdAgoHours: 140, updatedAgoHours: 6 },
  { key: 'PAY-418', summary: 'SEPA-Lastschrift IBAN-Prüfung erweitern', status: 'In Arbeit', category: 'indeterminate', type: 'Task', priority: 'Medium', assignee: 'Anna Berg', reporter: 'Cara Lind', project: 'PAY', parent: 'PAY-400', labels: ['billing'], dueOffsetDays: 7, versions: [{ name: '10.102', released: false }], createdAgoHours: 72, updatedAgoHours: 4 },
  { key: 'PAY-425', summary: 'Mandatsreferenz bei Lastschriften prüfen', status: 'In Test', category: 'indeterminate', type: 'Task', priority: 'Medium', assignee: 'Anna Berg', reporter: 'Ben Weber', project: 'PAY', labels: ['billing'], versions: [{ name: '10.102', released: false }], createdAgoHours: 60, updatedAgoHours: 2 },
  { key: 'PAY-421', summary: 'CSV-Export für Monatsabschluss', status: 'Offen', category: 'new', type: 'Story', priority: 'Low', assignee: 'Anna Berg', reporter: 'Anna Berg', project: 'PAY', labels: ['export'], createdAgoHours: 24, updatedAgoHours: 5 },
  { key: 'SHOP-412', summary: 'Gutscheincode im Checkout einlösen', status: 'In Review', category: 'indeterminate', type: 'Story', priority: 'High', assignee: 'Ben Weber', reporter: 'Anna Berg', project: 'SHOP', labels: ['frontend', 'checkout'], dueOffsetDays: 2, createdAgoHours: 96, updatedAgoHours: 10 },
  { key: 'SHOP-415', summary: 'Zahlungsarten nach Nutzung sortieren', status: 'In Arbeit', category: 'indeterminate', type: 'Bug', priority: 'High', assignee: 'Anna Berg', reporter: 'Cara Lind', project: 'SHOP', labels: ['checkout'], dueOffsetDays: 1, createdAgoHours: 48, updatedAgoHours: 3 },
  { key: 'INFRA-88', summary: 'CI-Runner Cache-Timeout im Deploy-Job beheben', status: 'Offen', category: 'new', type: 'Bug', priority: 'High', assignee: 'Cara Lind', reporter: 'Ben Weber', project: 'INFRA', labels: ['ci', 'k8s'], createdAgoHours: 16, updatedAgoHours: 2 },
  { key: 'PAY-398', summary: 'Buchungstabelle nach Quartal partitionieren', status: 'Erledigt', category: 'done', type: 'Task', priority: 'Medium', assignee: 'Anna Berg', reporter: 'Ben Weber', project: 'PAY', labels: ['db'], versions: [{ name: '10.100', released: true }], resolvedAgoHours: 120, createdAgoHours: 300, updatedAgoHours: 120 },
  { key: 'PAY-430', summary: 'Audit-Log für Rechnungsänderungen', status: 'Erledigt', category: 'done', type: 'Task', priority: 'Medium', assignee: 'Ben Weber', reporter: 'Anna Berg', project: 'PAY', labels: ['billing'], versions: [{ name: '10.101', released: false }], resolvedAgoHours: 30, createdAgoHours: 400, updatedAgoHours: 30 },
];

interface SimBuild {
  number: number;
  result: 'SUCCESS' | 'FAILURE' | 'UNSTABLE' | 'ABORTED' | null;
  agoMinutes: number;
  durationSec: number;
  user?: string;
  cause?: string;
  params?: Record<string, string>;
  changes?: string[];
}

interface SimJob {
  /** Full name with folders, e.g. `team/api/main` */
  path: string;
  views: string[];
  builds: SimBuild[];
}

/** Folders of the Jenkins simulator (jobs live below them) */
const JENKINS_FOLDERS = ['team', 'team/api', 'team/web', 'infra'];

const JENKINS_JOBS: SimJob[] = [
  {
    path: 'team/api/main',
    views: ['Release', 'Team'],
    builds: [
      { number: 482, result: null, agoMinutes: 3, durationSec: 0, user: 'anna', cause: 'Started by user Anna Berg', params: { BRANCH: 'main', DEPLOY_TOKEN: 'sim-secret' }, changes: ['chore: release v10.101'] },
      { number: 481, result: 'SUCCESS', agoMinutes: 95, durationSec: 412, cause: 'Started by GitLab push by Ben Weber', params: { BRANCH: 'main' }, changes: ['feat: Rechnungsnummern pro Mandant'] },
      { number: 480, result: 'FAILURE', agoMinutes: 260, durationSec: 188, cause: 'Started by GitLab push by Anna Berg', params: { BRANCH: 'main' }, changes: ['fix(PAY-412): Rundung korrigiert'] },
    ],
  },
  {
    path: 'team/api/release-10.101',
    views: ['Release'],
    builds: [
      { number: 14, result: 'UNSTABLE', agoMinutes: 40, durationSec: 655, user: 'ben', cause: 'Started by user Ben Weber', params: { VERSION: '10.101', SKIP_TESTS: 'false' }, changes: ['chore: release branch 10.101'] },
      { number: 13, result: 'SUCCESS', agoMinutes: 1440, durationSec: 640, user: 'ben', cause: 'Started by user Ben Weber', params: { VERSION: '10.101', SKIP_TESTS: 'false' } },
    ],
  },
  {
    path: 'team/web/main',
    views: ['Team'],
    builds: [
      { number: 233, result: 'SUCCESS', agoMinutes: 22, durationSec: 241, cause: 'Started by GitLab push by Ben Weber', changes: ['feat: neue Filterleiste'] },
      { number: 232, result: 'ABORTED', agoMinutes: 300, durationSec: 31, user: 'cara', cause: 'Started by user Cara Lind' },
    ],
  },
  {
    path: 'team/web/e2e-nightly',
    views: ['Team', 'Nightly'],
    builds: [
      { number: 71, result: 'FAILURE', agoMinutes: 420, durationSec: 1820, cause: 'Started by timer', params: { BROWSER: 'chromium' } },
      { number: 70, result: 'SUCCESS', agoMinutes: 1860, durationSec: 1754, cause: 'Started by timer', params: { BROWSER: 'chromium' } },
    ],
  },
  {
    path: 'infra/deploy-staging',
    views: ['Release'],
    builds: [
      { number: 918, result: 'SUCCESS', agoMinutes: 12, durationSec: 96, user: 'cara', cause: 'Started by user Cara Lind', params: { TARGET: 'staging', IMAGE_TAG: '10.101.3', REGISTRY_PASSWORD: 'sim-secret' }, changes: ['ci: cache node_modules'] },
      { number: 917, result: 'FAILURE', agoMinutes: 140, durationSec: 64, user: 'ben', cause: 'Started by user Ben Weber', params: { TARGET: 'staging', IMAGE_TAG: '10.101.2' } },
    ],
  },
  {
    path: 'infra/nightly-backup',
    views: ['Nightly'],
    builds: [{ number: 365, result: 'SUCCESS', agoMinutes: 380, durationSec: 902, cause: 'Started by timer' }],
  },
];

const JENKINS_USERS: Record<string, string> = { anna: 'Anna Berg', ben: 'Ben Weber', cara: 'Cara Lind' };

const sha = (seed: string): string => {
  let h = '';
  for (let i = 0; h.length < 40; i++) {
    let acc = 0;
    for (let j = 0; j < seed.length; j++) acc = (acc * 31 + seed.charCodeAt(j) + i * 17) >>> 0;
    h += acc.toString(16).padStart(8, '0');
  }
  return h.slice(0, 40);
};

const escHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 1024 * 1024) req.destroy(new Error('Body too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

function sendHtml(res: ServerResponse, status: number, title: string, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escHtml(title)} · Kladde Simulator</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #141311; color: #eceae4; margin: 0; padding: 2rem; line-height: 1.5; }
  main { max-width: 860px; margin: 0 auto; }
  a { color: #8ab4f8; text-decoration: none; } a:hover { text-decoration: underline; }
  .card { background: #1d1b18; border: 1px solid #302d28; border-radius: 8px; padding: 1rem 1.25rem; margin: 1rem 0; }
  .pill { display: inline-block; background: #292622; border-radius: 999px; padding: 0.15rem 0.6rem; font-size: 0.8rem; color: #c7c2b8; }
  .muted { color: #9c968b; font-size: 0.9rem; }
  code, pre { font-family: ui-monospace, SFMono-Regular, monospace; background: #11100e; padding: 0.15rem 0.35rem; border-radius: 4px; font-size: 0.85rem; }
  input, select, button { font: inherit; }
  input, select { width: 100%; box-sizing: border-box; background: #141311; color: #eceae4; border: 1px solid #3d3932; border-radius: 6px; padding: 0.45rem 0.6rem; margin-top: 0.25rem; }
  label { display: block; margin: 0.75rem 0; font-size: 0.9rem; color: #c7c2b8; }
  button { background: #5c84e8; color: #fff; border: 0; border-radius: 6px; padding: 0.5rem 1rem; cursor: pointer; font-weight: 500; }
  ul { padding-left: 1.2rem; }
</style>
</head>
<body><main>${body}</main></body>
</html>`);
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

/**
 * Local in-memory GitLab + Jira + Jenkins simulator for `npm run dev` (never active in production or tests).
 * Serves the REST APIs (`/gitlab/api/v4`, `/jira/rest/api/{2,3}`, Jenkins' `/jenkins/…/api/json`) and lightweight HTML views so
 * widget links, Compare/Create-MR actions, and Process branch/MR steps work end-to-end locally.
 */
export async function startCockpitSimulator(opts: { port?: number } = {}): Promise<CockpitSimulator> {
  const mrs: SimMr[] = [...INITIAL_MRS, ...HISTORY_MRS].map((m) => ({ ...m, assignees: [...m.assignees], reviewers: [...m.reviewers], labels: [...m.labels] }));
  const branches: SimBranch[] = INITIAL_BRANCHES.map((b) => ({ ...b }));
  let nextMrIid = 100;

  const findProject = (idOrPath: string): SimProject | undefined => {
    const decoded = decodeURIComponent(idOrPath);
    return PROJECTS.find((p) => String(p.id) === decoded || p.path === decoded);
  };

  const formatMr = (m: SimMr, baseUrl: string, now: number) => ({
    iid: m.iid,
    project_id: m.projectId,
    title: m.title,
    references: { full: `${m.project}!${m.iid}` },
    author: { username: m.author, name: m.author },
    assignees: m.assignees.map((u) => ({ username: u })),
    reviewers: m.reviewers.map((u) => ({ username: u })),
    state: m.state,
    detailed_merge_status: m.status,
    draft: m.draft,
    has_conflicts: m.conflicts,
    labels: m.labels,
    source_branch: m.branch,
    target_branch: m.target,
    user_notes_count: m.comments,
    created_at: isoAgo(now, m.createdAgoHours),
    updated_at: isoAgo(now, m.updatedAgoHours),
    merged_at: m.state === 'merged' ? isoAgo(now, m.updatedAgoHours) : null,
    web_url: `${baseUrl}/${m.project}/-/merge_requests/${m.iid}`,
  });

  const formatProject = (p: SimProject, baseUrl: string, now: number) => ({
    id: p.id,
    name: p.name,
    path_with_namespace: p.path,
    namespace: { full_path: p.namespace },
    description: p.description,
    visibility: p.visibility,
    default_branch: p.defaultBranch,
    topics: p.topics,
    archived: p.archived,
    star_count: p.stars,
    forks_count: p.forks,
    open_issues_count: p.openIssues,
    last_activity_at: isoAgo(now, p.id * 3),
    created_at: isoAgo(now, 24 * 365),
    web_url: `${baseUrl}/${p.path}`,
  });

  const formatGroup = (g: SimGroup, baseUrl: string, now: number) => ({
    id: g.id,
    name: g.name,
    full_path: g.path,
    description: g.description,
    visibility: g.visibility,
    created_at: isoAgo(now, 24 * 300),
    web_url: `${baseUrl}/groups/${g.path}`,
  });

  const commitsForRange = (project: string, range: string, baseUrl: string, now: number) => {
    const [from, to] = range.split('..');
    const makeCommit = (key: string, title: string, extra: Record<string, unknown> = {}) => {
      const id = sha(`${project}:${key}`);
      return {
        id,
        short_id: id.slice(0, 8),
        title,
        message: `${title}\n`,
        author_name: 'Anna Berg',
        created_at: isoAgo(now, 10),
        committed_date: isoAgo(now, 10),
        parent_ids: [sha(`${project}:parent`)],
        web_url: `${baseUrl}/${project}/-/commit/${id}`,
        ...extra,
      };
    };
    if (!to) return [makeCommit('head', `HEAD of ${from || 'main'}`)];
    if (from === to) return [];
    const pickOrig = sha(`${project}:orig-pick`);
    const crossOrig = sha(`${project}:cross-pick`);
    if (from === '10.101' && to === '10.100') {
      return [
        makeCommit('c1', 'PAY-412 Mandanten-Rundung im Release 10.100'),
        makeCommit('c2', 'PAY-415 Rabatt-Fix'),
        makeCommit('c3', 'Doppelter Fix per Titel'),
        makeCommit('c4', "Merge branch 'fix/rabatt' into '10.100'", { parent_ids: [sha('p1'), sha('p2')] }),
        makeCommit('c5', 'Beide gepickt', { message: `Beide gepickt\n\n(cherry picked from commit ${pickOrig})\n` }),
      ];
    }
    if (from === '10.100' && to === '10.101') {
      return [
        makeCommit('t1', 'PAY-415 Rabatt-Fix (Backport)', { message: `PAY-415 Rabatt-Fix\n\n(cherry picked from commit ${sha(`${project}:c2`)})\n` }),
        makeCommit('t2', 'Doppelter Fix per Titel'),
        makeCommit('t3', 'Beide gepickt (Target)', { message: `Beide gepickt\n\n(cherry picked from commit ${pickOrig})\n` }),
        makeCommit('t4', 'Original', { id: crossOrig, short_id: crossOrig.slice(0, 8) }),
      ];
    }
    return [
      makeCommit(`${from}-${to}-1`, `PAY-412 Änderung aus ${to} (fehlt in ${from})`),
      makeCommit(`${from}-${to}-2`, `SHOP-412 Anpassung in ${to}`),
    ];
  };

  const jobsForProject = (p: SimProject, baseUrl: string, now: number) => {
    const raw: Record<number, { id: number; name: string; stage: string; ref: string; status: string; reason?: string; allow?: boolean; ago: number; dur: number; user: string; commit: string }[]> = {
      1: [
        { id: 105, name: 'deploy-staging', stage: 'deploy', ref: 'main', status: 'failed', reason: 'script_failure', ago: 2, dur: 64, user: 'ben', commit: 'chore: release v10.101' },
        { id: 104, name: 'unit-tests', stage: 'test', ref: 'main', status: 'success', ago: 3, dur: 92, user: 'anna', commit: 'feat: Rechnungsnummern' },
        { id: 103, name: 'lint', stage: 'test', ref: 'feature/PAY-412-rechnungsnummern', status: 'failed', reason: 'runner_system_failure', allow: true, ago: 4, dur: 18, user: 'anna', commit: 'wip: lint' },
      ],
      2: [
        { id: 202, name: 'e2e-checkout', stage: 'test', ref: 'feature/SHOP-412-gutschein', status: 'failed', reason: 'script_failure', ago: 5, dur: 185, user: 'ben', commit: 'feat: Gutscheinfeld' },
      ],
      3: [
        { id: 301, name: 'integration-payments', stage: 'test', ref: 'main', status: 'failed', reason: 'api_failure', ago: 1, dur: 112, user: 'cara', commit: 'fix: Timeout bei 3DS' },
      ],
      4: [
        { id: 401, name: 'helm-diff', stage: 'plan', ref: 'main', status: 'success', ago: 2, dur: 25, user: 'cara', commit: 'ci: cache' },
      ],
    };
    return (raw[p.id] ?? []).map((j) => ({
      id: j.id,
      name: j.name,
      stage: j.stage,
      ref: j.ref,
      status: j.status,
      failure_reason: j.reason ?? null,
      allow_failure: j.allow === true,
      duration: j.dur,
      finished_at: isoAgo(now, j.ago),
      created_at: isoAgo(now, j.ago),
      user: { username: j.user },
      pipeline: { id: 9000 + j.id },
      commit: { title: j.commit },
      web_url: `${baseUrl}/${p.path}/-/jobs/${j.id}`,
    }));
  };

  let baseOrigin = '';

  const handleGitlabApi = (req: IncomingMessage, res: ServerResponse, subPath: string, q: URLSearchParams, now: number) => {
    const token = String(req.headers['private-token'] ?? '');
    const user = USERS[token];
    if (!user) return sendJson(res, 401, { message: '401 Unauthorized (Simulator erwartet z. B. glpat-sim-anna)' });
    const glBase = `${baseOrigin}/gitlab`;

    if (subPath === '/user') return sendJson(res, 200, user);
    if (subPath === '/groups') {
      const search = (q.get('search') ?? '').toLowerCase();
      return sendJson(res, 200, GROUPS.filter((g) => !search || g.name.toLowerCase().includes(search) || g.path.toLowerCase().includes(search)).map((g) => formatGroup(g, glBase, now)));
    }
    const subMatch = /^\/groups\/([^/]+)\/(subgroups|descendant_groups)$/.exec(subPath);
    if (subMatch) {
      const gp = decodeURIComponent(subMatch[1]);
      const desc = subMatch[2] === 'descendant_groups';
      const search = (q.get('search') ?? '').toLowerCase();
      const rows = GROUPS.filter((g) => {
        if (desc) return g.path.startsWith(`${gp}/`);
        return g.path.startsWith(`${gp}/`) && !g.path.slice(gp.length + 1).includes('/');
      }).filter((g) => !search || g.name.toLowerCase().includes(search));
      return sendJson(res, 200, rows.map((g) => formatGroup(g, glBase, now)));
    }
    const gpProj = /^\/groups\/([^/]+)\/projects$/.exec(subPath);
    if (subPath === '/projects' || gpProj) {
      const gp = gpProj ? decodeURIComponent(gpProj[1]) : '';
      const includeSub = q.get('include_subgroups') !== 'false';
      const archived = q.get('archived');
      const search = (q.get('search') ?? '').toLowerCase();
      const rows = PROJECTS.filter((p) => {
        if (gp) {
          if (includeSub ? !(p.namespace === gp || p.namespace.startsWith(`${gp}/`)) : p.namespace !== gp) return false;
        }
        if (archived === 'false' && p.archived) return false;
        if (archived === 'true' && !p.archived) return false;
        if (search && !p.name.toLowerCase().includes(search) && !p.path.toLowerCase().includes(search)) return false;
        return true;
      });
      return sendJson(res, 200, rows.map((p) => formatProject(p, glBase, now)));
    }
    const mrProj = /^\/projects\/([^/]+)\/merge_requests$/.exec(subPath);
    const mrGrp = /^\/groups\/([^/]+)\/merge_requests$/.exec(subPath);
    if (subPath === '/merge_requests' || mrProj || mrGrp) {
      const proj = mrProj ? findProject(mrProj[1]) : undefined;
      if (mrProj && !proj) return sendJson(res, 404, { message: '404 Project Not Found' });
      const grp = mrGrp ? decodeURIComponent(mrGrp[1]) : '';
      const state = q.get('state');
      const authorId = q.get('author_id');
      const reviewerId = q.get('reviewer_id');
      const assigneeId = q.get('assignee_id');
      const wip = q.get('wip');
      const labels = (q.get('labels') ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const search = (q.get('search') ?? '').toLowerCase();
      const updatedAfter = Date.parse(q.get('updated_after') ?? '');
      if (Number(q.get('page') ?? '1') > 1) return sendJson(res, 200, []);
      const byId = Object.values(USERS).find((u) => String(u.id) === (authorId || reviewerId || assigneeId));
      const rows = mrs.filter((m) => {
        if (proj && m.project !== proj.path) return false;
        if (grp && !(m.project === grp || m.project.startsWith(`${grp}/`))) return false;
        if (state && state !== 'all' && m.state !== state) return false;
        if (authorId && m.author !== byId?.username) return false;
        if (reviewerId && !m.reviewers.includes(byId?.username ?? '')) return false;
        if (assigneeId && !m.assignees.includes(byId?.username ?? '')) return false;
        if (wip === 'yes' && !m.draft) return false;
        if (wip === 'no' && m.draft) return false;
        if (labels.length && !labels.every((l) => m.labels.some((x) => x.toLowerCase() === l))) return false;
        if (search && !m.title.toLowerCase().includes(search) && !m.branch.toLowerCase().includes(search)) return false;
        if (Number.isFinite(updatedAfter) && now - m.updatedAgoHours * HOUR < updatedAfter) return false;
        return true;
      });
      return sendJson(res, 200, rows.map((m) => formatMr(m, glBase, now)));
    }
    const singleMr = /^\/projects\/([^/]+)\/merge_requests\/(\d+)$/.exec(subPath);
    if (singleMr) {
      const proj = findProject(singleMr[1]);
      const found = proj && mrs.find((m) => m.project === proj.path && m.iid === Number(singleMr[2]));
      return found ? sendJson(res, 200, formatMr(found, glBase, now)) : sendJson(res, 404, { message: '404 Not Found' });
    }
    const reviewMatch = /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/(reviewers|approvals)$/.exec(subPath);
    if (reviewMatch) {
      const proj = findProject(reviewMatch[1]);
      const found = proj && mrs.find((m) => m.project === proj.path && m.iid === Number(reviewMatch[2]));
      if (!found) return sendJson(res, 404, { message: '404 Not Found' });
      const states = REVIEW_STATES[`${found.project}!${found.iid}`] ?? {};
      if (reviewMatch[3] === 'approvals') {
        return sendJson(res, 200, { approved_by: Object.entries(states).filter(([, st]) => st === 'approved').map(([u]) => ({ user: { username: u } })) });
      }
      return sendJson(res, 200, found.reviewers.map((u) => ({ user: { username: u }, state: states[u] ?? 'unreviewed' })));
    }
    const tagsMatch = /^\/projects\/([^/]+)\/repository\/tags$/.exec(subPath);
    if (tagsMatch) {
      const proj = findProject(tagsMatch[1]);
      if (!proj) return sendJson(res, 404, { message: '404 Project Not Found' });
      const search = (q.get('search') ?? '').toLowerCase();
      return sendJson(
        res,
        200,
        (TAGS[proj.path] ?? [])
          .filter((t) => !search || t.name.toLowerCase().includes(search))
          .map((t) => {
            const id = sha(`${proj.path}:tag:${t.name}`);
            return {
              name: t.name,
              message: t.message,
              protected: t.name.startsWith('v'),
              created_at: isoAgo(now, t.agoHours),
              release: t.release ? { tag_name: t.name, description: t.message } : null,
              commit: { id, short_id: id.slice(0, 8), title: t.commit, author_name: t.author, created_at: isoAgo(now, t.agoHours), web_url: `${glBase}/${proj.path}/-/commit/${id}` },
            };
          })
      );
    }
    const registryMatch = /^\/(projects|groups)\/([^/]+)\/registry\/repositories$/.exec(subPath);
    if (registryMatch) {
      const scope = decodeURIComponent(registryMatch[2]);
      const projects = registryMatch[1] === 'projects' ? [findProject(registryMatch[2])].filter((x): x is SimProject => !!x) : PROJECTS.filter((p) => p.path.startsWith(`${scope}/`));
      if (registryMatch[1] === 'projects' && !projects.length) return sendJson(res, 404, { message: '404 Project Not Found' });
      return sendJson(
        res,
        200,
        projects.flatMap((p) =>
          (IMAGES[p.path] ?? []).map((img) => ({
            id: img.id,
            name: img.name,
            path: img.name ? `${p.path}/${img.name}` : p.path,
            project_id: p.id,
            location: `registry.sim.local/${p.path}${img.name ? `/${img.name}` : ''}`,
            tags_count: img.tags.length,
            tags: img.tags.map((t) => ({ name: t.name, path: `${p.path}:${t.name}`, location: `registry.sim.local/${p.path}${img.name ? `/${img.name}` : ''}:${t.name}` })),
          }))
        )
      );
    }
    const registryTag = /^\/projects\/(\d+)\/registry\/repositories\/(\d+)\/tags\/([^/]+)$/.exec(subPath);
    if (registryTag) {
      const proj = findProject(registryTag[1]);
      const img = proj && (IMAGES[proj.path] ?? []).find((i) => i.id === Number(registryTag[2]));
      const tag = img && img.tags.find((t) => t.name === decodeURIComponent(registryTag[3]));
      if (!proj || !img || !tag) return sendJson(res, 404, { message: '404 Tag Not Found' });
      return sendJson(res, 200, {
        name: tag.name,
        location: `registry.sim.local/${proj.path}${img.name ? `/${img.name}` : ''}:${tag.name}`,
        digest: `sha256:${sha(`${img.id}:${tag.name}`)}`,
        total_size: Math.round(tag.mb * 1_048_576),
        created_at: isoAgo(now, tag.agoHours),
      });
    }
    const packagesMatch = /^\/(projects|groups)\/([^/]+)\/packages$/.exec(subPath);
    if (packagesMatch) {
      const scope = decodeURIComponent(packagesMatch[2]);
      const projects = packagesMatch[1] === 'projects' ? [findProject(packagesMatch[2])].filter((x): x is SimProject => !!x) : PROJECTS.filter((p) => p.path.startsWith(`${scope}/`));
      if (packagesMatch[1] === 'projects' && !projects.length) return sendJson(res, 404, { message: '404 Project Not Found' });
      const name = (q.get('package_name') ?? '').toLowerCase();
      const type = q.get('package_type');
      return sendJson(
        res,
        200,
        projects.flatMap((p) =>
          (PACKAGES[p.path] ?? [])
            .filter((pk) => (!name || pk.name.toLowerCase().includes(name)) && (!type || pk.type === type))
            .map((pk) => ({
              id: pk.id,
              name: pk.name,
              version: pk.version,
              package_type: pk.type,
              status: 'default',
              project_path: p.path,
              created_at: isoAgo(now, pk.agoHours),
              tags: [],
              pipelines: [{ id: 7000 + pk.id, web_url: `${glBase}/${p.path}/-/pipelines/${7000 + pk.id}` }],
              _links: { web_path: `/gitlab/${p.path}/-/packages/${pk.id}` },
            }))
        )
      );
    }
    const branchMatch = /^\/projects\/([^/]+)\/repository\/branches$/.exec(subPath);
    if (branchMatch) {
      const proj = findProject(branchMatch[1]);
      if (!proj) return sendJson(res, 404, { message: '404 Project Not Found' });
      const search = (q.get('search') ?? '').toLowerCase();
      const rows = branches
        .filter((b) => b.project === proj.path && (!search || b.name.toLowerCase().includes(search)))
        .map((b) => ({
          name: b.name,
          default: b.default,
          protected: b.protected,
          merged: b.merged,
          commit: { title: b.commitTitle, author_name: b.author, committed_date: isoAgo(now, b.updatedAgoHours) },
          web_url: `${glBase}/${proj.path}/-/tree/${encodeURIComponent(b.name)}`,
        }));
      return sendJson(res, 200, rows);
    }
    const commitsMatch = /^\/projects\/([^/]+)\/repository\/commits$/.exec(subPath);
    if (commitsMatch) {
      const proj = findProject(commitsMatch[1]);
      if (!proj) return sendJson(res, 404, { message: '404 Project Not Found' });
      const page = Number(q.get('page') ?? '1');
      if (page > 1) return sendJson(res, 200, []);
      return sendJson(res, 200, commitsForRange(proj.path, q.get('ref_name') ?? 'main', glBase, now));
    }
    const jobsMatch = /^\/projects\/([^/]+)\/jobs$/.exec(subPath);
    if (jobsMatch) {
      const proj = findProject(jobsMatch[1]);
      if (!proj) return sendJson(res, 404, { message: '404 Project Not Found' });
      return sendJson(res, 200, jobsForProject(proj, glBase, now));
    }
    const projMatch = /^\/projects\/([^/]+)$/.exec(subPath);
    if (projMatch) {
      const proj = findProject(projMatch[1]);
      return proj ? sendJson(res, 200, formatProject(proj, glBase, now)) : sendJson(res, 404, { message: '404 Project Not Found' });
    }
    const langMatch = /^\/projects\/([^/]+)\/languages$/.exec(subPath);
    if (langMatch) return sendJson(res, 200, { TypeScript: 78.4, CSS: 14.1, Shell: 7.5 });
    const rawMatch = /^\/projects\/([^/]+)\/repository\/files\/([^/]+)\/raw$/.exec(subPath);
    if (rawMatch) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`# ${decodeURIComponent(rawMatch[1])}\n\nSimulierte Datei \`${decodeURIComponent(rawMatch[2])}\` (Ref \`${q.get('ref') ?? 'HEAD'}\`).\n`);
      return;
    }
    return sendJson(res, 404, { message: '404 Not Found' });
  };

  const handleJiraApi = async (req: IncomingMessage, res: ServerResponse, subPath: string, now: number) => {
    const auth = String(req.headers.authorization ?? '');
    let ok = false;
    if (auth.startsWith('Basic ')) {
      const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
      const idx = decoded.indexOf(':');
      ok = idx > 0 && decoded.slice(idx + 1).startsWith('sim-');
    } else if (auth.startsWith('Bearer ')) {
      ok = auth.slice(7).trim().startsWith('sim-');
    }
    if (!ok) return sendJson(res, 401, { errorMessages: ['Unauthorized (Simulator erwartet Token mit sim-*)'] });

    if (subPath === '/myself' && req.method === 'GET') {
      return sendJson(res, 200, { accountId: 'sim-anna', name: 'anna', displayName: 'Anna Berg' });
    }
    const issueMatch = /^\/issue\/([A-Z][A-Z0-9_]*-\d+)$/.exec(subPath);
    if (issueMatch && req.method === 'GET') {
      const issue = ISSUES.find((i) => i.key === issueMatch[1]);
      if (!issue) return sendJson(res, 404, { errorMessages: ['Issue does not exist'] });
      const paragraphs = (issue.description ?? '').split('\n\n').filter(Boolean);
      // Cloud (v3) sends the Atlassian Document Format, Data Center (v2) wiki markup
      const description = subPath && req.url?.includes('/rest/api/2/')
        ? issue.description ?? null
        : paragraphs.length
          ? {
              type: 'doc',
              version: 1,
              content: paragraphs.map((p) =>
                p.startsWith('- ')
                  ? { type: 'bulletList', content: p.split('\n').map((l) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: l.replace(/^- /, '') }] }] })) }
                  : { type: 'paragraph', content: [{ type: 'text', text: p }] }
              ),
            }
          : null;
      return sendJson(res, 200, { key: issue.key, fields: { description } });
    }
    if ((subPath === '/search/jql' || subPath === '/search') && req.method === 'POST') {
      let jql: string;
      try {
        const parsed = JSON.parse((await readBody(req)).toString('utf8')) as { jql?: unknown };
        jql = typeof parsed.jql === 'string' ? parsed.jql : '';
      } catch {
        return sendJson(res, 400, { errorMessages: ['Ungültiger Request-Body'] });
      }
      if (!jql.trim() || /\bbroken\b/i.test(jql)) {
        return sendJson(res, 400, { errorMessages: [`Ungültige JQL-Abfrage im Simulator: "${jql}"`] });
      }
      const lower = jql.toLowerCase();
      let filtered = [...ISSUES];
      if (lower.includes('assignee = currentuser()')) filtered = filtered.filter((i) => i.assignee === 'Anna Berg');
      if (lower.includes('statuscategory != done')) filtered = filtered.filter((i) => i.category !== 'done');
      else if (lower.includes('statuscategory = done')) filtered = filtered.filter((i) => i.category === 'done');
      const projEq = /\bproject\s*=\s*["']?([A-Z][A-Z0-9_]{1,15})["']?/i.exec(jql);
      if (projEq) filtered = filtered.filter((i) => i.project === projEq[1].toUpperCase());
      const projIn = /\bproject\s+in\s*\(([^)]+)\)/i.exec(jql);
      if (projIn) {
        const set = new Set(projIn[1].split(',').map((s) => s.replace(/["'\s]/g, '').toUpperCase()).filter(Boolean));
        filtered = filtered.filter((i) => set.has(i.project));
      }
      const keyEq = /\bkey\s*=\s*["']?([A-Z][A-Z0-9_]*-\d+)["']?/i.exec(jql);
      if (keyEq) filtered = filtered.filter((i) => i.key === keyEq[1].toUpperCase());
      if (lower.includes('order by updated asc')) filtered.sort((a, b) => b.updatedAgoHours - a.updatedAgoHours);
      else filtered.sort((a, b) => a.updatedAgoHours - b.updatedAgoHours);

      return sendJson(res, 200, {
        issues: filtered.map((i) => ({
          key: i.key,
          fields: {
            summary: i.summary,
            status: { name: i.status, statusCategory: { key: i.category } },
            issuetype: { name: i.type },
            priority: { name: i.priority },
            assignee: { displayName: i.assignee },
            reporter: { displayName: i.reporter },
            project: { key: i.project },
            ...(i.parent ? { parent: { key: i.parent } } : {}),
            labels: i.labels,
            ...(i.dueOffsetDays !== undefined ? { duedate: dueDay(now, i.dueOffsetDays) } : {}),
            fixVersions: (i.versions ?? []).map((v) => ({ name: v.name, released: v.released, archived: false })),
            ...(i.resolvedAgoHours !== undefined ? { resolutiondate: isoAgo(now, i.resolvedAgoHours) } : {}),
            created: isoAgo(now, i.createdAgoHours),
            updated: isoAgo(now, i.updatedAgoHours),
          },
        })),
      });
    }
    return sendJson(res, 404, {});
  };

  const jenkinsJobPath = (full: string): string => full.split('/').map((s) => `/job/${encodeURIComponent(s)}`).join('');

  const jenkinsAuth = (req: IncomingMessage): string | null => {
    const auth = String(req.headers.authorization ?? '');
    if (!auth.startsWith('Basic ')) return null;
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    const user = decoded.slice(0, idx);
    return idx > 0 && decoded.slice(idx + 1).startsWith('sim-') && JENKINS_USERS[user] ? user : null;
  };

  const jenkinsBuildJson = (job: SimJob, b: SimBuild, base: string, now: number) => ({
    _class: 'org.jenkinsci.plugins.workflow.job.WorkflowRun',
    number: b.number,
    displayName: `#${b.number}`,
    result: b.result,
    building: b.result === null,
    timestamp: now - b.agoMinutes * 60_000,
    duration: b.result === null ? 0 : b.durationSec * 1000,
    url: `${base}${jenkinsJobPath(job.path)}/${b.number}/`,
    actions: [
      { _class: 'hudson.model.CauseAction', causes: [{ shortDescription: b.cause ?? 'Started', ...(b.user ? { userId: b.user, userName: JENKINS_USERS[b.user] } : {}) }] },
      ...(b.params
        ? [{ _class: 'hudson.model.ParametersAction', parameters: Object.entries(b.params).map(([name, value]) => ({ _class: 'hudson.model.StringParameterValue', name, value })) }]
        : []),
    ],
    changeSets: b.changes ? [{ items: b.changes.map((msg) => ({ msg })) }] : [],
  });

  /** A folder or job node as Jenkins' `api/json` returns it, with nested `jobs` (the client walks the tree) */
  const jenkinsNode = (full: string, base: string, now: number, view?: string): Record<string, unknown> => {
    const job = JENKINS_JOBS.find((j) => j.path === full);
    const name = full.split('/').pop() ?? full;
    const url = full ? `${base}${jenkinsJobPath(full)}/` : `${base}/`;
    if (job) {
      return { _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', name, fullName: full, url, builds: job.builds.map((b) => jenkinsBuildJson(job, b, base, now)) };
    }
    const prefix = full ? `${full}/` : '';
    const children = new Set<string>();
    for (const p of [...JENKINS_FOLDERS, ...JENKINS_JOBS.map((j) => j.path)]) {
      if (!p.startsWith(prefix) || p === full) continue;
      const child = prefix + p.slice(prefix.length).split('/')[0];
      // A view only shows folders that still hold one of its jobs
      if (view && !JENKINS_JOBS.some((j) => j.views.includes(view) && (j.path === child || j.path.startsWith(`${child}/`)))) continue;
      children.add(child);
    }
    return {
      _class: full ? 'com.cloudbees.hudson.plugins.folder.Folder' : 'hudson.model.Hudson',
      ...(full ? { name, fullName: full } : {}),
      url,
      jobs: [...children].sort().map((c) => jenkinsNode(c, base, now, view)),
    };
  };

  const handleJenkinsApi = (req: IncomingMessage, res: ServerResponse, pathname: string, now: number) => {
    const user = jenkinsAuth(req);
    if (!user) return sendJson(res, 401, { message: 'Unauthorized (Simulator erwartet anna/ben/cara mit Token sim-*)' });
    const jkBase = `${baseOrigin}/jenkins`;
    const sub = pathname.slice('/jenkins'.length).replace(/\/api\/json$/, '');
    if (sub === '/me') return sendJson(res, 200, { id: user, fullName: JENKINS_USERS[user] });
    if (sub === '/whoAmI') return sendJson(res, 200, { name: user, authenticated: true });
    const viewMatch = /^\/view\/([^/]+)$/.exec(sub);
    if (viewMatch) {
      const view = decodeURIComponent(viewMatch[1]);
      if (!JENKINS_JOBS.some((j) => j.views.includes(view))) return sendJson(res, 404, {});
      return sendJson(res, 200, { ...jenkinsNode('', jkBase, now, view), name: view });
    }
    if (sub === '') return sendJson(res, 200, jenkinsNode('', jkBase, now));
    const segs = sub.split('/').filter(Boolean);
    if (segs.length % 2 !== 0 || segs.some((s, i) => i % 2 === 0 && s !== 'job')) return sendJson(res, 404, {});
    const full = segs.filter((_, i) => i % 2 === 1).map((s) => decodeURIComponent(s)).join('/');
    if (!JENKINS_FOLDERS.includes(full) && !JENKINS_JOBS.some((j) => j.path === full)) return sendJson(res, 404, {});
    return sendJson(res, 200, jenkinsNode(full, jkBase, now));
  };

  const jenkinsHtml = (pathname: string): { status: number; title: string; body: string } => {
    const jkBase = `${baseOrigin}/jenkins`;
    const segs = pathname.slice('/jenkins'.length).split('/').filter(Boolean);
    const jobSegs: string[] = [];
    let i = 0;
    while (segs[i] === 'job' && segs[i + 1]) {
      jobSegs.push(decodeURIComponent(segs[i + 1]));
      i += 2;
    }
    const full = jobSegs.join('/');
    const job = JENKINS_JOBS.find((j) => j.path === full);
    const build = job && /^\d+$/.test(segs[i] ?? '') ? job.builds.find((b) => b.number === Number(segs[i])) : undefined;
    const pill = (b: SimBuild) => `<span class="pill">${escHtml(b.result ?? 'BUILDING')}</span>`;
    if (job && build) {
      return {
        status: 200,
        title: `${full} #${build.number}`,
        body: `<h1>${escHtml(full)} <code>#${build.number}</code></h1>
          <div class="card"><p>${pill(build)} · ${escHtml(build.cause ?? '')}</p>
          ${build.params ? `<p class="muted">Parameter: ${Object.keys(build.params).map((k) => `<code>${escHtml(k)}</code>`).join(' ')}</p>` : ''}
          ${build.changes ? `<ul>${build.changes.map((c) => `<li>${escHtml(c)}</li>`).join('')}</ul>` : ''}</div>
          <p><a href="${escHtml(`${jkBase}${jenkinsJobPath(full)}/`)}">Alle Builds von ${escHtml(full)}</a></p>`,
      };
    }
    if (job) {
      return {
        status: 200,
        title: full,
        body: `<h1>Job <code>${escHtml(full)}</code></h1>
          <div class="card"><ul>${job.builds.map((b) => `<li><a href="${escHtml(`${jkBase}${jenkinsJobPath(full)}/${b.number}/`)}">#${b.number}</a> ${pill(b)} <span class="muted">vor ${b.agoMinutes} min</span></li>`).join('')}</ul></div>`,
      };
    }
    const shown = full ? JENKINS_JOBS.filter((j) => j.path.startsWith(`${full}/`)) : JENKINS_JOBS;
    return {
      status: full && !JENKINS_FOLDERS.includes(full) ? 404 : 200,
      title: 'Jenkins Simulator',
      body: `<h1>Jenkins Simulator</h1>
        <p class="muted">Benutzer <code>anna</code>, <code>ben</code> oder <code>cara</code> mit einem API-Token, das mit <code>sim-</code> beginnt (z. B. <code>sim-jenkins-token</code>). Views: Release, Team, Nightly.</p>
        <div class="card"><ul>${shown.map((j) => `<li><a href="${escHtml(`${jkBase}${jenkinsJobPath(j.path)}/`)}"><code>${escHtml(j.path)}</code></a> ${j.builds[0] ? pill(j.builds[0]) : ''}</li>`).join('')}</ul></div>`,
    };
  };

  const handleHtml = async (req: IncomingMessage, res: ServerResponse, pathname: string, q: URLSearchParams, now: number) => {
    const glBase = `${baseOrigin}/gitlab`;
    const jrBase = `${baseOrigin}/jira`;

    if (pathname === '/' || pathname === '/gitlab' || pathname === '/gitlab/') {
      const list = mrs.filter((m) => m.state === 'opened').map((m) => `<li><a href="${escHtml(`${glBase}/${m.project}/-/merge_requests/${m.iid}`)}"><code>!${m.iid}</code> ${escHtml(m.title)}</a> <span class="pill">${escHtml(m.project)}</span></li>`).join('');
      return sendHtml(res, 200, 'GitLab Simulator', `
        <h1>GitLab Simulator</h1>
        <p class="muted">Lokaler Simulator für Cockpit &amp; Prozesse. Tokens: <code>glpat-sim-anna</code>, <code>glpat-sim-ben</code>, <code>glpat-sim-cara</code></p>
        <div class="card"><h2>Offene Merge Requests (${mrs.filter((m) => m.state === 'opened').length})</h2><ul>${list}</ul></div>
        <div class="card"><h2>Repositories</h2><ul>${PROJECTS.map((p) => `<li><a href="${escHtml(`${glBase}/${p.path}`)}"><code>${escHtml(p.path)}</code></a> – ${escHtml(p.description)}</li>`).join('')}</ul></div>
      `);
    }

    const newMrMatch = /^\/gitlab\/(.+?)\/-\/merge_requests\/new$/.exec(pathname);
    if (newMrMatch) {
      const project = decodeURIComponent(newMrMatch[1]);
      const proj = findProject(project);
      if (req.method === 'POST') {
        const form = new URLSearchParams((await readBody(req)).toString('utf8'));
        const source = form.get('source_branch')?.trim() || 'feature/neu';
        const target = form.get('target_branch')?.trim() || 'main';
        const title = form.get('title')?.trim() || `${source} → ${target}`;
        const iid = ++nextMrIid;
        if (proj) {
          mrs.unshift({
            iid,
            projectId: proj.id,
            project: proj.path,
            title,
            author: 'anna',
            assignees: ['anna'],
            reviewers: ['ben'],
            state: 'opened',
            status: 'mergeable',
            draft: false,
            conflicts: false,
            labels: ['simulator'],
            branch: source,
            target,
            comments: 0,
            createdAgoHours: 0,
            updatedAgoHours: 0,
          });
        }
        res.writeHead(303, { Location: `${glBase}/${proj?.path ?? project}/-/merge_requests/${iid}` });
        res.end();
        return;
      }
      const source = q.get('merge_request[source_branch]') ?? '';
      const target = q.get('merge_request[target_branch]') ?? 'main';
      return sendHtml(res, 200, 'Neuer Merge Request', `
        <h1>Merge Request erstellen (Simulator)</h1>
        <p class="muted">Repository: <code>${escHtml(project)}</code></p>
        <form method="post" class="card">
          <label>Quell-Branch<input name="source_branch" value="${escHtml(source)}" required /></label>
          <label>Ziel-Branch<input name="target_branch" value="${escHtml(target)}" required /></label>
          <label>Titel<input name="title" value="${escHtml(source && target ? `Merge ${source} into ${target}` : 'Neuer Merge Request')}" required /></label>
          <button type="submit">Simulierten MR anlegen</button>
        </form>
      `);
    }

    const newBranchMatch = /^\/gitlab\/(.+?)\/-\/branches\/new$/.exec(pathname);
    if (newBranchMatch) {
      const project = decodeURIComponent(newBranchMatch[1]);
      if (req.method === 'POST') {
        const form = new URLSearchParams((await readBody(req)).toString('utf8'));
        const name = form.get('branch_name')?.trim();
        const ref = form.get('ref')?.trim() || 'main';
        if (name && !branches.some((b) => b.project === project && b.name === name)) {
          branches.unshift({ project, name, default: false, protected: false, merged: false, commitTitle: `branch from ${ref}`, author: 'Anna Berg', updatedAgoHours: 0 });
        }
        res.writeHead(303, { Location: `${glBase}/${project}/-/branches` });
        res.end();
        return;
      }
      return sendHtml(res, 200, 'Neuer Branch', `
        <h1>Branch anlegen (Simulator)</h1>
        <p class="muted">Repository: <code>${escHtml(project)}</code></p>
        <form method="post" class="card">
          <label>Branch-Name<input name="branch_name" value="${escHtml(q.get('branch_name') ?? '')}" required /></label>
          <label>Erstellt aus<input name="ref" value="${escHtml(q.get('ref') ?? 'main')}" required /></label>
          <button type="submit">Simulierten Branch anlegen</button>
        </form>
      `);
    }

    const cmpMatch = /^\/gitlab\/(.+?)\/-\/compare\/(.+)$/.exec(pathname);
    if (cmpMatch) {
      const project = decodeURIComponent(cmpMatch[1]);
      const [to = 'main', from = 'HEAD'] = decodeURIComponent(cmpMatch[2]).split('...');
      const commits = commitsForRange(project, `${to}..${from}`, glBase, now);
      const mrNew = `${glBase}/${project}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(from)}&merge_request%5Btarget_branch%5D=${encodeURIComponent(to)}`;
      return sendHtml(res, 200, `Compare ${to}...${from}`, `
        <h1>Vergleich in <code>${escHtml(project)}</code></h1>
        <p class="muted">Commits in <code>${escHtml(from)}</code>, die in <code>${escHtml(to)}</code> fehlen (${commits.length})</p>
        <p><a href="${escHtml(mrNew)}"><button type="button">Merge Request erstellen (${escHtml(from)} → ${escHtml(to)})</button></a></p>
        <div class="card"><ul>${commits.map((c) => `<li><code>${escHtml(c.short_id)}</code> ${escHtml(c.title)}</li>`).join('') || '<li class="muted">Keine fehlenden Commits</li>'}</ul></div>
      `);
    }

    const mrDetail = /^\/gitlab\/(.+?)\/-\/merge_requests\/(\d+)$/.exec(pathname);
    if (mrDetail) {
      const project = decodeURIComponent(mrDetail[1]);
      const m = mrs.find((x) => x.project === project && x.iid === Number(mrDetail[2]));
      return sendHtml(res, m ? 200 : 404, m ? m.title : 'Nicht gefunden', m ? `
        <h1>!${m.iid} · ${escHtml(m.title)}</h1>
        <div class="card">
          <p><span class="pill">${escHtml(m.state)}</span> <span class="pill">${escHtml(m.status)}</span></p>
          <p><code>${escHtml(m.branch)}</code> → <code>${escHtml(m.target)}</code> · Autor: <strong>@${escHtml(m.author)}</strong></p>
          <p class="muted">Projekt: <code>${escHtml(m.project)}</code> · Labels: ${m.labels.map((l) => `<span class="pill">${escHtml(l)}</span>`).join(' ') || '–'}</p>
        </div>
        <p><a href="${escHtml(`${glBase}/${m.project}/-/merge_requests`)}">Alle Merge Requests in ${escHtml(m.project)}</a></p>
      ` : '<p>Merge Request nicht gefunden.</p>');
    }

    if (pathname.startsWith('/gitlab')) {
      return sendHtml(res, 200, 'GitLab Simulator', `
        <h1>GitLab Simulator</h1>
        <p class="muted">Pfad: <code>${escHtml(pathname)}${q.toString() ? `?${escHtml(q.toString())}` : ''}</code></p>
        <div class="card"><ul>${mrs.map((m) => `<li><a href="${escHtml(`${glBase}/${m.project}/-/merge_requests/${m.iid}`)}">!${m.iid} ${escHtml(m.title)}</a> <span class="pill">${escHtml(m.project)}</span></li>`).join('')}</ul></div>
      `);
    }

    if (pathname === '/jenkins' || pathname.startsWith('/jenkins/')) {
      const page = jenkinsHtml(pathname);
      return sendHtml(res, page.status, page.title, page.body);
    }

    if (pathname.startsWith('/jira/browse/')) {
      const key = decodeURIComponent(pathname.slice('/jira/browse/'.length));
      const issue = ISSUES.find((i) => i.key === key);
      return sendHtml(res, issue ? 200 : 404, key, issue ? `
        <h1>${escHtml(issue.key)} · ${escHtml(issue.summary)}</h1>
        <div class="card">
          <p><span class="pill">${escHtml(issue.status)}</span> <span class="pill">${escHtml(issue.type)}</span> <span class="pill">${escHtml(issue.priority)}</span></p>
          <p>Bearbeiter: <strong>${escHtml(issue.assignee)}</strong> · Melder: ${escHtml(issue.reporter)}</p>
        </div>
        <p><a href="${escHtml(`${jrBase}/issues/`)}">Alle Jira-Tickets im Simulator</a></p>
      ` : `<p>Ticket ${escHtml(key)} nicht gefunden.</p>`);
    }

    if (pathname.startsWith('/jira')) {
      const jql = q.get('jql') ?? '';
      return sendHtml(res, 200, 'Jira Simulator', `
        <h1>Jira Simulator</h1>
        ${jql ? `<p class="muted">JQL: <code>${escHtml(jql)}</code></p>` : '<p class="muted">Cloud &amp; Data Center API aktiv · Token: <code>sim-jira-token</code></p>'}
        <div class="card"><ul>${ISSUES.map((i) => `<li><a href="${escHtml(`${jrBase}/browse/${i.key}`)}"><code>${escHtml(i.key)}</code> ${escHtml(i.summary)}</a> <span class="pill">${escHtml(i.status)}</span></li>`).join('')}</ul></div>
      `);
    }

    sendHtml(res, 404, 'Nicht gefunden', '<p>Unbekannter Simulator-Pfad.</p>');
  };

  const server = http.createServer((req, res) => {
    const now = Date.now();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    if (pathname.startsWith('/gitlab/api/v4')) {
      handleGitlabApi(req, res, pathname.slice('/gitlab/api/v4'.length) || '/', url.searchParams, now);
      return;
    }
    if (pathname.startsWith('/jira/rest/api/2') || pathname.startsWith('/jira/rest/api/3')) {
      const sub = pathname.replace(/^\/jira\/rest\/api\/[23]/, '') || '/';
      void handleJiraApi(req, res, sub, now).catch(() => sendJson(res, 500, {}));
      return;
    }
    if (pathname.startsWith('/jenkins/') && pathname.endsWith('/api/json')) {
      handleJenkinsApi(req, res, pathname, now);
      return;
    }
    void handleHtml(req, res, pathname, url.searchParams, now).catch(() => sendHtml(res, 500, 'Fehler', '<p>Interner Fehler</p>'));
  });

  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const onErr = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        server.removeListener('error', onErr);
        resolve((server.address() as AddressInfo).port);
      };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(port, '127.0.0.1');
    });

  const wanted = opts.port ?? 3099;
  let boundPort: number;
  try {
    boundPort = await listen(wanted);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE' && wanted !== 0) boundPort = await listen(0);
    else throw err;
  }
  server.unref();
  baseOrigin = `http://127.0.0.1:${boundPort}`;
  const gitlabUrl = `${baseOrigin}/gitlab`;
  const jiraUrl = `${baseOrigin}/jira`;
  const jenkinsUrl = `${baseOrigin}/jenkins`;

  const jiraTransport: HttpTransport = (req: HttpRequest): Promise<HttpResponse> =>
    new Promise((resolve, reject) => {
      if (req.url.origin !== baseOrigin || !req.url.pathname.startsWith('/jira/')) {
        reject(new Error('Simulator transport only handles local Jira simulator URLs'));
        return;
      }
      const out = http.request(
        req.url,
        { method: req.method, headers: { ...req.headers, ...(req.body ? { 'Content-Length': String(req.body.length) } : {}) } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
          res.on('error', reject);
        }
      );
      out.on('error', reject);
      if (req.body) out.write(req.body);
      out.end();
    });

  return {
    port: boundPort,
    gitlabUrl,
    jiraUrl,
    jenkinsUrl,
    credentials: {
      gitlabInstanceId: 'dev-simulator',
      gitlabUrl,
      gitlabToken: 'glpat-sim-anna',
      jiraUrl,
      jiraKind: 'cloud',
      jiraEmail: 'anna@example.local',
      jiraToken: 'sim-jira-token',
      jenkinsUrl,
      jenkinsUser: 'anna',
      jenkinsToken: 'sim-jenkins-token',
    },
    jiraTransport,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
