import { createContext, useContext, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { localize, type Localized, type PluginLang } from './index.js';

import type { PluginCockpitFieldType, PluginCockpitParam, PluginCockpitParamValue, PluginCockpitRow, PluginCockpitField } from './cockpit.js';

export { localize, type Localized, type PluginLang } from './index.js';
export type {
  PluginCockpitField,
  PluginCockpitFieldType,
  PluginCockpitParam,
  PluginCockpitParamType,
  PluginCockpitParamValue,
  PluginCockpitRow,
  PluginCockpitValue,
} from './cockpit.js';

export interface PluginIconProps {
  size?: number | string;
  className?: string;
  /** Filled variant (the active navigation destination) */
  filled?: boolean;
}

/** An icon: a component that draws an SVG in `currentColor` (Material Symbols Rounded, weight 300, fit best) */
export type PluginIcon = ComponentType<PluginIconProps>;

export interface PluginPageProps {
  /** Values of `:name` parts of the page's path */
  params: Record<string, string>;
  /** The path below `/p/<id>` */
  path: string;
}

/** A page at `/p/<id><path>`; `path` may hold parameters (`/entry/:id`) */
export interface PluginPage {
  path: string;
  component: ComponentType<PluginPageProps>;
}

/** A destination in the navigation rail (and, with `bottomBar`, in the tablet bottom bar) */
export interface PluginNavItem {
  label: Localized;
  /** Page path below `/p/<id>`; default the start page */
  path?: string;
  /** Default: the plugin's icon */
  icon?: PluginIcon;
  bottomBar?: boolean;
}

/** An entry of the command palette (Ctrl/⌘+K) */
export interface PluginCommand {
  /** Unique within the plugin; the host prefixes it with the plugin id */
  id: string;
  label: Localized;
  /** Extra words the filter matches */
  keywords?: string;
  /** Opens this page below `/p/<id>` … */
  path?: string;
  /** … or runs this */
  run?(host: KladdeHost): void;
}

export interface PluginBlockProps {
  /** The text between the fences */
  source: string;
  /** The block's info string (`lang` of its `PluginBlock`) */
  lang: string;
  /** The note the block is in */
  noteId: string;
  /** Replaces the text between the fences; missing while the note is read-only */
  setSource?(next: string): void;
}

/**
 * A fenced block a plugin renders in the editor: ```` ```<lang> ```` … ```` ``` ```` shows the component instead of
 * the code while the cursor is outside it (inside, the text is edited as usual). Notes keep plain Markdown: exports,
 * public links and devices without the plugin show the block as code. Since plugin API 1.1.
 */
export interface PluginBlock {
  /** Info string: the plugin id itself or `<id>-<name>` (`logbook`, `logbook-chart`), so plugins never collide */
  lang: string;
  /** Its entry in the slash menu (`/`) */
  label: Localized;
  /** Extra words the slash menu matches */
  keywords?: string;
  /** Text between the fences of a block inserted from the slash menu */
  template?: string;
  component: ComponentType<PluginBlockProps>;
  /** Expected height in pixels (scrolling stays steady while it loads); default 160 */
  height?: number;
}

/** What an inspector panel gets: the open note (with its text) and whether the user may change it */
export interface PluginInspectorProps {
  note: PluginClientNote;
  /** False for read-only notes (shares, group readers, published releases) */
  canEdit: boolean;
}

/**
 * A tab in the inspector next to a note (the side panel with outline, tasks, links …). It shows for the notes that
 * `types` and/or `when` pick and renders `component` with the open note; the component re-renders when the note
 * changes. Since plugin API 1.3.
 */
export interface PluginInspectorPanel {
  /** Unique within the plugin, `a–z`, `0–9`, `-` */
  id: string;
  /** The tab's label (short: tabs are narrow) */
  label: Localized;
  /** Default: the plugin's icon */
  icon?: PluginIcon;
  /** Note types (`type` in the frontmatter) it shows for, e.g. `plugin:time:project` */
  types?: string[];
  /** Further condition; with `types` both must hold. Without both the panel shows for every note */
  when?(note: PluginClientNote): boolean;
  /** A number next to the tab's icon (e.g. open findings); nothing for 0 or undefined */
  count?(note: PluginClientNote): number | undefined;
  component: ComponentType<PluginInspectorProps>;
}

/** A home screen shortcut. The host checks the URL and draws the tile. */
export interface PluginQuickLink {
  id: string;
  label: Localized;
  /** An app route beginning with /, or an absolute HTTP(S) URL. */
  href: string;
  /** A name from the host's quick link icon picker. */
  icon?: string;
  when?(host: KladdeHost): boolean;
}

/** What a home screen box gets */
export interface PluginHomeWidgetProps {
  /** Narrow screen (phones): show less */
  compact: boolean;
}

/**
 * A box on the home screen. The host draws the frame (card, icon, heading, link); the plugin draws the content.
 * Users can hide and order every box under Settings → Home screen. A box shows only while the plugin is allowed
 * and switched on; a crashing component shows a small error state in its box. Since plugin API 1.6.
 */
export interface PluginHomeWidget {
  /** Suggests a full-width box. An explicit account preference wins. Since plugin API 1.8. */
  wide?: boolean;
  /** Unique within the plugin, `a–z`, `0–9`, `-` (1–32); the box's key is `plugin:<plugin id>:<id>` */
  id: string;
  label: Localized;
  /** Default: the plugin's icon */
  icon?: PluginIcon;
  /** Relative height for the column balancing (default 1, clamped to 0.3–4) */
  weight?: number;
  /** The box shows only while this returns true (e.g. a connection exists) */
  when?(host: KladdeHost): boolean;
  /** The heading links here: a plugin page (`/p/<id>/…`) or a note (`/n/<id>`); other paths are ignored */
  href?: string;
  component: ComponentType<PluginHomeWidgetProps>;
}

/** What a plugin's cockpit view gets: the rows of the widget after its filters, sort and limit */
export interface PluginCockpitViewProps {
  /** Read only, plain values */
  rows: readonly PluginCockpitRow[];
  /** Number of rows the source has (may exceed `rows.length`) */
  total: number;
  /** The source's fields (key, label, type) */
  fields: PluginCockpitField[];
  /** The fields the widget chose to show, in order */
  shown: string[];
  groupBy?: string;
  splitBy?: string;
  valueField?: string;
  /** The widget's `viewOptions`, checked against `options` of the view (defaults filled in) */
  options: Record<string, PluginCockpitParamValue>;
  /** Highlight tone of a row from the widget's highlight rules */
  toneOf(row: PluginCockpitRow): PluginTone | null;
  /** Opens the URL of a row or of one of its fields (`row.links`); goes through the host's URL check */
  open(row: PluginCockpitRow, field?: string): void;
  lang: PluginLang;
  /** TV mode: compact, no scrolling */
  tv: boolean;
  /** Width of the tile in grid columns */
  width: number;
}

/**
 * Another way to draw the rows of a cockpit widget, next to Kladde's lists, tables, pies … A widget stores it as
 * `view: "plugin:<plugin id>:<name>"`. If the plugin is missing, off or not allowed the widget is drawn as a table
 * (the stored widget is not changed). Not run on public links and folder websites. Since plugin API 1.6.
 */
export interface PluginCockpitView {
  /** Lower case, `a–z`, `0–9`, `_`, `-`, starting with a letter (1–40) */
  name: string;
  label: Localized;
  icon?: PluginIcon;
  /** Source kinds it is offered for (built-in kinds or `plugin:<id>:<name>`); default all */
  sources?: string[];
  /** Field types the source needs to have (at least one of each list) */
  needs?: { groupBy?: PluginCockpitFieldType[]; valueField?: PluginCockpitFieldType[] };
  /** Extra settings in the widget editor, passed on as `options` */
  options?: PluginCockpitParam[];
  /** Also offered in the TV mode (`?tv=1`) */
  tv?: boolean;
  component: ComponentType<PluginCockpitViewProps>;
}

export interface ClientPlugin {
  /** The same id as `kladde.id` in package.json */
  id: string;
  name: Localized;
  /** One line for its card under Settings → Features */
  summary: Localized;
  /** What it does, on its overview tab */
  description: Localized;
  icon: PluginIcon;
  /** On for everyone who has not switched it off (default: off until switched on) */
  defaultEnabled?: boolean;
  pages: PluginPage[];
  nav?: PluginNavItem[];
  commands?: PluginCommand[];
  /** Fenced blocks it renders in the editor (since plugin API 1.1) */
  blocks?: PluginBlock[];
  /** Tabs in the inspector next to a note (since plugin API 1.3) */
  inspector?: PluginInspectorPanel[];
  /** Boxes on the home screen (since plugin API 1.6) */
  home?: PluginHomeWidget[];
  /** Quick navigation tiles on the home screen (since plugin API 1.8). */
  quickLinks?: PluginQuickLink[];
  /** Own views for cockpit widgets (since plugin API 1.6) */
  cockpitViews?: PluginCockpitView[];
  /** Contents of the settings tab of its card while it is on */
  settings?: ComponentType;
}

/** Declares a client plugin (only types the object; the host does the rest) */
export function defineClientPlugin(plugin: ClientPlugin): ClientPlugin {
  return plugin;
}

/** A note as the client side sees it */
export interface PluginClientNote {
  id: string;
  path: string;
  title: string;
  /**
   * @deprecated On unloaded notes in online mode (`partial: true`), this is `""`. Call `notes.load(id)` before
   * reading `content`, or use the catalog metadata fields (`title`, `tags`, `excerpt`, …) directly. Kept as `""`
   * until plugin API 2.0.
   */
  content: string;
  version: number;
  updatedAt: number;
  access: 'owner' | 'write' | 'read';
  /** Id of the group that owns the note */
  group?: string;
  type?: string;
  /** Sub-kind from frontmatter (e.g. ticket kind `bug`, `task`, …) */
  kind?: string;
  /** Tags in frontmatter and note text (since 1.7) */
  tags?: string[];
  /** Frontmatter aliases (since 1.7) */
  aliases?: string[];
  /** Frontmatter `status` (since 1.7) */
  status?: string;
  /** Earliest due/deadline/date frontmatter value (since 1.7) */
  due?: string;
  /** Frontmatter icon name (since 1.7) */
  icon?: string;
  /** Short plain-text excerpt of the note body (since 1.7) */
  excerpt?: string;
  /** Open and total task counts of the note (since 1.7) */
  tasks?: { open: number; total: number };
  /** Online mode: only the catalog entry is on the device; `notes.load` fetches the text */
  partial?: boolean;
}

/** Notes on this device (offline-first): changes are saved locally and synced like edits in the app */
export interface PluginClientNotes {
  list(filter?: { type?: string; folder?: string }): PluginClientNote[];
  get(id: string): PluginClientNote | undefined;
  /** Loads the text of a partial note (online mode); the note itself otherwise */
  load(id: string): Promise<PluginClientNote | undefined>;
  create(folder: string, title: string, content: string): Promise<PluginClientNote>;
  update(id: string, patch: { content?: string; title?: string; folder?: string }): Promise<void>;
  /** Moves the note to the trash */
  remove(id: string): Promise<void>;
}

/** A failed request to the plugin's routes */
export class PluginRequestError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'PluginRequestError';
  }
}

