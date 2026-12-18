/**
 * MCP tools for cockpit dashboards (feature `cockpit`, shared/cockpit.ts): assistants discover the data sources, the
 * user's connections and the template gallery, build dashboards step by step, change single widgets with version
 * checks, try a widget with the user's own connections before saving it, and get a ```cockpit block for a note.
 * Every write goes through the shared normalizers with the user's plugin source defs; what they drop or adjust is
 * compared with the input and reported as `warnings`, problems that would make a tile useless are errors.
 */
import crypto from 'crypto';
import {
  BUCKET_VIEWS,
  COCKPIT_ACTION_ICONS,
  COCKPIT_BUCKETS,
  COCKPIT_COMPUTED_FROM,
  COCKPIT_FILTER_FIELD_TYPES,
  COCKPIT_FILTER_OPS,
  COCKPIT_HEATMAP_RUNS,
  COCKPIT_LAYOUT_KINDS,
  COCKPIT_MAX_NAV_BUTTONS,
  COCKPIT_NAV_LAYOUTS,
  COCKPIT_NAV_SIZES,
  COCKPIT_NAV_STYLES,
  COCKPIT_NAV_TONES,
  COCKPIT_LIMIT,
  COCKPIT_MAX_COLUMNS,
  COCKPIT_MAX_COMPUTED,
  COCKPIT_MAX_FILTER_FIELDS,
  COCKPIT_MAX_WIDGETS,
  COCKPIT_SOURCES,
  COCKPIT_SOURCE_KINDS,
  COCKPIT_STATE_ICONS,
  COCKPIT_STATE_OPS,
  COCKPIT_STATE_TONES,
  COCKPIT_TIMELINE_BUCKETS,
  COCKPIT_TONES,
  COCKPIT_VIEWS,
  DASHBOARD_TEMPLATES,
  FILTER_ALL,
  ME_TOKEN,
  PLUGIN_SOURCE_RE,
  blankLayoutWidget,
  blankWidget,
  buildFromTemplate,
  canWriteInGroup,
  cockpitBlockMarkdown,
  dashboardFileName,
  dashboardTemplate,
  dashboardVariables,
  fieldDef,
  isCockpitSourceKind,
  isDashboardPath,
  isFilterWidget,
  isLayoutWidget,
  joinPath,
  normalizeDashboard,
  normalizeLayoutWidget,
  normalizeWidget,
  parseDashboardNote,
  readShared,
  resolveDashboardVars,
  serializeDashboard,
  shareDashboard,
  sourceDef,
  splitPath,
  templateProblems,
  viewsOf,
  type CockpitDashboard,
  type CockpitDashboardItem,
  type CockpitRow,
  type CockpitSourceDef,
  type CockpitSourceKind,
  type CockpitView,
  type CockpitWidget,
  type DashboardTemplateId,
} from '@kladde/shared';
import { featuresOf, groupOf, int, saveWithContent, space, str, writable, ToolError, type SpaceNote, type ToolContext, type ToolDef } from './tools.js';

type Obj = Record<string, unknown>;
type Lang = 'de' | 'en';

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function cockpitOn(ctx: ToolContext): void {
  if (!featuresOf(ctx.notes, ctx.userId, ctx.defaultFeatures).cockpit.enabled) throw new ToolError('Dashboards gehören zum Cockpit. Schalte es in Kladde unter Einstellungen → Funktionen ein.');
}

function service(ctx: ToolContext): NonNullable<ToolContext['cockpit']> {
  if (!ctx.cockpit) throw new ToolError('Das Entwickler-Cockpit ist auf diesem Server nicht verfügbar.');
  return ctx.cockpit;
}

const defsOf = (ctx: ToolContext): CockpitSourceDef[] => ctx.cockpit?.sourceDefsFor(ctx.userId) ?? [];
const langOf = (args: Obj): Lang => (args.lang === 'en' ? 'en' : 'de');

// ------------------------------------------------------------------ spaces and notes

interface Space {
  /** Group id, '' for the own space */
  id: string;
  name: string | null;
  readOnly: boolean;
}

interface DashboardNote {
  note: SpaceNote;
  dashboard: CockpitDashboard;
  space: Space;
}

const atTop = (n: SpaceNote) => splitPath(n.realPath ?? n.path).folder === '';
const spaceOf = (n: SpaceNote): Space => ({ id: n.group ?? '', name: n.groupName ?? null, readOnly: n.access === 'read' });

function targetSpace(ctx: ToolContext, group: string | undefined): Space {
  if (!group) return { id: '', name: null, readOnly: false };
  const g = groupOf(ctx, group);
  return { id: g.id, name: g.name, readOnly: !canWriteInGroup(g.role) };
}

function guardWrite(sp: Space): void {
  if (sp.readOnly) throw new ToolError(`In der Gruppe „${sp.name ?? ''}“ darfst du nur lesen.`);
}

/** The dashboards the user can open: their own (owner only) first, then the groups', oldest first as in the app */
function dashboardNotes(ctx: ToolContext): DashboardNote[] {
  const defs = defsOf(ctx);
  return space(ctx)
    .filter((n) => atTop(n) && isDashboardPath(n.realPath ?? n.path) && (n.group ? true : n.access === 'owner'))
    .sort((a, b) => Number(!!a.group) - Number(!!b.group) || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .flatMap((note) => {
      const dashboard = parseDashboardNote(note.content, defs);
      return dashboard ? [{ note, dashboard, space: spaceOf(note) }] : [];
    });
}

function findDashboard(ctx: ToolContext, id: string): DashboardNote {
  const found = dashboardNotes(ctx).find((d) => d.note.id === id);
  if (!found) throw new ToolError(`Das Dashboard „${id}“ gibt es nicht. Die Dashboards stehen in dashboard_list.`);
  return found;
}

function requireVersion(args: Obj, entry: DashboardNote): void {
  if (args.version === undefined || args.version === null) throw new ToolError('Parameter "version" fehlt. Lies das Dashboard mit dashboard_read.');
  if (int(args, 'version', 0, Number.MAX_SAFE_INTEGER) !== entry.note.version) {
    throw new ToolError('Das Dashboard wurde gerade geändert. Lies es mit dashboard_read erneut und versuche es noch einmal.');
  }
}

/** Writes a changed dashboard through the normal sync path; returns the new version and the dashboard as stored */
function saveDashboard(ctx: ToolContext, entry: DashboardNote, d: CockpitDashboard) {
  writable(entry.note);
  const defs = defsOf(ctx);
  const content = serializeDashboard(d, defs);
  const { saved } = saveWithContent(ctx, entry.note, content);
  return { id: entry.note.id, version: saved.version, dashboard: parseDashboardNote(content, defs)! };
}

function createDashboardNote(ctx: ToolContext, sp: Space, d: CockpitDashboard) {
  guardWrite(sp);
  const defs = defsOf(ctx);
  const content = serializeDashboard(d, defs);
  const id = crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  const path = joinPath('', dashboardFileName(crypto.randomUUID()).replace(/\.md$/, ''));
  const [result] = ctx.notes.push(ctx.userId, [{ id, baseVersion: 0, path, content, deleted: false, createdAt: now, updatedAt: now, ...(sp.id ? { group: sp.id } : {}) }]);
  if (result.status !== 'ok') throw new ToolError('Das Dashboard konnte nicht angelegt werden.');
  return { id, version: result.version, dashboard: parseDashboardNote(content, defs)! };
}

// ------------------------------------------------------------------ validation

/** Views that need options to show anything, by the option (checked, not enforced: the app picks no defaults here) */
const VIEW_NEEDS: Partial<Record<CockpitView, ('groupBy' | 'splitBy' | 'valueField')[]>> = {
  board: ['groupBy'],
  heatmap: ['groupBy'],
  pie: ['groupBy'],
  bars: ['groupBy'],
  progress: ['groupBy'],
  cards: ['groupBy'],
  segments: ['groupBy'],
  matrix: ['groupBy', 'splitBy'],
  timeline: ['groupBy'],
  trend: ['groupBy'],
  aging: ['groupBy'],
  calendar: ['groupBy'],
  line: ['groupBy', 'valueField'],
};

const OPTION_VIEWS: Record<'splitBy' | 'valueField' | 'mainField', CockpitView[]> = {
  splitBy: ['bars', 'progress', 'matrix'],
  valueField: ['line', 'segments'],
  mainField: ['segments'],
};

const WIDGET_ARG_KEYS = ['title', 'view', 'fields', 'filters', 'sort', 'limit', 'groupBy', 'splitBy', 'valueField', 'mainField', 'bucket', 'buckets', 'heatmapRuns', 'highlight', 'states', 'actions', 'width', 'hideBuiltInActions', 'builtInActionsPosition'] as const;

const pick = (src: Obj, keys: readonly string[]): Obj => Object.fromEntries(keys.filter((k) => src[k] !== undefined).map((k) => [k, src[k]]));

function assertSourceAllowed(kind: unknown, defs: readonly CockpitSourceDef[]): asserts kind is CockpitSourceKind {
  if (!isCockpitSourceKind(kind)) throw new ToolError(`Unbekannte Quelle „${String(kind)}“. Die Quellen stehen in cockpit_sources.`);
  if (PLUGIN_SOURCE_RE.test(kind) && !defs.some((d) => d.kind === kind)) throw new ToolError(`Die Plugin-Quelle „${kind}“ steht dir nicht zur Verfügung.`);
}

/** Every source a normalized item reads: the widget's and those of its filter fields */
function assertItemSources(item: CockpitDashboardItem, defs: readonly CockpitSourceDef[]): void {
  if (isLayoutWidget(item)) {
    if (isFilterWidget(item)) for (const f of item.fields) if (f.source) assertSourceAllowed(f.source.kind, defs);
    return;
  }
  assertSourceAllowed(item.source.kind, defs);
}

function assertRawSources(raw: unknown, defs: readonly CockpitSourceDef[]): void {
  const list = Array.isArray(raw) ? raw : [];
  for (const x of list) if (isObj(x) && isObj(x.source) && x.source.kind !== undefined) assertSourceAllowed(x.source.kind, defs);
}

function checkActions(raw: Obj): void {
  if (raw.actions === undefined) return;
  if (!Array.isArray(raw.actions)) throw new ToolError('"actions" muss eine Liste sein.');
  for (const a of raw.actions) {
    const url = isObj(a) && typeof a.url === 'string' ? a.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) throw new ToolError(`Aktion „${isObj(a) ? String(a.label ?? '') : ''}“: die Adresse muss mit http:// oder https:// beginnen.`);
  }
}

