/**
 * Development cockpit (opt-in feature `cockpit`): dashboards of live widgets that read GitLab and Jira with each
 * user's own access.
 *
 * Everything is modelled generically:
 * - a **source** (`COCKPIT_SOURCES`) names a provider, the parameters it takes and the fields its rows carry;
 * - a **widget** is plain data: a source with parameters, filters, a sort order, a view (list, table, count, board),
 *   the fields it shows, highlight rules and whether new rows notify;
 * - a **dashboard** is a hidden note `_dashboard-<uuid>.md` (frontmatter `type: dashboard`) at the top of a space,
 *   its widgets as JSON in a ```` ```cockpit-dashboard ```` block. It syncs like any note; the data never does.
 *
 * Rows are generic too (`CockpitRow`): an id, an optional address and values by field key. The server fetches them,
 * `applyWidget` filters, sorts and cuts them the same way on the server (and for notifications).
 *
 * Widgets travel between colleagues as JSON (`shareWidget`/`shareDashboard`, read back by `readShared`). They never
 * hold a token: parameters may use `{{var:name|fallback}}` (filled from the dashboard's variables or the note's
 * variables and properties, `{{this.key}}`) and `{{me}}` (the connected account, filled on the server).
 */
import type { AtlassianInstanceInfo, JenkinsCredentialInfo, SimulatorCredentialsInfo } from './atlassian.js';
import { parseFrontmatter } from './markdown.js';
import { safeUrl } from './util.js';
import { fixedVariableScope, resolveVariableUrl } from './variables.js';
import { parseYaml, type YamlValue } from './yaml.js';

// ------------------------------------------------------------------ notes

export const DASHBOARD_TYPE = 'dashboard';
const DASHBOARD_NAME = /^_dashboard(?:-[0-9a-f][0-9a-f-]{7,})?\.md$/i;
/** Info string of the block that holds a dashboard in its note */
export const DASHBOARD_BLOCK = 'cockpit-dashboard';
/** Info string of a widget inside an ordinary note */
export const COCKPIT_BLOCK = 'cockpit';

/** File name for a new dashboard note; `id` is a random UUID */
export const dashboardFileName = (id: string): string => `_dashboard-${id}.md`;

export function isDashboardPath(path: string): boolean {
  const at = path.lastIndexOf('/') + 1;
  return path[at] === '_' && DASHBOARD_NAME.test(path.slice(at));
}

// ------------------------------------------------------------------ model

export type CockpitProvider = 'gitlab' | 'jira' | 'jenkins' | 'plugin';
export type CockpitBuiltInSourceKind =
  | 'gitlab.mrs'
  | 'gitlab.jobs'
  | 'gitlab.compare'
  | 'gitlab.projects'
  | 'gitlab.groups'
  | 'gitlab.branches'
  | 'gitlab.tags'
  | 'gitlab.registry'
  | 'gitlab.packages'
  | 'jira.issues'
  | 'jira.git'
  | 'gitlab.unlinked'
  | 'jenkins.builds';
export type CockpitPluginSourceKind = `plugin:${string}:${string}`;
export type CockpitSourceKind = CockpitBuiltInSourceKind | CockpitPluginSourceKind;
export type CockpitValue = string | number | boolean | null | string[];
export type CockpitParamValue = string | number | boolean | string[];

/** One row of a source, the same shape for every source */
export interface CockpitRow {
  /** Stable across reads (notifications compare them) */
  id: string;
  /** Where a click leads (always passed through `safeUrl` before it reaches `href`) */
  url?: string;
  /** Optional per-field URLs (`project`, `jira`, `pipeline`, `job`, …), passed through `safeUrl` on the client */
  links?: Record<string, string>;
  values: Record<string, CockpitValue>;
  /** Items linked to the row (`jira.git`: the merge requests that name the ticket), shown by the `relations` view */
  related?: CockpitRelated[];
}

/** How a merge request was tied to a ticket: the key in its title or in its source branch */
export type CockpitRelationMatch = 'title' | 'branch';

/** A merge request linked to a ticket row (plain, bounded values; the URL goes through `safeUrl` on the client) */
export interface CockpitRelated {
  id: string;
  url?: string;
  /** `!12` */
  ref: string;
  project: string;
  title: string;
  branch: string;
  target: string;
  /** `opened`, `merged`, `closed` or `locked` */
  state: string;
  draft: boolean;
  conflicts: boolean;
  author: string | null;
  /** When the merge request was opened (cycle times) */
  created: number | null;
  updated: number | null;
  merged: number | null;
  match: CockpitRelationMatch;
  /** The first Jenkins build of the target branch after the merge (only merged requests, only with job templates) */
  build?: CockpitBuild | null;
}

/** A Jenkins build that took a merge in: `pending` while no build ran since the merge */
export interface CockpitBuild {
  status: string;
  job: string;
  number: number | null;
  url?: string;
}

export type CockpitFieldType = 'text' | 'key' | 'number' | 'date' | 'duration' | 'person' | 'state' | 'labels' | 'bool';
export type Localized = { de: string; en: string };

export interface CockpitFieldDef {
  key: string;
  label: Localized;
  type: CockpitFieldType;
}

export type CockpitParamType = 'text' | 'enum' | 'bool' | 'number' | 'list';

export interface CockpitParamDef {
  key: string;
  label: Localized;
  type: CockpitParamType;
  options?: { value: string; label: Localized }[];
  default?: CockpitParamValue;
  placeholder?: string;
  hint?: Localized;
  min?: number;
  max?: number;
}

export interface CockpitSourceDef {
  kind: CockpitSourceKind;
  provider: CockpitProvider;
  label: Localized;
  description: Localized;
  params: CockpitParamDef[];
  fields: CockpitFieldDef[];
  /** Shown by a new widget */
  defaultFields: string[];
  /** The field a row's title comes from in lists and boards */
  titleField: string;
}

export type CockpitFilterOp = 'eq' | 'ne' | 'contains' | 'not_contains' | 'matches' | 'gt' | 'lt' | 'older_than' | 'newer_than' | 'empty' | 'not_empty';
export const COCKPIT_FILTER_OPS: CockpitFilterOp[] = ['eq', 'ne', 'contains', 'not_contains', 'matches', 'gt', 'lt', 'older_than', 'newer_than', 'empty', 'not_empty'];

export interface CockpitFilter {
  field: string;
  op: CockpitFilterOp;
  /** Text, number, or a span like `24h`/`3d`/`2w` for `older_than`/`newer_than` */
  value: string;
}

export type CockpitTone = 'amber' | 'orange' | 'red' | 'pink' | 'violet' | 'blue' | 'teal' | 'green' | 'accent';
export const COCKPIT_TONES: CockpitTone[] = ['amber', 'orange', 'red', 'pink', 'violet', 'blue', 'teal', 'green', 'accent'];

/** A color of the user's own: `#rrggbb` only, so it can go into a style attribute as it is */
export const isCockpitColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

export interface CockpitHighlight {
  when: CockpitFilter;
  tone: CockpitTone;
  /** An own color (`#rrggbb`) instead of the tone */
  color?: string;
  /** Tints the whole row (a soft background in the color) instead of only marking its edge */
  fill?: boolean;
}

/** Text and color of a count tile: the first state whose condition the count meets */
export type CockpitStateOp = 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le';
export const COCKPIT_STATE_OPS: CockpitStateOp[] = ['eq', 'ne', 'gt', 'ge', 'lt', 'le'];
export type CockpitStateTone = CockpitTone | 'neutral';
export const COCKPIT_STATE_TONES: CockpitStateTone[] = ['green', 'amber', 'orange', 'red', 'pink', 'violet', 'blue', 'teal', 'accent', 'neutral'];
export type CockpitStateIcon = 'check' | 'warning' | 'error' | 'clock' | 'info' | 'none';
export const COCKPIT_STATE_ICONS: CockpitStateIcon[] = ['check', 'warning', 'error', 'clock', 'info', 'none'];

export interface CockpitState {
  op: CockpitStateOp;
  value: number;
  /** Shown instead of the number; `{{count}}` puts the number in. Empty: the number */
  label: string;
  icon: CockpitStateIcon;
  tone: CockpitStateTone;
}

export type CockpitBuiltInView =
  | 'list'
  | 'table'
  | 'count'
  | 'board'
  | 'heatmap'
  | 'timeline'
  | 'pie'
  | 'relations'
  | 'releases'
  | 'trend'
  | 'aging'
  | 'bars'
  | 'progress'
  | 'matrix'
  | 'line'
  | 'cards'
  | 'segments'
  | 'calendar'
  | 'chain';
/** A view a plugin brings (`plugin:<id>:<name>`, plugin API 1.6); drawn by the client, kept as written everywhere else */
export type CockpitPluginView = `plugin:${string}:${string}`;
export type CockpitView = CockpitBuiltInView | CockpitPluginView;
export const PLUGIN_VIEW_RE = /^plugin:[a-z][a-z0-9-]{1,30}[a-z0-9]:[a-z][a-z0-9_-]{0,39}$/;
export const isPluginView = (v: unknown): v is CockpitPluginView => typeof v === 'string' && PLUGIN_VIEW_RE.test(v);
/** What the client knows about a plugin's view, without its component */
export interface CockpitPluginViewDef {
  view: CockpitPluginView;
  label: Localized;
  /** Source kinds it is offered for; none: all */
  sources?: string[];
  /** Field types the source must have (at least one of each list) */
  needs?: { groupBy?: CockpitFieldType[]; valueField?: CockpitFieldType[] };
  options?: CockpitParamDef[];
  tv?: boolean;
}
export const COCKPIT_VIEWS: CockpitBuiltInView[] = ['list', 'table', 'count', 'board', 'heatmap', 'timeline', 'pie', 'relations', 'releases', 'trend', 'aging', 'bars', 'progress', 'matrix', 'line', 'cards', 'segments', 'calendar', 'chain'];
/** Views that count by a date field (`groupBy`) in buckets (`bucket`, `buckets`) */
export const BUCKET_VIEWS: readonly CockpitBuiltInView[] = ['timeline', 'trend', 'calendar'];
/** Timeline: the length of one bar */
export type CockpitBucket = 'day' | 'week';
export const COCKPIT_BUCKETS: CockpitBucket[] = ['day', 'week'];
/** Timeline: how many bars (days or weeks up to today) */
export const COCKPIT_TIMELINE_BUCKETS = { default: 14, min: 3, max: 90 };
/**
 * Views a source offers: `relations` only for sources whose rows carry linked items, `releases` (tickets by Jira
 * release and branch) only for Jira tickets
 */
export function viewsOf(kind: CockpitSourceKind, opts: { views?: readonly CockpitPluginViewDef[]; sources?: readonly CockpitSourceDef[] } = {}): CockpitView[] {
  const builtIn: CockpitView[] = COCKPIT_VIEWS.filter((v) =>
    v === 'relations' ? kind === 'jira.git' : v === 'releases' ? kind === 'jira.git' || kind === 'jira.issues' : v === 'chain' ? kind === 'gitlab.compare' : true
  );
  if (!opts.views?.length) return builtIn;
  const def = sourceDef(kind, opts.sources);
  const has = (types: readonly CockpitFieldType[] | undefined) => !types?.length || (!!def && def.fields.some((f) => types.includes(f.type)));
  const offered = opts.views.filter((v) => PLUGIN_VIEW_RE.test(v.view) && (!v.sources?.length || v.sources.includes(kind)) && has(v.needs?.groupBy) && has(v.needs?.valueField));
  return [...builtIn, ...offered.map((v) => v.view)];
}

export type CockpitActionPosition = 'footer' | 'header';
export const COCKPIT_ACTION_POSITIONS: CockpitActionPosition[] = ['footer', 'header'];

export interface CockpitWidgetAction {
  id: string;
  label: string;
  url: string;
  icon?: CockpitActionIcon;
  position?: CockpitActionPosition;
}

export type CockpitLayoutKind = 'heading' | 'divider' | 'filter' | 'nav';
export const COCKPIT_LAYOUT_KINDS: CockpitLayoutKind[] = ['heading', 'divider', 'filter', 'nav'];

/**
 * A field of a quick filter: what it shows and the dashboard variable it writes. The choice lives only while the
 * dashboard is open; `default` (written by the editor or "save as default") applies whenever it opens.
 */
export type CockpitFilterFieldType = 'select' | 'multi' | 'toggle' | 'text';
export const COCKPIT_FILTER_FIELD_TYPES: CockpitFilterFieldType[] = ['select', 'multi', 'toggle', 'text'];
export interface CockpitFilterOption {
  value: string;
  label: string;
}
/** Options read from a source: the rows' `value` field goes into the variable, `label` is shown */
export interface CockpitOptionSource {
  kind: CockpitSourceKind;
  params: Record<string, CockpitParamValue>;
  value: string;
  label?: string;
}
export interface CockpitFilterField {
  id: string;
  label: string;
  /** The variable it writes (`{{var:<var>}}`) */
  var: string;
  type: CockpitFilterFieldType;
  /** Fixed options (select, multi) */
  options: CockpitFilterOption[];
  /** Options from a source instead (select, multi); its parameters may use other variables (a cascade) */
  source?: CockpitOptionSource;
  /** The value when the dashboard opens; multi: values joined by commas, `*` for all options; toggle: `on` or `off` */
  default: string;
  /** Toggle: the values written when it is on and off */
  on?: string;
  off?: string;
}
/** All options of a multi field */
export const FILTER_ALL = '*';
export const COCKPIT_MAX_FILTER_FIELDS = 8;
const MAX_FILTER_OPTIONS = 50;

/**
 * Dashboard variables computed instead of typed:
 * - `map`: the value of another variable translated by a table (`kern` → `team`), else `fallback`;
 * - `since`: today minus the span in another variable (`14d` → `2026-11-19`);
 * - `source`: a field of the first row a source returns (the latest tag, the next release).
 * They are worked out in order, so each one may use the variables before it.
 */
export type CockpitComputedVar =
  | { name: string; from: 'map'; input: string; map: { key: string; value: string }[]; fallback?: string }
  | { name: string; from: 'since'; input: string }
  | { name: string; from: 'source'; source: { kind: CockpitSourceKind; params: Record<string, CockpitParamValue> }; field: string; sort?: { field: string; dir: 'asc' | 'desc' } };
export const COCKPIT_COMPUTED_FROM = ['map', 'since', 'source'] as const;
export const COCKPIT_MAX_COMPUTED = 12;

export const COCKPIT_MAX_NAV_BUTTONS = 24;
export const COCKPIT_NAV_TONES = ['accent', 'green', 'amber', 'red', 'violet', 'neutral'] as const;
export const COCKPIT_NAV_STYLES = ['filled', 'tonal', 'outlined'] as const;
export const COCKPIT_NAV_LAYOUTS = ['row', 'grid'] as const;
export const COCKPIT_NAV_SIZES = ['compact', 'normal', 'large'] as const;

export interface CockpitNavButton {
  label: string;
  destination: string;
  icon?: CockpitActionIcon;
  color: string;
  style: (typeof COCKPIT_NAV_STYLES)[number];
  tooltip?: string;
  hideWhenEmpty?: boolean;
}

/** A layout tile inside a cockpit dashboard */
export interface CockpitLayoutWidget {
  id: string;
  kind: CockpitLayoutKind;
  title: string;
  subtitle?: string;
  /** Columns of the dashboard grid it takes (default: full width) */
  width: number;
  /** Quick filter (`kind: 'filter'`): its fields */
  fields?: CockpitFilterField[];
  buttons?: CockpitNavButton[];
  layout?: (typeof COCKPIT_NAV_LAYOUTS)[number];
  size?: (typeof COCKPIT_NAV_SIZES)[number];
}