/** A cell value of `ui.Table`; other values are shown as text */
export type PluginTableValue = string | number | null | undefined;

/** Colors of badges in `ui.Table` (Kladde's state colors; `neutral` is grey, `accent` the account's accent) */
export type PluginTone = 'neutral' | 'accent' | 'green' | 'amber' | 'red' | 'violet';

/** A small colored label in a table cell instead of its text. Since plugin API 1.3 */
export interface PluginTableBadge {
  text: string;
  tone?: PluginTone;
  /** Tooltip */
  title?: string;
}

/** A column of `ui.Table` */
export interface PluginTableColumn<Row> {
  /** Property of the row the column shows */
  key: string;
  label: Localized;
  align?: 'left' | 'center' | 'right';
  /**
   * `text` (default): inline Markdown like in note tables (bold, code, links, [[note links]]), escaped by the host.
   * `number`: formatted for the interface's language, sorted by value. `date`: milliseconds or an ISO date, shown as
   * a date and sorted by time; its cell editor holds `YYYY-MM-DD`.
   */
  type?: 'text' | 'number' | 'date';
  /** Cells of this column can be edited while the table is editable (default true) */
  editable?: boolean;
  /** Own display text of a cell (inline Markdown, escaped); filtering uses it too */
  format?(value: unknown, row: Row): string;
  /**
   * Shows the cell as a badge (a colored label); `null`/`undefined` falls back to the text. Filtering and, for text
   * columns, sorting use the badge's text; the cell editor still holds the raw value. Since plugin API 1.3.
   */
  badge?(value: unknown, row: Row): PluginTableBadge | null | undefined;
  /** Monospaced cells (ids, paths, hashes). Since plugin API 1.3 */
  mono?: boolean;
}