const isPlaceholder = (v: unknown) => typeof v === 'string' && v.includes('{{');
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** What normalization dropped or changed in a data widget, by comparing the input with the result */
function widgetWarnings(input: Obj, w: CockpitWidget, columns: number, defs: readonly CockpitSourceDef[], notifyInfo = true): string[] {
  const out: string[] = [];
  const kind = w.source.kind;
  const def = sourceDef(kind, defs);
  const params = isObj(input.source) && isObj(input.source.params) ? input.source.params : {};
  if (def) {
    for (const [k, v] of Object.entries(params)) {
      const pd = def.params.find((p) => p.key === k);
      if (!pd) {
        out.push(`Parameter „${k}“ kennt die Quelle nicht und wurde verworfen.`);
        continue;
      }
      if (v === null || v === '' || isPlaceholder(v)) continue;
      const stored = w.source.params[k];
      if (pd.type === 'enum' && stored !== v) out.push(`„${k}“: „${String(v)}“ ist keine Option, gespeichert ist „${String(stored)}“.`);
      if (pd.type === 'number' && Number.isFinite(Number(v)) && stored !== Math.round(Number(v))) out.push(`„${k}“: ${String(v)} liegt außerhalb von ${pd.min ?? 0}–${pd.max ?? 1000} und wurde auf ${String(stored)} gesetzt.`);
    }
  }
  const keys: [string, unknown][] = [
    ['fields', listOf(input.fields)],
    ['sort', isObj(input.sort) ? input.sort.field : undefined],
    ['groupBy', input.groupBy],
    ['splitBy', input.splitBy],
    ['valueField', input.valueField],
    ['mainField', input.mainField],
    ['filters', listOf(input.filters).map((f) => (isObj(f) ? f.field : undefined))],
    ['highlight', listOf(input.highlight).map((h) => (isObj(h) && isObj(h.when) ? h.when.field : undefined))],
  ];
  for (const [, v] of keys) {
    for (const key of Array.isArray(v) ? v : [v]) {
      if (typeof key === 'string' && key && !fieldDef(kind, key, defs)) out.push(`Feld „${key}“ gibt es in der Quelle nicht.`);
    }
  }
  for (const [name, got, kept] of [
    ['Filter', listOf(input.filters).length, w.filters.length],
    ['Hervorhebungen', listOf(input.highlight).length, w.highlight.length],
    ['Zustände', listOf(input.states).length, w.states.length],
    ['Aktionen', listOf(input.actions).length, w.actions?.length ?? 0],
  ] as const) {
    if (got > kept) out.push(`${got - kept} ${name} wurden verworfen (Feld, Operator oder Wert ungültig, oder zu viele).`);
  }
  if (typeof input.view === 'string' && input.view !== w.view) out.push(`Ansicht „${input.view}“ bietet die Quelle nicht; gespeichert als „${w.view}“.`);
  for (const need of VIEW_NEEDS[w.view] ?? []) {
    if (!w[need]) out.push(`Die Ansicht „${w.view}“ braucht „${need}“${need === 'groupBy' && (BUCKET_VIEWS as readonly string[]).includes(w.view) ? ' (ein Datumsfeld)' : ''}.`);
  }
  for (const opt of ['splitBy', 'valueField', 'mainField'] as const) {
    if (input[opt] && !w[opt] && fieldDef(kind, String(input[opt]), defs)) out.push(`„${opt}“ gilt nur für ${OPTION_VIEWS[opt].join('/')} und wurde verworfen.`);
  }
  for (const opt of ['bucket', 'buckets'] as const) {
    if (input[opt] !== undefined && w[opt] === undefined) out.push(`„${opt}“ gilt nur für ${BUCKET_VIEWS.join('/')} (bucket: ${COCKPIT_BUCKETS.join('/')}, buckets ab ${COCKPIT_TIMELINE_BUCKETS.min}) und wurde verworfen.`);
  }
  if (input.heatmapRuns !== undefined && w.heatmapRuns === undefined) out.push(`„heatmapRuns“ muss ${COCKPIT_HEATMAP_RUNS.min}–${COCKPIT_HEATMAP_RUNS.max} sein und wurde verworfen.`);
  if (Number(input.limit) > COCKPIT_LIMIT.max) out.push(`„limit“ ${String(input.limit)} wurde auf ${COCKPIT_LIMIT.max} begrenzt.`);
  if (w.width > columns) out.push(`Breite ${w.width} ist größer als die ${columns} Spalten des Dashboards.`);
  if (notifyInfo && w.notify) out.push('notify: true sendet Benachrichtigungen bei neuen Zeilen.');
  return [...new Set(out)];
}

function variableWarnings(d: CockpitDashboard): string[] {
  const unset = unsetVars(d);
  return unset.length ? [`Variablen ohne Wert: ${unset.join(', ')} – setze sie mit dashboard_update (vars).`] : [];
}