export interface CockpitWidget {
  id: string;
  title: string;
  source: { kind: CockpitSourceKind; params: Record<string, CockpitParamValue> };
  filters: CockpitFilter[];
  sort?: { field: string; dir: 'asc' | 'desc' };
  limit: number;
  view: CockpitView;
  /** Plugin views: their options, checked against the view's definition by the client */
  viewOptions?: Record<string, CockpitParamValue>;
  fields: string[];
  /**
   * Board / heatmap / pie / bars / progress / cards: the field whose values become the lanes, rows, slices, bars or
   * cards / segments; matrix: the rows; timeline / trend / aging / calendar / line: the date field
   */
  groupBy?: string;
  /** Bars / progress: the field that splits each bar; matrix: the columns */
  splitBy?: string;
  /** Line: the number or duration field drawn; segments: the number or duration field summed per segment (none: rows are counted) */
  valueField?: string;
  /** Segments: the field shown large and bold in each segment (default: `groupBy`) */
  mainField?: string;
  /** Timeline / trend: one bar per day or per week */
  bucket?: CockpitBucket;
  /** Timeline / trend: how many bars, ending today; calendar: how many days from today */
  buckets?: number;
  /** Vertical heatmap: maximum runs (boxes) shown per row (default 10) */
  heatmapRuns?: number;
  highlight: CockpitHighlight[];
  /** Count view: text, icon and color by the count (the first state that matches); none shows the number */
  states: CockpitState[];
  /** New rows (after the filters) become a notification (and a push to the devices) */
  notify: boolean;
  /** Columns of the dashboard grid it takes (at most the dashboard's columns) */
  width: number;
  /** Custom action links shown on the widget (URLs support `{{var:name}}`, `{{this.key}}` and `{{me}}`) */
  actions?: CockpitWidgetAction[];
  /** Suppresses the automatic source actions (Compare, Create MR, Open in GitLab/Jira, …) */
  hideBuiltInActions?: boolean;
  /** Where automatic source actions appear on the widget (compact `header` icon buttons by default, or the `footer`) */
  builtInActionsPosition?: CockpitActionPosition;
  /** Internal widget schema version (e.g. 2 after migrating `gitlab.jobs` to explicit failed filter) */
  v?: number;
}

export type CockpitDashboardItem = CockpitWidget | CockpitLayoutWidget;

export const isLayoutWidget = (w: CockpitDashboardItem): w is CockpitLayoutWidget =>
  'kind' in w && (w.kind === 'heading' || w.kind === 'divider' || w.kind === 'filter' || w.kind === 'nav');

/** A quick filter of a dashboard */
export const isFilterWidget = (w: CockpitDashboardItem): w is CockpitLayoutWidget & { kind: 'filter'; fields: CockpitFilterField[] } => isLayoutWidget(w) && w.kind === 'filter';

export interface CockpitDashboard {
  title: string;
  /** Minutes between automatic refreshes while the dashboard is open */
  refreshMinutes: number;
  /** Values for `{{var:name}}` in the widgets' parameters */
  vars: Record<string, string>;
  /** Variables worked out when the dashboard opens and whenever what they use changes */
  computed?: CockpitComputedVar[];
  /** Columns of the grid on wide screens (phones show one, tablets at most two) */
  columns: number;
  widgets: CockpitDashboardItem[];
}

export const COCKPIT_LIMIT = { default: 20, max: 300 };
export const COCKPIT_HEATMAP_RUNS = { default: 10, min: 1, max: 30 };
export const COCKPIT_MAX_WIDGETS = 30;
export const COCKPIT_MAX_COLUMNS = 6;
const MAX_STATES = 8;
const MAX_FILTERS = 12;
const MAX_ACTIONS = 6;
const MAX_TEXT = 500;

// ------------------------------------------------------------------ sources

const L = (de: string, en: string): Localized => ({ de, en });