/**
 * The table of notes (sorting by a header click, filter field, row count), for plugin pages, settings and blocks.
 * It is read-only unless `editable` is set together with `onCellChange`: then a click into a cell edits it (Enter,
 * Tab and Escape as in note tables), `onAddRow` adds the "+ row" button and `onRemoveRow` a delete button per row.
 * The columns stay as the plugin defines them. The plugin saves the change and passes the new `rows`; until then
 * the cell shows the typed text. A rejected promise shows its message and the old value again. Since plugin API 1.2;
 * badges, monospaced columns, row clicks, a selected row and a sticky first column since 1.3.
 */
export interface PluginTableProps<Row> {
  columns: PluginTableColumn<Row>[];
  rows: Row[];
  /** Property with a unique id per row, or a function returning it */
  rowKey: string | ((row: Row) => string);
  caption?: Localized;
  /** The filter field (default true) */
  filter?: boolean;
  /** A summary row below the body, one text per column; it is not sorted or filtered */
  footer?: string[];
  /** Shown while there are no rows */
  empty?: Localized;
  editable?: boolean;
  /** `value` is the text the user typed (also for number and date columns) */
  onCellChange?(rowId: string, key: string, value: string, row: Row): void | Promise<void>;
  /** Adds a row; the host opens the first editable cell of the row that appears at the end */
  onAddRow?(): void | Promise<void>;
  onRemoveRow?(rowId: string, row: Row): void | Promise<void>;
  /**
   * A click on a row (outside links, buttons and cells being edited) or Enter on a focused row; rows become
   * focusable. In an editable table a click into an editable cell still edits it. Since plugin API 1.3.
   */
  onRowClick?(rowId: string, row: Row): void;
  /** Id of the row shown as selected (e.g. the one whose details are open). Since plugin API 1.3 */
  selected?: string | null;
  /** Keeps the first column in view while the table scrolls sideways (wide tables). Since plugin API 1.3 */
  stickyFirstColumn?: boolean;
  /** Tints a row (e.g. from `toneOf` of a cockpit view); null/undefined: not tinted. Since plugin API 1.6 */
  rowTone?(row: Row): PluginTone | null | undefined;
  /** A row property: one table per value, each under a heading (in order of first appearance). Since plugin API 1.6 */
  groupBy?: string;
}