const unsetVars = (d: CockpitDashboard): string[] => dashboardVariables(d.widgets, d.computed).filter((v) => !(d.vars[v] ?? '').trim());

function dashboardWarnings(input: Obj, d: CockpitDashboard): string[] {
  const out: string[] = [];
  if (listOf(input.widgets).length > COCKPIT_MAX_WIDGETS) out.push(`Mehr als ${COCKPIT_MAX_WIDGETS} Kacheln: der Rest wurde abgeschnitten.`);
  if (input.columns !== undefined && (!Number.isInteger(Number(input.columns)) || Number(input.columns) < 1 || Number(input.columns) > COCKPIT_MAX_COLUMNS)) out.push(`„columns“ muss 1–${COCKPIT_MAX_COLUMNS} sein und wurde angepasst (${d.columns}).`);
  if (input.refreshMinutes !== undefined && (Number(input.refreshMinutes) > 120 || Number(input.refreshMinutes) < 0)) out.push(`„refreshMinutes“ muss 0–120 sein und wurde angepasst (${d.refreshMinutes}).`);
  if (input.computed !== undefined && listOf(input.computed).length !== (d.computed?.length ?? 0)) out.push(`${listOf(input.computed).length - (d.computed?.length ?? 0)} berechnete Variablen wurden verworfen (Name, Quelle oder Feld ungültig, höchstens ${COCKPIT_MAX_COMPUTED}).`);
  if (isObj(input.vars)) {
    const lost = Object.keys(input.vars).filter((k) => input.vars && (input.vars as Obj)[k] !== null && !(k in d.vars));
    if (lost.length) out.push(`Variablen mit ungültigem Namen wurden verworfen: ${lost.join(', ')}.`);
  }
  if (d.widgets.some((w) => !isLayoutWidget(w) && w.notify)) out.push('Mindestens eine Kachel hat notify: true und sendet Benachrichtigungen bei neuen Zeilen.');
  return [...out, ...variableWarnings(d)];
}

/** An object argument, given as an object or as JSON text */
function jsonArg(args: Obj, key: string): unknown {
  const raw = args[key];
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ToolError(`"${key}" ist kein gültiges JSON: ${(err as Error).message}`);
  }
}

const NAV_ARG_KEYS = ['buttons', 'layout', 'size'] as const;

function navWarnings(raw: Obj, item: CockpitDashboardItem): string[] {
  if (!isLayoutWidget(item) || item.kind !== 'nav') return [];
  const warnings: string[] = [];
  if (raw.buttons !== undefined) {
    const buttons = listOf(raw.buttons);
    const kept = item.buttons ?? [];
    if (!Array.isArray(raw.buttons) || buttons.length !== kept.length) {
      warnings.push(`Navigation buttons were dropped: use an array of up to ${COCKPIT_MAX_NAV_BUTTONS} entries with a label and valid destination.`);
    }
    const changed = buttons.length === kept.length && buttons.some((button, index) => {
      const normalized = kept[index] as unknown as Obj;
      return isObj(button) && Object.keys(button).some((key) => button[key] !== normalized[key]);
    });
    if (changed) warnings.push('Navigation button fields were adjusted or dropped during normalization.');
  }
  for (const key of ['layout', 'size'] as const) {
    if (raw[key] !== undefined && raw[key] !== item[key]) warnings.push(`Navigation ${key} was adjusted to "${item[key]}".`);
  }
  return warnings;
}

/** A dashboard item from tool arguments (`type` data, heading, divider or filter) with the defaults of a new tile */
function buildItem(args: Obj, columns: number, defs: readonly CockpitSourceDef[], lang: Lang): { item: CockpitDashboardItem; warnings: string[] } {
  const type = str(args, 'type') ?? 'data';
  if (type !== 'data' && !(COCKPIT_LAYOUT_KINDS as string[]).includes(type)) throw new ToolError(`Unbekannter type „${type}“ (data, ${COCKPIT_LAYOUT_KINDS.join(', ')}).`);
  if (type !== 'data') {
    const kind = type as (typeof COCKPIT_LAYOUT_KINDS)[number];
    if (args.fields !== undefined && kind !== 'filter') throw new ToolError('"fields" gibt es nur bei type "filter".');
    const fields = jsonArg(args, 'fields');
    assertRawSources(fields, defs);
    const raw = { ...blankLayoutWidget(kind, columns, lang), ...pick(args, ['title', 'subtitle', 'width', ...NAV_ARG_KEYS]), ...(fields !== undefined ? { fields } : {}), kind };
    const item = normalizeLayoutWidget(raw, defs);
    if (!item) throw new ToolError('Eine Überschrift braucht "title".');
    const warnings = navWarnings(raw, item);
    if (kind === 'filter' && fields !== undefined) {
      const got = listOf(fields).length;
      const kept = isFilterWidget(item) ? item.fields.length : 0;
      if (got > kept) warnings.push(`${got - kept} Filterfelder wurden verworfen (ungültige oder doppelte Variable, höchstens ${COCKPIT_MAX_FILTER_FIELDS}).`);
    }
    if (item.width > columns) warnings.push(`Breite ${item.width} ist größer als die ${columns} Spalten des Dashboards.`);
    return { item, warnings };
  }
  const source = jsonArg(args, 'source');
  if (!isObj(source) || source.kind === undefined) throw new ToolError('Parameter "source" fehlt (kind und params). Die Quellen stehen in cockpit_sources.');
  assertSourceAllowed(source.kind, defs);
  const raw: Obj = { ...blankWidget(source.kind, lang, defs), ...pick(args, WIDGET_ARG_KEYS), source: { kind: source.kind, params: isObj(source.params) ? source.params : {} }, notify: args.notify === true };
  checkActions(raw);
  const item = normalizeWidget(raw, defs);
  if (!item) throw new ToolError('Die Kachel ist nicht verwendbar.');
  return { item, warnings: widgetWarnings(raw, item, columns, defs) };
}

function insertAt(items: CockpitDashboardItem[], item: CockpitDashboardItem, position: unknown): CockpitDashboardItem[] {
  const out = [...items];
  let index = out.length;
  if (isObj(position) && position.after !== undefined) {
    const at = out.findIndex((w) => w.id === position.after);
    if (at < 0) throw new ToolError(`Die Kachel „${String(position.after)}“ gibt es nicht (position.after).`);
    index = at + 1;
  } else if (position !== undefined && position !== null) {
    const n = Number(position);
    if (!Number.isInteger(n)) throw new ToolError('"position" ist eine Zahl (Index) oder { "after": "<Kachel-id>" }.');
    index = Math.max(0, Math.min(out.length, n));
  }
  out.splice(index, 0, item);
  return out;
}

function mergeVars(base: Record<string, string>, patch: unknown): Record<string, string> {
  if (patch === undefined) return base;
  if (!isObj(patch)) throw new ToolError('"vars" muss ein Objekt sein.');
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = String(v);
  }
  return out;
}

function dashboardView(entry: { note: SpaceNote; dashboard: CockpitDashboard; space: Space }) {
  const d = entry.dashboard;
  return {
    id: entry.note.id,
    version: entry.note.version,
    ...(entry.space.name ? { group: entry.space.name, read_only: entry.space.readOnly } : {}),
    variables: dashboardVariables(d.widgets, d.computed),
    unset: unsetVars(d),
    dashboard: d,
  };
}

const PREVIEW_WINDOW_MS = 10 * 60 * 1000;
const PREVIEW_MAX = 60;
const previews = new Map<string, number[]>();

function countPreview(userId: string): void {
  const now = Date.now();
  const recent = (previews.get(userId) ?? []).filter((t) => now - t < PREVIEW_WINDOW_MS);
  if (recent.length >= PREVIEW_MAX) {
    previews.set(userId, recent);
    throw new ToolError('Zu viele Vorschauen in kurzer Zeit. Warte ein paar Minuten.');
  }
  previews.set(userId, [...recent, now]);
}

