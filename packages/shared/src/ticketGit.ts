/**
 * Tickets and merge requests (cockpit source `jira.git`): a merge request belongs to a ticket when its title or its
 * source branch names the ticket's key. Branches often carry the title next to the key (`feature/PAY-412-invoices`,
 * `pay-412_invoices`), so a key counts anywhere in the text as long as no letter or digit sticks to its front and no
 * digit to its end: `PAY-41` is not found in `PAY-412`, `AY-412` not in `PAY-412`. Case does not matter.
 */
import type { CockpitRelated, CockpitRelationMatch, CockpitRow, CockpitValue } from './cockpit.js';

export type TicketMatchMode = 'both' | 'title' | 'branch';
/** A merge request before it is tied to a ticket */
export type TicketMergeRequest = Omit<CockpitRelated, 'match'>;

const NUMBERS = /-(\d{1,7})(?!\d)/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` names the ticket `key` (see above) */
export function mentionsTicket(text: string, key: string): boolean {
  if (!text || !key) return false;
  return new RegExp(`(?<![A-Za-z0-9])${escapeRe(key)}(?!\\d)`, 'i').test(text);
}

/** How the merge request names the ticket: by its title first, then by its branch; null when it does not */
export function ticketMatch(key: string, mr: Pick<TicketMergeRequest, 'title' | 'branch'>, mode: TicketMatchMode = 'both'): CockpitRelationMatch | null {
  if (mode !== 'branch' && mentionsTicket(mr.title, key)) return 'title';
  if (mode !== 'title' && mentionsTicket(mr.branch, key)) return 'branch';
  return null;
}

const ORDER: Record<string, number> = { opened: 0, locked: 1, merged: 2, closed: 3 };
const DAY = 86_400_000;
const isOpen = (m: Pick<CockpitRelated, 'state'>) => m.state === 'opened' || m.state === 'locked';

/** What a ticket's merge requests add up to: `none`, `open` (one is open), `draft`, `merged` or `closed` */
export function gitStateOf(related: readonly CockpitRelated[]): string {
  if (!related.length) return 'none';
  const open = related.filter(isOpen);
  if (open.some((m) => !m.draft)) return 'open';
  if (open.length) return 'draft';
  return related.some((m) => m.state === 'merged') ? 'merged' : 'closed';
}

/** Worst first: a failed build after a merge outweighs a green one */
const BUILD_ORDER = ['failed', 'unstable', 'aborted', 'running', 'pending', 'success'];
const buildRank = (s: string) => {
  const i = BUILD_ORDER.indexOf(s);
  return i < 0 ? BUILD_ORDER.length : i;
};

/** The builds that took the ticket's merges in, summed up (null when none was looked at) */
export function buildStateOf(related: readonly CockpitRelated[]): string | null {
  const states = related.filter((m) => m.state === 'merged' && m.build).map((m) => m.build!.status);
  if (!states.length) return null;
  return states.reduce((worst, s) => (buildRank(s) < buildRank(worst) ? s : worst));
}

export interface RelateOptions {
  mode?: TicketMatchMode;
  /** Branch names of a Jira release, `{version}` stands for its name */
  releaseBranches?: readonly string[];
  /** Branches an unreleased version is developed on */
  mainline?: readonly string[];
  /** Days without activity after which an open merge request counts as stale */
  staleAfter?: number;
  /** Branches read from GitLab (release branches); the merge requests' targets count as known too */
  knownBranches?: readonly string[];
  now?: number;
}

export const DEFAULT_RELEASE_BRANCHES = ['{version}', 'release/{version}', 'release-{version}'];
export const DEFAULT_MAINLINE = ['main', 'master', 'develop'];

/**
 * What stands out about a ticket, the most urgent first: finished in Jira with a merge request still open, missing in
 * one of its releases, a merge request with conflicts, all merged but the ticket still open, a stale merge request,
 * finished without any merge request. A ticket gets the first that applies (`hygiene`), or null.
 */
export const HYGIENE = ['done_open_mr', 'missing_release', 'conflicts', 'merged_not_done', 'stale', 'done_no_mr'] as const;
export type TicketHygiene = (typeof HYGIENE)[number];

const lower = (s: string) => s.toLowerCase();

/**
 * A release branch pattern as a test for branch names: `{version}` is the release's name, `*` any text (also none);
 * case does not matter. `release/{version}*` finds `release/10.101` and `release/10.101-hotfix`, but not
 * `release/10.1010` or `release/10.101.2`: no further version digits may follow the version.
 */
export function releaseBranchMatcher(pattern: string, version: string): (branch: string) => boolean {
  const part = (s: string) => escapeRe(s).replace(/\\\*/g, '.*');
  // No further version digits after the version: `release/{version}*` for 10.1 is not `release/10.10` or `release/10.1.5`
  const re = new RegExp(`^${pattern.split('{version}').map(part).join(`${escapeRe(version)}(?!\\.?\\d)`)}$`, 'i');
  return (branch) => re.test(branch);
}

/** The branch name a pattern gives for a version when no branch of it is known (`*` left out) */
export const releaseBranchName = (pattern: string, version: string): string => pattern.split('{version}').join(version).replace(/\*/g, '');

/** Whether a pattern can match many branches (`*`) */
const isWild = (pattern: string) => pattern.includes('*');

/**
 * Which releases (Jira fix versions) of a ticket its merges reached. A version is covered when a merge request went
 * into a branch that fits one of the release patterns, or, while it is not released yet, into the mainline.
 * `expectedIn` names a branch per version: the one it went into, else a branch of `knownBranches` (read from GitLab,
 * and the targets of all merge requests) that fits a pattern (the first pattern's first), else the first pattern's
 * name. Only checked when `check` says so (something merged or the ticket finished); before, nothing is missing yet.
 * A version an open merge request is heading for (`openTargets`) is not missing either: it is on its way.
 */
export function releaseCoverage(
  versions: readonly string[],
  unreleased: readonly string[],
  mergedInto: readonly string[],
  knownBranches: ReadonlySet<string>,
  opts: { releaseBranches?: readonly string[]; mainline?: readonly string[]; check: boolean; openTargets?: readonly string[] }
): { expectedIn: string[]; missingIn: string[] } {
  const patterns = opts.releaseBranches?.length ? opts.releaseBranches : DEFAULT_RELEASE_BRANCHES;
  const mainline = new Set((opts.mainline?.length ? opts.mainline : DEFAULT_MAINLINE).map(lower));
  const pending = opts.openTargets ?? [];
  const open = new Set(unreleased.map(lower));
  const known = [...knownBranches].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const expectedIn: string[] = [];
  const missingIn: string[] = [];
  for (const v of versions) {
    const matchers = patterns.map((p) => releaseBranchMatcher(p, v));
    const fits = (b: string) => matchers.some((m) => m(b));
    const hit = mergedInto.find(fits);
    const existing = matchers.map((m) => known.find(m)).find((b) => b !== undefined);
    const branch = hit ?? existing ?? releaseBranchName(patterns.find((p) => !isWild(p)) ?? patterns[0], v);
    if (!expectedIn.includes(branch)) expectedIn.push(branch);
    const unreleasedHere = open.has(lower(v));
    const covered = !!hit || (unreleasedHere && mergedInto.some((b) => mainline.has(lower(b))));
    // On its way: an open merge request goes into a release branch (or, unreleased, into the mainline)
    const onItsWay = pending.some(fits) || (unreleasedHere && pending.some((b) => mainline.has(lower(b))));
    if (opts.check && !covered && !onItsWay) missingIn.push(v);
  }
  return { expectedIn, missingIn };
}

const stringsOf = (v: CockpitValue | undefined): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []);
const numOf = (v: CockpitValue | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const seconds = (ms: number | null): number | null => (ms === null || ms < 0 ? null : Math.round(ms / 1000));
const latest = (xs: (number | null)[]): number | null => xs.reduce<number | null>((max, x) => (x !== null && (max === null || x > max) ? x : max), null);
const earliest = (xs: (number | null)[]): number | null => xs.reduce<number | null>((min, x) => (x !== null && (min === null || x < min) ? x : min), null);

/**
 * The ticket rows with their merge requests (`related`) and the values the widget shows about them: how many, which
 * branches they went into, which repositories, which releases they reached, how long they took and what stands out.
 * Merge requests are indexed by the numbers in their texts, so each ticket only looks at the few that can name it.
 */
export function relateTickets(tickets: readonly CockpitRow[], mrs: readonly TicketMergeRequest[], options: RelateOptions | TicketMatchMode = {}): CockpitRow[] {
  const opts: RelateOptions = typeof options === 'string' ? { mode: options } : options;
  const mode = opts.mode ?? 'both';
  const now = opts.now ?? Date.now();
  const staleAfter = Math.max(1, opts.staleAfter ?? 7);
  const knownTargets = new Set([...mrs.map((m) => m.target), ...(opts.knownBranches ?? [])].filter(Boolean));
  const byNumber = new Map<string, TicketMergeRequest[]>();
  for (const mr of mrs) {
    const text = `${mode !== 'branch' ? mr.title : ''} ${mode !== 'title' ? mr.branch : ''}`;
    const seen = new Set<string>();
    for (const m of text.matchAll(NUMBERS)) {
      const n = String(Number(m[1]));
      if (seen.has(n)) continue;
      seen.add(n);
      const list = byNumber.get(n);
      if (list) list.push(mr);
      else byNumber.set(n, [mr]);
    }
  }
  return tickets.map((row) => {
    const key = typeof row.values.key === 'string' ? row.values.key : '';
    const number = /-(\d+)$/.exec(key)?.[1];
    const candidates = number ? (byNumber.get(String(Number(number))) ?? []) : [];
    const seen = new Set<string>();
    const related: CockpitRelated[] = [];
    for (const mr of candidates) {
      if (seen.has(mr.id)) continue;
      const match = ticketMatch(key, mr, mode);
      if (!match) continue;
      seen.add(mr.id);
      related.push({ ...mr, match });
    }
    related.sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || (b.updated ?? 0) - (a.updated ?? 0) || (a.id < b.id ? -1 : 1));
    const merged = related.filter((m) => m.state === 'merged');
    const open = related.filter(isOpen);
    const targets = new Map<string, number>();
    for (const m of merged) if (m.target) targets.set(m.target, (targets.get(m.target) ?? 0) + 1);
    const lastMerge = latest(merged.map((m) => m.merged));
    const firstMr = earliest(related.map((m) => m.created));
    const mergedInto = [...targets.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([t]) => t).slice(0, 20);
    const gitState = gitStateOf(related);
    const done = row.values.category === 'done';
    const { expectedIn, missingIn } = releaseCoverage(stringsOf(row.values.fixVersions), stringsOf(row.values.unreleased), mergedInto, knownTargets, {
      releaseBranches: opts.releaseBranches,
      mainline: opts.mainline,
      check: merged.length > 0 || (done && related.length > 0),
      openTargets: open.map((m) => m.target),
    });
    const lastActivity = latest(open.map((m) => m.updated));
    const staleDays = lastActivity !== null ? Math.max(0, Math.floor((now - lastActivity) / DAY)) : null;
    const conflicts = open.filter((m) => m.conflicts).length;
    const resolved = numOf(row.values.resolved);
    const found: Record<TicketHygiene, boolean> = {
      done_open_mr: done && open.length > 0,
      missing_release: missingIn.length > 0,
      conflicts: conflicts > 0,
      merged_not_done: !done && merged.length > 0 && open.length === 0,
      stale: staleDays !== null && staleDays >= staleAfter,
      done_no_mr: done && related.length === 0,
    };
    const values: Record<string, CockpitValue> = {
      ...row.values,
      mrs: related.length,
      openMrs: open.length,
      mergedMrs: merged.length,
      gitState,
      mergedInto,
      repos: [...new Set(related.map((m) => m.project).filter(Boolean))].slice(0, 20),
      lastMerge,
      hygiene: HYGIENE.find((h) => found[h]) ?? null,
      conflicts,
      staleDays,
      expectedIn,
      missingIn,
      firstMr,
      cycleTime: gitState === 'merged' && lastMerge !== null && firstMr !== null ? seconds(lastMerge - firstMr) : null,
      openFor: (gitState === 'open' || gitState === 'draft') && firstMr !== null ? seconds(now - firstMr) : null,
      mergeToDone: done && resolved !== null && lastMerge !== null ? seconds(resolved - lastMerge) : null,
      buildState: buildStateOf(related),
    };
    return { ...row, values, related: related.slice(0, 50) };
  });
}

/** A ticket key in a title: upper case. In a branch any case counts, but not words like `release-10` or `pick-4` */
const ANY_KEY_TITLE = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]{1,9}-\d+(?!\d)/;
const ANY_KEY_BRANCH = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9})-\d+(?!\d)/g;
const NOT_KEYS = new Set(['release', 'hotfix', 'rc', 'pick', 'revert', 'backport', 'version', 'build', 'sprint', 'patch', 'fix', 'feature', 'bugfix', 'update', 'bump', 'renovate', 'dependabot', 'deps', 'merge']);

/** Whether a merge request names a ticket: one of `keys` with any number, or without keys any key-like text */
export function namesAnyTicket(mr: Pick<TicketMergeRequest, 'title' | 'branch'>, keys: readonly string[] = []): boolean {
  const ks = keys.map((k) => k.trim().toUpperCase()).filter((k) => /^[A-Z][A-Z0-9_]{0,9}$/.test(k));
  if (ks.length) {
    const re = new RegExp(`(?<![A-Za-z0-9])(?:${ks.join('|')})-\\d+(?!\\d)`, 'i');
    return re.test(mr.title) || re.test(mr.branch);
  }
  if (ANY_KEY_TITLE.test(mr.title)) return true;
  for (const m of mr.branch.matchAll(ANY_KEY_BRANCH)) if (!NOT_KEYS.has(m[1].toLowerCase())) return true;
  return false;
}
