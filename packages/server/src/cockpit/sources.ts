import { adfToMarkdown, chainRefs, jiraWikiToMarkdown, mentionsTicket, mrPhase, type MrReviewState, namesAnyTicket, releaseBranchMatcher, trimChar, type TicketBranch, type CockpitBuild, type CockpitParamValue, type CockpitProblem, type CockpitRow, type CockpitValue, type TicketMergeRequest } from '@kladde/shared';
import { RemoteError, type RemoteFetcher } from '../remote/RemoteFetcher.js';
import type { RemoteInstance } from '../remote/RemoteInstances.js';
import type { HttpTransport } from '../confluence/ConfluenceClient.js';
import type { GitlabConnection, JenkinsConnection, JiraConnection } from './CockpitStore.js';

/*
 * The sources of the cockpit (shared/cockpit.ts names their parameters and fields). Each one asks fixed endpoints of
 * GitLab or Jira with the user's own token and turns the answer into generic rows. Only plain, bounded values are
 * taken: no markup, no addresses except the item's own page (which the client passes through `safeUrl`).
 */

export class CockpitError extends Error {
  constructor(
    readonly problem: CockpitProblem,
    detail = ''
  ) {
    super(detail || problem);
  }
}

type Json = Record<string, unknown>;
type Params = Record<string, CockpitParamValue>;