const rowView = (row: CockpitRow, fields: readonly string[]) => ({
  id: row.id,
  ...(row.url ? { url: row.url } : {}),
  values: Object.fromEntries(fields.map((f) => [f, row.values[f] ?? null])),
});

const HINTS: Record<string, string> = {
  not_found: 'Projekt, Gruppe oder Job nicht gefunden – den Pfad prüfen (cockpit_connections nennt die Instanzen).',
  no_access: 'Das Token des Nutzers hat darauf keinen Zugriff.',
  invalid: 'Die Parameter sind ungültig – cockpit_sources {kind} zeigt Typen und Optionen.',
  unreachable: 'Die Quelle antwortet gerade nicht. Später noch einmal versuchen.',
  upstream_limit: 'Die Quelle begrenzt die Anfragen. Später noch einmal versuchen.',
  busy: 'Zu viele gleichzeitige Anfragen. Später noch einmal versuchen.',
  offline: 'Die Quelle ist offline. Später noch einmal versuchen.',
};

function problemHint(problem: string, provider: string | undefined, missing: string[] | undefined): string {
  if (problem === 'not_connected') return `${provider ?? 'Die Quelle'} ist nicht verbunden. Bitte den Nutzer, die Verbindung in Kladde unter Cockpit → Verbindungen einzurichten.`;
  if (problem === 'missing_var') return `Diese Variablen haben keinen Wert: ${(missing ?? []).join(', ')}. Setze sie mit dashboard_update (vars) oder gib "vars" an.`;
  return HINTS[problem] ?? 'Unbekanntes Problem.';
}

// ------------------------------------------------------------------ format guide

const q = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(' | ');

function guideText(): string {
  const bucketNote = `bucket ${q(COCKPIT_BUCKETS)}, buckets ${COCKPIT_TIMELINE_BUCKETS.min}–${COCKPIT_TIMELINE_BUCKETS.max} (default ${COCKPIT_TIMELINE_BUCKETS.default}) for ${BUCKET_VIEWS.join('/')}`;
  return [
    '# Cockpit dashboards',
    '',
    'A dashboard is a hidden note `_dashboard-<uuid>.md` at the top of a space (own or group); the tools write it, never create the note by hand.',
    '',
    '## Dashboard',
    `- title (text), columns 1–${COCKPIT_MAX_COLUMNS} (default 2), refreshMinutes 0–120 (default 5),`,
    '- vars: { name: value } – values for {{var:name}} in params, filters and actions,',
    `- computed (at most ${COCKPIT_MAX_COMPUTED}), in order, each may use the variables before it: ${COCKPIT_COMPUTED_FROM.map((f) => (f === 'map' ? '{ name, from: "map", input: <var>, map: [{key, value}], fallback }' : f === 'since' ? '{ name, from: "since", input: <var holding 14d/2w/…> } (today minus the span)' : '{ name, from: "source", source: {kind, params}, field, sort? } (a field of the first row)')).join('; ')},`,
    `- widgets: at most ${COCKPIT_MAX_WIDGETS} tiles in order.`,
    '',
    '## Data widget (type "data")',
    '- source: { kind, params } (cockpit_sources), title, view (one the source offers: viewsOf), fields (keys of the source; default: its defaultFields),',
    `- filters: [{ field, op, value }] with op ${q(COCKPIT_FILTER_OPS)} – for older_than/newer_than the value is a span like 24h, 3d, 2w; empty/not_empty take no value,`,
    `- sort: { field, dir: "asc"|"desc" }, limit 1–${COCKPIT_LIMIT.max} (default ${COCKPIT_LIMIT.default}), width 1–columns (grid columns taken, default 1),`,
    `- highlight: [{ when: <filter>, tone: ${q(COCKPIT_TONES)}, color?: "#rrggbb", fill?: true }],`,
    `- states (count view): [{ when: "> 0" or { op: ${q(COCKPIT_STATE_OPS)}, value }, label (may use {{count}}), tone: ${q(COCKPIT_STATE_TONES)}, icon: ${q(COCKPIT_STATE_ICONS)} }], the first match wins,`,
    `- actions: [{ label, url (http:// or https:// only), icon: ${q(COCKPIT_ACTION_ICONS)}, position: "footer"|"header" }]; hideBuiltInActions, builtInActionsPosition,`,
    '- notify: false by default. true makes new rows a notification and push to the user – set it only when the user asks for it.',
    '',
    '## Options a view needs',
    ...Object.entries(VIEW_NEEDS).map(([v, needs]) => `- ${v}: ${needs!.join(' + ')}${(BUCKET_VIEWS as readonly string[]).includes(v) ? ' (groupBy is a date field)' : ''}`),
    `- splitBy: ${OPTION_VIEWS.splitBy.join('/')}; valueField (number or duration field): ${OPTION_VIEWS.valueField.join('/')}; mainField: segments; ${bucketNote}; heatmapRuns ${COCKPIT_HEATMAP_RUNS.min}–${COCKPIT_HEATMAP_RUNS.max} (heatmap).`,
    '- list, table, count, relations, releases and chain need no option. Options that do not fit the view are dropped.',
    '',
    `## Layout tiles (type ${q(COCKPIT_LAYOUT_KINDS)})`,
    `- nav: buttons (up to ${COCKPIT_MAX_NAV_BUTTONS}) [{label, destination, icon?, color?, style?, tooltip?, hideWhenEmpty?}], layout row/grid, size compact/normal/large, width in columns. Colors: ${q(COCKPIT_NAV_TONES)} or #rrggbb. Styles: ${q(COCKPIT_NAV_STYLES)}. Icons use the action icon names above.`,
    '- Navigation destinations: HTTP(S) URL with a fixed origin, an internal route such as /cockpit/<id>?tv=1 or /search?saved=<id>, a note ID, or [[note link]]. Labels, URLs, and tooltips support variables; URL placeholder values are encoded as components.',
    '- heading: title (required), subtitle; divider; both with width.',
    `- filter (quick filter): fields (at most ${COCKPIT_MAX_FILTER_FIELDS}) [{ label, var, type: ${q(COCKPIT_FILTER_FIELD_TYPES)}, options: [{value,label}] or source: {kind, params, value, label}, default, on, off }]. Each field writes the dashboard variable \`var\`; multi: values joined by commas, "${FILTER_ALL}" for all; toggle default "on"/"off". Variables of filter fields need no value in vars.`,
    '',
    '## Placeholders',
    `- {{var:name}} or {{var:name|fallback}} (dashboard variable), {{this.key}} (frontmatter of the note a cockpit block sits in), ${ME_TOKEN} (the signed-in user, in filter and highlight values, action URLs, and navigation buttons).`,
    '- A placeholder without a value makes the widget report missing_var (cockpit_preview shows it).',
    '',
    '## Workflow',
    'cockpit_sources → cockpit_connections → dashboard_create (or a template from cockpit_templates) → dashboard_add_widget → cockpit_preview → dashboard_update_widget. Always pass the current `version`; every answer returns the new one. `warnings` list what Kladde dropped or adjusted – read them. cockpit_block gives the Markdown for a widget inside an ordinary note.',
  ].join('\n');
}

// ------------------------------------------------------------------ schemas

const groupParam = { group: { type: 'string', description: 'Name of a group to create the dashboard in; default: the own space' } };
const langParam = { lang: { type: 'string', enum: ['de', 'en'], default: 'de', description: 'Language of labels and default titles' } };
const dashboardParam = { dashboard: { type: 'string', description: 'Note id of the dashboard (dashboard_list)' } };
const versionParam = { version: { type: 'integer', description: 'The dashboard version from dashboard_list/dashboard_read or the last answer' } };