/** One value of a chart (since plugin API 1.6) */
export interface PluginChartDatum {
  label: string;
  value: number;
  /** Default: Kladde picks a color per label */
  tone?: PluginTone;
}

/** A donut with a legend */
export interface PluginPieProps {
  data: PluginChartDatum[];
  /** Accessible name of the chart */
  label: string;
  /** Show the sum in the middle (default true) */
  total?: boolean;
}

/** Horizontal bars; with `split` each bar is stacked */
export interface PluginBarsProps {
  data: { label: string; value: number; tone?: PluginTone; split?: PluginChartDatum[] }[];
  label: string;
  /** Value of a full bar (default: the largest) */
  max?: number;
  /** Makes the bars buttons */
  onSelect?(label: string): void;
}

/** A line over time; `at` is a time in milliseconds */
export interface PluginLineProps {
  points: { at: number; value: number; tone?: PluginTone }[];
  label: string;
  /** `duration`: values are seconds (default `number`) */
  format?: 'number' | 'duration';
}

/** A small curve with the current value and its change against `previous` */
export interface PluginTrendProps {
  points: { at: number; value: number }[];
  label: string;
  current: number;
  previous?: number;
}

/** A big number in a colored tile */
export interface PluginCountProps {
  value: number;
  label?: string;
  tone?: PluginTone;
  icon?: 'check' | 'warning' | 'error' | 'clock' | 'info';
}