const MAX_TEXT = 300;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const text = (v: unknown, max = MAX_TEXT): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  // eslint-disable-next-line no-control-regex
  const s = String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return s ? (s.length > max ? `${s.slice(0, max - 1)}…` : s) : null;
};
const time = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const names = (v: unknown, key = 'username'): string[] => (Array.isArray(v) ? v.map((p) => text(obj(p)?.[key], 100)).filter((s): s is string => !!s).slice(0, 12) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map((s) => text(s, 80)).filter((s): s is string => !!s).slice(0, 20) : []);
/** Only the page of the item on its own host */
const pageUrl = (v: unknown, origin: string): string | undefined => {
  if (typeof v !== 'string') return undefined;
  try {
    const u = new URL(v);
    return u.origin === origin && (u.protocol === 'https:' || u.protocol === 'http:') ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};

const param = (p: Params, key: string): string => (typeof p[key] === 'string' ? (p[key] as string).trim() : '');
const list = (p: Params, key: string): string[] => (Array.isArray(p[key]) ? (p[key] as string[]) : []);
const enc = encodeURIComponent;
const encSegs = (p: string): string => p.split('/').filter(Boolean).map(enc).join('/');
const linksOf = (entries: [string, string | undefined][]): { links: Record<string, string> } | Record<string, never> => {
  const out: Record<string, string> = {};
  for (const [k, v] of entries) if (v) out[k] = v;
  return Object.keys(out).length ? { links: out } : {};
};
/** Project and group paths as GitLab writes them */
const isPath = (s: string) => /^[A-Za-z0-9_.][A-Za-z0-9_./-]{0,250}$/.test(s) && !s.includes('..') && !s.includes('//');
const JIRA_KEY = /\b([A-Z][A-Z0-9]{1,9}-\d{1,7})\b/;

const SPAN_HOURS: Record<string, number> = { '6h': 6, '24h': 24, '3d': 72, '7d': 168 };

// ------------------------------------------------------------------ GitLab

export interface GitlabAccess {
  fetcher: RemoteFetcher;
  host: RemoteInstance;
  connection: GitlabConnection;
  /** Read past the fetcher's short cache (a refresh, the notification job) */
  fresh?: boolean;
}

function problemOf(err: unknown): CockpitError {
  if (err instanceof CockpitError) return err;
  if (err instanceof RemoteError) {
    const p = err.problem as string;
    if (p === 'no_access' || p === 'not_found' || p === 'upstream_limit') return new CockpitError(p);
    return new CockpitError('unreachable');
  }
  return new CockpitError('unreachable');
}

/** The instance as `RemoteFetcher` reads it, with the user's token instead of the shared one */
const personal = (a: GitlabAccess): RemoteInstance => ({ ...a.host, token: a.connection.token, anonymous: false, allowedPaths: [] });

async function gitlabGet(a: GitlabAccess, path: string, max = 2 * 1024 * 1024, freshMs?: number): Promise<unknown> {
  try {
    return (await a.fetcher.apiJson(personal(a), path, { max, freshMs: freshMs ?? (a.fresh ? 0 : undefined) })).data;
  } catch (err) {
    throw problemOf(err);
  }
}

/** The account a token belongs to (checked when it is saved) */
export async function gitlabWhoAmI(a: GitlabAccess): Promise<{ username: string; userId: number; name: string }> {
  const me = obj(await gitlabGet(a, '/user', 256 * 1024, 0));
  const username = text(me?.username, 100);
  const userId = num(me?.id);
  if (!username || userId === null) throw new CockpitError('no_access');
  return { username, userId, name: text(me?.name, 100) ?? username };
}

/** Fills `{{me}}` with the connected account */
const me = (s: string, username: string) => s.replace(/\{\{\s*me\s*\}\}/g, username);

const MR_SPAN_DAYS: Record<string, number> = { '7d': 7, '14d': 14, '30d': 30, '90d': 90 };
/** Pages of 100 read when a period is set (timelines over merged requests) */
const MR_PAGES = 3;
/** At most this many merge requests get their reviewers' states read (two requests each) */
const MR_REVIEW_MAX = 60;

/** The furthest state of any reviewer, who approved, and the connected person's own state (null: not a reviewer) */
async function mrReviews(a: GitlabAccess, projectId: number, iid: number): Promise<{ state: MrReviewState; approvedBy: string[]; mine: MrReviewState | null } | null> {
  const base = `/projects/${projectId}/merge_requests/${iid}`;
  const [reviewers, approvals] = await Promise.all([gitlabGet(a, `${base}/reviewers`, 256 * 1024).catch(() => null), gitlabGet(a, `${base}/approvals`, 256 * 1024).catch(() => null)]);
  if (!Array.isArray(reviewers) && !obj(approvals)) return null;
  const approved = obj(approvals)?.approved_by;
  const approvedBy = names(Array.isArray(approved) ? approved.map((x) => obj(x)?.user) : []);
  const list = Array.isArray(reviewers) ? reviewers.map((r) => ({ user: text(obj(obj(r)?.user)?.username, 100), state: text(obj(r)?.state, 40) ?? '' })) : [];
  const states = list.map((r) => r.state);
  const own = list.find((r) => r.user === a.connection.username);
  const mine: MrReviewState | null = approvedBy.includes(a.connection.username)
    ? 'approved'
    : !own
      ? null
      : own.state === 'approved' || own.state === 'requested_changes' || own.state === 'reviewed'
        ? own.state
        : 'unreviewed';
  const state: MrReviewState =
    approvedBy.length || states.includes('approved')
      ? 'approved'
      : states.includes('requested_changes')
        ? 'requested_changes'
        : states.some((x) => x === 'reviewed' || x === 'review_started')
          ? 'reviewed'
          : states.length
            ? 'unreviewed'
            : 'none';
  return { state, approvedBy, mine };
}

/**
 * Merge requests of the user, a project, a group or everything visible. With a period (`since`) up to `MR_PAGES`
 * pages; with `reviews` the reviewers' states of each merge request (two more requests each, at most `MR_REVIEW_MAX`).
 */
export async function gitlabMergeRequests(a: GitlabAccess, p: Params, opts: { reviews?: boolean; now?: number } = {}): Promise<{ rows: CockpitRow[]; partial: boolean }> {
  const origin = new URL(a.host.url).origin;
  const project = me(param(p, 'project'), a.connection.username);
  const group = me(param(p, 'group'), a.connection.username);
  if ((project && !isPath(project)) || (group && !isPath(group))) throw new CockpitError('invalid', 'path');
  const base = project ? `/projects/${enc(project)}/merge_requests` : group ? `/groups/${enc(group)}/merge_requests` : '/merge_requests';
  const q = new URLSearchParams({ per_page: '100', order_by: 'updated_at', sort: 'desc' });
  const state = param(p, 'state') || 'opened';
  if (state !== 'all') q.set('state', state);
  const scope = param(p, 'scope') || 'authored';
  if (!project && !group) q.set('scope', 'all');
  if (scope === 'authored') q.set('author_id', String(a.connection.userId));
  else if (scope === 'review_requested') q.set('reviewer_id', String(a.connection.userId));
  else if (scope === 'assigned') q.set('assignee_id', String(a.connection.userId));
  const draft = param(p, 'draft');
  if (draft === 'yes' || draft === 'no') q.set('wip', draft);
  const labels = list(p, 'labels').map((l) => me(l, a.connection.username));
  if (labels.length) q.set('labels', labels.join(','));
  const search = me(param(p, 'search'), a.connection.username);
  if (search) q.set('search', search.slice(0, 200));
  const days = MR_SPAN_DAYS[param(p, 'since')];
  if (days) q.set('updated_after', new Date((opts.now ?? Date.now()) - days * 86_400_000).toISOString());
  const raws: unknown[] = [];
  let partial = false;
  for (let page = 1; page <= (days ? MR_PAGES : 1); page++) {
    q.set('page', String(page));
    const data = await gitlabGet(a, `${base}?${q.toString().replace(/\+/g, '%20')}`, 4 * 1024 * 1024);
    if (!Array.isArray(data)) throw new CockpitError('unreachable');
    raws.push(...data.slice(0, 100));
    if (data.length < 100) break;
    if (page === (days ? MR_PAGES : 1) && days) partial = true;
  }
  const rows = raws.flatMap((raw): CockpitRow[] => {
    const mr = obj(raw);
    const iid = num(mr?.iid);
    const projectId = num(mr?.project_id);
    if (!mr || iid === null || projectId === null) return [];
    const ref = text(obj(mr.references)?.full, 300) ?? '';
    const projectPath = ref.includes('!') ? ref.slice(0, ref.lastIndexOf('!')) : null;
    const title = text(mr.title) ?? '';
    const branch = text(mr.source_branch, 200);
    const target = text(mr.target_branch, 200);
    const author = text(obj(mr.author)?.username, 100);
    const mrUrl = pageUrl(mr.web_url, origin);
    const projectUrl = projectPath && isPath(projectPath) ? `${origin}/${encSegs(projectPath)}` : undefined;
    const mrState = text(mr.state, 40);
    const status = text(mr.detailed_merge_status, 60) ?? text(mr.merge_status, 60);
    const isDraft = mr.draft === true || mr.work_in_progress === true;
    const mergedBy = text(obj(mr.merged_by)?.username, 100) ?? text(obj(mr.merge_user)?.username, 100);
    const values: Record<string, CockpitValue> = {
      iid: `!${iid}`,
      title,
      project: projectPath,
      author,
      assignees: names(mr.assignees),
      reviewers: names(mr.reviewers),
      state: mrState,
      status,
      draft: isDraft,
      conflicts: mr.has_conflicts === true,
      labels: strings(mr.labels),
      branch,
      target,
      jira: JIRA_KEY.exec(`${title} ${branch ?? ''}`)?.[1] ?? null,
      comments: num(mr.user_notes_count),
      phase: mrPhase({ state: mrState, draft: isDraft, status }),
      created: time(mr.created_at),
      updated: time(mr.updated_at),
      merged: time(mr.merged_at),
      mergedBy,
    };
    return [
      {
        id: `mr:${projectId}!${iid}`,
        url: mrUrl,
        ...linksOf([
          ['iid', mrUrl],
          ['title', mrUrl],
          ['project', projectUrl],
          ['branch', projectUrl && branch ? `${projectUrl}/-/tree/${enc(branch)}` : undefined],
          ['target', projectUrl && target ? `${projectUrl}/-/tree/${enc(target)}` : undefined],
          ['author', author ? pageUrl(obj(mr.author)?.web_url, origin) ?? `${origin}/${enc(author)}` : undefined],
          ['mergedBy', mergedBy ? `${origin}/${enc(mergedBy)}` : undefined],
        ]),
        values,
      },
    ];
  });
  if (opts.reviews) {
    const targets = rows.slice(0, MR_REVIEW_MAX);
    if (rows.length > MR_REVIEW_MAX) partial = true;
    await pool(targets, 6, async (r) => {
      const m = /^mr:(\d+)!(\d+)$/.exec(r.id);
      const review = m ? await mrReviews(a, Number(m[1]), Number(m[2])).catch(() => null) : null;
      if (!review) {
        partial = true;
        return;
      }
      r.values.reviewState = review.state;
      r.values.reviewed = review.state === 'approved' || review.state === 'reviewed' || review.state === 'requested_changes';
      r.values.approvedBy = review.approvedBy;
      r.values.myReview = review.mine;
      r.values.phase = mrPhase({ state: r.values.state as string | null, draft: r.values.draft === true, status: r.values.status as string | null, review: review.state });
    });
  }
  return { rows, partial };
}

/** The tags of one repository, newest first (GitLab's own search on the name, at most 100) */
export async function gitlabTags(a: GitlabAccess, p: Params): Promise<CockpitRow[]> {
  const origin = new URL(a.host.url).origin;
  const project = me(param(p, 'project'), a.connection.username);
  if (!project) throw new CockpitError('invalid', 'project');
  if (!isPath(project)) throw new CockpitError('invalid', 'path');
  const q = new URLSearchParams({ per_page: '100', order_by: 'updated', sort: 'desc' });
  const search = me(param(p, 'search'), a.connection.username);
  if (search) q.set('search', search.slice(0, 200));
  const data = await gitlabGet(a, `/projects/${enc(project)}/repository/tags?${q.toString().replace(/\+/g, '%20')}`);
  if (!Array.isArray(data)) throw new CockpitError('unreachable');
  const projectUrl = `${origin}/${encSegs(project)}`;
  return data.slice(0, 100).flatMap((raw): CockpitRow[] => {
    const t = obj(raw);
    const name = text(t?.name, 250);
    if (!t || !name) return [];
    const commit = obj(t.commit);
    const tagUrl = `${projectUrl}/-/tags/${enc(name)}`;
    const commitUrl = pageUrl(commit?.web_url, origin);
    const release = obj(t.release);
    return [
      {
        id: `tag:${project}:${name}`,
        url: tagUrl,
        ...linksOf([
          ['name', tagUrl],
          ['commit', commitUrl],
          ['sha', commitUrl],
          ['release', release ? `${projectUrl}/-/releases/${enc(name)}` : undefined],
        ]),
        values: {
          name,
          message: text(t.message),
          commit: text(commit?.title),
          sha: text(commit?.short_id, 40),
          author: text(commit?.author_name, 100),
          release: !!release,
          protected: t.protected === true,
          created: time(t.created_at) ?? time(commit?.created_at ?? commit?.committed_date),
        },
      },
    ];
  });
}

/** Container registry: at most this many repositories (images) and tag details */
const REGISTRY_REPOS = 20;
const REGISTRY_TAGS = 80;

/**
 * The image tags of a project's or group's container registry. GitLab lists repositories with their tag names; the
 * size and time of a tag need one request each, so at most `REGISTRY_TAGS` are read in detail (the result is
 * `partial` beyond).
 */
export async function gitlabRegistry(a: GitlabAccess, p: Params): Promise<{ rows: CockpitRow[]; partial: boolean }> {
  const origin = new URL(a.host.url).origin;
  const project = me(param(p, 'project'), a.connection.username);
  const group = me(param(p, 'group'), a.connection.username);
  if (!project && !group) throw new CockpitError('invalid', 'project');
  if ((project && !isPath(project)) || (group && !isPath(group))) throw new CockpitError('invalid', 'path');
  const base = project ? `/projects/${enc(project)}/registry/repositories` : `/groups/${enc(group)}/registry/repositories`;
  const data = await gitlabGet(a, `${base}?per_page=100&tags=true&tags_count=true`);
  if (!Array.isArray(data)) throw new CockpitError('unreachable');
  const imageQ = param(p, 'image').toLowerCase();
  const tagQ = param(p, 'tag').toLowerCase();
  let partial = false;
  const repos = data
    .map((raw) => obj(raw))
    .filter((r): r is Json => !!r && num(r.id) !== null && num(r.project_id) !== null)
    .filter((r) => !imageQ || (text(r.path, 300) ?? '').toLowerCase().includes(imageQ));
  if (repos.length > REGISTRY_REPOS) partial = true;
  const tags: { repo: Json; name: string }[] = [];
  for (const repo of repos.slice(0, REGISTRY_REPOS)) {
    const listed = Array.isArray(repo.tags) ? repo.tags : [];
    for (const t of listed) {
      const name = text(obj(t)?.name, 200);
      if (name && (!tagQ || name.toLowerCase().includes(tagQ))) tags.push({ repo, name });
    }
  }
  if (tags.length > REGISTRY_TAGS) partial = true;
  const rows = await pool(tags.slice(0, REGISTRY_TAGS), 6, async ({ repo, name }): Promise<CockpitRow | null> => {
    const projectId = num(repo.project_id)!;
    const repoId = num(repo.id)!;
    const detail = obj(await gitlabGet(a, `/projects/${projectId}/registry/repositories/${repoId}/tags/${enc(name)}`, 256 * 1024).catch(() => null));
    if (!detail) partial = true;
    const image = text(repo.path, 300) ?? text(repo.name, 200) ?? '';
    const size = num(detail?.total_size);
    const projectPath = image.includes('/') ? image.split('/').slice(0, -1).join('/') : image;
    const registryUrl = isPath(projectPath) ? `${origin}/${encSegs(projectPath)}/container_registry/${repoId}` : undefined;
    return {
      id: `image:${repoId}:${name}`,
      url: registryUrl,
      ...linksOf([
        ['image', registryUrl],
        ['tag', registryUrl],
      ]),
      values: {
        image,
        tag: name,
        location: text(detail?.location ?? obj((repo.tags as unknown[]).find((t) => obj(t)?.name === name))?.location, 400),
        digest: text(detail?.digest, 100),
        size: size === null ? null : Math.round((size / 1_048_576) * 10) / 10,
        created: time(detail?.created_at),
      },
    };
  });
  return { rows: rows.filter((r): r is CockpitRow => !!r), partial };
}

/** The packages of a project or group, newest first (at most 100) */
export async function gitlabPackages(a: GitlabAccess, p: Params): Promise<CockpitRow[]> {
  const origin = new URL(a.host.url).origin;
  const project = me(param(p, 'project'), a.connection.username);
  const group = me(param(p, 'group'), a.connection.username);
  if (!project && !group) throw new CockpitError('invalid', 'project');
  if ((project && !isPath(project)) || (group && !isPath(group))) throw new CockpitError('invalid', 'path');
  const q = new URLSearchParams({ per_page: '100', order_by: 'created_at', sort: 'desc' });
  const name = me(param(p, 'name'), a.connection.username);
  if (name) q.set('package_name', name.slice(0, 200));
  const type = param(p, 'type');
  if (type && type !== 'any' && /^[a-z_]{2,30}$/.test(type)) q.set('package_type', type);
  const base = project ? `/projects/${enc(project)}/packages` : `/groups/${enc(group)}/packages`;
  const data = await gitlabGet(a, `${base}?${q.toString().replace(/\+/g, '%20')}`);
  if (!Array.isArray(data)) throw new CockpitError('unreachable');
  return data.slice(0, 100).flatMap((raw): CockpitRow[] => {
    const pk = obj(raw);
    const id = num(pk?.id);
    const pkName = text(pk?.name, 250);
    if (!pk || id === null || !pkName) return [];
    const webPath = text(obj(pk._links)?.web_path, 500);
    const pkgUrl = webPath && webPath.startsWith('/') && !webPath.startsWith('//') ? pageUrl(`${origin}${webPath}`, origin) : undefined;
    const pipelines = Array.isArray(pk.pipelines) ? pk.pipelines : obj(pk.pipeline) ? [pk.pipeline] : [];
    const pipeline = obj(pipelines[0]);
    const pipelineId = num(pipeline?.id);
    const projectPath = text(pk.project_path, 300);
    return [
      {
        id: `package:${id}`,
        url: pkgUrl,
        ...linksOf([
          ['name', pkgUrl],
          ['version', pkgUrl],
          ['pipeline', pageUrl(pipeline?.web_url, origin)],
          ['project', projectPath && isPath(projectPath) ? `${origin}/${encSegs(projectPath)}` : undefined],
        ]),
        values: {
          name: pkName,
          version: text(pk.version, 120),
          type: text(pk.package_type, 40),
          status: text(pk.status, 40),
          project: projectPath ?? (project || null),
          tags: names(pk.tags, 'name'),
          pipeline: pipelineId === null ? null : `#${pipelineId}`,
          created: time(pk.created_at),
        },
      },
    ];
  });
}

/** The branches of one repository (GitLab's own search on the name, at most 100) */
export async function gitlabBranches(a: GitlabAccess, p: Params): Promise<CockpitRow[]> {
  const origin = new URL(a.host.url).origin;
  const project = me(param(p, 'project'), a.connection.username);
  if (!project) throw new CockpitError('invalid', 'project');
  if (!isPath(project)) throw new CockpitError('invalid', 'path');
  const q = new URLSearchParams({ per_page: '100' });
  const search = me(param(p, 'search'), a.connection.username);
  if (search) q.set('search', search.slice(0, 200));
  const data = await gitlabGet(a, `/projects/${enc(project)}/repository/branches?${q.toString().replace(/\+/g, '%20')}`);
  if (!Array.isArray(data)) throw new CockpitError('unreachable');
  return data.slice(0, 100).flatMap((raw): CockpitRow[] => {
    const b = obj(raw);
    const name = text(b?.name, 250);
    if (!b || !name) return [];
    const commit = obj(b.commit);
    const branchUrl = pageUrl(b.web_url, origin);
    const commitUrl = pageUrl(commit?.web_url, origin);
    return [
      {
        id: `branch:${project}:${name}`,
        url: branchUrl,
        ...linksOf([
          ['name', branchUrl],
          ['commit', commitUrl],
        ]),
        values: {
          name,
          default: b.default === true,
          protected: b.protected === true,
          merged: b.merged === true,
          commit: text(commit?.title),
          author: text(commit?.author_name, 100),
          updated: time(commit?.committed_date ?? commit?.created_at),
        },
      },
    ];
  });
}

/** A path's parent (`team/backend/api` → `team/backend`), null at the top */
const parentPath = (path: string | null): string | null => (path && path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null);

/** The repositories of a group (with its subgroups unless switched off), or the ones the user is a member of */
export async function gitlabProjects(a: GitlabAccess, p: Params): Promise<CockpitRow[]> {
  const origin = new URL(a.host.url).origin;
  const group = me(param(p, 'group'), a.connection.username);
  if (group && !isPath(group)) throw new CockpitError('invalid', 'path');
  const q = new URLSearchParams({ order_by: 'last_activity_at', sort: 'desc', per_page: '100' });
  if (group) q.set('include_subgroups', p.subgroups === false ? 'false' : 'true');
  else q.set('membership', 'true');
  const archived = param(p, 'archived') || 'no';
  if (archived === 'no') q.set('archived', 'false');
  else if (archived === 'yes') q.set('archived', 'true');
  const search = me(param(p, 'search'), a.connection.username);
  if (search) q.set('search', search.slice(0, 200));
  const data = await gitlabGet(a, `${group ? `/groups/${enc(group)}/projects` : '/projects'}?${q.toString().replace(/\+/g, '%20')}`, 4 * 1024 * 1024);
  if (!Array.isArray(data)) throw new CockpitError('unreachable');
  return data.slice(0, 100).flatMap((raw): CockpitRow[] => {
    const pr = obj(raw);
    const id = num(pr?.id);
    if (!pr || id === null) return [];
    const path = text(pr.path_with_namespace, 250);
    const ns = text(obj(pr.namespace)?.full_path, 250) ?? parentPath(path);
    const defaultBranch = text(pr.default_branch, 200);
    const prUrl = pageUrl(pr.web_url, origin);
    return [
      {
        id: `project:${id}`,
        url: prUrl,
        ...linksOf([
          ['name', prUrl],
          ['path', prUrl],
          ['namespace', ns && isPath(ns) ? `${origin}/${encSegs(ns)}` : undefined],
          ['defaultBranch', prUrl && defaultBranch ? `${prUrl}/-/tree/${enc(defaultBranch)}` : undefined],
        ]),
        values: {
          name: text(pr.name, 200),
          path,
          namespace: ns,
          description: text(pr.description),
          visibility: text(pr.visibility, 20),
          defaultBranch,
          topics: strings(pr.topics ?? pr.tag_list),
          archived: pr.archived === true,
          stars: num(pr.star_count),
          forks: num(pr.forks_count),
          openIssues: num(pr.open_issues_count),
          activity: time(pr.last_activity_at),
          created: time(pr.created_at),
        },
      },
    ];
  });
}

/** The subgroups of a group (direct ones or all levels), or the groups the user is a member of */
export async function gitlabGroups(a: GitlabAccess, p: Params): Promise<CockpitRow[]> {
  const origin = new URL(a.host.url).origin;
  const group = me(param(p, 'group'), a.connection.username);
  if (group && !isPath(group)) throw new CockpitError('invalid', 'path');
  const q = new URLSearchParams({ order_by: 'name', sort: 'asc', per_page: '100' });
  if (!group) q.set('min_access_level', '10');
  const search = me(param(p, 'search'), a.connection.username);
  if (search) q.set('search', search.slice(0, 200));
  const base = group ? `/groups/${enc(group)}/${p.descendants === true ? 'descendant_groups' : 'subgroups'}` : '/groups';
  const data = await gitlabGet(a, `${base}?${q.toString().replace(/\+/g, '%20')}`);
  if (!Array.isArray(data)) throw new CockpitError('unreachable');
  return data.slice(0, 100).flatMap((raw): CockpitRow[] => {
    const g = obj(raw);
    const id = num(g?.id);
    if (!g || id === null) return [];
    const path = text(g.full_path, 250);
    const parent = parentPath(path);
    const gUrl = pageUrl(g.web_url, origin);
    return [
      {
        id: `group:${id}`,
        url: gUrl,
        ...linksOf([
          ['name', gUrl],
          ['path', gUrl],
          ['parent', parent && isPath(parent) ? `${origin}/groups/${encSegs(parent)}` : undefined],
        ]),
        values: {
          name: text(g.name, 200),
          path,
          parent,
          description: text(g.description),
          visibility: text(g.visibility, 20),
          created: time(g.created_at),
        },
      },
    ];
  });
}

/** Branch and tag names as Git allows them (no `..`, no leading dash, no `.lock` at the end) */
const isRef = (s: string) => /^[A-Za-z0-9_][A-Za-z0-9_./+-]{0,199}$/.test(s) && !s.includes('..') && !s.includes('//') && !s.endsWith('.lock') && !s.endsWith('/');
const PICKED = /\(cherry picked from commit ([0-9a-f]{7,40})\)/gi;
/** Titles compared without case, spacing and a trailing "(#123)" or "[skip ci]" */
const sameTitle = (t: string) => t.toLowerCase().replace(/\s*(\(#\d+\)|\[[^\]]*\])\s*$/g, '').replace(/\s+/g, ' ').trim();
const COMMIT_PAGES = 10;

interface Commit {
  sha: string;
  title: string;
  message: string;
  json: Json;
}

/** The commits of a revision range `a..b` (in b, not in a), newest first; `full` false when it has more than fits */
async function commitRange(a: GitlabAccess, project: string, from: string, to: string): Promise<{ commits: Commit[]; full: boolean }> {
  const commits: Commit[] = [];
  // The fetcher refuses ".." in a request; in the query the range's dots are encoded
  const range = `${enc(from)}..${enc(to)}`.replace(/\./g, '%2E');
  for (let page = 1; page <= COMMIT_PAGES; page++) {
    const data = await gitlabGet(a, `/projects/${enc(project)}/repository/commits?ref_name=${range}&per_page=100&page=${page}`, 4 * 1024 * 1024);
    if (!Array.isArray(data)) throw new CockpitError('unreachable');
    for (const raw of data) {
      const c = obj(raw);
      const sha = typeof c?.id === 'string' && /^[0-9a-f]{40,64}$/.test(c.id) ? c.id : null;
      if (!c || !sha) continue;
      commits.push({ sha, title: text(c.title) ?? '', message: typeof c.message === 'string' ? c.message.slice(0, 20_000) : '', json: c });
    }
    if (data.length < 100) return { commits, full: true };
  }
  return { commits, full: false };
}

/**
 * Commits of `from` that `to` lacks (`to..from`). With `cherryPicks: match` (the default) a commit counts as
 * contained when the target has a commit that names it in "(cherry picked from commit …)", that was picked from the
 * same commit, or that has the same title; merge commits only count with `merges`.
 */
export async function gitlabCompare(a: GitlabAccess, p: Params): Promise<{ rows: CockpitRow[]; partial: boolean }> {
  const project = me(param(p, 'project'), a.connection.username);
  // A chain compares each ref with the next (10.99 → 10.100 → main); rows carry their pair in `from` and `to`
  const chain = chainRefs(p.chain);
  if (chain.length >= 2) {
    if (!project) throw new CockpitError('invalid', 'compare');
    if (!isPath(project) || !chain.every(isRef)) throw new CockpitError('invalid', 'path');
    const pairs = await pool(
      chain.slice(0, -1).map((from, i) => [from, chain[i + 1]] as const),
      3,
      ([from, to]) => comparePair(a, p, project, from, to, true)
    );
    return { rows: pairs.flatMap((x) => x.rows), partial: pairs.some((x) => x.partial) };
  }
  const from = param(p, 'from');
  const to = param(p, 'to');
  if (!project || !from || !to) throw new CockpitError('invalid', 'compare');
  if (!isPath(project) || !isRef(from) || !isRef(to)) throw new CockpitError('invalid', 'path');
  return comparePair(a, p, project, from, to);
}

async function comparePair(a: GitlabAccess, p: Params, project: string, from: string, to: string, inChain = false): Promise<{ rows: CockpitRow[]; partial: boolean }> {
  const origin = new URL(a.host.url).origin;
  const missing = await commitRange(a, project, to, from);
  let partial = !missing.full;
  let candidates = missing.commits;
  if (p.merges !== true) candidates = candidates.filter((c) => !(Array.isArray(c.json.parent_ids) && c.json.parent_ids.length > 1));
  if (param(p, 'cherryPicks') !== 'strict' && candidates.length) {
    const target = await commitRange(a, project, from, to);
    if (!target.full) partial = true;
    const shas = new Set<string>();
    const titles = new Set<string>();
    for (const c of target.commits) {
      shas.add(c.sha);
      if (sameTitle(c.title)) titles.add(sameTitle(c.title));
      for (const m of c.message.matchAll(PICKED)) shas.add(m[1].toLowerCase());
    }
    const known = (sha: string) => shas.has(sha) || [...shas].some((s) => s.length < 40 && sha.startsWith(s));
    candidates = candidates.filter((c) => {
      if (known(c.sha) || (sameTitle(c.title) && titles.has(sameTitle(c.title)))) return false;
      // Both sides picked the same commit
      for (const m of c.message.matchAll(PICKED)) if (known(m[1].toLowerCase())) return false;
      return true;
    });
  }
  const rows = candidates.map((c): CockpitRow => {
    const short = text(c.json.short_id, 20) ?? c.sha.slice(0, 8);
    const cUrl = pageUrl(c.json.web_url, origin);
    return {
      // Ids of a single pair stay as they were (watches compare them); a chain may list one commit for two pairs
      id: inChain ? `commit:${project}:${from}..${to}:${c.sha}` : `commit:${project}:${c.sha}`,
      url: cUrl,
      ...linksOf([
        ['sha', cUrl],
        ['title', cUrl],
        ['project', `${origin}/${encSegs(project)}`],
      ]),
      values: {
        sha: short,
        title: c.title,
        author: text(c.json.author_name, 100),
        project,
        jira: JIRA_KEY.exec(c.title)?.[1] ?? null,
        merge: Array.isArray(c.json.parent_ids) && c.json.parent_ids.length > 1,
        created: time(c.json.created_at),
        from,
        to,
      },
    };
  });
  return { rows, partial };
}

/** Runs `fn` over `items` with at most `n` at a time */
export async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

/**
 * Recent CI jobs across repositories. GitLab has no endpoint over all projects, so the projects come first (the
 * listed ones, a group's, or the user's recently active ones), then the recent jobs of each. Returns all statuses
 * so widgets can show status tables, heatmaps of recent runs, or filter down to failed jobs.
 */
export async function gitlabJobs(a: GitlabAccess, p: Params, now = Date.now()): Promise<{ rows: CockpitRow[]; partial: boolean }> {
  const origin = new URL(a.host.url).origin;
  const since = now - (SPAN_HOURS[param(p, 'since')] ?? 24) * 3_600_000;
  const maxProjects = Math.min(50, Math.max(1, Number(p.maxProjects) || 20));
  const wanted = list(p, 'projects').map((s) => me(s, a.connection.username)).filter(isPath).slice(0, maxProjects);
  const group = me(param(p, 'group'), a.connection.username);
  if (group && !isPath(group)) throw new CockpitError('invalid', 'path');

  let projects: { id: string; path: string }[];
  if (wanted.length) projects = wanted.map((path) => ({ id: enc(path), path }));
  else {
    const q = new URLSearchParams({ archived: 'false', order_by: 'last_activity_at', sort: 'desc', per_page: String(maxProjects), simple: 'true', last_activity_after: new Date(since).toISOString() });
    if (group) q.set('include_subgroups', 'true');
    else q.set('membership', 'true');
    const data = await gitlabGet(a, `${group ? `/groups/${enc(group)}/projects` : '/projects'}?${q}`);
    if (!Array.isArray(data)) throw new CockpitError('unreachable');
    projects = data.flatMap((raw) => {
      const pr = obj(raw);
      const id = num(pr?.id);
      const path = text(pr?.path_with_namespace, 250);
      return id !== null && path ? [{ id: String(id), path }] : [];
    });
  }

  const nameFilter = param(p, 'name').toLowerCase();
  const ref = param(p, 'ref');
  const latestOnly = p.latestOnly === true;
  const withAllowed = p.allowFailure === true;
  let failedProjects = 0;
  const perProject = await pool(projects, 5, async (project) => {
    let data: unknown;
    try {
      data = await gitlabGet(a, `/projects/${project.id}/jobs?per_page=100`, 4 * 1024 * 1024);
    } catch (err) {
      // A project without CI or without access to its jobs is left out; the others still show
      failedProjects++;
      if (err instanceof CockpitError && err.problem === 'upstream_limit') throw err;
      return [];
    }
    if (!Array.isArray(data)) return [];
    const picked = new Map<string, Json>();
    for (const raw of data) {
      const job = obj(raw);
      if (!job) continue;
      const finished = time(job.finished_at) ?? time(job.created_at);
      if (finished === null || finished < since) continue;
      const name = text(job.name, 200) ?? '';
      const jobRef = text(job.ref, 200) ?? '';
      if (nameFilter && !name.toLowerCase().includes(nameFilter)) continue;
      if (ref && jobRef !== ref) continue;
      const key = `${jobRef}\n${name}`;
      // The list is newest first: the first job of a key is its latest run
      if (!picked.has(key)) picked.set(key, job);
      else if (!latestOnly) picked.set(`${key}\n${String(job.id)}`, job);
    }
    const projUrl = `${origin}/${encSegs(project.path)}`;
    return [...picked.values()].flatMap((job): CockpitRow[] => {
      if (job.status === 'failed' && job.allow_failure === true && !withAllowed) return [];
      const id = num(job.id);
      if (id === null) return [];
      const pipeline = num(obj(job.pipeline)?.id);
      const jobUrl = pageUrl(job.web_url, origin);
      const jobRef = text(job.ref, 200);
      return [
        {
          id: `job:${project.path}:${id}`,
          url: jobUrl,
          ...linksOf([
            ['name', jobUrl],
            ['project', projUrl],
            ['pipeline', pipeline === null ? undefined : `${projUrl}/-/pipelines/${pipeline}`],
            ['ref', jobRef ? `${projUrl}/-/tree/${enc(jobRef)}` : undefined],
          ]),
          values: {
            name: text(job.name, 200),
            stage: text(job.stage, 100),
            project: project.path,
            ref: jobRef,
            status: text(job.status, 40) ?? 'unknown',
            reason: text(job.failure_reason, 100),
            user: text(obj(job.user)?.username, 100),
            commit: text(obj(job.commit)?.title, 200),
            pipeline: pipeline === null ? null : `#${pipeline}`,
            allowFailure: job.allow_failure === true,
            duration: num(job.duration) === null ? null : Math.round(num(job.duration)!),
            finished: time(job.finished_at) ?? time(job.created_at),
          },
        },
      ];
    });
  });
  return { rows: perProject.flat(), partial: failedProjects > 0 && failedProjects < projects.length };
}

export const gitlabFailedJobs = gitlabJobs;

const TICKET_SPAN_DAYS: Record<string, number> = { '30d': 30, '90d': 90, '180d': 180, '365d': 365 };
const TICKET_MR_PAGES = 5;
const TICKET_MAX_SCOPES = 20;

/** One merge request as the ticket view keeps it */
function ticketMr(raw: unknown, origin: string, fallbackProject: string): TicketMergeRequest | null {
  const mr = obj(raw);
  const iid = num(mr?.iid);
  const projectId = num(mr?.project_id);
  if (!mr || iid === null || projectId === null) return null;
  const ref = text(obj(mr.references)?.full, 300) ?? '';
  const project = ref.includes('!') ? ref.slice(0, ref.lastIndexOf('!')) : fallbackProject;
  return {
    id: `mr:${projectId}!${iid}`,
    url: pageUrl(mr.web_url, origin),
    ref: `!${iid}`,
    project,
    title: text(mr.title) ?? '',
    branch: text(mr.source_branch, 200) ?? '',
    target: text(mr.target_branch, 200) ?? '',
    state: text(mr.state, 20) ?? 'opened',
    draft: mr.draft === true || mr.work_in_progress === true,
    conflicts: mr.has_conflicts === true,
    author: text(obj(mr.author)?.username, 100),
    created: time(mr.created_at),
    updated: time(mr.updated_at),
    merged: time(mr.merged_at),
  };
}

/**
 * The branches of the repositories that carry a ticket's key (GitLab's `search` finds the key in any case, the name
 * is then checked like a merge request's branch). Newest commit first; a repository that cannot be read is left out.
 */
export async function gitlabTicketBranches(a: GitlabAccess, repos: readonly string[], key: string): Promise<{ branches: TicketBranch[]; partial: boolean }> {
  const origin = new URL(a.host.url).origin;
  const paths = [...new Set(repos.map((r) => trimChar(r.trim(), '/')).filter(isPath))].slice(0, 20);
  let partial = false;
  const perRepo = await pool(paths, 4, async (path): Promise<TicketBranch[]> => {
    try {
      const q = new URLSearchParams({ search: key, per_page: '50' });
      const data = await gitlabGet(a, `/projects/${enc(path)}/repository/branches?${q}`);
      if (!Array.isArray(data)) return [];
      return data.slice(0, 50).flatMap((raw): TicketBranch[] => {
        const b = obj(raw);
        const name = text(b?.name, 250);
        if (!b || !name || !mentionsTicket(name, key)) return [];
        const commit = obj(b.commit);
        const url = pageUrl(b.web_url, origin);
        return [{ project: path, name, ...(url ? { url } : {}), updated: time(commit?.committed_date), author: text(commit?.author_name, 100), commit: text(commit?.title, 200), hasMr: false }];
      });
    } catch (err) {
      if (problemOf(err).problem === 'upstream_limit') throw err;
      partial = true;
      return [];
    }
  });
  return { branches: perRepo.flat().sort((x, y) => (y.updated ?? 0) - (x.updated ?? 0)), partial };
}

/** Requests for release branches per read: repositories × releases */
const RELEASE_BRANCH_CALLS = 60;

/**
 * The branches of the repositories that fit a release pattern for one of the versions: GitLab is asked once per
 * repository and version for branches containing the version (`search`), the names are then tested against the
 * patterns. At most `RELEASE_BRANCH_CALLS` requests; a repository that cannot be read is left out (`partial`).
 */
export async function gitlabReleaseBranches(
  a: GitlabAccess,
  repos: readonly string[],
  versions: readonly string[],
  patterns: readonly string[]
): Promise<{ branches: string[]; partial: boolean }> {
  const paths = [...new Set(repos.map((r) => trimChar(r.trim(), '/')).filter(isPath))];
  const vs = [...new Set(versions.map((v) => v.trim()).filter((v) => v && v.length <= 100))];
  const pairs = paths.flatMap((path) => vs.map((version) => ({ path, version })));
  let partial = pairs.length > RELEASE_BRANCH_CALLS;
  const found = new Set<string>();
  await pool(pairs.slice(0, RELEASE_BRANCH_CALLS), 4, async ({ path, version }) => {
    try {
      const q = new URLSearchParams({ search: version, per_page: '100' });
      const data = await gitlabGet(a, `/projects/${enc(path)}/repository/branches?${q.toString().replace(/\+/g, '%20')}`);
      if (!Array.isArray(data)) return;
      const matchers = patterns.map((p) => releaseBranchMatcher(p, version));
      for (const raw of data.slice(0, 100)) {
        const name = text(obj(raw)?.name, 250);
        if (name && matchers.some((m) => m(name))) found.add(name);
      }
    } catch (err) {
      if (problemOf(err).problem === 'upstream_limit') throw err;
      partial = true;
    }
  });
  return { branches: [...found], partial };
}

/** Rows of merge requests that name no ticket (`gitlab.unlinked`), newest first */
export async function gitlabUnlinkedMergeRequests(a: GitlabAccess, p: Params, now = Date.now()): Promise<{ rows: CockpitRow[]; partial: boolean }> {
  const { mrs, partial } = await gitlabTicketMergeRequests(a, p, now);
  const state = param(p, 'state') || 'opened';
  const keys = list(p, 'keys');
  const rows = mrs
    .filter((m) => (state === 'all' || m.state === state) && !namesAnyTicket(m, keys))
    .sort((x, y) => (y.updated ?? 0) - (x.updated ?? 0))
    .slice(0, 200)
    .map(
      (m): CockpitRow => ({
        id: m.id,
        ...(m.url ? { url: m.url } : {}),
        values: {
          iid: `${m.project}${m.ref}`,
          title: m.title,
          project: m.project,
          author: m.author,
          state: m.state,
          draft: m.draft,
          conflicts: m.conflicts,
          branch: m.branch,
          target: m.target,
          created: m.created,
          updated: m.updated,
          merged: m.merged,
        },
      })
    );
  return { rows, partial };
}

/**
 * The merge requests (all states) of the listed repositories and groups, updated within the period, at most
 * `TICKET_MR_PAGES` pages of 100 each. A scope that cannot be read is left out and makes the result `partial`;
 * when none can be read the error of the first one is raised.
 */
export async function gitlabTicketMergeRequests(a: GitlabAccess, p: Params, now = Date.now()): Promise<{ mrs: TicketMergeRequest[]; partial: boolean }> {
  const origin = new URL(a.host.url).origin;
  const resolve = (key: string) => list(p, key).map((s) => trimChar(me(s, a.connection.username).trim(), '/'));
  const projects = resolve('projects');
  const groups = resolve('groups');
  if (![...projects, ...groups].length) throw new CockpitError('invalid', 'scope');
  if ([...projects, ...groups].some((s) => !isPath(s))) throw new CockpitError('invalid', 'path');
  const scopes = [...new Set(projects)].map((path) => ({ base: `/projects/${enc(path)}/merge_requests`, path })).concat([...new Set(groups)].map((path) => ({ base: `/groups/${enc(path)}/merge_requests`, path })));
  const since = new Date(now - (TICKET_SPAN_DAYS[param(p, 'since')] ?? 90) * 86_400_000).toISOString();
  let partial = scopes.length > TICKET_MAX_SCOPES;
  let failed = 0;
  let firstError: CockpitError | null = null;
  const perScope = await pool(scopes.slice(0, TICKET_MAX_SCOPES), 4, async (scope) => {
    const out: TicketMergeRequest[] = [];
    try {
      for (let page = 1; page <= TICKET_MR_PAGES; page++) {
        const q = new URLSearchParams({ state: 'all', scope: 'all', updated_after: since, order_by: 'updated_at', sort: 'desc', per_page: '100', page: String(page) });
        const data = await gitlabGet(a, `${scope.base}?${q}`, 4 * 1024 * 1024);
        if (!Array.isArray(data)) throw new CockpitError('unreachable');
        for (const raw of data) {
          const mr = ticketMr(raw, origin, scope.path);
          if (mr) out.push(mr);
        }
        if (data.length < 100) return out;
      }
      partial = true;
    } catch (err) {
      const e = problemOf(err);
      if (e.problem === 'upstream_limit') throw e;
      failed++;
      firstError ??= e;
    }
    return out;
  });
  if (failed && failed === Math.min(scopes.length, TICKET_MAX_SCOPES)) throw firstError ?? new CockpitError('unreachable');
  const seen = new Set<string>();
  const mrs = perScope.flat().filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  return { mrs, partial: partial || failed > 0 };
}

// ------------------------------------------------------------------ Jira

const JIRA_FIELDS = ['summary', 'status', 'issuetype', 'priority', 'assignee', 'reporter', 'project', 'parent', 'labels', 'duedate', 'created', 'updated', 'resolutiondate', 'fixVersions'];

/** The names of an issue's fix versions, and those of them not released yet */
function fixVersionsOf(raw: unknown): { all: string[]; unreleased: string[] } {
  const all: string[] = [];
  const unreleased: string[] = [];
  for (const v of Array.isArray(raw) ? raw.slice(0, 20) : []) {
    const o = obj(v);
    const name = text(o?.name, 100);
    if (!name || all.includes(name)) continue;
    all.push(name);
    if (o?.released !== true && o?.archived !== true) unreleased.push(name);
  }
  return { all, unreleased };
}
const MAX_JIRA_RESPONSE = 8 * 1024 * 1024;

/** Jira's REST API: v3 with the enhanced search on Cloud, v2 on Data Center/Server */
export class JiraClient {
  private readonly base: string;
  private readonly auth: string;

  constructor(
    private readonly conn: Pick<JiraConnection, 'url' | 'kind' | 'email' | 'token'>,
    private readonly transport: HttpTransport
  ) {
    this.base = conn.url.replace(/\/+$/, '');
    this.auth = conn.kind === 'cloud' ? `Basic ${Buffer.from(`${conn.email}:${conn.token}`).toString('base64')}` : `Bearer ${conn.token}`;
  }

  private get api(): string {
    return `${this.base}/rest/api/${this.conn.kind === 'cloud' ? '3' : '2'}`;
  }

  private async call(method: 'GET' | 'POST', url: string, body?: unknown): Promise<unknown> {
    const res = await this.transport({
      method,
      url: new URL(url),
      headers: { Authorization: this.auth, Accept: 'application/json', 'User-Agent': 'Kladde', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: Buffer.from(JSON.stringify(body)) } : {}),
    }).catch(() => {
      throw new CockpitError('unreachable');
    });
    if (res.status === 401 || res.status === 403) throw new CockpitError('no_access');
    if (res.status === 429) throw new CockpitError('upstream_limit');
    if (res.status === 400) {
      // A JQL error: Jira's message helps fixing the query (plain text, bounded)
      let detail = '';
      try {
        const e = obj(JSON.parse(res.body.toString('utf8')));
        detail = (Array.isArray(e?.errorMessages) ? e!.errorMessages : []).map((m) => text(m, 200)).filter(Boolean).join(' ');
      } catch {
        /* no JSON */
      }
      throw new CockpitError('invalid', detail);
    }
    if (res.status === 404) throw new CockpitError('not_found');
    if (res.status < 200 || res.status >= 300 || res.body.length > MAX_JIRA_RESPONSE) throw new CockpitError('unreachable');
    try {
      return JSON.parse(res.body.toString('utf8'));
    } catch {
      throw new CockpitError('unreachable');
    }
  }

  async myself(): Promise<{ accountName: string; accountId: string }> {
    const me = obj(await this.call('GET', `${this.api}/myself`));
    const accountId = text(me?.accountId, 200) ?? text(me?.name, 200) ?? text(me?.key, 200);
    if (!me || !accountId) throw new CockpitError('no_access');
    return { accountName: text(me.displayName, 200) ?? accountId, accountId };
  }

  /** An issue's description as Markdown ('' without one); Cloud sends a document, Data Center wiki markup */
  async description(key: string): Promise<string> {
    const data = obj(await this.call('GET', `${this.api}/issue/${enc(key)}?fields=description`));
    const d = obj(data?.fields)?.description;
    return typeof d === 'string' ? jiraWikiToMarkdown(d) : adfToMarkdown(d);
  }

  async search(jql: string, max = 100): Promise<CockpitRow[]> {
    const body = { jql, maxResults: Math.min(100, max), fields: JIRA_FIELDS };
    const data = obj(await this.call('POST', this.conn.kind === 'cloud' ? `${this.api}/search/jql` : `${this.api}/search`, body));
    const issues = Array.isArray(data?.issues) ? data!.issues : [];
    const origin = new URL(this.base).origin;
    return issues.slice(0, 100).flatMap((raw): CockpitRow[] => {
      const issue = obj(raw);
      const key = text(issue?.key, 40);
      if (!issue || !key || !/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return [];
      const f = obj(issue.fields) ?? {};
      const status = obj(f.status);
      const cat = text(obj(status?.statusCategory)?.key, 40);
      const due = typeof f.duedate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f.duedate) ? Date.parse(`${f.duedate}T00:00:00Z`) : null;
      const basePath = `${origin}${new URL(this.base).pathname.replace(/\/+$/, '')}`;
      const issueUrl = `${basePath}/browse/${enc(key)}`;
      const projectKey = text(obj(f.project)?.key, 40);
      const parentKey = text(obj(f.parent)?.key, 40);
      const versions = fixVersionsOf(f.fixVersions);
      return [
        {
          id: `jira:${key}`,
          url: issueUrl,
          ...linksOf([
            ['key', issueUrl],
            ['title', issueUrl],
            ['project', projectKey ? `${basePath}/browse/${enc(projectKey)}` : undefined],
            ['parent', parentKey ? `${basePath}/browse/${enc(parentKey)}` : undefined],
          ]),
          values: {
            key,
            title: text(f.summary),
            status: text(status?.name, 80),
            category: cat === 'done' ? 'done' : cat === 'indeterminate' ? 'active' : cat === 'new' ? 'open' : cat,
            type: text(obj(f.issuetype)?.name, 80),
            priority: text(obj(f.priority)?.name, 80),
            assignee: text(obj(f.assignee)?.displayName, 100),
            reporter: text(obj(f.reporter)?.displayName, 100),
            project: projectKey,
            parent: parentKey,
            labels: strings(f.labels),
            due,
            fixVersions: versions.all,
            unreleased: versions.unreleased,
            created: time(f.created),
            updated: time(f.updated),
            resolved: time(f.resolutiondate),
          },
        },
      ];
    });
  }
}

// ------------------------------------------------------------------ Jenkins

const MAX_JENKINS_RESPONSE = 8 * 1024 * 1024;
const isSafeJenkinsPath = (s: string) => s.length <= 250 && !s.includes('..') && !s.includes('//') && !s.includes('?') && !s.includes('#') && !s.includes('\\');
const jenkinsJobSegments = (p: string): string =>
  p
    .split('/')
    .filter(Boolean)
    .map((seg) => `/job/${enc(seg)}`)
    .join('');

function jenkinsBuildStatus(building: unknown, result: unknown): string {
  if (building === true) return 'running';
  switch (typeof result === 'string' ? result.toUpperCase() : '') {
    case 'SUCCESS':
      return 'success';
    case 'FAILURE':
      return 'failed';
    case 'UNSTABLE':
      return 'unstable';
    case 'ABORTED':
      return 'aborted';
    case 'NOT_BUILT':
      return 'not_built';
    default:
      return 'pending';
  }
}

function jenkinsTrigger(actions: unknown): { user: string | null; userId: string | null } {
  if (!Array.isArray(actions)) return { user: null, userId: null };
  for (const act of actions) {
    const causes = obj(act)?.causes;
    if (!Array.isArray(causes)) continue;
    for (const c of causes) {
      const co = obj(c);
      const user = text(co?.userName, 100) ?? text(co?.shortDescription, 120);
      const userId = text(co?.userId, 100);
      if (user) return { user, userId };
    }
  }
  return { user: null, userId: null };
}

function jenkinsParameters(actions: unknown): string[] {
  if (!Array.isArray(actions)) return [];
  const out: string[] = [];
  for (const act of actions) {
    const params = obj(act)?.parameters;
    if (!Array.isArray(params)) continue;
    for (const p of params) {
      const po = obj(p);
      const name = text(po?.name, 80);
      if (!name) continue;
      const cls = typeof po?._class === 'string' ? po._class : '';
      // Jenkins only marks password/credential parameters by class; names like DB_PASSWORD or DEPLOY_TOKEN in a plain
      // string parameter are just as secret, so they are masked as well
      const secret = /password|credential|secret/i.test(cls) || /passw(or)?d|pwd|secret|token|api[_-]?key|private[_-]?key|credential/i.test(name);
      let val: string | null = null;
      if (secret) val = '***';
      else if (typeof po?.value === 'string' || typeof po?.value === 'number' || typeof po?.value === 'boolean') val = text(String(po.value), 120) ?? '';
      out.push(val !== null ? `${name}=${val}` : name);
      if (out.length >= 20) return out;
    }
  }
  return out;
}

function jenkinsChangeSummary(b: Json): string | null {
  const sets = Array.isArray(b.changeSets) ? b.changeSets : b.changeSet ? [b.changeSet] : [];
  for (const s of sets) {
    const items = obj(s)?.items;
    if (!Array.isArray(items)) continue;
    for (const it of items) {
      const msg = typeof obj(it)?.msg === 'string' ? (obj(it)!.msg as string).split(/\r?\n/)[0] : null;
      const clean = text(msg, 200);
      if (clean) return clean;
    }
  }
  return null;
}

export interface JenkinsJobBuilds {
  job: string;
  url?: string;
  builds: { number: number; timestamp: number; status: string; url?: string }[];
}

/** The first build that started at or after the merge: it took the merge in. `pending` while none ran yet */
export function buildAfter(job: JenkinsJobBuilds, merged: number): CockpitBuild {
  const b = job.builds.find((x) => x.timestamp >= merged);
  if (!b) return { status: 'pending', job: job.job, number: null, ...(job.url ? { url: job.url } : {}) };
  const url = b.url ?? job.url;
  return { status: b.status, job: job.job, number: b.number, ...(url ? { url } : {}) };
}

/** A Jenkins job path from a pattern: `{project}` the GitLab path, `{repo}` its last part, `{branch}` the target branch */
export const jenkinsJobFor = (pattern: string, project: string, branch: string): string =>
  pattern
    .split('{project}')
    .join(project)
    .split('{repo}')
    .join(project.split('/').pop() ?? project)
    .split('{branch}')
    .join(branch);

/** Jenkins REST API: HTTP Basic Auth (username + API token), `tree=` projection over folders/views/jobs */
export class JenkinsClient {
  private readonly base: string;
  private readonly origin: string;
  private readonly auth: string;

  constructor(
    private readonly conn: Pick<JenkinsConnection, 'url' | 'username' | 'token'>,
    private readonly transport: HttpTransport
  ) {
    this.base = trimChar(conn.url.trim(), '/');
    this.origin = new URL(this.base).origin;
    this.auth = `Basic ${Buffer.from(`${conn.username}:${conn.token}`).toString('base64')}`;
  }

  private async get(url: string, allowNotFound = false): Promise<{ status: number; data: unknown }> {
    const res = await this.transport({
      method: 'GET',
      url: new URL(url),
      headers: { Authorization: this.auth, Accept: 'application/json', 'User-Agent': 'Kladde' },
    }).catch(() => {
      throw new CockpitError('unreachable');
    });
    if (res.status === 401 || res.status === 403) throw new CockpitError('no_access');
    if (res.status === 429) throw new CockpitError('upstream_limit');
    if (res.status === 404) {
      if (allowNotFound) return { status: 404, data: null };
      throw new CockpitError('not_found');
    }
    if (res.status < 200 || res.status >= 300 || res.body.length > MAX_JENKINS_RESPONSE) throw new CockpitError('unreachable');
    try {
      return { status: res.status, data: JSON.parse(res.body.toString('utf8')) };
    } catch {
      throw new CockpitError('unreachable');
    }
  }

  async myself(): Promise<{ displayName: string }> {
    const meRes = await this.get(`${this.base}/me/api/json`, true);
    if (meRes.status !== 404) {
      const me = obj(meRes.data);
      const id = text(me?.id, 120);
      const full = text(me?.fullName, 120);
      if (!me || (!id && !full) || id === 'anonymous') throw new CockpitError('no_access');
      return { displayName: full ?? id ?? this.conn.username };
    }
    const whoRes = await this.get(`${this.base}/whoAmI/api/json`);
    const who = obj(whoRes.data);
    const name = text(who?.name, 120);
    if (!who || who.authenticated !== true || !name || name === 'anonymous') throw new CockpitError('no_access');
    return { displayName: name };
  }

  /**
   * The recent builds of one job (the last 50), oldest first; null when the job does not exist, so the next job
   * pattern can be tried. `buildAfter` picks the one that took a merge in.
   */
  async jobBuilds(jobPath: string): Promise<JenkinsJobBuilds | null> {
    const path = trimChar(jobPath.trim(), '/');
    if (!path || !isSafeJenkinsPath(path)) return null;
    const tree = 'fullName,url,builds[number,result,building,timestamp,url]{0,50}';
    const res = await this.get(`${this.base}${jenkinsJobSegments(path)}/api/json?tree=${enc(tree)}`, true);
    const job = res.status === 404 ? null : obj(res.data);
    if (!job) return null;
    const jobUrl = pageUrl(job.url, this.origin);
    const builds = (Array.isArray(job.builds) ? job.builds : [])
      .map(obj)
      .filter((b): b is Json => !!b && num(b.number) !== null && num(b.timestamp) !== null)
      .map((b) => ({ number: num(b.number)!, timestamp: num(b.timestamp)!, status: jenkinsBuildStatus(b.building, b.result), url: pageUrl(b.url, this.origin) }))
      .sort((x, y) => x.timestamp - y.timestamp);
    return { job: path, ...(jobUrl ? { url: jobUrl } : {}), builds };
  }

  async builds(p: Params): Promise<CockpitRow[]> {
    const folder = trimChar(param(p, 'folder'), '/');
    const view = param(p, 'view');
    const jobFilter = trimChar(param(p, 'job'), '/');
    if ((folder && !isSafeJenkinsPath(folder)) || (jobFilter && !isSafeJenkinsPath(jobFilter))) throw new CockpitError('invalid', 'path');
    if (view && (!isSafeJenkinsPath(view) || view.includes('/'))) throw new CockpitError('invalid', 'view');

    const perJob = Math.min(30, Math.max(1, Math.round(Number(p.perJob) || 10)));
    const latestOnly = p.latestOnly === true;
    const buildTree = 'number,result,building,timestamp,duration,url,displayName,actions[causes[userName,userId,shortDescription],parameters[name,value,_class]],changeSet[items[msg]],changeSets[items[msg]]';
    const jobLeaf = `name,fullName,url,builds[${buildTree}]{0,${perJob}}`;
    const tree = `name,fullName,url,builds[${buildTree}]{0,${perJob}},jobs[${jobLeaf},jobs[${jobLeaf},jobs[${jobLeaf}]]]`;

    let rootData: unknown = null;
    if (!folder && !view && jobFilter && jobFilter.includes('/')) {
      const direct = await this.get(`${this.base}${jenkinsJobSegments(jobFilter)}/api/json?tree=${enc(tree)}`, true);
      if (direct.status !== 404) rootData = direct.data;
    }
    if (!rootData) {
      const scopeUrl = `${this.base}${folder ? jenkinsJobSegments(folder) : ''}${view ? `/view/${enc(view)}` : ''}/api/json?tree=${enc(tree)}`;
      rootData = (await this.get(scopeUrl)).data;
    }

    const jobsList: { fullName: string; jobUrl?: string; builds: Json[] }[] = [];
    const seen = new Set<string>();
    const walk = (node: unknown, prefix: string, depth: number) => {
      if (depth > 4) return;
      const o = obj(node);
      if (!o) return;
      const name = text(o.name, 200) ?? '';
      const fullName = text(o.fullName, 250) ?? (prefix && name ? `${prefix}/${name}` : prefix || name);
      if (Array.isArray(o.builds) && fullName && !seen.has(fullName)) {
        seen.add(fullName);
        const builds = o.builds.map(obj).filter((b): b is Json => !!b && num(b.number) !== null);
        const jobUrl = pageUrl(o.url, this.origin) ?? pageUrl(`${this.base}${jenkinsJobSegments(fullName)}/`, this.origin);
        if (builds.length) jobsList.push({ fullName, jobUrl, builds });
      }
      if (Array.isArray(o.jobs)) {
        for (const child of o.jobs) walk(child, fullName, depth + 1);
      }
    };
    walk(rootData, folder, 0);

    const needle = jobFilter.toLowerCase();
    const matched = needle
      ? jobsList.filter((j) => {
          const low = j.fullName.toLowerCase();
          const leaf = (j.fullName.split('/').pop() ?? j.fullName).toLowerCase();
          return low === needle || low.includes(needle) || leaf.includes(needle);
        })
      : jobsList;

    const rows: CockpitRow[] = [];
    for (const j of matched.slice(0, 60)) {
      const sortedBuilds = [...j.builds].sort((a, b) => (num(b.timestamp) ?? 0) - (num(a.timestamp) ?? 0) || (num(b.number) ?? 0) - (num(a.number) ?? 0));
      const picked = latestOnly ? sortedBuilds.slice(0, 1) : sortedBuilds.slice(0, perJob);
      const slash = j.fullName.lastIndexOf('/');
      const parentFolder = slash > 0 ? j.fullName.slice(0, slash) : null;
      const folderUrl = parentFolder ? pageUrl(`${this.base}${jenkinsJobSegments(parentFolder)}`, this.origin) : undefined;
      for (const b of picked) {
        const bNum = num(b.number)!;
        const ts = num(b.timestamp);
        const durMs = num(b.duration);
        const building = b.building === true;
        const finished = ts !== null ? (!building && durMs !== null ? ts + durMs : ts) : null;
        const fallbackUrl = j.jobUrl ? `${trimChar(j.jobUrl, '/')}/${bNum}/` : `${this.base}${jenkinsJobSegments(j.fullName)}/${bNum}/`;
        const buildUrl = pageUrl(b.url, this.origin) ?? pageUrl(fallbackUrl, this.origin);
        const trigger = jenkinsTrigger(b.actions);
        rows.push({
          id: `jenkins:${j.fullName}#${bNum}`,
          url: buildUrl,
          ...linksOf([
            ['number', buildUrl],
            ['title', buildUrl],
            ['job', j.jobUrl],
            ['folder', folderUrl],
            ['triggeredBy', trigger.userId ? pageUrl(`${this.base}/user/${enc(trigger.userId)}/`, this.origin) : undefined],
          ]),
          values: {
            job: j.fullName,
            number: `#${bNum}`,
            title: text(b.displayName, 200) ?? `${j.fullName} #${bNum}`,
            status: jenkinsBuildStatus(building, b.result),
            folder: parentFolder,
            parameters: jenkinsParameters(b.actions),
            triggeredBy: trigger.user,
            commit: jenkinsChangeSummary(b),
            duration: durMs !== null && durMs >= 0 ? Math.round(durMs / 1000) : null,
            finished,
          },
        });
      }
    }
    return rows.sort((a, b) => (num(b.values.finished) ?? 0) - (num(a.values.finished) ?? 0));
  }
}