const filterSchema = {
  type: 'object',
  properties: { field: { type: 'string' }, op: { type: 'string', enum: [...COCKPIT_FILTER_OPS] }, value: { type: 'string' } },
  required: ['field', 'op'],
};

const widgetProps = {
  type: { type: 'string', enum: ['data', ...COCKPIT_LAYOUT_KINDS], default: 'data', description: 'data (a source with a view), heading, divider, filter (quick filter), or nav (navigation buttons)' },
  source: { type: 'object', description: 'Data widgets: { kind, params } (cockpit_sources)', properties: { kind: { type: 'string' }, params: { type: 'object' } }, required: ['kind'] },
  title: { type: 'string' },
  subtitle: { type: 'string', description: 'Headings only' },
  view: { type: 'string', enum: [...COCKPIT_VIEWS] },
  layout: { type: 'string', enum: [...COCKPIT_NAV_LAYOUTS] },
  size: { type: 'string', enum: [...COCKPIT_NAV_SIZES] },
  buttons: { type: 'array', items: { type: 'object', required: ['label', 'destination'], properties: {
    label: { type: 'string' }, destination: { type: 'string' }, tooltip: { type: 'string' },
    icon: { type: 'string', enum: [...COCKPIT_ACTION_ICONS] }, color: { type: 'string' },
    style: { type: 'string', enum: [...COCKPIT_NAV_STYLES] }, hideWhenEmpty: { type: 'boolean' },
  } } },
  fields: { type: 'array', description: 'Data widgets: field keys; filter tiles: the filter fields (cockpit_guide)', items: {} },
  filters: { type: 'array', items: filterSchema },
  sort: { type: 'object', properties: { field: { type: 'string' }, dir: { type: 'string', enum: ['asc', 'desc'] } }, required: ['field'] },
  limit: { type: 'integer', description: `1–${COCKPIT_LIMIT.max}` },
  groupBy: { type: 'string' },
  splitBy: { type: 'string' },
  valueField: { type: 'string' },
  mainField: { type: 'string' },
  bucket: { type: 'string', enum: [...COCKPIT_BUCKETS] },
  buckets: { type: 'integer' },
  heatmapRuns: { type: 'integer' },
  highlight: { type: 'array', items: { type: 'object', properties: { when: filterSchema, tone: { type: 'string', enum: [...COCKPIT_TONES] }, color: { type: 'string' }, fill: { type: 'boolean' } }, required: ['when'] } },
  states: { type: 'array', items: { type: 'object' } },
  actions: {
    type: 'array',
    items: { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string', description: 'http(s) only' }, icon: { type: 'string', enum: [...COCKPIT_ACTION_ICONS] }, position: { type: 'string', enum: ['footer', 'header'] } }, required: ['label', 'url'] },
  },
  width: { type: 'integer', description: 'Grid columns the tile takes (at most the dashboard columns)' },
  notify: { type: 'boolean', default: false, description: 'Notify about new rows. Set it only when the user explicitly asks for notifications.' },
  hideBuiltInActions: { type: 'boolean' },
  builtInActionsPosition: { type: 'string', enum: ['header', 'footer'] },
};

const positionParam = {
  position: {
    description: 'Where the tile goes: an index (0 = first) or { "after": "<tile id>" }; default: the end',
    oneOf: [{ type: 'integer' }, { type: 'object', properties: { after: { type: 'string' } }, required: ['after'] }],
  },
};

const dashboardSettings = {
  title: { type: 'string' },
  columns: { type: 'integer', description: `1–${COCKPIT_MAX_COLUMNS}` },
  refreshMinutes: { type: 'integer', description: '0–120' },
  vars: { type: 'object', description: 'Values for {{var:name}}; on changes merged, null removes a key' },
  computed: { type: 'array', description: 'Computed variables (cockpit_guide)', items: { type: 'object' } },
};

const NEEDS_CONNECTION = (c: ReturnType<NonNullable<ToolContext['cockpit']>['connections']> | null, provider: string): boolean =>
  !c ? false : provider === 'gitlab' ? !!c.gitlab : provider === 'jira' ? !!c.jira : provider === 'jenkins' ? !!(c.jenkinsInstances?.length || c.jenkins) : true;

function paramView(p: CockpitSourceDef['params'][number], lang: Lang) {
  return {
    key: p.key,
    type: p.type,
    label: p.label[lang],
    ...(p.options ? { options: p.options.map((o) => ({ value: o.value, label: o.label[lang] })) } : {}),
    ...(p.default !== undefined ? { default: p.default } : {}),
    ...(p.hint ? { hint: p.hint[lang] } : {}),
    ...(p.placeholder ? { placeholder: p.placeholder } : {}),
    ...(p.min !== undefined ? { min: p.min } : {}),
    ...(p.max !== undefined ? { max: p.max } : {}),
  };
}

// ------------------------------------------------------------------ tools

export const COCKPIT_TOOLS: ToolDef[] = [
  {
    name: 'cockpit_guide',
    title: 'Cockpit-Format',
    description: 'Explains the format of cockpit dashboards and widgets (settings, variables, filters, highlights, states, actions, which view needs which option) and the limits. Read it before building dashboards.',
    inputSchema: { type: 'object', properties: {} },
    write: false,
    run(_args, ctx) {
      cockpitOn(ctx);
      return {
        format: guideText(),
        limits: {
          widgets: COCKPIT_MAX_WIDGETS,
          columns: COCKPIT_MAX_COLUMNS,
          limit: COCKPIT_LIMIT,
          filter_fields: COCKPIT_MAX_FILTER_FIELDS,
          computed: COCKPIT_MAX_COMPUTED,
          buckets: COCKPIT_TIMELINE_BUCKETS,
          heatmap_runs: COCKPIT_HEATMAP_RUNS,
        },
        views: Object.fromEntries(COCKPIT_VIEWS.map((v) => [v, { needs: VIEW_NEEDS[v] ?? [], bucket_view: BUCKET_VIEWS.includes(v) }])),
      };
    },
  },
  {
    name: 'cockpit_sources',
    title: 'Cockpit-Quellen',
    description:
      'Lists the data sources of the cockpit (GitLab, Jira, Jenkins and the plugin sources the user may use) with provider, description, the views they offer and whether the needed connection exists. With `kind` it returns that source in full: parameters (type, options, default, hint, limits), fields (key, type), default fields and title field. Filter the list with `provider`.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string' }, provider: { type: 'string', enum: ['gitlab', 'jira', 'jenkins', 'plugin'] }, ...langParam } },
    write: false,
    run(args, ctx) {
      cockpitOn(ctx);
      const lang = langOf(args);
      const defs = defsOf(ctx);
      const conn = ctx.cockpit?.connections(ctx.userId) ?? null;
      const all: CockpitSourceDef[] = [...COCKPIT_SOURCE_KINDS.map((k) => COCKPIT_SOURCES[k]), ...defs];
      const kind = str(args, 'kind');
      const provider = str(args, 'provider');
      const view = (d: CockpitSourceDef) => ({
        kind: d.kind,
        provider: d.provider,
        label: d.label[lang],
        description: d.description[lang],
        connected: NEEDS_CONNECTION(conn, d.provider),
        views: viewsOf(d.kind),
      });
      if (kind) {
        const d = all.find((x) => x.kind === kind);
        if (!d) throw new ToolError(`Die Quelle „${kind}“ gibt es nicht (oder sie steht dir nicht zur Verfügung). Die Quellen stehen in cockpit_sources.`);
        return {
          ...view(d),
          params: d.params.map((p) => paramView(p, lang)),
          fields: d.fields.map((f) => ({ key: f.key, type: f.type, label: f.label[lang] })),
          defaultFields: d.defaultFields,
          titleField: d.titleField,
        };
      }
      return { sources: all.filter((d) => !provider || d.provider === provider).map(view), hint: 'cockpit_sources mit "kind" zeigt Parameter und Felder einer Quelle.' };
    },
  },
  {
    name: 'cockpit_connections',
    title: 'Cockpit-Verbindungen',
    description: 'Shows which providers the user connected in Kladde (GitLab instance and user, Jira, Jenkins instances for the `instance` parameter) and which GitLab hosts are configured. Never returns tokens. If a connection is missing, ask the user to set it up in Kladde.',
    inputSchema: { type: 'object', properties: {} },
    write: false,
    run(_args, ctx) {
      cockpitOn(ctx);
      const c = service(ctx).connections(ctx.userId);
      const jenkins = c.jenkinsInstances ?? (c.jenkins ? [c.jenkins] : []);
      return {
        gitlab: c.gitlab ? { instance: c.gitlab.url, username: c.gitlab.username, name: c.gitlab.name } : null,
        jira: c.jira ? { url: c.jira.url, kind: c.jira.kind, account: c.jira.accountName } : null,
        jenkins: jenkins.map((j) => ({ id: j.id, name: j.name, url: j.url, username: j.username })),
        gitlab_hosts: c.instances.map((i) => i.url),
        hint: 'Fehlt eine Verbindung, bitte den Nutzer, sie in Kladde unter Cockpit → Verbindungen einzurichten. Rate keine Zugangsdaten.',
      };
    },
  },
  {
    name: 'cockpit_templates',
    title: 'Dashboard-Vorlagen',
    description: 'Lists the dashboard templates (id, title, description, needed providers and the parameters each asks for). Use one with dashboard_create (`template` + `params`).',
    inputSchema: { type: 'object', properties: { ...langParam } },
    write: false,
    run(args, ctx) {
      cockpitOn(ctx);
      const lang = langOf(args);
      return {
        templates: DASHBOARD_TEMPLATES.map((t) => ({
          id: t.id,
          title: t.title[lang],
          description: t.description[lang],
          providers: t.providers,
          params: t.params.map((p) => ({ var: p.var, kind: p.kind, required: !!p.required, label: p.label[lang], ...(p.hint ? { hint: p.hint[lang] } : {}), ...(p.placeholder ? { placeholder: p.placeholder } : {}) })),
        })),
      };
    },
  },
  {
    name: 'dashboard_list',
    title: 'Dashboards auflisten',
    description: 'Lists the cockpit dashboards the user can open (their own and their groups\') with id, version, title, columns, number of widgets, the variables they use and those without a value.',
    inputSchema: { type: 'object', properties: {} },
    write: false,
    run(_args, ctx) {
      cockpitOn(ctx);
      return {
        dashboards: dashboardNotes(ctx).map((e) => ({
          id: e.note.id,
          version: e.note.version,
          title: e.dashboard.title,
          ...(e.space.name ? { group: e.space.name, read_only: e.space.readOnly } : {}),
          columns: e.dashboard.columns,
          widgets: e.dashboard.widgets.length,
          variables: dashboardVariables(e.dashboard.widgets, e.dashboard.computed),
          unset: unsetVars(e.dashboard),
        })),
      };
    },
  },
  {
    name: 'dashboard_read',
    title: 'Dashboard lesen',
    description: 'Reads one dashboard as normalized JSON with every widget\'s id and the version. `format: "share"` returns the shareable JSON (as the app\'s "Share" button; variable values only with `with_values`).',
    inputSchema: { type: 'object', properties: { ...dashboardParam, format: { type: 'string', enum: ['json', 'share'], default: 'json' }, with_values: { type: 'boolean', default: false } }, required: ['dashboard'] },
    write: false,
    run(args, ctx) {
      cockpitOn(ctx);
      const e = findDashboard(ctx, str(args, 'dashboard', true)!);
      if (args.format === 'share') return { id: e.note.id, version: e.note.version, shared: shareDashboard(e.dashboard, { withValues: args.with_values === true }) };
      return dashboardView(e);
    },
  },
  {
    name: 'dashboard_create',
    title: 'Dashboard anlegen',
    description:
      'Creates a cockpit dashboard at the top of the own space or of a group (owners and editors). Empty by default; or from a template (`template` + `params`, see cockpit_templates), from a full list of `widgets` (same shape as dashboard_add_widget, `type` or `kind` for tiles other than data), or from `shared` JSON (a shared dashboard or widget). Give at most one of these. Returns the id, the version, the dashboard and `warnings` about everything dropped or adjusted. Set `notify` on widgets only when the user asks for notifications.',
    inputSchema: {
      type: 'object',
      properties: {
        ...dashboardSettings,
        template: { type: 'string', enum: DASHBOARD_TEMPLATES.map((t) => t.id) },
        params: { type: 'object', description: 'Template parameters by variable name' },
        widgets: { type: 'array', items: { type: 'object' } },
        shared: { type: 'string', description: 'Shared JSON of a dashboard or widgets' },
        ...groupParam,
        ...langParam,
      },
      required: ['title'],
    },
    write: true,
    run(args, ctx) {
      cockpitOn(ctx);
      const defs = defsOf(ctx);
      const lang = langOf(args);
      const title = str(args, 'title', true)!;
      const sources = ['template', 'widgets', 'shared'].filter((k) => args[k] !== undefined && args[k] !== null && args[k] !== '');
      if (sources.length > 1) throw new ToolError(`Gib höchstens eines von template, widgets und shared an (angegeben: ${sources.join(', ')}).`);
      const warnings: string[] = [];
      let base: Obj = { widgets: [] };
      if (args.template !== undefined) {
        const id = str(args, 'template', true)!;
        const t = dashboardTemplate(id);
        if (!t) throw new ToolError(`Die Vorlage „${id}“ gibt es nicht (${DASHBOARD_TEMPLATES.map((x) => x.id).join(', ')}).`);
        const params = jsonArg(args, 'params');
        const values = Object.fromEntries(Object.entries(isObj(params) ? params : {}).map(([k, v]) => [k, String(v ?? '')]));
        const problems = templateProblems(t, values);
        if (Object.keys(problems).length) throw new ToolError(`Die Vorlage braucht Angaben: ${Object.entries(problems).map(([k, p]) => `${k}: ${p}`).join(', ')}. Die Parameter stehen in cockpit_templates.`);
        base = { ...buildFromTemplate(id as DashboardTemplateId, values, lang)! };
      } else if (args.shared !== undefined) {
        const read = readShared(str(args, 'shared', true)!, defs);
        if (!read) throw new ToolError('"shared" ist weder ein geteiltes Dashboard noch ein geteiltes Widget.');
        base = read.kind === 'dashboard' ? { ...read.dashboard } : { widgets: read.widgets };
      } else if (args.widgets !== undefined) {
        const list = jsonArg(args, 'widgets');
        if (!Array.isArray(list)) throw new ToolError('"widgets" muss eine Liste sein.');
        const columns = Number.isInteger(Number(args.columns)) && Number(args.columns) >= 1 ? Math.min(COCKPIT_MAX_COLUMNS, Number(args.columns)) : 2;
        const items = list.slice(0, COCKPIT_MAX_WIDGETS).map((raw, i) => {
          if (!isObj(raw)) throw new ToolError(`widgets[${i}] muss ein Objekt sein.`);
          const type = str(raw, 'type') ?? (typeof raw.kind === 'string' && (COCKPIT_LAYOUT_KINDS as string[]).includes(raw.kind) ? raw.kind : 'data');
          try {
            const built = buildItem({ ...raw, type }, columns, defs, lang);
            warnings.push(...built.warnings.map((w) => `widgets[${i}]: ${w}`));
            return built.item;
          } catch (err) {
            if (err instanceof ToolError) throw new ToolError(`widgets[${i}]: ${err.message}`);
            throw err;
          }
        });
        base = { widgets: items };
      }
      const computed = args.computed !== undefined ? jsonArg(args, 'computed') : base.computed;
      assertRawSources(computed, defs);
      const raw: Obj = {
        ...base,
        title,
        ...pick(args, ['columns', 'refreshMinutes']),
        vars: mergeVars(isObj(base.vars) ? (base.vars as Record<string, string>) : {}, jsonArg(args, 'vars')),
        ...(computed !== undefined ? { computed } : {}),
      };
      const d = normalizeDashboard(raw, defs);
      if (args.template !== undefined || args.shared !== undefined) for (const w of d.widgets) assertItemSources(w, defs);
      warnings.push(...dashboardWarnings({ ...pick(args, ['columns', 'refreshMinutes', 'computed', 'vars']), widgets: raw.widgets }, d));
      const created = createDashboardNote(ctx, targetSpace(ctx, str(args, 'group')), d);
      return { id: created.id, version: created.version, variables: dashboardVariables(created.dashboard.widgets, created.dashboard.computed), dashboard: created.dashboard, warnings: [...new Set(warnings)] };
    },
  },
  {
    name: 'dashboard_update',
    title: 'Dashboard ändern',
    description: 'Changes the settings of a dashboard: title, columns, refreshMinutes, vars (merged; null removes a key) and computed (replaces the list; [] clears it). Requires the current `version`. Tiles are changed with the dashboard_*_widget tools.',
    inputSchema: { type: 'object', properties: { ...dashboardParam, ...versionParam, ...dashboardSettings }, required: ['dashboard', 'version'] },
    write: true,
    run(args, ctx) {
      cockpitOn(ctx);
      const defs = defsOf(ctx);
      const e = findDashboard(ctx, str(args, 'dashboard', true)!);
      requireVersion(args, e);
      writable(e.note);
      const computed = args.computed !== undefined ? jsonArg(args, 'computed') : undefined;
      assertRawSources(computed, defs);
      const d = normalizeDashboard(
        { ...e.dashboard, ...pick(args, ['title', 'columns', 'refreshMinutes']), vars: mergeVars(e.dashboard.vars, jsonArg(args, 'vars')), ...(computed !== undefined ? { computed } : {}) },
        defs
      );
      const saved = saveDashboard(ctx, e, d);
      return { id: saved.id, version: saved.version, warnings: dashboardWarnings({ ...pick(args, ['columns', 'refreshMinutes', 'computed']), vars: jsonArg(args, 'vars') }, saved.dashboard), unset: unsetVars(saved.dashboard) };
    },
  },
  {
    name: 'dashboard_delete',
    title: 'Dashboard löschen',
    description: 'Moves a dashboard into the trash (the user can restore it in the app). Requires the current `version`. Readers of a group cannot delete.',
    inputSchema: { type: 'object', properties: { ...dashboardParam, ...versionParam }, required: ['dashboard', 'version'] },
    write: true,
    run(args, ctx) {
      cockpitOn(ctx);
      const e = findDashboard(ctx, str(args, 'dashboard', true)!);
      requireVersion(args, e);
      const note = writable(e.note);
      const [result] = ctx.notes.push(ctx.userId, [{ id: note.id, baseVersion: note.version, path: note.realPath ?? note.path, content: note.content, deleted: true, createdAt: note.createdAt, updatedAt: Date.now() }]);
      if (result.status === 'conflict') throw new ToolError('Das Dashboard wurde gerade geändert. Versuche es noch einmal.');
      if (result.status !== 'ok') throw new ToolError('Dieses Dashboard darfst du nicht löschen.');
      return { id: note.id, trashed: true };
    },
  },
  {
    name: 'dashboard_add_widget',
    title: 'Kachel hinzufügen',
    description:
      'Adds one tile to a dashboard: `type` "data" (default; needs `source` {kind, params}), "heading", "divider" "filter" (quick filter with `fields`), or "nav" (navigation links with `buttons`). Missing values come from the source\'s defaults (default fields, list view). Put it with `position` (index or {after: <tile id>}, default: the end). Requires the current `version`. Returns the tile id, the new version and `warnings` about everything dropped or adjusted and variables without a value. Set `notify` only when the user explicitly asks for notifications.',
    inputSchema: { type: 'object', properties: { ...dashboardParam, ...versionParam, ...widgetProps, ...positionParam, ...langParam }, required: ['dashboard', 'version'] },
    write: true,
    run(args, ctx) {
      cockpitOn(ctx);
      const defs = defsOf(ctx);
      const e = findDashboard(ctx, str(args, 'dashboard', true)!);
      requireVersion(args, e);
      writable(e.note);
      if (e.dashboard.widgets.length >= COCKPIT_MAX_WIDGETS) throw new ToolError(`Ein Dashboard hat höchstens ${COCKPIT_MAX_WIDGETS} Kacheln.`);
      const { item, warnings } = buildItem(args, e.dashboard.columns, defs, langOf(args));
      const widgets = insertAt(e.dashboard.widgets, item, args.position);
      const index = widgets.indexOf(item);
      const saved = saveDashboard(ctx, e, { ...e.dashboard, widgets });
      return { widget: saved.dashboard.widgets[index]?.id ?? item.id, version: saved.version, warnings: [...warnings, ...variableWarnings(saved.dashboard)] };
    },
  },
  {
    name: 'dashboard_update_widget',
    title: 'Kachel ändern',
    description:
      'Changes one tile by id: the given keys are merged over the stored tile (`source.params` are merged too, a param set to null is removed; a different `source.kind` replaces the params), then normalized. `position` moves it. A data tile cannot become a layout tile or the reverse. Requires the current `version`. Returns the new version and `warnings`.',
    inputSchema: { type: 'object', properties: { ...dashboardParam, ...versionParam, widget: { type: 'string', description: 'Tile id (dashboard_read)' }, ...widgetProps, ...positionParam }, required: ['dashboard', 'version', 'widget'] },
    write: true,
    run(args, ctx) {
      cockpitOn(ctx);
      const defs = defsOf(ctx);
      const e = findDashboard(ctx, str(args, 'dashboard', true)!);
      requireVersion(args, e);
      writable(e.note);
      const id = str(args, 'widget', true)!;
      const stored = e.dashboard.widgets.find((w) => w.id === id);
      if (!stored) throw new ToolError(`Die Kachel „${id}“ gibt es nicht. Die Kacheln stehen in dashboard_read.`);
      const columns = e.dashboard.columns;
      const type = str(args, 'type');
      if (type && (type === 'data') !== !isLayoutWidget(stored)) throw new ToolError('Eine Datenkachel lässt sich nicht in eine Layout-Kachel verwandeln (oder umgekehrt): entferne sie und füge eine neue hinzu.');
      let item: CockpitDashboardItem;
      let warnings: string[];
      if (isLayoutWidget(stored)) {
        if (type && type !== stored.kind) throw new ToolError(`Diese Kachel ist ein „${stored.kind}“; der Typ lässt sich nicht ändern.`);
        const fields = args.fields !== undefined ? jsonArg(args, 'fields') : undefined;
        assertRawSources(fields, defs);
        const raw = { ...stored, ...pick(args, ['title', 'subtitle', 'width', ...NAV_ARG_KEYS]), ...(fields !== undefined ? { fields } : {}), id };
        const next = normalizeLayoutWidget(raw, defs);
        if (!next) throw new ToolError('Eine Überschrift braucht "title".');
        item = next;
        warnings = next.width > columns ? [`Breite ${next.width} ist größer als die ${columns} Spalten des Dashboards.`] : [];
        warnings.push(...navWarnings(pick(args, NAV_ARG_KEYS), next));
        if (fields !== undefined && isFilterWidget(next) && listOf(fields).length > next.fields.length) warnings.push(`${listOf(fields).length - next.fields.length} Filterfelder wurden verworfen.`);
      } else {
        const patch = args.source !== undefined ? jsonArg(args, 'source') : undefined;
        if (patch !== undefined && !isObj(patch)) throw new ToolError('"source" muss ein Objekt sein.');
        const kind = patch?.kind ?? stored.source.kind;
        assertSourceAllowed(kind, defs);
        const changedKind = kind !== stored.source.kind;
        const params: Obj = { ...(changedKind ? {} : stored.source.params), ...(isObj(patch?.params) ? patch.params : {}) };
        for (const [k, v] of Object.entries(params)) if (v === null) delete params[k];
        const raw: Obj = { ...stored, ...pick(args, WIDGET_ARG_KEYS), ...(args.notify !== undefined ? { notify: args.notify === true } : {}), source: { kind, params }, id };
        // A new source brings its own fields unless the caller names them
        if (changedKind && args.fields === undefined) delete raw.fields;
        checkActions(raw);
        const next = normalizeWidget(raw, defs);
        if (!next) throw new ToolError('Die Kachel ist nicht verwendbar.');
        item = next;
        warnings = widgetWarnings(raw, next, columns, defs, args.notify === true);
      }
      let widgets = e.dashboard.widgets.filter((w) => w.id !== id);
      if (args.position !== undefined) {
        if (isObj(args.position) && args.position.after === id) throw new ToolError('Eine Kachel lässt sich nicht hinter sich selbst einordnen.');
        widgets = insertAt(widgets, item, args.position);
      } else {
        widgets.splice(e.dashboard.widgets.indexOf(stored), 0, item);
      }
      const saved = saveDashboard(ctx, e, { ...e.dashboard, widgets });
      return { widget: id, version: saved.version, warnings: [...new Set([...warnings, ...variableWarnings(saved.dashboard)])] };
    },
  },
  {
    name: 'dashboard_remove_widget',
    title: 'Kachel entfernen',
    description: 'Removes one tile from a dashboard by id. Requires the current `version`.',
    inputSchema: { type: 'object', properties: { ...dashboardParam, ...versionParam, widget: { type: 'string' } }, required: ['dashboard', 'version', 'widget'] },
    write: true,
    run(args, ctx) {
      cockpitOn(ctx);
      const e = findDashboard(ctx, str(args, 'dashboard', true)!);
      requireVersion(args, e);
      writable(e.note);
      const id = str(args, 'widget', true)!;
      if (!e.dashboard.widgets.some((w) => w.id === id)) throw new ToolError(`Die Kachel „${id}“ gibt es nicht. Die Kacheln stehen in dashboard_read.`);
      const saved = saveDashboard(ctx, e, { ...e.dashboard, widgets: e.dashboard.widgets.filter((w) => w.id !== id) });
      return { version: saved.version, removed: id, warnings: variableWarnings(saved.dashboard) };
    },
  },
  {
    name: 'cockpit_preview',
    title: 'Kachel testen',
    description:
      'Runs a widget with the user\'s own connections without saving anything: either a saved tile (`dashboard` + `widget`; the dashboard\'s variables and filter defaults are applied, `vars` override them) or an unsaved data widget (`source` and the same keys as dashboard_add_widget, plus `vars`). Returns the total, the first rows (only the widget\'s fields) or a `problem` (not_connected, not_found, missing_var, …) with a hint. Rate limited; results are cached for a minute.',
    inputSchema: {
      type: 'object',
      properties: { dashboard: { type: 'string' }, widget: { type: 'string' }, ...widgetProps, vars: { type: 'object', description: 'Values for {{var:name}}' }, rows: { type: 'integer', default: 10, description: 'Rows to return, 1–20' } },
    },
    write: false,
    async run(args, ctx) {
      cockpitOn(ctx);
      const svc = service(ctx);
      const defs = defsOf(ctx);
      const given = jsonArg(args, 'vars');
      if (given !== undefined && !isObj(given)) throw new ToolError('"vars" muss ein Objekt sein.');
      const typed = Object.fromEntries(Object.entries(given ?? {}).map(([k, v]) => [k, String(v ?? '')]));
      const n = Math.max(1, int(args, 'rows', 10, 20));
      let widget: CockpitWidget;
      let vars: Record<string, string> = typed;
      let warnings: string[] = [];
      if (str(args, 'dashboard')) {
        const e = findDashboard(ctx, str(args, 'dashboard')!);
        const id = str(args, 'widget', true)!;
        const item = e.dashboard.widgets.find((w) => w.id === id);
        if (!item) throw new ToolError(`Die Kachel „${id}“ gibt es nicht. Die Kacheln stehen in dashboard_read.`);
        if (isLayoutWidget(item)) throw new ToolError('Layout-Kacheln liefern keine Zeilen.');
        widget = item;
        countPreview(ctx.userId);
        const cache = new Map<string, readonly CockpitRow[]>();
        const keyOf = (w: CockpitWidget, v: Record<string, string>) => JSON.stringify([w.source, w.sort ?? null, v]);
        let resolved = resolveDashboardVars(e.dashboard, typed, (w, v) => cache.get(keyOf(w, v)) ?? null);
        for (let round = 0; round < 3 && resolved.requests.length; round++) {
          await Promise.all(
            resolved.requests.map(async (req) => {
              const r = await svc.run(ctx.userId, req.widget, req.vars);
              cache.set(keyOf(req.widget, req.vars), 'rows' in r ? r.rows : []);
            })
          );
          resolved = resolveDashboardVars(e.dashboard, typed, (w, v) => cache.get(keyOf(w, v)) ?? null);
        }
        vars = { ...resolved.vars, ...typed };
      } else {
        if ((str(args, 'type') ?? 'data') !== 'data') throw new ToolError('Nur Datenkacheln liefern Zeilen.');
        const built = buildItem(args, COCKPIT_MAX_COLUMNS, defs, 'de');
        widget = built.item as CockpitWidget;
        warnings = built.warnings;
        countPreview(ctx.userId);
      }
      const result = await svc.run(ctx.userId, widget, vars);
      if ('problem' in result) {
        return {
          problem: result.problem,
          ...(result.provider ? { provider: result.provider } : {}),
          ...(result.missing ? { missing: result.missing } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
          hint: problemHint(result.problem, result.provider, result.missing),
          warnings,
        };
      }
      return {
        total: result.total,
        shown: Math.min(n, result.rows.length),
        ...(result.partial ? { partial: true } : {}),
        fields: widget.fields,
        rows: result.rows.slice(0, n).map((r) => rowView(r, widget.fields)),
        warnings,
      };
    },
  },
  {
    name: 'cockpit_block',
    title: 'Cockpit-Block für eine Notiz',
    description:
      'Validates a data or navigation widget (same keys as dashboard_add_widget) and returns the ```cockpit block Markdown for it, ready for append_to_note or update_note. In an ordinary note {{this.key}} reads the note\'s frontmatter. Nothing is saved.',
    inputSchema: { type: 'object', properties: { ...widgetProps } },
    write: false,
    run(args, ctx) {
      cockpitOn(ctx);
      const type = str(args, 'type') ?? 'data';
      if (type !== 'data' && type !== 'nav') throw new ToolError('Nur Daten- und Navigationskacheln gibt es als Block.');
      const { item, warnings } = buildItem(args, COCKPIT_MAX_COLUMNS, defsOf(ctx), 'de');
      return { markdown: cockpitBlockMarkdown(item), warnings };
    },
  },
];