/** One strip split in proportion to the values */
export interface PluginSegmentsProps {
  data: PluginChartDatum[];
  label: string;
}

export interface PluginBadgeProps {
  text: string;
  tone?: PluginTone;
  title?: string;
}

export interface PluginEmptyProps {
  /** Default: "No entries" */
  text?: Localized;
}

export interface PluginLoadingProps {
  label?: Localized;
}

/** Components of the Werkbank design for plugin pages (classes like `.btn-primary`, `.card`, `.input` work too) */
export interface PluginUi {
  PageHeader: ComponentType<{ title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode; display?: boolean }>;
  PageBody: ComponentType<{ children: ReactNode; className?: string }>;
  Panel: ComponentType<{ label: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }>;
  Switch: ComponentType<{ id?: string; checked: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }>;
  /** The table of notes (since plugin API 1.2) */
  Table<Row extends object>(props: PluginTableProps<Row>): ReactElement | null;
  /** Chart building blocks that follow the account's colors and theme (since plugin API 1.6) */
  Pie: ComponentType<PluginPieProps>;
  Bars: ComponentType<PluginBarsProps>;
  Line: ComponentType<PluginLineProps>;
  Trend: ComponentType<PluginTrendProps>;
  Count: ComponentType<PluginCountProps>;
  Segments: ComponentType<PluginSegmentsProps>;
  Badge: ComponentType<PluginBadgeProps>;
  Empty: ComponentType<PluginEmptyProps>;
  Loading: ComponentType<PluginLoadingProps>;
}

/** What `useCockpitSource` returns */
export interface PluginCockpitSourceState {
  rows: readonly PluginCockpitRow[];
  total: number;
  loading: boolean;
  /** Why there are no rows: `not_connected`, `no_access`, `offline`, … (null: none) */
  problem: string | null;
  /** Asks the source again, skipping the cache */
  refresh(): void;
}

export interface PluginCockpitSourceOptions {
  /** Fields to return (default: the source's default fields) */
  fields?: string[];
  /** Maximum rows (default 50) */
  limit?: number;
  sort?: { field: string; dir: 'asc' | 'desc' };
  /** Values for `{{var:name}}` placeholders in the parameters */
  vars?: Record<string, string>;
  /** Asks again every n minutes while the page is visible (default: never) */
  refreshMinutes?: number;
}

/** What the host gives the plugin's components (`useKladde()`) */
export interface KladdeHost {
  readonly pluginId: string;
  readonly lang: PluginLang;
  readonly me: { id: string; username: string; displayName: string | null; isAdmin: boolean };
  /** A `Localized` text in the interface's language */
  t(text: Localized): string;
  /** App path of a plugin page: `href('/entry/1')` → `/p/<id>/entry/1` */
  href(path?: string): string;
  navigate(to: string): void;
  openNote(id: string): void;
  toast(text: string, tone?: 'ok' | 'error'): void;
  /** JSON request to the plugin's routes (`api('/entries')` → `/api/p/<id>/entries`); throws `PluginRequestError` */
  api<T = unknown>(path: string, init?: { method?: string; json?: unknown; signal?: AbortSignal }): Promise<T>;
  readonly notes: PluginClientNotes;
  /** Re-renders the component on every change of the notes; returns a counter */
  useNotesVersion(): number;
  readonly ui: PluginUi;
  /**
   * Runs a cockpit source (Kladde's or a plugin's) with the user's own connections, through the same route, cache
   * and limits as cockpit widgets, and returns its rows. A hook: call it while a component renders. Since plugin
   * API 1.6.
   */
  useCockpitSource(kind: string, params?: Record<string, PluginCockpitParamValue>, opts?: PluginCockpitSourceOptions): PluginCockpitSourceState;
}

/** Provided by the host around every plugin component */
export const KladdeHostContext = createContext<KladdeHost | null>(null);

/** The host inside a plugin page, settings tab or command */
export function useKladde(): KladdeHost {
  const host = useContext(KladdeHostContext);
  if (!host) throw new Error('useKladde() works only inside components the Kladde host renders');
  return host;
}

/** `t` without the host, e.g. for constants */
export function text(value: Localized, lang: PluginLang): string {
  return localize(value, lang);
}