const MR_FIELDS: CockpitFieldDef[] = [
  { key: 'iid', label: L('MR', 'MR'), type: 'key' },
  { key: 'title', label: L('Titel', 'Title'), type: 'text' },
  { key: 'project', label: L('Projekt', 'Project'), type: 'text' },
  { key: 'author', label: L('Autor', 'Author'), type: 'person' },
  { key: 'assignees', label: L('Zugewiesen', 'Assignees'), type: 'labels' },
  { key: 'reviewers', label: L('Reviewer', 'Reviewers'), type: 'labels' },
  { key: 'state', label: L('Zustand', 'State'), type: 'state' },
  { key: 'status', label: L('Merge-Status', 'Merge status'), type: 'state' },
  { key: 'draft', label: L('Draft', 'Draft'), type: 'bool' },
  { key: 'conflicts', label: L('Konflikte', 'Conflicts'), type: 'bool' },
  { key: 'labels', label: L('Labels', 'Labels'), type: 'labels' },
  { key: 'branch', label: L('Branch', 'Branch'), type: 'text' },
  { key: 'target', label: L('Ziel-Branch', 'Target branch'), type: 'text' },
  { key: 'jira', label: L('Jira', 'Jira'), type: 'key' },
  { key: 'comments', label: L('Kommentare', 'Comments'), type: 'number' },
  { key: 'reviewed', label: L('Review gemacht', 'Reviewed'), type: 'bool' },
  { key: 'reviewState', label: L('Review-Stand', 'Review state'), type: 'state' },
  { key: 'approvedBy', label: L('Freigegeben von', 'Approved by'), type: 'labels' },
  { key: 'myReview', label: L('Mein Review', 'My review'), type: 'state' },
  { key: 'phase', label: L('Phase', 'Phase'), type: 'state' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
  { key: 'updated', label: L('Aktualisiert', 'Updated'), type: 'date' },
  { key: 'merged', label: L('Gemergt am', 'Merged at'), type: 'date' },
  { key: 'mergedBy', label: L('Gemergt von', 'Merged by'), type: 'person' },
];

/**
 * Merge request fields that need one more request per merge request (the reviewers' states): read only when a widget
 * shows, filters, sorts, groups or highlights by one of them
 */
export const MR_REVIEW_FIELDS = ['reviewed', 'reviewState', 'approvedBy', 'myReview'] as const;

/** Where an open merge request stands (`phase`): a draft, waiting for review, reviewed, ready to merge; or done */
export type MrPhase = 'draft' | 'review' | 'reviewed' | 'ready' | 'merged' | 'closed';
export const MR_PHASES: MrPhase[] = ['draft', 'review', 'reviewed', 'ready', 'merged', 'closed'];

/** How far the reviewers got (`reviewState`), the furthest state of any reviewer */
export type MrReviewState = 'approved' | 'requested_changes' | 'reviewed' | 'unreviewed' | 'none';

/**
 * The phase of a merge request. Ready means GitLab would merge it now (`detailed_merge_status` mergeable); reviewed
 * means a reviewer looked at it or approved it; without the reviewers' states an approval alone (GitLab says it
 * still needs one otherwise) counts too.
 */
export function mrPhase(mr: { state: string | null; draft: boolean; status: string | null; review?: MrReviewState | null }): MrPhase {
  if (mr.state === 'merged') return 'merged';
  if (mr.state === 'closed' || mr.state === 'locked') return 'closed';
  if (mr.draft || mr.status === 'draft_status') return 'draft';
  if (mr.status === 'mergeable') return 'ready';
  if (mr.review === 'approved' || mr.review === 'reviewed' || mr.review === 'requested_changes') return 'reviewed';
  return 'review';
}

/**
 * What the connected person has to do with an open merge request (start page): review it (they are a reviewer and
 * have not finished theirs), merge it (their own, reviewed or approved), rework it (their own, changes requested) or
 * add a reviewer (their own, no draft, nobody asked). Null: nothing to do (a draft, waiting for the reviewers, done).
 * `role` says from which list the row came: merge requests with a review of theirs, or their own.
 */
export type MrTodo = 'review' | 'merge' | 'changes' | 'reviewer';
export const MR_TODOS: MrTodo[] = ['review', 'merge', 'changes', 'reviewer'];

export function mrTodo(values: Record<string, CockpitValue>, role: 'reviewer' | 'author'): MrTodo | null {
  if (values.state !== 'opened' || values.draft === true) return null;
  if (role === 'reviewer') {
    const mine = values.myReview;
    return mine === 'approved' || mine === 'reviewed' || mine === 'requested_changes' ? null : 'review';
  }
  const reviewers = Array.isArray(values.reviewers) ? values.reviewers : [];
  if (!reviewers.length) return 'reviewer';
  if (values.reviewState === 'requested_changes') return 'changes';
  // Mergeable alone is not enough: without approval rules GitLab says so before anybody looked at it
  if (values.reviewState === 'approved' || values.reviewState === 'reviewed') return 'merge';
  return null;
}

/** Whether a widget uses a field anywhere (shown, filtered, sorted, grouped, highlighted) */
export function widgetUsesField(w: Pick<CockpitWidget, 'fields' | 'filters' | 'sort' | 'groupBy' | 'splitBy' | 'valueField' | 'mainField' | 'highlight'>, keys: readonly string[]): boolean {
  const has = (k: string | undefined) => !!k && keys.includes(k);
  return w.fields.some(has) || w.filters.some((f) => has(f.field)) || has(w.sort?.field) || has(w.groupBy) || has(w.splitBy) || has(w.valueField) || has(w.mainField) || w.highlight.some((h) => has(h.when.field));
}

const TAG_FIELDS: CockpitFieldDef[] = [
  { key: 'name', label: L('Tag', 'Tag'), type: 'key' },
  { key: 'message', label: L('Nachricht', 'Message'), type: 'text' },
  { key: 'commit', label: L('Commit', 'Commit'), type: 'text' },
  { key: 'sha', label: L('SHA', 'SHA'), type: 'text' },
  { key: 'author', label: L('Autor', 'Author'), type: 'person' },
  { key: 'release', label: L('Release', 'Release'), type: 'bool' },
  { key: 'protected', label: L('Geschützt', 'Protected'), type: 'bool' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
];

const REGISTRY_FIELDS: CockpitFieldDef[] = [
  { key: 'image', label: L('Image', 'Image'), type: 'text' },
  { key: 'tag', label: L('Tag', 'Tag'), type: 'key' },
  { key: 'location', label: L('Adresse', 'Location'), type: 'text' },
  { key: 'digest', label: L('Digest', 'Digest'), type: 'text' },
  { key: 'size', label: L('Größe (MB)', 'Size (MB)'), type: 'number' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
];

const PACKAGE_FIELDS: CockpitFieldDef[] = [
  { key: 'name', label: L('Paket', 'Package'), type: 'text' },
  { key: 'version', label: L('Version', 'Version'), type: 'key' },
  { key: 'type', label: L('Typ', 'Type'), type: 'state' },
  { key: 'status', label: L('Status', 'Status'), type: 'state' },
  { key: 'project', label: L('Projekt', 'Project'), type: 'text' },
  { key: 'tags', label: L('Tags', 'Tags'), type: 'labels' },
  { key: 'pipeline', label: L('Pipeline', 'Pipeline'), type: 'key' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
];

const PACKAGE_TYPES = ['maven', 'npm', 'conan', 'pypi', 'composer', 'nuget', 'helm', 'golang', 'generic', 'terraform_module', 'rubygems', 'debian'];

const JOB_FIELDS: CockpitFieldDef[] = [
  { key: 'name', label: L('Job', 'Job'), type: 'text' },
  { key: 'stage', label: L('Stage', 'Stage'), type: 'text' },
  { key: 'project', label: L('Projekt', 'Project'), type: 'text' },
  { key: 'ref', label: L('Branch', 'Branch'), type: 'text' },
  { key: 'status', label: L('Status', 'Status'), type: 'state' },
  { key: 'reason', label: L('Grund', 'Reason'), type: 'text' },
  { key: 'user', label: L('Ausgelöst von', 'Triggered by'), type: 'person' },
  { key: 'commit', label: L('Commit', 'Commit'), type: 'text' },
  { key: 'pipeline', label: L('Pipeline', 'Pipeline'), type: 'key' },
  { key: 'allowFailure', label: L('Darf fehlschlagen', 'Allowed to fail'), type: 'bool' },
  { key: 'duration', label: L('Dauer', 'Duration'), type: 'duration' },
  { key: 'finished', label: L('Beendet', 'Finished'), type: 'date' },
];

const PROJECT_FIELDS: CockpitFieldDef[] = [
  { key: 'name', label: L('Name', 'Name'), type: 'text' },
  { key: 'path', label: L('Pfad', 'Path'), type: 'key' },
  { key: 'namespace', label: L('Gruppe', 'Group'), type: 'text' },
  { key: 'description', label: L('Beschreibung', 'Description'), type: 'text' },
  { key: 'visibility', label: L('Sichtbarkeit', 'Visibility'), type: 'state' },
  { key: 'defaultBranch', label: L('Standard-Branch', 'Default branch'), type: 'text' },
  { key: 'topics', label: L('Themen', 'Topics'), type: 'labels' },
  { key: 'archived', label: L('Archiviert', 'Archived'), type: 'bool' },
  { key: 'stars', label: L('Sterne', 'Stars'), type: 'number' },
  { key: 'forks', label: L('Forks', 'Forks'), type: 'number' },
  { key: 'openIssues', label: L('Offene Issues', 'Open issues'), type: 'number' },
  { key: 'activity', label: L('Letzte Aktivität', 'Last activity'), type: 'date' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
];

const GROUP_FIELDS: CockpitFieldDef[] = [
  { key: 'name', label: L('Name', 'Name'), type: 'text' },
  { key: 'path', label: L('Pfad', 'Path'), type: 'key' },
  { key: 'parent', label: L('Übergeordnete Gruppe', 'Parent group'), type: 'text' },
  { key: 'description', label: L('Beschreibung', 'Description'), type: 'text' },
  { key: 'visibility', label: L('Sichtbarkeit', 'Visibility'), type: 'state' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
];

const BRANCH_FIELDS: CockpitFieldDef[] = [
  { key: 'name', label: L('Branch', 'Branch'), type: 'key' },
  { key: 'default', label: L('Standard-Branch', 'Default branch'), type: 'bool' },
  { key: 'protected', label: L('Geschützt', 'Protected'), type: 'bool' },
  { key: 'merged', label: L('Gemergt', 'Merged'), type: 'bool' },
  { key: 'commit', label: L('Letzter Commit', 'Last commit'), type: 'text' },
  { key: 'author', label: L('Autor', 'Author'), type: 'person' },
  { key: 'updated', label: L('Aktualisiert', 'Updated'), type: 'date' },
];

const COMMIT_FIELDS: CockpitFieldDef[] = [
  { key: 'sha', label: L('Commit', 'Commit'), type: 'key' },
  { key: 'title', label: L('Titel', 'Title'), type: 'text' },
  { key: 'author', label: L('Autor', 'Author'), type: 'person' },
  { key: 'project', label: L('Projekt', 'Project'), type: 'text' },
  { key: 'jira', label: L('Jira', 'Jira'), type: 'key' },
  { key: 'merge', label: L('Merge-Commit', 'Merge commit'), type: 'bool' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
  { key: 'from', label: L('Quelle', 'Source'), type: 'text' },
  { key: 'to', label: L('Ziel', 'Target'), type: 'text' },
];

const ISSUE_FIELDS: CockpitFieldDef[] = [
  { key: 'key', label: L('Key', 'Key'), type: 'key' },
  { key: 'title', label: L('Titel', 'Summary'), type: 'text' },
  { key: 'status', label: L('Status', 'Status'), type: 'state' },
  { key: 'category', label: L('Kategorie', 'Category'), type: 'state' },
  { key: 'type', label: L('Typ', 'Type'), type: 'text' },
  { key: 'priority', label: L('Priorität', 'Priority'), type: 'text' },
  { key: 'assignee', label: L('Bearbeiter', 'Assignee'), type: 'person' },
  { key: 'reporter', label: L('Melder', 'Reporter'), type: 'person' },
  { key: 'project', label: L('Projekt', 'Project'), type: 'text' },
  { key: 'parent', label: L('Übergeordnet', 'Parent'), type: 'key' },
  { key: 'labels', label: L('Labels', 'Labels'), type: 'labels' },
  { key: 'due', label: L('Fällig', 'Due'), type: 'date' },
  { key: 'fixVersions', label: L('Releases', 'Fix versions'), type: 'labels' },
  { key: 'unreleased', label: L('Offene Releases', 'Unreleased versions'), type: 'labels' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
  { key: 'updated', label: L('Aktualisiert', 'Updated'), type: 'date' },
  { key: 'resolved', label: L('Erledigt am', 'Resolved'), type: 'date' },
];

const TICKET_GIT_FIELDS: CockpitFieldDef[] = [
  ...ISSUE_FIELDS,
  { key: 'mrs', label: L('Merge Requests', 'Merge requests'), type: 'number' },
  { key: 'openMrs', label: L('Offene MRs', 'Open MRs'), type: 'number' },
  { key: 'mergedMrs', label: L('Gemergte MRs', 'Merged MRs'), type: 'number' },
  { key: 'gitState', label: L('Git-Stand', 'Git state'), type: 'state' },
  { key: 'mergedInto', label: L('Gemergt in', 'Merged into'), type: 'labels' },
  { key: 'repos', label: L('Repositories', 'Repositories'), type: 'labels' },
  { key: 'lastMerge', label: L('Letzter Merge', 'Last merge'), type: 'date' },
  { key: 'hygiene', label: L('Auffälligkeit', 'Issue'), type: 'state' },
  { key: 'conflicts', label: L('MRs mit Konflikten', 'MRs with conflicts'), type: 'number' },
  { key: 'staleDays', label: L('Tage ohne MR-Aktivität', 'Days without MR activity'), type: 'number' },
  { key: 'expectedIn', label: L('Erwartet in', 'Expected in'), type: 'labels' },
  { key: 'missingIn', label: L('Fehlt in Release', 'Missing in release'), type: 'labels' },
  { key: 'firstMr', label: L('Erster MR', 'First MR'), type: 'date' },
  { key: 'cycleTime', label: L('Durchlaufzeit (MR bis Merge)', 'Cycle time (MR to merge)'), type: 'duration' },
  { key: 'openFor', label: L('Offen seit (erster MR)', 'Open for (first MR)'), type: 'duration' },
  { key: 'mergeToDone', label: L('Merge bis Erledigt', 'Merge to done'), type: 'duration' },
  { key: 'buildState', label: L('Build nach Merge', 'Build after merge'), type: 'state' },
];

const UNLINKED_MR_FIELDS: CockpitFieldDef[] = [
  { key: 'iid', label: L('MR', 'MR'), type: 'key' },
  { key: 'title', label: L('Titel', 'Title'), type: 'text' },
  { key: 'project', label: L('Projekt', 'Project'), type: 'text' },
  { key: 'author', label: L('Autor', 'Author'), type: 'person' },
  { key: 'state', label: L('Zustand', 'State'), type: 'state' },
  { key: 'draft', label: L('Draft', 'Draft'), type: 'bool' },
  { key: 'conflicts', label: L('Konflikte', 'Conflicts'), type: 'bool' },
  { key: 'branch', label: L('Branch', 'Branch'), type: 'text' },
  { key: 'target', label: L('Ziel-Branch', 'Target branch'), type: 'text' },
  { key: 'created', label: L('Erstellt', 'Created'), type: 'date' },
  { key: 'updated', label: L('Aktualisiert', 'Updated'), type: 'date' },
  { key: 'merged', label: L('Gemergt', 'Merged'), type: 'date' },
];

/** The repositories and groups whose merge requests are read (`jira.git`, `gitlab.unlinked`) */
const GIT_SCOPE_PARAMS: CockpitParamDef[] = [
  { key: 'projects', label: L('Repositories', 'Repositories'), type: 'list', placeholder: 'gruppe/api, gruppe/web' },
  {
    key: 'groups',
    label: L('Gruppen', 'Groups'),
    type: 'list',
    placeholder: 'gruppe, gruppe/team',
    hint: L('Merge Requests dieser Repositories und Gruppen (mit Untergruppen) werden gelesen', 'Merge requests of these repositories and groups (with subgroups) are read'),
  },
];

const SINCE_PARAM: CockpitParamDef = {
  key: 'since',
  label: L('Merge Requests der letzten', 'Merge requests of the last'),
  type: 'enum',
  default: '90d',
  options: [
    { value: '30d', label: L('30 Tage', '30 days') },
    { value: '90d', label: L('90 Tage', '90 days') },
    { value: '180d', label: L('180 Tage', '180 days') },
    { value: '365d', label: L('365 Tage', '365 days') },
  ],
};

const JENKINS_BUILD_FIELDS: CockpitFieldDef[] = [
  { key: 'job', label: L('Job', 'Job'), type: 'text' },
  { key: 'number', label: L('Build', 'Build'), type: 'key' },
  { key: 'title', label: L('Lauf', 'Run'), type: 'text' },
  { key: 'status', label: L('Status', 'Status'), type: 'state' },
  { key: 'folder', label: L('Ordner', 'Folder'), type: 'text' },
  { key: 'parameters', label: L('Parameter', 'Parameters'), type: 'labels' },
  { key: 'triggeredBy', label: L('Ausgelöst von', 'Triggered by'), type: 'person' },
  { key: 'commit', label: L('Änderung', 'Change'), type: 'text' },
  { key: 'duration', label: L('Dauer', 'Duration'), type: 'duration' },
  { key: 'finished', label: L('Beendet', 'Finished'), type: 'date' },
];

export const COCKPIT_SOURCES: Record<CockpitBuiltInSourceKind, CockpitSourceDef> = {
  'gitlab.mrs': {
    kind: 'gitlab.mrs',
    provider: 'gitlab',
    label: L('GitLab · Merge Requests', 'GitLab · merge requests'),
    description: L('Merge Requests von dir, für dich oder in Projekten und Gruppen', 'Merge requests by you, for you, or in projects and groups'),
    params: [
      {
        key: 'scope',
        label: L('Welche', 'Which'),
        type: 'enum',
        default: 'authored',
        options: [
          { value: 'authored', label: L('Von mir', 'By me') },
          { value: 'review_requested', label: L('Review von mir', 'My review') },
          { value: 'assigned', label: L('Mir zugewiesen', 'Assigned to me') },
          { value: 'all', label: L('Alle', 'All') },
        ],
      },
      { key: 'project', label: L('Projekt', 'Project'), type: 'text', placeholder: 'gruppe/projekt' },
      { key: 'group', label: L('Gruppe', 'Group'), type: 'text', placeholder: 'gruppe', hint: L('Ohne Projekt und Gruppe: alle, die du sehen kannst', 'Without project and group: all you can see') },
      {
        key: 'state',
        label: L('Zustand', 'State'),
        type: 'enum',
        default: 'opened',
        options: [
          { value: 'opened', label: L('Offen', 'Open') },
          { value: 'merged', label: L('Gemergt', 'Merged') },
          { value: 'closed', label: L('Geschlossen', 'Closed') },
          { value: 'all', label: L('Alle', 'All') },
        ],
      },
      {
        key: 'draft',
        label: L('Drafts', 'Drafts'),
        type: 'enum',
        default: 'any',
        options: [
          { value: 'any', label: L('Egal', 'Any') },
          { value: 'no', label: L('Keine Drafts', 'No drafts') },
          { value: 'yes', label: L('Nur Drafts', 'Only drafts') },
        ],
      },
      { key: 'labels', label: L('Labels', 'Labels'), type: 'list', placeholder: 'backend, review' },
      { key: 'search', label: L('Suche in Titel und Beschreibung', 'Search title and description'), type: 'text' },
      {
        key: 'since',
        label: L('Aktualisiert in den letzten', 'Updated within'),
        type: 'enum',
        options: [
          { value: 'any', label: L('Egal (neueste 100)', 'Any (latest 100)') },
          { value: '7d', label: L('7 Tagen', '7 days') },
          { value: '14d', label: L('14 Tagen', '14 days') },
          { value: '30d', label: L('30 Tagen', '30 days') },
          { value: '90d', label: L('90 Tagen', '90 days') },
        ],
        hint: L('Mit Zeitraum werden bis zu 300 Merge Requests gelesen (für Zeitverläufe)', 'With a period up to 300 merge requests are read (for timelines)'),
      },
    ],
    fields: MR_FIELDS,
    defaultFields: ['iid', 'title', 'project', 'author', 'updated'],
    titleField: 'title',
  },
  'gitlab.jobs': {
    kind: 'gitlab.jobs',
    provider: 'gitlab',
    label: L('GitLab · CI-Jobs', 'GitLab · CI jobs'),
    description: L('CI-Jobs über deine Projekte oder Gruppen (alle Status oder gefiltert)', 'CI jobs across your projects or groups (all statuses or filtered)'),
    params: [
      { key: 'group', label: L('Gruppe', 'Group'), type: 'text', placeholder: 'gruppe', hint: L('Leer: deine zuletzt aktiven Projekte', 'Empty: your recently active projects') },
      { key: 'projects', label: L('Nur diese Projekte', 'Only these projects'), type: 'list', placeholder: 'gruppe/api, gruppe/web' },
      { key: 'name', label: L('Job-Name enthält', 'Job name contains'), type: 'text', placeholder: 'deploy' },
      { key: 'ref', label: L('Branch', 'Branch'), type: 'text', placeholder: 'main' },
      {
        key: 'since',
        label: L('Zeitraum', 'Period'),
        type: 'enum',
        default: '24h',
        options: [
          { value: '6h', label: L('6 Stunden', '6 hours') },
          { value: '24h', label: L('24 Stunden', '24 hours') },
          { value: '3d', label: L('3 Tage', '3 days') },
          { value: '7d', label: L('7 Tage', '7 days') },
        ],
      },
      { key: 'latestOnly', label: L('Nur den letzten Lauf je Job', 'Only the latest run per job'), type: 'bool', default: false },
      { key: 'allowFailure', label: L('Auch fehlgeschlagene Jobs, die fehlschlagen dürfen', 'Include failed jobs allowed to fail'), type: 'bool', default: false },
      { key: 'maxProjects', label: L('Höchstens Projekte', 'At most projects'), type: 'number', default: 20, min: 1, max: 50 },
    ],
    fields: JOB_FIELDS,
    defaultFields: ['project', 'name', 'status', 'stage', 'ref', 'finished'],
    titleField: 'name',
  },
  'gitlab.compare': {
    kind: 'gitlab.compare',
    provider: 'gitlab',
    label: L('GitLab · Fehlende Commits', 'GitLab · missing commits'),
    description: L('Commits eines Branches oder Tags, die im Ziel fehlen', 'Commits of a branch or tag that the target lacks'),
    params: [
      { key: 'project', label: L('Repository', 'Repository'), type: 'text', placeholder: 'gruppe/repo' },
      { key: 'from', label: L('Quelle (Branch oder Tag)', 'Source (branch or tag)'), type: 'text', placeholder: '10.100' },
      { key: 'to', label: L('Ziel (Branch oder Tag)', 'Target (branch or tag)'), type: 'text', placeholder: '10.101' },
      {
        key: 'chain',
        label: L('Oder eine Kette (älteste zuerst)', 'Or a chain (oldest first)'),
        type: 'list',
        placeholder: '10.99, 10.100, 10.101, main',
        hint: L('Vergleicht jeden Branch mit dem nächsten (höchstens 6); Quelle und Ziel bleiben dann leer', 'Compares each branch with the next (at most 6); source and target stay empty then'),
      },
      {
        key: 'cherryPicks',
        label: L('Cherry-Picks', 'Cherry-picks'),
        type: 'enum',
        default: 'match',
        options: [
          { value: 'match', label: L('Zählen als enthalten', 'Count as contained') },
          { value: 'strict', label: L('Nur derselbe Commit zählt', 'Only the same commit counts') },
        ],
        hint: L(
          'Enthalten: das Ziel hat den Commit, einen Commit mit „cherry picked from commit …“ darauf oder einen mit demselben Titel',
          'Contained: the target has the commit, one with “cherry picked from commit …” for it, or one with the same title'
        ),
      },
      { key: 'merges', label: L('Merge-Commits mitzählen', 'Count merge commits'), type: 'bool', default: false },
    ],
    fields: COMMIT_FIELDS,
    defaultFields: ['sha', 'title', 'author', 'created'],
    titleField: 'title',
  },
  'gitlab.projects': {
    kind: 'gitlab.projects',
    provider: 'gitlab',
    label: L('GitLab · Repositories', 'GitLab · repositories'),
    description: L('Die Repositories einer Gruppe oder deine', 'The repositories of a group, or yours'),
    params: [
      { key: 'group', label: L('Gruppe', 'Group'), type: 'text', placeholder: 'gruppe', hint: L('Leer: die Repositories, in denen du Mitglied bist', 'Empty: the repositories you are a member of') },
      { key: 'subgroups', label: L('Mit Untergruppen', 'Include subgroups'), type: 'bool', default: true },
      {
        key: 'archived',
        label: L('Archivierte', 'Archived'),
        type: 'enum',
        default: 'no',
        options: [
          { value: 'no', label: L('Ausblenden', 'Hide') },
          { value: 'yes', label: L('Nur archivierte', 'Only archived') },
          { value: 'any', label: L('Alle', 'All') },
        ],
      },
      { key: 'search', label: L('Name enthält', 'Name contains'), type: 'text' },
    ],
    fields: PROJECT_FIELDS,
    defaultFields: ['name', 'namespace', 'defaultBranch', 'activity'],
    titleField: 'name',
  },
  'gitlab.groups': {
    kind: 'gitlab.groups',
    provider: 'gitlab',
    label: L('GitLab · Gruppen', 'GitLab · groups'),
    description: L('Die Untergruppen einer Gruppe oder deine Gruppen', 'The subgroups of a group, or your groups'),
    params: [
      { key: 'group', label: L('Gruppe', 'Group'), type: 'text', placeholder: 'gruppe', hint: L('Leer: die Gruppen, in denen du Mitglied bist', 'Empty: the groups you are a member of') },
      { key: 'descendants', label: L('Alle Ebenen darunter', 'All levels below'), type: 'bool', default: false },
      { key: 'search', label: L('Name enthält', 'Name contains'), type: 'text' },
    ],
    fields: GROUP_FIELDS,
    defaultFields: ['name', 'path', 'description'],
    titleField: 'name',
  },
  'gitlab.branches': {
    kind: 'gitlab.branches',
    provider: 'gitlab',
    label: L('GitLab · Branches', 'GitLab · branches'),
    description: L('Die Branches eines Repositorys', 'The branches of a repository'),
    params: [
      { key: 'project', label: L('Repository', 'Repository'), type: 'text', placeholder: 'gruppe/repo' },
      { key: 'search', label: L('Name enthält', 'Name contains'), type: 'text', placeholder: 'release' },
    ],
    fields: BRANCH_FIELDS,
    defaultFields: ['name', 'commit', 'author', 'updated'],
    titleField: 'name',
  },
  'gitlab.tags': {
    kind: 'gitlab.tags',
    provider: 'gitlab',
    label: L('GitLab · Tags', 'GitLab · tags'),
    description: L('Die Git-Tags eines Repositorys, neueste zuerst', 'The Git tags of a repository, newest first'),
    params: [
      { key: 'project', label: L('Repository', 'Repository'), type: 'text', placeholder: 'gruppe/repo' },
      { key: 'search', label: L('Name enthält', 'Name contains'), type: 'text', placeholder: 'v1.', hint: L('^v1 sucht am Anfang, 1$ am Ende', '^v1 matches the start, 1$ the end') },
    ],
    fields: TAG_FIELDS,
    defaultFields: ['name', 'commit', 'author', 'created'],
    titleField: 'name',
  },
  'gitlab.registry': {
    kind: 'gitlab.registry',
    provider: 'gitlab',
    label: L('GitLab · Container Registry', 'GitLab · container registry'),
    description: L('Die Image-Tags der Container Registry eines Repositorys oder einer Gruppe', 'The image tags in the container registry of a repository or group'),
    params: [
      { key: 'project', label: L('Repository', 'Repository'), type: 'text', placeholder: 'gruppe/repo' },
      { key: 'group', label: L('Gruppe', 'Group'), type: 'text', placeholder: 'gruppe', hint: L('Statt eines Repositorys: alle Images der Gruppe', 'Instead of a repository: all images of the group') },
      { key: 'image', label: L('Image enthält', 'Image contains'), type: 'text', placeholder: 'api' },
      { key: 'tag', label: L('Tag enthält', 'Tag contains'), type: 'text', placeholder: 'release' },
    ],
    fields: REGISTRY_FIELDS,
    defaultFields: ['image', 'tag', 'size', 'created'],
    titleField: 'tag',
  },
  'gitlab.packages': {
    kind: 'gitlab.packages',
    provider: 'gitlab',
    label: L('GitLab · Package Registry', 'GitLab · package registry'),
    description: L('Pakete (npm, Maven, PyPI, Helm, …) eines Repositorys oder einer Gruppe, neueste zuerst', 'Packages (npm, Maven, PyPI, Helm, …) of a repository or group, newest first'),
    params: [
      { key: 'project', label: L('Repository', 'Repository'), type: 'text', placeholder: 'gruppe/repo' },
      { key: 'group', label: L('Gruppe', 'Group'), type: 'text', placeholder: 'gruppe', hint: L('Statt eines Repositorys: alle Pakete der Gruppe', 'Instead of a repository: all packages of the group') },
      { key: 'name', label: L('Name enthält', 'Name contains'), type: 'text' },
      {
        key: 'type',
        label: L('Typ', 'Type'),
        type: 'enum',
        default: 'any',
        options: [{ value: 'any', label: L('Alle', 'All') }, ...PACKAGE_TYPES.map((t) => ({ value: t, label: L(t, t) }))],
      },
    ],
    fields: PACKAGE_FIELDS,
    defaultFields: ['name', 'version', 'type', 'created'],
    titleField: 'name',
  },
  'jira.issues': {
    kind: 'jira.issues',
    provider: 'jira',
    label: L('Jira · Tickets (JQL)', 'Jira · issues (JQL)'),
    description: L('Beliebige Jira-Abfrage in JQL', 'Any Jira query in JQL'),
    params: [
      {
        key: 'jql',
        label: L('JQL', 'JQL'),
        type: 'text',
        default: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
        placeholder: 'project = PAY AND sprint in openSprints()',
      },
    ],
    fields: ISSUE_FIELDS,
    defaultFields: ['key', 'title', 'status', 'assignee', 'updated'],
    titleField: 'title',
  },
  'jira.git': {
    kind: 'jira.git',
    provider: 'jira',
    label: L('Jira ↔ GitLab · Tickets mit Merge Requests', 'Jira ↔ GitLab · issues with merge requests'),
    description: L(
      'Tickets aus JQL mit den Merge Requests, die ihren Key im Titel oder Branch tragen',
      'Issues from JQL with the merge requests that carry their key in the title or branch'
    ),
    params: [
      {
        key: 'jql',
        label: L('JQL', 'JQL'),
        type: 'text',
        default: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
        placeholder: 'project = PAY AND sprint in openSprints()',
      },
      ...GIT_SCOPE_PARAMS,
      {
        key: 'match',
        label: L('Zuordnung über', 'Match by'),
        type: 'enum',
        default: 'both',
        options: [
          { value: 'both', label: L('Titel und Branch', 'Title and branch') },
          { value: 'title', label: L('Nur MR-Titel', 'MR title only') },
          { value: 'branch', label: L('Nur Branchname', 'Branch name only') },
        ],
        hint: L('Der Branch darf neben dem Key auch den Titel tragen: feature/PAY-412-rechnungsnummern', 'The branch may carry the title next to the key: feature/PAY-412-invoice-numbers'),
      },
      SINCE_PARAM,
      {
        key: 'releaseBranches',
        label: L('Release-Branches', 'Release branches'),
        type: 'list',
        default: ['{version}', 'release/{version}', 'release-{version}'],
        placeholder: '{version}, release/{version}, hotfix/{version}*',
        hint: L(
          'Muster für die Branches eines Jira-Release, mehrere möglich: {version} = Name des Release, * = beliebiger Text. Die passenden Branches werden in GitLab gesucht; damit wird geprüft, ob ein Ticket in jedem seiner Releases gemergt ist.',
          'Patterns for the branches of a Jira release, several allowed: {version} = the release name, * = any text. Matching branches are looked up in GitLab and used to check that an issue is merged into each of its releases.'
        ),
      },
      {
        key: 'mainline',
        label: L('Hauptlinie', 'Mainline'),
        type: 'list',
        default: ['main', 'master', 'develop'],
        hint: L('Ein noch nicht veröffentlichtes Release gilt als erfüllt, wenn der MR hier gemergt ist', 'An unreleased version counts as covered when the merge request went in here'),
      },
      { key: 'staleAfter', label: L('MR gilt als liegengeblieben nach (Tagen)', 'MR counts as stale after (days)'), type: 'number', default: 7, min: 1, max: 90 },
      {
        key: 'jenkins',
        label: L('Jenkins-Jobs nach dem Merge', 'Jenkins jobs after the merge'),
        type: 'list',
        placeholder: '{project}/{branch}, {repo}/release-{branch}',
        hint: L(
          'Optional: Job-Pfade, die den Ziel-Branch bauen ({project} = GitLab-Pfad, {repo} = letzter Teil, {branch} = Ziel-Branch). Der erste vorhandene Job zählt.',
          'Optional: job paths that build the target branch ({project} = GitLab path, {repo} = its last part, {branch} = target branch). The first job that exists counts.'
        ),
      },
      { key: 'instance', label: L('Jenkins-Instanz', 'Jenkins instance'), type: 'text', placeholder: 'Prod Jenkins', hint: L('Leer: erste verbundene Instanz', 'Empty: first connected instance') },
    ],
    fields: TICKET_GIT_FIELDS,
    defaultFields: ['key', 'title', 'status', 'gitState', 'mergedInto'],
    titleField: 'title',
  },
  'gitlab.unlinked': {
    kind: 'gitlab.unlinked',
    provider: 'gitlab',
    label: L('GitLab · Merge Requests ohne Ticket', 'GitLab · merge requests without an issue'),
    description: L('Merge Requests, deren Titel und Branch keinen Ticket-Key nennen', 'Merge requests whose title and branch name no issue key'),
    params: [
      ...GIT_SCOPE_PARAMS,
      {
        key: 'keys',
        label: L('Projekt-Keys', 'Project keys'),
        type: 'list',
        placeholder: 'PAY, OPS',
        hint: L('Leer: jeder Key wie ABC-123 zählt', 'Empty: any key like ABC-123 counts'),
      },
      {
        key: 'state',
        label: L('Zustand', 'State'),
        type: 'enum',
        default: 'opened',
        options: [
          { value: 'opened', label: L('Offen', 'Open') },
          { value: 'merged', label: L('Gemergt', 'Merged') },
          { value: 'all', label: L('Alle', 'All') },
        ],
      },
      SINCE_PARAM,
    ],
    fields: UNLINKED_MR_FIELDS,
    defaultFields: ['iid', 'title', 'project', 'author', 'updated'],
    titleField: 'title',
  },
  'jenkins.builds': {
    kind: 'jenkins.builds',
    provider: 'jenkins',
    label: L('Jenkins · Job-Läufe', 'Jenkins · builds'),
    description: L('Letzte Builds deiner Jenkins-Jobs, Ordner oder Views', 'Recent builds of your Jenkins jobs, folders or views'),
    params: [
      { key: 'instance', label: L('Jenkins-Instanz', 'Jenkins instance'), type: 'text', placeholder: 'Prod Jenkins', hint: L('Leer: erste verbundene Instanz', 'Empty: first connected instance') },
      { key: 'folder', label: L('Ordner', 'Folder'), type: 'text', placeholder: 'team/backend', hint: L('Optionaler Jenkins-Ordnerpfad (leer: Root)', 'Optional Jenkins folder path (empty: root)') },
      { key: 'view', label: L('View', 'View'), type: 'text', placeholder: 'Production' },
      { key: 'job', label: L('Job-Name oder Pfad', 'Job name or path'), type: 'text', placeholder: 'api-deploy' },
      { key: 'perJob', label: L('Läufe je Job', 'Runs per job'), type: 'number', default: 10, min: 1, max: 30 },
      { key: 'latestOnly', label: L('Nur den letzten Lauf je Job', 'Only the latest run per job'), type: 'bool', default: false },
    ],
    fields: JENKINS_BUILD_FIELDS,
    defaultFields: ['job', 'number', 'status', 'parameters', 'duration', 'finished'],
    titleField: 'title',
  },
};

export const COCKPIT_SOURCE_KINDS = Object.keys(COCKPIT_SOURCES) as CockpitBuiltInSourceKind[];
export const PLUGIN_SOURCE_RE = /^plugin:[a-z][a-z0-9-]{1,30}[a-z0-9]:[a-z][a-z0-9_-]{0,39}$/;

const registeredPluginSources = new Map<string, CockpitSourceDef>();

/** Registers active plugin cockpit sources (on the client from `/api/cockpit/connections`) */
export function setPluginCockpitSources(defs: readonly CockpitSourceDef[]): void {
  registeredPluginSources.clear();
  for (const d of defs) if (PLUGIN_SOURCE_RE.test(d.kind)) registeredPluginSources.set(d.kind, d);
}

/** Looks up a built-in or plugin source definition */
export function sourceDef(kind: string, extra?: readonly CockpitSourceDef[]): CockpitSourceDef | undefined {
  if (kind in COCKPIT_SOURCES) return COCKPIT_SOURCES[kind as CockpitBuiltInSourceKind];
  const fromExtra = extra?.find((s) => s.kind === kind);
  return fromExtra ?? registeredPluginSources.get(kind);
}

/** All built-in + active plugin sources */
export function listCockpitSources(extra?: readonly CockpitSourceDef[]): CockpitSourceDef[] {
  const byKind = new Map<string, CockpitSourceDef>(Object.values(COCKPIT_SOURCES).map((d) => [d.kind, d]));
  for (const d of extra ?? registeredPluginSources.values()) if (PLUGIN_SOURCE_RE.test(d.kind)) byKind.set(d.kind, d);
  return [...byKind.values()];
}

export const isCockpitSourceKind = (v: unknown): v is CockpitSourceKind => typeof v === 'string' && (v in COCKPIT_SOURCES || PLUGIN_SOURCE_RE.test(v));

export function fieldDef(kind: CockpitSourceKind, key: string, extra?: readonly CockpitSourceDef[]): CockpitFieldDef | undefined {
  return sourceDef(kind, extra)?.fields.find((f) => f.key === key);
}

// ------------------------------------------------------------------ normalizing

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
// eslint-disable-next-line no-control-regex
const clean = (v: unknown, max = MAX_TEXT): string => str(v, max).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

let idCounter = 0;
/** A short id for widgets; random enough to keep pasted widgets apart */
export function newWidgetId(): string {
  idCounter = (idCounter + 1) % 1296;
  return `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}${idCounter.toString(36)}`;
}

/** A source's parameters checked against its definition (after placeholders were filled in, too) */
export const normalizeSourceParams = (kind: CockpitSourceKind, raw: unknown, extra?: readonly CockpitSourceDef[]): Record<string, CockpitParamValue> => normalizeParams(kind, raw, extra);

/** Options of a plugin view as stored: plain values only (the client checks them against the view's definition) */
function normalizeViewOptions(raw: unknown): Record<string, CockpitParamValue> | undefined {
  const out: Record<string, CockpitParamValue> = {};
  for (const [k, v] of Object.entries(obj(raw) ?? {}).slice(0, 20)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(k)) continue;
    if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (Array.isArray(v)) {
      const list = v.map((x) => clean(x, 200)).filter(Boolean).slice(0, 30);
      if (list.length) out[k] = list;
    } else if (typeof v === 'string') {
      const t = clean(v, 500);
      if (t) out[k] = t;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeParams(kind: CockpitSourceKind, raw: unknown, extra?: readonly CockpitSourceDef[]): Record<string, CockpitParamValue> {
  const input = obj(raw) ?? {};
  const defList = sourceDef(kind, extra)?.params;
  if (!defList) {
    const out: Record<string, CockpitParamValue> = {};
    for (const [k, v] of Object.entries(input).slice(0, 30)) {
      if (!/^[A-Za-z0-9_.-]{1,60}$/.test(k)) continue;
      if (typeof v === 'boolean') out[k] = v;
      else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
      else if (Array.isArray(v)) {
        const list = v.map((x) => clean(x, 200)).filter(Boolean).slice(0, 30);
        if (list.length) out[k] = list;
      } else {
        const s = clean(v, 1000);
        if (s) out[k] = s;
      }
    }
    return out;
  }
  return normalizeParamValues(defList, input);
}

/** Values checked against parameter definitions (a source's parameters, a plugin view's options) */
export function normalizeParamValues(defList: readonly CockpitParamDef[], raw: unknown): Record<string, CockpitParamValue> {
  const input = obj(raw) ?? {};
  const out: Record<string, CockpitParamValue> = {};
  for (const def of defList) {
    const v = input[def.key];
    if (v === undefined || v === null || v === '') {
      if (def.default !== undefined) out[def.key] = def.default;
      continue;
    }
    // A placeholder stays as written; the server checks the value once it is filled in
    if (typeof v === 'string' && v.includes('{{') && def.type !== 'list') {
      out[def.key] = clean(v, 1000);
      continue;
    }
    switch (def.type) {
      case 'enum': {
        const s = clean(v, 100);
        out[def.key] = def.options?.some((o) => o.value === s) ? s : (def.default ?? def.options?.[0]?.value ?? '');
        break;
      }
      case 'bool':
        out[def.key] = v === true || v === 'true' || v === 'yes';
        break;
      case 'number': {
        const n = Math.round(Number(v));
        if (Number.isFinite(n)) out[def.key] = Math.min(def.max ?? 1000, Math.max(def.min ?? 0, n));
        else if (def.default !== undefined) out[def.key] = def.default;
        break;
      }
      case 'list': {
        const list = (Array.isArray(v) ? v : String(v).split(','))
          .map((x) => clean(x, 200))
          .filter(Boolean)
          .slice(0, 30);
        if (list.length) out[kOrDefKey(def)] = list;
        break;
      }
      default: {
        const s = clean(v, 1000);
        if (s) out[def.key] = s;
      }
    }
  }
  return out;
}

const kOrDefKey = (def: CockpitParamDef) => def.key;

function normalizeFilter(kind: CockpitSourceKind, raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitFilter | null {
  const f = obj(raw);
  if (!f) return null;
  const field = clean(f.field, 60);
  const op = f.op as CockpitFilterOp;
  const def = sourceDef(kind, extra);
  const validField = def ? !!fieldDef(kind, field, extra) : /^[A-Za-z0-9_.-]{1,60}$/.test(field);
  if (!validField || !COCKPIT_FILTER_OPS.includes(op)) return null;
  return { field, op, value: clean(f.value, 300) };
}

const columnsOf = (v: unknown, fallback: number): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(COCKPIT_MAX_COLUMNS, n) : fallback;
};

const STATE_OP_SIGNS: Record<string, CockpitStateOp> = { '=': 'eq', '==': 'eq', '!=': 'ne', '≠': 'ne', '>': 'gt', '>=': 'ge', '≥': 'ge', '<': 'lt', '<=': 'le', '≤': 'le' };

/** A state from untrusted JSON; `when: "> 0"` is short for `op` and `value` */
function normalizeState(raw: unknown): CockpitState | null {
  const o = obj(raw);
  if (!o) return null;
  let op = o.op as CockpitStateOp;
  let value = Number(o.value);
  const when = typeof o.when === 'string' ? /^\s*(==|!=|>=|<=|[=≠><≥≤])\s*(-?\d+(?:\.\d+)?)\s*$/.exec(o.when) : null;
  if (when) {
    op = STATE_OP_SIGNS[when[1]];
    value = Number(when[2]);
  }
  if (!COCKPIT_STATE_OPS.includes(op) || !Number.isFinite(value)) return null;
  return {
    op,
    value,
    label: clean(o.label, 80),
    icon: COCKPIT_STATE_ICONS.includes(o.icon as CockpitStateIcon) ? (o.icon as CockpitStateIcon) : 'none',
    tone: COCKPIT_STATE_TONES.includes(o.tone as CockpitStateTone) ? (o.tone as CockpitStateTone) : 'neutral',
  };
}

function normalizeWidgetActions(raw: unknown): CockpitWidgetAction[] {
  if (!Array.isArray(raw)) return [];
  const out: CockpitWidgetAction[] = [];
  for (const item of raw.slice(0, MAX_ACTIONS)) {
    const o = obj(item);
    if (!o) continue;
    const label = clean(o.label, 80);
    const url = clean(o.url, 1000);
    if (!label || !url) continue;
    const icon = COCKPIT_ACTION_ICONS.includes(o.icon as CockpitActionIcon) ? (o.icon as CockpitActionIcon) : undefined;
    const position = o.position === 'header' ? ('header' as const) : undefined;
    out.push({
      id: /^[A-Za-z0-9_-]{1,40}$/.test(str(o.id)) ? str(o.id) : newWidgetId(),
      label,
      url,
      ...(icon && icon !== 'link' ? { icon } : {}),
      ...(position ? { position } : {}),
    });
  }
  return out;
}

/** A layout widget from untrusted JSON; null when it is not one */
export function normalizeLayoutWidget(raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitLayoutWidget | null {
  const w = obj(raw);
  if (!w || (w.kind !== 'heading' && w.kind !== 'divider' && w.kind !== 'filter' && w.kind !== 'nav')) return null;
  const kind = w.kind;
  const title = clean(w.title, 120);
  if (kind === 'heading' && !title) return null;
  const subtitle = kind === 'heading' ? clean(w.subtitle, 240) : '';
  const fields = kind === 'filter' ? normalizeFilterFields(w.fields, extra) : [];
  return {
    id: /^[A-Za-z0-9_-]{1,40}$/.test(str(w.id)) ? str(w.id) : newWidgetId(),
    kind,
    title,
    ...(subtitle ? { subtitle } : {}),
    width: columnsOf(w.width, COCKPIT_MAX_COLUMNS),
    ...(kind === 'filter' ? { fields } : {}),
    ...(kind === 'nav' ? {
      buttons: normalizeNavButtons(w.buttons),
      layout: w.layout === 'grid' ? 'grid' : 'row',
      size: w.size === 'compact' || w.size === 'large' ? w.size : 'normal',
    } : {}),
  };
}

const VAR_KEY_RE = /^[\p{L}\p{N}_.-]{1,60}$/u;

function normalizeOptions(raw: unknown): CockpitFilterOption[] {
  const seen = new Set<string>();
  const out: CockpitFilterOption[] = [];
  for (const o of Array.isArray(raw) ? raw : []) {
    const x = obj(o);
    const value = clean(x ? x.value : o, 200);
    if (!value || value.includes(',') || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label: clean(x?.label, 120) || value });
    if (out.length >= MAX_FILTER_OPTIONS) break;
  }
  return out;
}

function normalizeOptionSource(raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitOptionSource | undefined {
  const o = obj(raw);
  if (!o || !isCockpitSourceKind(o.kind)) return undefined;
  const kind = o.kind;
  const def = sourceDef(kind, extra);
  const field = (k: unknown) => {
    const f = clean(k, 60);
    return f && (def ? !!fieldDef(kind, f, extra) : /^[A-Za-z0-9_.-]{1,60}$/.test(f)) ? f : '';
  };
  const value = field(o.value) || def?.titleField || '';
  if (!value) return undefined;
  const label = field(o.label);
  return { kind, params: normalizeParams(kind, o.params, extra), value, ...(label && label !== value ? { label } : {}) };
}

/** The fields of a quick filter from untrusted JSON: each with a unique variable */
export function normalizeFilterFields(raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitFilterField[] {
  const vars = new Set<string>();
  const out: CockpitFilterField[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const f = obj(item);
    if (!f) continue;
    const name = clean(f.var, 60);
    if (!VAR_KEY_RE.test(name) || name.startsWith('this.') || vars.has(name)) continue;
    vars.add(name);
    const type = COCKPIT_FILTER_FIELD_TYPES.includes(f.type as CockpitFilterFieldType) ? (f.type as CockpitFilterFieldType) : 'select';
    const source = type === 'select' || type === 'multi' ? normalizeOptionSource(f.source, extra) : undefined;
    const options = type === 'select' || type === 'multi' ? normalizeOptions(f.options) : [];
    let def = clean(f.default, 1000);
    if (type === 'toggle') def = def === 'on' ? 'on' : 'off';
    if (type === 'multi' && def !== FILTER_ALL) def = [...new Set(def.split(',').map((x) => x.trim()).filter(Boolean))].join(',');
    out.push({
      id: /^[A-Za-z0-9_-]{1,40}$/.test(str(f.id)) ? str(f.id) : newWidgetId(),
      label: clean(f.label, 80) || name,
      var: name,
      type,
      options,
      ...(source ? { source } : {}),
      default: def,
      ...(type === 'toggle' ? { on: clean(f.on, 200) || 'true', off: clean(f.off, 200) || 'false' } : {}),
    });
    if (out.length >= COCKPIT_MAX_FILTER_FIELDS) break;
  }
  return out;
}

/** Dynamic variables from untrusted JSON; a name may only be defined once */
export function normalizeComputed(raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitComputedVar[] {
  const names = new Set<string>();
  const out: CockpitComputedVar[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const c = obj(item);
    const name = clean(c?.name, 60);
    if (!c || !VAR_KEY_RE.test(name) || name.startsWith('this.') || names.has(name)) continue;
    const input = clean(c.input, 60);
    if (c.from === 'map' && VAR_KEY_RE.test(input)) {
      const map = (Array.isArray(c.map) ? c.map : Object.entries(obj(c.map) ?? {}).map(([key, value]) => ({ key, value })))
        .map((m) => obj(m))
        .filter((m): m is Obj => !!m)
        .map((m) => ({ key: clean(m.key, 200), value: clean(m.value, 500) }))
        .filter((m) => m.key)
        .slice(0, 50);
      const fallback = clean(c.fallback, 500);
      out.push({ name, from: 'map', input, map, ...(fallback ? { fallback } : {}) });
    } else if (c.from === 'since' && VAR_KEY_RE.test(input)) {
      out.push({ name, from: 'since', input });
    } else if (c.from === 'source') {
      const src = obj(c.source);
      if (!src || !isCockpitSourceKind(src.kind)) continue;
      const kind = src.kind;
      const field = clean(c.field, 60);
      const def = sourceDef(kind, extra);
      if (!field || (def && !fieldDef(kind, field, extra))) continue;
      const sort = obj(c.sort);
      const sortField = clean(sort?.field, 60);
      out.push({
        name,
        from: 'source',
        source: { kind, params: normalizeParams(kind, src.params, extra) },
        field,
        ...(sortField && (!def || fieldDef(kind, sortField, extra)) ? { sort: { field: sortField, dir: sort?.dir === 'asc' ? ('asc' as const) : ('desc' as const) } } : {}),
      });
    } else continue;
    names.add(name);
    if (out.length >= COCKPIT_MAX_COMPUTED) break;
  }
  return out;
}

/** A widget from untrusted JSON (a paste, a note, a request); null when it is not one */
export function normalizeWidget(raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitWidget | null {
  const w = obj(raw);
  const source = obj(w?.source);
  if (!w || !source || !isCockpitSourceKind(source.kind)) return null;
  const kind = source.kind;
  const def = sourceDef(kind, extra);
  const known = (k: unknown): k is string =>
    typeof k === 'string' && (def ? !!fieldDef(kind, k, extra) : /^[A-Za-z0-9_.-]{1,60}$/.test(k));
  const fields = Array.isArray(w.fields) ? [...new Set(w.fields.filter(known))].slice(0, 12) : [];
  const sort = obj(w.sort);
  // A plugin view is kept as written, plugin or not: servers and devices without the plugin must not rewrite it
  const pluginView = isPluginView(w.view);
  const view: CockpitView = pluginView ? (w.view as CockpitPluginView) : viewsOf(kind).includes(w.view as CockpitView) ? (w.view as CockpitView) : 'list';
  const viewOptions = pluginView ? normalizeViewOptions(w.viewOptions) : undefined;
  const limit = Math.round(Number(w.limit));
  const rawHeatmapRuns = Math.round(Number(w.heatmapRuns));
  const heatmapRuns =
    Number.isFinite(rawHeatmapRuns) && rawHeatmapRuns >= COCKPIT_HEATMAP_RUNS.min
      ? Math.min(COCKPIT_HEATMAP_RUNS.max, rawHeatmapRuns)
      : undefined;
  const highlight = (Array.isArray(w.highlight) ? w.highlight : [])
    .map((h): CockpitHighlight | null => {
      const o = obj(h);
      const when = normalizeFilter(kind, o?.when, extra);
      if (!when) return null;
      return {
        when,
        tone: COCKPIT_TONES.includes(o!.tone as CockpitTone) ? (o!.tone as CockpitTone) : 'amber',
        ...(isCockpitColor(o!.color) ? { color: o!.color.toLowerCase() } : {}),
        ...(o!.fill === true ? { fill: true } : {}),
      };
    })
    .filter((h): h is CockpitHighlight => !!h)
    .slice(0, MAX_FILTERS);
  const rawBuckets = Math.round(Number(w.buckets));
  const buckets =
    Number.isFinite(rawBuckets) && rawBuckets >= COCKPIT_TIMELINE_BUCKETS.min ? Math.min(COCKPIT_TIMELINE_BUCKETS.max, rawBuckets) : undefined;
  const bucket = COCKPIT_BUCKETS.includes(w.bucket as CockpitBucket) ? (w.bucket as CockpitBucket) : undefined;
  const states = (Array.isArray(w.states) ? w.states : []).map(normalizeState).filter((x): x is CockpitState => !!x).slice(0, MAX_STATES);
  const actions = normalizeWidgetActions(w.actions);
  const params = normalizeParams(kind, source.params, extra);
  const filters = (Array.isArray(w.filters) ? w.filters : [])
    .map((f) => normalizeFilter(kind, f, extra))
    .filter((f): f is CockpitFilter => !!f)
    .slice(0, MAX_FILTERS);
  // Migrate pre-v2 `gitlab.jobs` widgets ("GitLab · failed CI jobs") to generic CI jobs with an explicit failed filter
  const rawV = Number(w.v);
  const isLegacyGitlabJobs = kind === 'gitlab.jobs' && (!Number.isFinite(rawV) || rawV < 2);
  if (isLegacyGitlabJobs) {
    if (obj(source.params)?.latestOnly === undefined) params.latestOnly = true;
    if (!filters.some((f) => f.field === 'status')) filters.unshift({ field: 'status', op: 'eq', value: 'failed' });
  }
  return {
    id: /^[A-Za-z0-9_-]{1,40}$/.test(str(w.id)) ? str(w.id) : newWidgetId(),
    title: clean(w.title, 120) || def?.label.de || kind,
    source: { kind, params },
    filters: filters.slice(0, MAX_FILTERS),
    ...(sort && known(sort.field) ? { sort: { field: sort.field as string, dir: sort.dir === 'asc' ? ('asc' as const) : ('desc' as const) } } : {}),
    limit: Number.isFinite(limit) && limit > 0 ? Math.min(COCKPIT_LIMIT.max, limit) : COCKPIT_LIMIT.default,
    view,
    ...(viewOptions ? { viewOptions } : {}),
    fields: fields.length ? fields : [...(def?.defaultFields ?? [])],
    ...(known(w.groupBy) ? { groupBy: w.groupBy as string } : {}),
    ...(known(w.splitBy) && (pluginView || view === 'bars' || view === 'progress' || view === 'matrix') ? { splitBy: w.splitBy as string } : {}),
    ...(known(w.valueField) && (pluginView || view === 'line' || view === 'segments') ? { valueField: w.valueField as string } : {}),
    ...(known(w.mainField) && view === 'segments' ? { mainField: w.mainField as string } : {}),
    ...(heatmapRuns !== undefined ? { heatmapRuns } : {}),
    ...(BUCKET_VIEWS.includes(view as CockpitBuiltInView) && bucket ? { bucket } : {}),
    ...(BUCKET_VIEWS.includes(view as CockpitBuiltInView) && buckets !== undefined ? { buckets } : {}),
    highlight,
    states,
    notify: w.notify === true,
    width: columnsOf(w.width, 1),
    ...(actions.length ? { actions } : {}),
    ...(w.hideBuiltInActions === true ? { hideBuiltInActions: true } : {}),
    // The header is the default since 1.x; only the footer is written out
    ...(w.builtInActionsPosition === 'footer' ? { builtInActionsPosition: 'footer' as const } : {}),
    ...(kind === 'gitlab.jobs' ? { v: 2 } : Number.isFinite(rawV) && rawV >= 2 ? { v: rawV } : {}),
  };
}

export function normalizeDashboardItem(raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitDashboardItem | null {
  return normalizeLayoutWidget(raw, extra) ?? normalizeWidget(raw, extra);
}

export function normalizeDashboard(raw: unknown, extra?: readonly CockpitSourceDef[]): CockpitDashboard {
  const d = obj(raw) ?? {};
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(d.vars) ?? {}).slice(0, 50)) {
    if (/^[\p{L}\p{N}_.-]{1,60}$/u.test(k)) vars[k] = clean(v, 300);
  }
  const refresh = Math.round(Number(d.refreshMinutes));
  const seen = new Set<string>();
  const widgets = (Array.isArray(d.widgets) ? d.widgets : [])
    .map((item) => normalizeDashboardItem(item, extra))
    .filter((w): w is CockpitDashboardItem => !!w)
    .map((w) => (seen.has(w.id) ? { ...w, id: newWidgetId() } : (seen.add(w.id), w)))
    .slice(0, COCKPIT_MAX_WIDGETS);
  const computed = normalizeComputed(d.computed, extra);
  return {
    title: clean(d.title, 120) || 'Dashboard',
    refreshMinutes: Number.isFinite(refresh) && refresh >= 0 ? Math.min(120, refresh) : 5,
    vars,
    ...(computed.length ? { computed } : {}),
    columns: columnsOf(d.columns, 2),
    widgets,
  };
}

/** A new widget of a source with its defaults */
export function blankWidget(kind: CockpitSourceKind, lang: 'de' | 'en' = 'de', extra?: readonly CockpitSourceDef[]): CockpitWidget {
  const def = sourceDef(kind, extra) ?? COCKPIT_SOURCES['gitlab.mrs'];
  return normalizeWidget(
    { title: def.label[lang], source: { kind: def.kind, params: {} }, fields: def.defaultFields, ...(def.kind === 'gitlab.jobs' ? { v: 2 } : {}), ...(def.kind === 'jira.git' ? { view: 'relations' } : {}) },
    extra
  )!;
}

/** A new grouping or separator widget with its defaults */
export function blankLayoutWidget(kind: CockpitLayoutKind, width = COCKPIT_MAX_COLUMNS, lang: 'de' | 'en' = 'de'): CockpitLayoutWidget {
  const de = lang === 'de';
  return {
    id: newWidgetId(),
    kind,
    title: kind === 'heading' ? (de ? 'Abschnitt' : 'Section') : kind === 'filter' ? (de ? 'Schnellfilter' : 'Quick filter') : '',
    width: kind === 'filter' ? COCKPIT_MAX_COLUMNS : Math.max(1, Math.min(COCKPIT_MAX_COLUMNS, width)),
    ...(kind === 'filter'
      ? {
          fields: normalizeFilterFields([
            {
              label: de ? 'Zeitraum' : 'Period',
              var: 'zeitraum',
              type: 'select',
              options: [
                { value: '7d', label: de ? '7 Tage' : '7 days' },
                { value: '14d', label: de ? '14 Tage' : '14 days' },
                { value: '30d', label: de ? '30 Tage' : '30 days' },
              ],
              default: '14d',
            },
          ]),
        }
      : {}),
  };
}

// ------------------------------------------------------------------ dashboard note

const BLOCK_RE = new RegExp(`^(\`{3,}|~{3,})[ \\t]*${DASHBOARD_BLOCK}[ \\t]*\\n([\\s\\S]*?)\\n\\1[ \\t]*$`, 'm');

/** The dashboard a note holds; null when the note is no dashboard or its block is unreadable */
export function parseDashboardNote(content: string, extra?: readonly CockpitSourceDef[]): CockpitDashboard | null {
  const { data, body } = parseFrontmatter(content);
  if (data.type && data.type !== DASHBOARD_TYPE) return null;
  const m = BLOCK_RE.exec(body);
  if (!m) return null;
  try {
    return normalizeDashboard(JSON.parse(m[2]), extra);
  } catch {
    return null;
  }
}

export function serializeDashboard(d: CockpitDashboard, extra?: readonly CockpitSourceDef[]): string {
  const json = JSON.stringify(normalizeDashboard(d, extra), null, 2);
  return `---\ntype: ${DASHBOARD_TYPE}\n---\n\n\`\`\`${DASHBOARD_BLOCK}\n${json}\n\`\`\`\n`;
}

// ------------------------------------------------------------------ sharing

export const SHARE_WIDGET = 'cockpit-widget';
export const SHARE_DASHBOARD = 'cockpit-dashboard';

const stripId = <T extends { id: string }>(w: T): Omit<T, 'id'> => {
  const { id: _id, ...rest } = w;
  return rest;
};

/** A widget as JSON for a colleague (no id, no tokens: a widget never holds one) */
export function shareWidget(w: CockpitDashboardItem): string {
  return JSON.stringify({ kladde: SHARE_WIDGET, v: 1, ...stripId(w) }, null, 2);
}

/** A widget as a ```cockpit block for a note (its JSON without id and share marker; `parseCockpitBlock` reads it back) */
export function cockpitBlockMarkdown(w: CockpitDashboardItem): string {
  return '```cockpit\n' + JSON.stringify(stripId(w), null, 2) + '\n```';
}

/** The dashboard variables its widgets use (`{{var:x}}`, not note properties), in order of first use */
export function dashboardVariables(widgets: readonly CockpitDashboardItem[], computed: readonly CockpitComputedVar[] = []): string[] {
  const defined = definedVariables({ widgets: [...widgets], computed: [...computed] });
  const names = new Set<string>();
  for (const w of widgets) for (const n of widgetVariables(w)) if (!n.startsWith('this.') && !defined.has(n)) names.add(n);
  return [...names];
}

/**
 * A whole dashboard as JSON. Its variables (also those the widgets use without a value) travel with empty values so
 * the colleague fills in their own, or with their values when `withValues` is set.
 */
export function shareDashboard(d: CockpitDashboard, opts: { withValues?: boolean } = {}): string {
  const defined = definedVariables(d);
  const names = [...new Set([...Object.keys(d.vars).filter((k) => !defined.has(k)), ...dashboardVariables(d.widgets, d.computed)])];
  const vars = Object.fromEntries(names.map((k) => [k, opts.withValues ? (d.vars[k] ?? '') : '']));
  return JSON.stringify(
    { kladde: SHARE_DASHBOARD, v: 1, title: d.title, refreshMinutes: d.refreshMinutes, columns: d.columns, vars, ...(d.computed?.length ? { computed: d.computed } : {}), widgets: d.widgets.map(stripId) },
    null,
    2
  );
}

export type SharedCockpit = { kind: 'widgets'; widgets: CockpitDashboardItem[] } | { kind: 'dashboard'; dashboard: CockpitDashboard };

/**
 * What a paste holds: a shared widget, a list of them, a dashboard, or a ```cockpit block. Every widget gets a new id.
 * Null when it is none of these.
 */
export function readShared(text: string, extra?: readonly CockpitSourceDef[]): SharedCockpit | null {
  const src = text.trim().replace(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/, '$2');
  let data: unknown;
  try {
    data = JSON.parse(src);
  } catch {
    const block = parseCockpitBlock(src, extra);
    return block ? { kind: 'widgets', widgets: [{ ...block, id: newWidgetId() }] } : null;
  }
  const o = obj(data);
  if (o && (o.kladde === SHARE_DASHBOARD || (Array.isArray(o.widgets) && !o.source))) {
    const dashboard = normalizeDashboard(o, extra);
    return { kind: 'dashboard', dashboard: { ...dashboard, widgets: dashboard.widgets.map((w) => ({ ...w, id: newWidgetId() })) } };
  }
  const list = (Array.isArray(data) ? data : [data])
    .map((item) => normalizeDashboardItem(item, extra))
    .filter((w): w is CockpitDashboardItem => !!w)
    .map((w) => ({ ...w, id: newWidgetId() }));
  return list.length ? { kind: 'widgets', widgets: list.slice(0, COCKPIT_MAX_WIDGETS) } : null;
}

// ------------------------------------------------------------------ blocks in notes

const WIDGET_KEYS = new Set(['title', 'source', 'kind', 'view', 'fields', 'limit', 'sort', 'groupBy', 'heatmapRuns', 'bucket', 'buckets', 'splitBy', 'valueField', 'mainField', 'filters', 'highlight', 'states', 'width', 'notify', 'params', 'actions', 'hideBuiltInActions', 'builtInActionsPosition', 'viewOptions', 'v']);

const yamlText = (v: YamlValue | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * A ```cockpit block in a note: the JSON of a widget, or a short YAML form
 *
 *   source: gitlab.mrs
 *   title: Offene MRs zum Ticket
 *   project: {{this.repo}}
 *   search: {{this.jira}}
 *   fields: [iid, title, status]
 *   sort: -updated
 *
 * where every key that is not a widget key is a parameter of the source.
 */
export function parseCockpitBlock(src: string, extra?: readonly CockpitSourceDef[]): CockpitDashboardItem | null {
  const text = src.trim();
  if (!text) return null;
  if (text.startsWith('{')) {
    try {
      const raw: unknown = JSON.parse(text);
      return obj(raw)?.kind === 'nav' ? normalizeLayoutWidget(raw, extra) : normalizeWidget(raw, extra);
    } catch {
      return null;
    }
  }
  let y: Record<string, YamlValue>;
  try {
    y = parseYaml(text);
  } catch {
    return null;
  }
  if (y.kind === 'nav') return normalizeLayoutWidget(y, extra);
  const kind = yamlText(y.source) ?? yamlText(y.kind);
  if (!isCockpitSourceKind(kind)) return null;
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(y)) if (!WIDGET_KEYS.has(k)) params[k] = v;
  const sortText = yamlText(y.sort)?.trim();
  const list = (v: YamlValue | undefined) => (Array.isArray(v) ? v : typeof v === 'string' ? v.replace(/^\[|\]$/g, '').split(',') : []).map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
  return normalizeWidget({
    title: yamlText(y.title),
    source: { kind, params },
    view: yamlText(y.view),
    ...(y.viewOptions && typeof y.viewOptions === 'object' && !Array.isArray(y.viewOptions) ? { viewOptions: y.viewOptions } : {}),
    fields: list(y.fields),
    limit: yamlText(y.limit),
    groupBy: yamlText(y.groupBy),
    splitBy: yamlText(y.splitBy),
    valueField: yamlText(y.valueField),
    mainField: yamlText(y.mainField),
    heatmapRuns: yamlText(y.heatmapRuns),
    bucket: yamlText(y.bucket),
    buckets: yamlText(y.buckets),
    width: yamlText(y.width),
    states: Array.isArray(y.states) ? y.states : [],
    ...(Array.isArray(y.filters) ? { filters: y.filters } : {}),
    ...(Array.isArray(y.actions) ? { actions: y.actions } : {}),
    ...(y.hideBuiltInActions === 'true' ? { hideBuiltInActions: true } : {}),
    ...(yamlText(y.builtInActionsPosition) === 'footer' ? { builtInActionsPosition: 'footer' } : {}),
    ...(y.v !== undefined ? { v: Number(yamlText(y.v)) } : {}),
    ...(sortText ? { sort: { field: sortText.replace(/^[-+]/, ''), dir: sortText.startsWith('-') ? 'desc' : 'asc' } } : {}),
  }, extra);
}

// ------------------------------------------------------------------ variables

const VAR_NAME_RE = /^[\p{L}\p{N}_.-]{1,60}$/u;
export const ME_TOKEN = '{{me}}';

/**
 * Linear scanner for `{{var:name|fallback}}`, `{{this.key|fallback}}` and `{{me}}` placeholders without
 * backtracking regular expressions.
 */
function scanPlaceholders(
  input: string,
  onVar: (key: string, fallback: string | undefined) => string,
  onMe?: () => string
): string {
  let out = '';
  let pos = 0;
  while (pos < input.length) {
    const start = input.indexOf('{{', pos);
    if (start === -1) {
      out += input.slice(pos);
      break;
    }
    const end = input.indexOf('}}', start + 2);
    if (end === -1) {
      out += input.slice(pos);
      break;
    }
    const inner = input.slice(start + 2, end);
    const nested = inner.indexOf('{{');
    if (nested !== -1) {
      out += input.slice(pos, start + 2 + nested);
      pos = start + 2 + nested;
      continue;
    }
    if (inner.includes('}')) {
      out += input.slice(pos, start + 2);
      pos = start + 2;
      continue;
    }
    const trimmed = inner.trim();
    if (onMe && trimmed === 'me') {
      out += input.slice(pos, start) + onMe();
      pos = end + 2;
      continue;
    }
    const pipe = inner.indexOf('|');
    const head = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
    const fallback = pipe === -1 ? undefined : inner.slice(pipe + 1);
    let key = '';
    if (head.startsWith('var:')) {
      const name = head.slice(4).trimStart();
      if (VAR_NAME_RE.test(name)) key = name;
    } else if (head.startsWith('this.')) {
      const prop = head.slice(5);
      if (VAR_NAME_RE.test(prop)) key = `this.${prop}`;
    }
    if (!key) {
      out += input.slice(pos, start + 2);
      pos = start + 2;
      continue;
    }
    out += input.slice(pos, start) + onVar(key, fallback);
    pos = end + 2;
  }
  return out;
}

/** Names a widget's parameters, custom actions and navigation buttons use (`{{var:x}}` as `x`, `{{this.x}}` as `this.x`) */
export function widgetVariables(w: CockpitDashboardItem): string[] {
  const out = new Set<string>();
  const collect = (s: string) =>
    scanPlaceholders(s, (key) => {
      out.add(key);
      return '';
    });
  if (isLayoutWidget(w)) {
    for (const b of w.buttons ?? []) {
      collect(b.label);
      collect(b.destination);
      if (b.tooltip) collect(b.tooltip);
    }
    return [...out];
  }
  for (const v of Object.values(w.source.params)) {
    for (const s of Array.isArray(v) ? v : [String(v)]) collect(s);
  }
  for (const a of w.actions ?? []) collect(a.url);
  for (const f of w.filters) collect(f.value);
  for (const h of w.highlight) collect(h.when.value);
  return [...out];
}

const NAV_NOTE = /^\[\[([^\[\]\r\n]+)\]\]$/;
const NAV_NOTE_ID = /^[A-Za-z0-9_-]{8,64}$/;

export type CockpitNavTarget = { kind: 'wiki' | 'note' | 'route' | 'external'; value: string };

/** Classify a filled destination, before it is handed to the app router or used as an href. */
export function cockpitNavTarget(value: string): CockpitNavTarget | null {
  const wiki = NAV_NOTE.exec(value);
  if (wiki?.[1].trim()) return { kind: 'wiki', value: wiki[1].trim() };
  if (NAV_NOTE_ID.test(value)) return { kind: 'note', value };
  if (!safeUrl(value) || /[\s\\{}]/.test(value)) return null;
  try {
    if (/^\/(?!\/)/.test(value)) {
      const url = new URL(value, 'https://kladde.invalid');
      // Reject malformed escapes before the router decodes the path.
      decodeURI(url.pathname);
      return url.pathname.startsWith('//') ? null : { kind: 'route', value: url.pathname + url.search + url.hash };
    }
    if (!/^https?:\/\/[^/]/i.test(value)) return null;
    const url = new URL(value);
    return url.username || url.password ? null : { kind: 'external', value: url.href };
  } catch {
    return null;
  }
}

export function validNavDestination(destination: string): boolean {
  const probe = scanPlaceholders(destination, () => 'placeholder', () => 'placeholder');
  const target = cockpitNavTarget(probe);
  if (!target || (target.kind === 'wiki' && /[{}]/.test(target.value))) return false;
  // Placeholders can supply components, never the scheme or authority.
  if (target.kind === 'external') return /^https?:\/\/[^/?#{}]+(?:[/?#]|$)/i.test(destination);
  if (target.kind === 'route') return destination.startsWith('/');
  if (target.kind === 'note') return NAV_NOTE_ID.test(destination);
  return true;
}

function normalizeNavButtons(raw: unknown): CockpitNavButton[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, COCKPIT_MAX_NAV_BUTTONS).flatMap((entry): CockpitNavButton[] => {
    const b = obj(entry);
    if (!b) return [];
    const label = clean(b.label, 120);
    const destination = clean(b.destination, 1200);
    if (!label || !validNavDestination(destination)) return [];
    const tooltip = clean(b.tooltip, 240);
    const icon = COCKPIT_ACTION_ICONS.find((v) => v === b.icon);
    return [{
      label,
      destination,
      color: isCockpitColor(b.color) ? b.color.toLowerCase() : COCKPIT_NAV_TONES.find((v) => v === b.color) ?? 'accent',
      style: COCKPIT_NAV_STYLES.find((v) => v === b.style) ?? 'tonal',
      ...(icon ? { icon } : {}),
      ...(tooltip ? { tooltip } : {}),
      ...(b.hideWhenEmpty === true ? { hideWhenEmpty: true } : {}),
    }];
  });
}

export function resolveNavButton(button: CockpitNavButton, vars: Record<string, string>, me?: string) {
  let missing = false;
  const read = (key: string, fallback?: string) => {
    const value = (Object.hasOwn(vars, key) ? vars[key]?.trim() : '') || fallback?.trim() || '';
    if (!value) missing = true;
    return value;
  };
  const readMe = () => {
    const value = me?.trim() ?? '';
    if (!value) missing = true;
    return value;
  };
  const fill = (value: string) => scanPlaceholders(value, read, readMe);
  const label = fill(button.label).trim();
  const tooltip = button.tooltip ? fill(button.tooltip).trim() : '';
  let target: CockpitNavTarget | null = null;
  if (validNavDestination(button.destination)) {
    const values: Record<string, string> = {};
    let emptyDestination = false;
    const wiki = button.destination.startsWith('[[');
    let nextSlot = 0;
    const valueForDestination = (value: string) => {
      if (!value) emptyDestination = true;
      if (wiki) return value;
      const key = `slot${nextSlot++}`;
      values[key] = value;
      return `{{var:${key}}}`;
    };
    const source = scanPlaceholders(button.destination, (key, fallback) => valueForDestination(read(key, fallback)), () => valueForDestination(readMe()));
    if (!emptyDestination) {
      // The URL resolver encodes each value as a component, including the values of me and this.key.
      const resolved = wiki ? { url: source, complete: true } : resolveVariableUrl(source, fixedVariableScope(values), (value) => {
        try {
          return encodeURIComponent(value);
        } catch {
          // A lone surrogate has no UTF-8 encoding; fail the final destination check.
          return '{}';
        }
      });
      if (resolved.complete) target = cockpitNavTarget(resolved.url);
    }
  }
  return { label: label || button.label, tooltip, target, hidden: missing && button.hideWhenEmpty === true };
}

function fillFilter(f: CockpitFilter, vars: Record<string, string>, me: string | undefined, missing: Set<string>): CockpitFilter {
  if (!f.value.includes('{{')) return f;
  const value = scanPlaceholders(
    f.value,
    (key, fallback) => {
      const v = vars[key]?.trim();
      if (v) return v;
      if (fallback !== undefined) return fallback.trim();
      missing.add(key);
      return '';
    },
    () => {
      if (me?.trim()) return me.trim();
      missing.add('me');
      return '';
    }
  );
  return { ...f, value };
}

/**
 * The filters with `{{var:name|fallback}}`, `{{this.key}}` and `{{me}}` filled in. `missing` lists the names without a
 * value or fallback (`me` when no account is known); a widget with one reports `missing_var` like for its parameters.
 */
export function resolveFilters(filters: readonly CockpitFilter[], vars: Record<string, string>, me?: string): { filters: CockpitFilter[]; missing: string[] } {
  const missing = new Set<string>();
  const out = filters.map((f) => fillFilter(f, vars, me, missing));
  return { filters: out, missing: [...missing] };
}

/** The highlight rules with their placeholders filled; a rule whose placeholder has no value is left out */
export function resolveHighlights(highlight: readonly CockpitHighlight[], vars: Record<string, string>, me?: string): CockpitHighlight[] {
  const out: CockpitHighlight[] = [];
  for (const h of highlight) {
    const missing = new Set<string>();
    const when = fillFilter(h.when, vars, me, missing);
    if (!missing.size) out.push(when === h.when ? h : { ...h, when });
  }
  return out;
}

/**
 * The parameters with `{{var:name|fallback}}` and `{{this.key}}` filled from `vars` (keys `name` and `this.key`).
 * `missing` lists the names without a value or fallback; `{{me}}` stays for the server.
 */
export function resolveParams(params: Record<string, CockpitParamValue>, vars: Record<string, string>): { params: Record<string, CockpitParamValue>; missing: string[] } {
  const missing = new Set<string>();
  const fill = (s: string) =>
    scanPlaceholders(s, (key, fallback) => {
      const value = vars[key]?.trim();
      if (value) return value;
      if (fallback !== undefined) return fallback.trim();
      missing.add(key);
      return '';
    });
  const out: Record<string, CockpitParamValue> = {};
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'string') out[k] = fill(v);
    // A list item filled from a multi-value variable (`a,b`) becomes several items
    else if (Array.isArray(v)) out[k] = v.flatMap((x) => (x.includes('{{') ? fill(x).split(',').map((y) => y.trim()) : [fill(x)])).filter(Boolean);
    else out[k] = v;
  }
  return { params: out, missing: [...missing] };
}

// ------------------------------------------------------------------ widget actions

export type CockpitActionIcon =
  | 'compare'
  | 'mr'
  | 'branch'
  | 'jobs'
  | 'project'
  | 'group'
  | 'jira'
  | 'link'
  | 'globe'
  | 'activity'
  | 'code'
  | 'doc'
  | 'zap'
  | 'clock'
  | 'settings'
  | 'dashboard'
  | 'database'
  | 'check'
  | 'star'
  | 'bookmark';

export const COCKPIT_ACTION_ICONS: CockpitActionIcon[] = [
  'link',
  'jobs',
  'mr',
  'compare',
  'branch',
  'project',
  'group',
  'jira',
  'globe',
  'activity',
  'code',
  'doc',
  'zap',
  'clock',
  'settings',
  'dashboard',
  'database',
  'check',
  'star',
  'bookmark',
];

export interface ResolvedWidgetAction {
  id: string;
  label: Localized | string;
  url: string;
  icon: CockpitActionIcon;
}

const trimSlash = (url: string): string => {
  let b = url.length;
  while (b > 0 && url[b - 1] === '/') b--;
  return url.slice(0, b);
};

const encPath = (p: string): string => p.split('/').filter(Boolean).map(encodeURIComponent).join('/');
const isSafePath = (s: string) => /^[A-Za-z0-9_.][A-Za-z0-9_./-]{0,250}$/.test(s) && !s.includes('..') && !s.includes('//');
const isSafeRef = (s: string) => /^[A-Za-z0-9_][A-Za-z0-9_./+-]{0,199}$/.test(s) && !s.includes('..') && !s.includes('//') && !s.endsWith('.lock') && !s.endsWith('/');

function resolveActionString(raw: string, vars: Record<string, string>, me?: string): string | null {
  let missing = false;
  const out = scanPlaceholders(
    raw,
    (key, fallback) => {
      const value = vars[key]?.trim();
      if (value) return value;
      if (fallback !== undefined) return fallback.trim();
      missing = true;
      return '';
    },
    () => {
      if (!me?.trim()) {
        missing = true;
        return '';
      }
      return me.trim();
    }
  );
  return missing ? null : out;
}

/** Fills `{{var:...}}`, `{{this....}}` and `{{me}}` in a custom action URL; null when any placeholder is missing */
export function resolveWidgetActionUrl(rawUrl: string, vars: Record<string, string>, me?: string): string | null {
  return resolveActionString(rawUrl, vars, me);
}

/** GitLab compare URL for `project` showing commits in `from` that `to` lacks */
export function gitlabCompareUrl(gitlabUrl: string, project: string, to: string, from: string): string {
  return `${trimSlash(gitlabUrl)}/${encPath(project)}/-/compare/${encodeURIComponent(to)}...${encodeURIComponent(from)}`;
}

/** Built-in quick actions for a widget's source (Compare / Create MR / GitLab MR list / Jira JQL / Jenkins ...) */
export function builtInWidgetActions(
  w: CockpitWidget,
  vars: Record<string, string>,
  ctx: { gitlabUrl?: string; gitlabUser?: string; jiraUrl?: string; jenkinsUrl?: string }
): ResolvedWidgetAction[] {
  if (w.hideBuiltInActions) return [];
  const { params, missing } = resolveParams(w.source.params, vars);
  if (missing.length) return [];
  const resolveMe = (s: unknown): string => {
    const t = typeof s === 'string' ? s.trim() : '';
    if (!t) return '';
    return resolveActionString(t, vars, ctx.gitlabUser) ?? '';
  };
  const gl = ctx.gitlabUrl ? trimSlash(ctx.gitlabUrl) : '';
  const jira = ctx.jiraUrl ? trimSlash(ctx.jiraUrl) : '';
  const jenkins = ctx.jenkinsUrl ? trimSlash(ctx.jenkinsUrl) : '';
  const kind = w.source.kind;

  if (kind === 'gitlab.compare' && gl) {
    const project = resolveMe(params.project);
    const from = typeof params.from === 'string' ? params.from.trim() : '';
    const to = typeof params.to === 'string' ? params.to.trim() : '';
    if (!project || !from || !to || !isSafePath(project) || !isSafeRef(from) || !isSafeRef(to)) return [];
    const base = `${gl}/${encPath(project)}`;
    return [
      { id: 'compare', label: L('Vergleichen', 'Compare'), url: `${base}/-/compare/${encodeURIComponent(to)}...${encodeURIComponent(from)}`, icon: 'compare' },
      {
        id: 'create-mr',
        label: L('Merge Request erstellen', 'Create merge request'),
        url: `${base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(from)}&merge_request%5Btarget_branch%5D=${encodeURIComponent(to)}`,
        icon: 'mr',
      },
    ];
  }

  if (kind === 'gitlab.mrs' && gl) {
    const project = resolveMe(params.project);
    const group = resolveMe(params.group);
    const state = typeof params.state === 'string' ? params.state : 'opened';
    const scope = typeof params.scope === 'string' ? params.scope : 'authored';
    const q = new URLSearchParams();
    if (state !== 'all') q.set('state', state);
    if (project && isSafePath(project)) {
      const qs = q.toString();
      return [{ id: 'open-mrs', label: L('Merge Requests öffnen', 'Open merge requests'), url: `${gl}/${encPath(project)}/-/merge_requests${qs ? `?${qs}` : ''}`, icon: 'mr' }];
    }
    if (group && isSafePath(group)) {
      const qs = q.toString();
      return [{ id: 'open-mrs', label: L('Merge Requests öffnen', 'Open merge requests'), url: `${gl}/groups/${encPath(group)}/-/merge_requests${qs ? `?${qs}` : ''}`, icon: 'mr' }];
    }
    if (ctx.gitlabUser) {
      if (scope === 'authored') q.set('author_username', ctx.gitlabUser);
      else if (scope === 'review_requested') q.set('reviewer_username', ctx.gitlabUser);
      else if (scope === 'assigned') q.set('assignee_username', ctx.gitlabUser);
    }
    const qs = q.toString();
    return [{ id: 'open-mrs', label: L('Merge Requests in GitLab', 'Merge requests in GitLab'), url: `${gl}/dashboard/merge_requests${qs ? `?${qs}` : ''}`, icon: 'mr' }];
  }

  if (kind === 'gitlab.jobs' && gl) {
    const projects = (Array.isArray(params.projects) ? params.projects : []).map((x) => resolveMe(x)).filter((x) => x && isSafePath(x));
    const group = resolveMe(params.group);
    if (projects.length === 1) {
      return [{ id: 'open-jobs', label: L('CI-Jobs öffnen', 'Open CI jobs'), url: `${gl}/${encPath(projects[0])}/-/jobs`, icon: 'jobs' }];
    }
    if (group && isSafePath(group)) {
      return [{ id: 'open-group', label: L('Gruppe in GitLab', 'Group in GitLab'), url: `${gl}/${encPath(group)}`, icon: 'group' }];
    }
    return [];
  }

  if (kind === 'gitlab.branches' && gl) {
    const project = resolveMe(params.project);
    if (project && isSafePath(project)) {
      return [{ id: 'open-branches', label: L('Branches öffnen', 'Open branches'), url: `${gl}/${encPath(project)}/-/branches`, icon: 'branch' }];
    }
    return [];
  }

  if ((kind === 'gitlab.tags' || kind === 'gitlab.registry' || kind === 'gitlab.packages') && gl) {
    const project = resolveMe(params.project);
    const group = resolveMe(params.group);
    const page = kind === 'gitlab.tags' ? 'tags' : kind === 'gitlab.registry' ? 'container_registry' : 'packages';
    const label = kind === 'gitlab.tags' ? L('Tags öffnen', 'Open tags') : kind === 'gitlab.registry' ? L('Registry öffnen', 'Open registry') : L('Pakete öffnen', 'Open packages');
    if (project && isSafePath(project)) return [{ id: `open-${page}`, label, url: `${gl}/${encPath(project)}/-/${page}`, icon: kind === 'gitlab.tags' ? 'branch' : 'project' }];
    if (kind !== 'gitlab.tags' && group && isSafePath(group)) return [{ id: `open-${page}`, label, url: `${gl}/groups/${encPath(group)}/-/${page}`, icon: 'group' }];
    return [];
  }

  if (kind === 'gitlab.projects' && gl) {
    const group = resolveMe(params.group);
    return [{ id: 'open-projects', label: L('In GitLab öffnen', 'Open in GitLab'), url: group && isSafePath(group) ? `${gl}/${encPath(group)}` : `${gl}/dashboard/projects`, icon: 'project' }];
  }

  if (kind === 'gitlab.groups' && gl) {
    const group = resolveMe(params.group);
    return [{ id: 'open-groups', label: L('In GitLab öffnen', 'Open in GitLab'), url: group && isSafePath(group) ? `${gl}/groups/${encPath(group)}` : `${gl}/dashboard/groups`, icon: 'group' }];
  }

  if ((kind === 'jira.issues' || kind === 'jira.git') && jira) {
    const jql = typeof params.jql === 'string' ? params.jql.trim() : '';
    if (jql) return [{ id: 'open-jira', label: L('In Jira öffnen', 'Open in Jira'), url: `${jira}/issues/?jql=${encodeURIComponent(jql)}`, icon: 'jira' }];
  }

  if (kind === 'jenkins.builds' && jenkins) {
    const folder = typeof params.folder === 'string' ? trimCharPath(params.folder) : '';
    const view = typeof params.view === 'string' ? params.view.trim() : '';
    const job = typeof params.job === 'string' ? trimCharPath(params.job) : '';
    let url = jenkins;
    if (folder && isSafePath(folder)) url += `/job/${folder.split('/').filter(Boolean).map(encodeURIComponent).join('/job/')}`;
    if (view && /^[^/?#\\]{1,120}$/.test(view)) url += `/view/${encodeURIComponent(view)}`;
    const actions: ResolvedWidgetAction[] = [];
    if (!view && job && isSafePath(job)) {
      const jobPath = folder && isSafePath(folder) && !job.includes('/') ? `${folder}/${job}` : job;
      const jobUrl = `${jenkins}/job/${jobPath.split('/').filter(Boolean).map(encodeURIComponent).join('/job/')}/`;
      actions.push({ id: 'open-jenkins-job', label: L('Job in Jenkins', 'Job in Jenkins'), url: jobUrl, icon: 'jobs' });
      if (folder && isSafePath(folder)) {
        actions.push({ id: 'open-jenkins', label: L('Ordner in Jenkins', 'Folder in Jenkins'), url, icon: 'project' });
      }
      return actions;
    }
    return [{ id: 'open-jenkins', label: L('In Jenkins öffnen', 'Open in Jenkins'), url, icon: 'jobs' }];
  }

  return [];
}

const trimCharPath = (p: string): string => {
  let a = 0;
  let b = p.length;
  while (a < b && p[a] === '/') a++;
  while (b > a && p[b - 1] === '/') b--;
  return p.slice(a, b).trim();
};

// ------------------------------------------------------------------ filtering

/** `24h`, `3d`, `2w`, `90m` in milliseconds; null when it is no span */
export function parseSpan(s: string): number | null {
  const m = /^\s*(\d{1,5})\s*(m|min|h|d|t|w)\s*$/i.exec(s);
  if (!m) return null;
  const unit = m[2].toLowerCase();
  const per = unit === 'm' || unit === 'min' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'w' ? 7 * 86_400_000 : 86_400_000;
  return Number(m[1]) * per;
}

const asText = (v: CockpitValue | undefined): string => (v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v));

function compare(a: CockpitValue | undefined, b: CockpitValue | undefined): number {
  const empty = (v: CockpitValue | undefined) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
  if (empty(a) || empty(b)) return empty(a) === empty(b) ? 0 : empty(a) ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return asText(a).localeCompare(asText(b), undefined, { numeric: true, sensitivity: 'base' });
}

const regexCache = new Map<string, RegExp | null>();
function safeRegex(src: string): RegExp | null {
  if (regexCache.has(src)) return regexCache.get(src)!;
  let re: RegExp | null = null;
  // Short patterns without nested quantifiers: no catastrophic backtracking on text from upstream
  if (src.length <= 100 && !/\([^)]*[+*][^)]*\)[+*{]/.test(src)) {
    try {
      re = new RegExp(src, 'i');
    } catch {
      re = null;
    }
  }
  if (regexCache.size > 200) regexCache.clear();
  regexCache.set(src, re);
  return re;
}

/** Whether a row passes one filter; `now` for the time spans */
export function matchFilter(row: CockpitRow, f: CockpitFilter, now = Date.now()): boolean {
  const v = row.values[f.field];
  const text = asText(v).toLowerCase();
  const want = f.value.trim().toLowerCase();
  switch (f.op) {
    case 'empty':
      return text === '' || v === false;
    case 'not_empty':
      return !(text === '' || v === false);
    case 'eq':
      return Array.isArray(v) ? v.some((x) => x.toLowerCase() === want) : text === want;
    case 'ne':
      return Array.isArray(v) ? !v.some((x) => x.toLowerCase() === want) : text !== want;
    case 'contains':
      return text.includes(want);
    case 'not_contains':
      return !text.includes(want);
    case 'matches': {
      const re = safeRegex(f.value.trim());
      return !!re && re.test(asText(v).slice(0, 2000));
    }
    case 'gt':
    case 'lt': {
      const n = Number(f.value);
      const c = typeof v === 'number' && Number.isFinite(n) ? v - n : compare(v, f.value);
      return f.op === 'gt' ? c > 0 : c < 0;
    }
    case 'older_than':
    case 'newer_than': {
      const span = parseSpan(f.value);
      if (span === null || typeof v !== 'number') return false;
      return f.op === 'older_than' ? now - v > span : now - v <= span;
    }
  }
}

export interface AppliedWidget {
  rows: CockpitRow[];
  /** Rows after the filters, before the limit */
  total: number;
}

/** The filters, the sort order and the limit of a widget on the rows of its source */
export function applyWidget(rows: readonly CockpitRow[], w: Pick<CockpitWidget, 'filters' | 'sort' | 'limit'>, now = Date.now()): AppliedWidget {
  let out = rows.filter((r) => w.filters.every((f) => matchFilter(r, f, now)));
  if (w.sort) {
    const { field, dir } = w.sort;
    out = [...out].sort((a, b) => (dir === 'asc' ? 1 : -1) * compare(a.values[field], b.values[field]) || (a.id < b.id ? -1 : 1));
  }
  return { rows: out.slice(0, w.limit), total: out.length };
}

/** The state of a count tile: the first one whose condition the count meets; null shows the number */
export function stateOf(count: number, states: readonly CockpitState[]): CockpitState | null {
  for (const st of states) {
    const v = st.value;
    const hit = st.op === 'eq' ? count === v : st.op === 'ne' ? count !== v : st.op === 'gt' ? count > v : st.op === 'ge' ? count >= v : st.op === 'lt' ? count < v : count <= v;
    if (hit) return st;
  }
  return null;
}

/** A state's label with `{{count}}` filled in; empty when the tile should show the number */
export const stateLabel = (st: CockpitState, count: number): string => st.label.replace(/\{\{\s*count\s*\}\}/g, String(count));

/** The first highlight rule a row meets */
export function highlightRuleOf(row: CockpitRow, w: Pick<CockpitWidget, 'highlight'>, now = Date.now()): CockpitHighlight | null {
  for (const h of w.highlight) if (matchFilter(row, h.when, now)) return h;
  return null;
}

/** The tone of the first highlight rule a row meets */
export function highlightOf(row: CockpitRow, w: Pick<CockpitWidget, 'highlight'>, now = Date.now()): CockpitTone | null {
  for (const h of w.highlight) if (matchFilter(row, h.when, now)) return h.tone;
  return null;
}

// ------------------------------------------------------------------ results

export type CockpitProblem = 'not_connected' | 'no_access' | 'not_found' | 'unreachable' | 'upstream_limit' | 'invalid' | 'missing_var' | 'busy' | 'offline';

export type CockpitResult =
  | { rows: CockpitRow[]; total: number; fetchedAt: number; partial?: boolean }
  | { problem: CockpitProblem; provider?: CockpitProvider; detail?: string; missing?: string[] };

/** The connections of the signed-in user, without tokens */
export interface CockpitConnections {
  gitlab: { instanceId: string; url: string; username: string; name: string; updatedAt: number } | null;
  jira: { instanceId?: string; url: string; kind: 'cloud' | 'datacenter'; email: string; accountName: string; updatedAt: number } | null;
  jenkins?: JenkinsCredentialInfo | null;
  jenkinsInstances?: JenkinsCredentialInfo[];
  jenkinsDefaultUrl?: string;
  /** GitLab instances the admin configured; personal tokens only work for them */
  instances: { id: string; url: string }[];
  /** Atlassian servers the admin configured; selecting one avoids typing the URL */
  atlassianInstances?: AtlassianInstanceInfo[];
  /** Data sources contributed by plugins enabled for this account */
  pluginSources?: CockpitSourceDef[];
  /** Present only when the local dev simulator is active */
  simulator?: SimulatorCredentialsInfo;
}

/** Resolves a Jenkins instance by id, name or URL/host; an empty selector returns the first configured instance */
export function resolveJenkinsInstance<T extends { id?: string; name?: string; url: string }>(
  instances: readonly T[] | undefined,
  selector: unknown,
  fallback?: T | null
): T | null {
  const list = instances && instances.length ? instances : fallback ? [fallback] : [];
  const raw = typeof selector === 'string' ? selector.trim() : '';
  if (!raw) return list[0] ?? null;
  const byId = list.find((i) => i.id && i.id === raw);
  if (byId) return byId;
  const low = raw.toLowerCase();
  const byName = list.find((i) => i.name && i.name.toLowerCase() === low);
  if (byName) return byName;
  const trimmed = trimSlash(raw);
  return (
    list.find((i) => {
      if (trimSlash(i.url) === trimmed) return true;
      try {
        return new URL(i.url).host.toLowerCase() === low;
      } catch {
        return false;
      }
    }) ?? null
  );
}

// ------------------------------------------------------------------ the first dashboard

/** The dashboard made when the feature is switched on: the widgets most people need first */
export function defaultDashboard(lang: 'de' | 'en' = 'de'): CockpitDashboard {
  const de = lang === 'de';
  const raw = {
    title: de ? 'Mein Tag' : 'My day',
    refreshMinutes: 5,
    vars: { repo: '' },
    widgets: [
      {
        title: de ? 'Warte auf Review' : 'Waiting for review',
        source: { kind: 'gitlab.mrs', params: { scope: 'authored', state: 'opened', draft: 'no' } },
        fields: ['iid', 'title', 'project', 'status', 'updated'],
        sort: { field: 'updated', dir: 'asc' },
        highlight: [{ when: { field: 'updated', op: 'older_than', value: '3d' }, tone: 'amber' }],
      },
      {
        title: de ? 'Ich muss reviewen' : 'My reviews',
        source: { kind: 'gitlab.mrs', params: { scope: 'review_requested', state: 'opened', draft: 'no' } },
        fields: ['iid', 'title', 'author', 'project', 'created'],
        sort: { field: 'created', dir: 'asc' },
        highlight: [{ when: { field: 'created', op: 'older_than', value: '24h' }, tone: 'amber' }],
        notify: true,
      },
      {
        title: de ? 'Fehlgeschlagene CI-Jobs' : 'Failed CI jobs',
        source: { kind: 'gitlab.jobs', params: { since: '24h', latestOnly: true } },
        filters: [{ field: 'status', op: 'eq', value: 'failed' }],
        view: 'table',
        fields: ['project', 'name', 'stage', 'ref', 'user', 'finished'],
        sort: { field: 'finished', dir: 'desc' },
        highlight: [{ when: { field: 'ref', op: 'matches', value: '^(main|master)$' }, tone: 'red' }],
        notify: true,
        width: 2,
        v: 2,
      },
      {
        title: de ? 'Jira · Meine offenen Tickets' : 'Jira · my open issues',
        source: { kind: 'jira.issues', params: { jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC' } },
        view: 'board',
        groupBy: 'status',
        fields: ['key', 'title', 'priority'],
        width: 2,
      },
      {
        title: de ? 'Beobachtetes Modul' : 'Watched module',
        source: { kind: 'gitlab.mrs', params: { scope: 'all', state: 'opened', project: '{{var:repo}}' } },
        view: 'table',
        fields: ['iid', 'title', 'author', 'jira', 'status', 'updated'],
        sort: { field: 'updated', dir: 'desc' },
        width: 2,
      },
    ],
  };
  return normalizeDashboard(raw);
}

/** The date fields of a source (what a timeline can count by) */
export const dateFieldsOf = (def: Pick<CockpitSourceDef, 'fields'> | undefined): CockpitFieldDef[] => (def?.fields ?? []).filter((f) => f.type === 'date');

/** Bars of a timeline: counts of rows by the day or week (Monday) of a date field, the last `buckets` up to `now` */
export function timelineBuckets(
  rows: readonly CockpitRow[],
  field: string,
  bucket: CockpitBucket = 'day',
  buckets = COCKPIT_TIMELINE_BUCKETS.default,
  now = Date.now()
): { start: number; count: number; ids: string[] }[] {
  const startOf = (t: number): number => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    if (bucket === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  };
  const step = (t: number, n: number): number => {
    const d = new Date(t);
    d.setDate(d.getDate() + n * (bucket === 'week' ? 7 : 1));
    return startOf(d.getTime());
  };
  const last = startOf(now);
  const out = Array.from({ length: buckets }, (_, i) => ({ start: step(last, i - buckets + 1), count: 0, ids: [] as string[] }));
  const index = new Map(out.map((b, i) => [b.start, i]));
  for (const r of rows) {
    const v = r.values[field];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const i = index.get(startOf(v));
    if (i === undefined) continue;
    out[i].count++;
    out[i].ids.push(r.id);
  }
  return out;
}

/** Slices of a pie: rows counted by the value of a field (lists count once per entry), largest first */
export function pieSlices(rows: readonly CockpitRow[], field: string): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const v = r.values[field];
    const keys = Array.isArray(v) ? (v.length ? v : ['']) : [v === null || v === undefined ? '' : String(v)];
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
}

// ------------------------------------------------------------------ quick filters and dynamic variables

/** Variables the dashboard's quick filters and dynamic variables set (not typed by hand) */
export function definedVariables(d: Pick<CockpitDashboard, 'widgets' | 'computed'>): Set<string> {
  const out = new Set<string>();
  for (const w of d.widgets) if (isFilterWidget(w)) for (const f of w.fields) out.add(f.var);
  for (const c of d.computed ?? []) out.add(c.name);
  return out;
}

/** The request behind a field's options or a dynamic variable: a plain widget of the source (no look) */
export function lookupWidget(id: string, source: { kind: CockpitSourceKind; params: Record<string, CockpitParamValue> }, sort?: { field: string; dir: 'asc' | 'desc' }, limit = COCKPIT_LIMIT.max): CockpitWidget {
  return {
    id,
    title: id,
    source: { kind: source.kind, params: source.params },
    filters: [],
    ...(sort ? { sort } : {}),
    limit,
    view: 'list',
    fields: [],
    highlight: [],
    states: [],
    notify: false,
    width: 1,
  };
}

const asOption = (v: CockpitValue | undefined): string => (v === null || v === undefined ? '' : Array.isArray(v) ? (v[0] ?? '') : String(v)).trim();

/** The options a source's rows give a field: distinct values (no commas), in the rows' order */
export function optionsFromRows(src: CockpitOptionSource, rows: readonly CockpitRow[]): CockpitFilterOption[] {
  const seen = new Set<string>();
  const out: CockpitFilterOption[] = [];
  for (const r of rows) {
    const value = asOption(r.values[src.value]);
    if (!value || value.includes(',') || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label: (src.label && asOption(r.values[src.label])) || value });
    if (out.length >= MAX_FILTER_OPTIONS) break;
  }
  return out;
}

/** `YYYY-MM-DD` of a time in local time */
const isoDay = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export interface DashboardVarsResult {
  /** The variables the widgets see: typed values, then the filters' values, then the dynamic variables */
  vars: Record<string, string>;
  /** Options of each select or multi field by field id; null while its source is not read yet */
  options: Record<string, CockpitFilterOption[] | null>;
  /** The value of each field by field id (multi: joined by commas) */
  values: Record<string, string>;
  /** Source reads still needed (options, dynamic variables); run them and resolve again */
  requests: { widget: CockpitWidget; vars: Record<string, string> }[];
  /** Variables that have no value yet because a read is missing or a variable they use is unset */
  pending: string[];
}

/**
 * The variables of an open dashboard. `selection` holds what the person picked while it is open (by variable name);
 * fields without one take their default. `rows` returns a read's rows or null while it is missing. Fields and dynamic
 * variables may use each other (a field's options from a source with another variable; a dynamic variable from a
 * field), so they are worked out in rounds until nothing changes.
 */
export function resolveDashboardVars(
  d: Pick<CockpitDashboard, 'vars' | 'widgets' | 'computed'>,
  selection: Record<string, string>,
  rows: (w: CockpitWidget, vars: Record<string, string>) => readonly CockpitRow[] | null,
  now = Date.now()
): DashboardVarsResult {
  const fields = d.widgets.filter(isFilterWidget).flatMap((w) => w.fields);
  const computed = d.computed ?? [];
  const vars: Record<string, string> = { ...d.vars };
  const options: Record<string, CockpitFilterOption[] | null> = {};
  const values: Record<string, string> = {};
  const requests = new Map<string, { widget: CockpitWidget; vars: Record<string, string> }>();
  const pending = new Set<string>();

  const read = (w: CockpitWidget): readonly CockpitRow[] | null => {
    const used = Object.fromEntries(widgetVariables(w).map((k) => [k, vars[k] ?? '']));
    const got = rows(w, { ...vars });
    if (!got) requests.set(JSON.stringify([w.source, w.sort ?? null, used]), { widget: w, vars: { ...vars } });
    return got;
  };

  const fieldValue = (f: CockpitFilterField): string | null => {
    const picked = selection[f.var];
    if (f.type === 'toggle') return (picked ?? (f.default === 'on' ? f.on : f.off)) ?? '';
    if (f.type === 'text') return picked ?? f.default;
    let opts: CockpitFilterOption[] | null = f.options;
    if (f.source) {
      if (resolveParams(f.source.params, vars).missing.length) opts = null;
      else {
        const got = read(lookupWidget(`filter-${f.id}`, { kind: f.source.kind, params: f.source.params }));
        opts = got ? optionsFromRows(f.source, got) : null;
      }
    }
    options[f.id] = opts;
    if (!opts) return null;
    const known = new Set(opts.map((o) => o.value));
    if (f.type === 'select') {
      if (picked !== undefined && (picked === '' || known.has(picked))) return picked;
      return known.has(f.default) ? f.default : (opts[0]?.value ?? '');
    }
    // multi: what is not offered (any more) drops out
    const chosen = picked ?? (f.default === FILTER_ALL ? opts.map((o) => o.value).join(',') : f.default);
    return chosen
      .split(',')
      .map((x) => x.trim())
      .filter((x) => known.has(x))
      .join(',');
  };

  const computedValue = (c: CockpitComputedVar): string | null => {
    if (c.from === 'map') {
      const v = vars[c.input];
      if (v === undefined) return null;
      return c.map.find((m) => m.key === v)?.value ?? c.fallback ?? '';
    }
    if (c.from === 'since') {
      const v = vars[c.input];
      if (v === undefined) return null;
      const span = parseSpan(v);
      return span === null ? '' : isoDay(now - span);
    }
    const { missing } = resolveParams(c.source.params, vars);
    if (missing.length) return null;
    const got = read(lookupWidget(`var-${c.name}`, c.source, c.sort));
    if (!got) return null;
    const first = c.sort ? applyWidget(got, { filters: [], sort: c.sort, limit: 1 }, now).rows[0] : got[0];
    const v = first?.values[c.field];
    return v === null || v === undefined ? '' : Array.isArray(v) ? v.join(',') : typeof v === 'number' && fieldDef(c.source.kind, c.field)?.type === 'date' ? isoDay(v) : String(v);
  };

  for (let round = 0; round < 6; round++) {
    let changed = false;
    requests.clear();
    pending.clear();
    for (const f of fields) {
      const v = fieldValue(f);
      if (v === null) {
        pending.add(f.var);
        if (f.var in vars && !(f.var in d.vars)) {
          delete vars[f.var];
          changed = true;
        }
        continue;
      }
      values[f.id] = v;
      if (vars[f.var] !== v) {
        vars[f.var] = v;
        changed = true;
      }
    }
    for (const c of computed) {
      const v = computedValue(c);
      if (v === null) {
        pending.add(c.name);
        continue;
      }
      if (vars[c.name] !== v) {
        vars[c.name] = v;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { vars, options, values, requests: [...requests.values()], pending: [...pending] };
}

/** A multi field's value with one option switched */
export function toggleFilterValue(current: string, value: string): string {
  const list = current.split(',').map((x) => x.trim()).filter(Boolean);
  return (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]).join(',');
}
