import { parseFrontmatter, splitPath } from './markdown.js';

/**
 * PARA (Projects, Areas, Resources, Archive) plus Inbox and Zettelkasten. The roots are ordinary
 * top-level folders; this maps paths to their role.
 */
export const PARA = {
  inbox: '0 Inbox',
  projects: '1 Projekte',
  areas: '2 Bereiche',
  resources: '3 Ressourcen',
  archive: '4 Archiv',
  zettel: 'Zettelkasten',
} as const;

export type ParaRole = keyof typeof PARA;

export const FEATURES_SETTING = 'features';

export const DEFAULT_PARA_FOLDERS = {
  projects: '1 Projekte',
  areas: '2 Bereiche',
  resources: '3 Ressourcen',
  archive: '4 Archiv',
} as const;

export const DEFAULT_ZETTEL_FOLDER = 'Zettelkasten';
export const DEFAULT_RECIPE_FOLDER = '3 Ressourcen/Rezepte';
export const STANDALONE_RECIPE_FOLDER = 'Rezepte';
export const DEFAULT_DAILY_FOLDER = '0 Daily';
export const DEFAULT_DAILY_FORMAT = 'YYYY/MM/YYYY-MM-DD.md';
export const DEFAULT_WEEKLY_FOLDER = '0 Weekly';
export const DEFAULT_WEEKLY_FORMAT = 'GGGG/GGGG-[W]WW.md';
export const DEFAULT_MONTHLY_FOLDER = '0 Monthly';
export const DEFAULT_MONTHLY_FORMAT = 'YYYY/YYYY-MM.md';
export const PROJECT_HOME_NAME = 'Home';
export const DEFAULT_MEMORY_FOLDER = 'AI-Memory';

export interface ParaFolderSettings {
  projects: string;
  areas: string;
  resources: string;
  archive: string;
}

export interface DailySettings {
  enabled: boolean;
  folder: string;
  format: string;
}

export interface FeatureSettings {
  para: {
    enabled: boolean;
    folders: ParaFolderSettings;
  };
  zettel: {
    enabled: boolean;
    folder: string;
  };
  recipe: {
    enabled: boolean;
    folder: string;
  };
  daily: DailySettings;
  /** Weekly notes (#73, opt-in): folder and naming pattern like daily notes, dated by the week's Monday */
  weekly: DailySettings;
  /** Monthly notes (#73, opt-in), dated by the month's first day */
  monthly: DailySettings;
  heatmap: {
    enabled: boolean;
  };
  /** Weekly review (`/review`) with its reminder on the home screen */
  review: {
    enabled: boolean;
  };
  /** Favorites list in the sidebar, toggled per note with Ctrl/⌘+D */
  favorites: {
    enabled: boolean;
  };
  /** Status line under a note: words, characters, reading time (on unless turned off) */
  writingStats: {
    enabled: boolean;
  };
  /** Focus mode (Ctrl/⌘+Shift+F): hides navigation and panels; `dim` fades all paragraphs but the current one */
  focus: {
    enabled: boolean;
    dim: boolean;
  };
  /** Icons (one emoji) on notes (frontmatter `icon`) and folders, shown in the tree and the search */
  icons: {
    enabled: boolean;
  };
  /** AI memory (#94): the folder where AI agents and the user build knowledge together (opt-in) */
  memory: {
    enabled: boolean;
    folder: string;
  };
  /** Push notifications (task reminders, daily overview); on in spaces from before it became a feature */
  notifications: {
    enabled: boolean;
  };
  /** Calendar feed (ICS) of due tasks; on in spaces from before it became a feature */
  calendar: {
    enabled: boolean;
  };
  /** Apple Shortcuts tokens; on in spaces from before it became a feature */
  shortcuts: {
    enabled: boolean;
  };
  /** AI assistants over MCP; on in spaces from before it became a feature */
  mcp: {
    enabled: boolean;
  };
  /** "Make database" in folders (#76); existing databases keep showing without it */
  database: {
    enabled: boolean;
  };
  /** Tickets and milestones (opt-in): projects with ticket numbers, board, backlog and roadmap in own folders; groups switch it on for all members */
  tickets: {
    enabled: boolean;
  };
  /** Presentation mode (#87): "Present" and the slide PDF in the note menu; otherwise `---` is just a rule */
  presentation: {
    enabled: boolean;
  };
  /** Link preview (#130): hovering a [[link]] (a long press on touch screens) shows the target note in a floating card */
  linkPreview: {
    enabled: boolean;
  };
  /** Habit tracker (#134): habits defined per space, checked off in the daily notes, with streaks and a heatmap */
  habits: {
    enabled: boolean;
  };
  /** Mini game on the home page (opt-in): the notebook flaps through pencils, a short break between tasks */
  minigame: {
    enabled: boolean;
  };
  /** Development cockpit (opt-in): dashboards of live GitLab/Jira widgets with the user's own tokens, widget blocks in notes */
  cockpit: {
    enabled: boolean;
  };
  /** Callouts (#86): `> [!type] Title` quotes shown as colored boxes with an icon, `-`/`+` collapsible; otherwise plain quotes */
  callouts: {
    enabled: boolean;
  };
  /** Calendar view (#72): month, week and agenda of tasks, daily notes and dated notes under /calendar */
  calendarView: {
    enabled: boolean;
  };
  /** Activity of groups and shared folders and "new" marks on notes others changed (#70) */
  activity: {
    enabled: boolean;
  };
  /** @mentions with notifications and "assigned to me" on the task page (#69) */
  mentions: {
    enabled: boolean;
  };
  /** Comment threads on passages of notes (#68) */
  comments: {
    enabled: boolean;
  };
  /**
   * Build-time plugins (docs/PLUGINS.md) switched on (true) or off (false) by id; a plugin that is missing here
   * follows its package's `kladde.defaultEnabled`. Ids of plugins that are no longer installed are kept.
   */
  plugins: Record<string, boolean>;
}

export type FeatureKey = Exclude<keyof FeatureSettings, 'plugins'>;

/** Every built-in feature key that can be toggled in `DEFAULT_FEATURES` */
export const FEATURE_KEYS: readonly FeatureKey[] = [
  'para',
  'zettel',
  'recipe',
  'daily',
  'weekly',
  'monthly',
  'heatmap',
  'review',
  'favorites',
  'writingStats',
  'focus',
  'icons',
  'memory',
  'notifications',
  'calendar',
  'shortcuts',
  'mcp',
  'database',
  'tickets',
  'presentation',
  'linkPreview',
  'habits',
  'minigame',
  'cockpit',
  'callouts',
  'calendarView',
  'activity',
  'mentions',
  'comments',
] as const;

/** Features turned on in a brand-new space unless overridden by `DEFAULT_FEATURES` */
export const DEFAULT_ON_FEATURES: ReadonlySet<FeatureKey> = new Set([
  'para',
  'zettel',
  'daily',
  'writingStats',
  'focus',
  'callouts',
  'calendarView',
  'activity',
  'mentions',
  'comments',
]);

/** Server-level default overrides (`<feature>` or `plugin:<id>` → enabled) */
export type FeatureDefaults = Record<string, boolean>;

const FEATURE_KEY_BY_LOWER = new Map(FEATURE_KEYS.map((k) => [k.toLowerCase(), k]));
const PLUGIN_DEFAULT_RE = /^plugin:([a-z][a-z0-9-]{1,30}[a-z0-9])$/;

/**
 * Parses `DEFAULT_FEATURES`: comma/whitespace-separated entries like `cockpit,-para` or `cockpit=on,para=off`.
 * Bare or `+`-prefixed names enable a feature; `-` or `!` prefixes disable it.
 */
export function parseFeatureDefaults(raw: string | undefined): { defaults: FeatureDefaults; unknown: string[] } {
  const defaults: FeatureDefaults = {};
  const unknown: string[] = [];
  if (!raw) return { defaults, unknown };
  for (const token of raw.split(/[,\s]+/)) {
    const part = token.trim();
    if (!part) continue;
    let enabled = true;
    let keyRaw = part;
    const eq = part.indexOf('=');
    if (eq !== -1) {
      keyRaw = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim().toLowerCase();
      if (val === '1' || val === 'true' || val === 'on' || val === 'yes') enabled = true;
      else if (val === '0' || val === 'false' || val === 'off' || val === 'no') enabled = false;
      else {
        unknown.push(part);
        continue;
      }
    } else if (keyRaw.startsWith('+') || keyRaw.startsWith('-') || keyRaw.startsWith('!')) {
      enabled = keyRaw.startsWith('+');
      keyRaw = keyRaw.slice(1).trim();
    }
    const lower = keyRaw.toLowerCase();
    const matched = FEATURE_KEY_BY_LOWER.get(lower);
    if (matched) {
      defaults[matched] = enabled;
      continue;
    }
    const pm = PLUGIN_DEFAULT_RE.exec(lower);
    if (pm) {
      defaults[`plugin:${pm[1]}`] = enabled;
      continue;
    }
    unknown.push(part);
  }
  return { defaults, unknown };
}

/** Whether a built-in feature is enabled by default for new spaces */
export function isFeatureDefaultOn(key: FeatureKey, defaults?: FeatureDefaults): boolean {
  return defaults && typeof defaults[key] === 'boolean' ? defaults[key] : DEFAULT_ON_FEATURES.has(key);
}

/** Configurable folder mapping per role; `null` disables matching for that role */
export interface RoleFolderMap {
  inbox?: string | null;
  projects?: string | null;
  areas?: string | null;
  resources?: string | null;
  archive?: string | null;
  zettel?: string | null;
}

function cleanFeatureFolder(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const parts = raw
    .split('/')
    .map((p) => p.trim().replace(/[\\]/g, '-'))
    .filter((p) => p && p !== '.' && p !== '..');
  if (parts[0]?.toLowerCase() === '.kladde') return fallback;
  return parts.join('/') || fallback;
}

/** Daily folder may intentionally be empty (vault root), but never `.kladde` */
export function cleanDailyFolder(raw: unknown, fallback = DEFAULT_DAILY_FOLDER): string {
  if (typeof raw !== 'string') return fallback;
  const parts = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..');
  if (parts[0]?.toLowerCase() === '.kladde') return fallback;
  return parts.join('/');
}

/** Longest naming pattern: real ones are a few dozen characters, the matcher built from one stays small */
export const MAX_FORMAT_LENGTH = 200;

/** Daily filename/subfolder pattern (e.g. "YYYY/MM/YYYY-MM-DD.md") */
export function cleanDailyFormat(raw: unknown, fallback = DEFAULT_DAILY_FORMAT): string {
  if (typeof raw !== 'string') return fallback;
  const parts = raw
    .slice(0, MAX_FORMAT_LENGTH)
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..');
  if (!parts.length || parts[0].toLowerCase() === '.kladde') return fallback;
  return parts.join('/');
}

/** Explicitly saved boolean, else `fallback` */
function flagWithDefault(raw: unknown, fallback: boolean): boolean {
  if (raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>).enabled === 'boolean') {
    return (raw as Record<string, unknown>).enabled as boolean;
  }
  return fallback;
}

function hasFolderPrefix(folders: string[], target: string): boolean {
  return folders.some((f) => f === target || f.startsWith(`${target}/`));
}

function periodicSettings(raw: unknown, folder: string, format: string, defaultEnabled = false): DailySettings {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : defaultEnabled;
  return { enabled, folder: cleanDailyFolder(obj.folder, folder), format: cleanDailyFormat(obj.format, format) };
}

/** On/off per plugin id; anything else is dropped */
function pluginFlags(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, on] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
    if (/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(id) && typeof on === 'boolean') out[id] = on;
  }
  return out;
}

/**
 * Initial feature settings for a brand-new space (`vault.seed`), combining built-in defaults with any server-level
 * `DEFAULT_FEATURES` overrides.
 */
export function initialFeatures(defaults?: FeatureDefaults): FeatureSettings {
  const on = (k: FeatureKey) => isFeatureDefaultOn(k, defaults);
  const paraEnabled = on('para');
  const plugins: Record<string, boolean> = {};
  if (defaults) {
    for (const [k, v] of Object.entries(defaults)) {
      const m = PLUGIN_DEFAULT_RE.exec(k);
      if (m && typeof v === 'boolean') plugins[m[1]] = v;
    }
  }
  return {
    para: { enabled: paraEnabled, folders: { ...DEFAULT_PARA_FOLDERS } },
    zettel: { enabled: on('zettel'), folder: DEFAULT_ZETTEL_FOLDER },
    recipe: { enabled: on('recipe'), folder: paraEnabled ? DEFAULT_RECIPE_FOLDER : STANDALONE_RECIPE_FOLDER },
    daily: { enabled: on('daily'), folder: DEFAULT_DAILY_FOLDER, format: DEFAULT_DAILY_FORMAT },
    weekly: { enabled: on('weekly'), folder: DEFAULT_WEEKLY_FOLDER, format: DEFAULT_WEEKLY_FORMAT },
    monthly: { enabled: on('monthly'), folder: DEFAULT_MONTHLY_FOLDER, format: DEFAULT_MONTHLY_FORMAT },
    heatmap: { enabled: on('heatmap') },
    review: { enabled: on('review') },
    favorites: { enabled: on('favorites') },
    writingStats: { enabled: on('writingStats') },
    focus: { enabled: on('focus'), dim: false },
    icons: { enabled: on('icons') },
    memory: { enabled: on('memory'), folder: DEFAULT_MEMORY_FOLDER },
    notifications: { enabled: on('notifications') },
    calendar: { enabled: on('calendar') },
    shortcuts: { enabled: on('shortcuts') },
    mcp: { enabled: on('mcp') },
    database: { enabled: on('database') },
    tickets: { enabled: on('tickets') },
    presentation: { enabled: on('presentation') },
    linkPreview: { enabled: on('linkPreview') },
    habits: { enabled: on('habits') },
    minigame: { enabled: on('minigame') },
    cockpit: { enabled: on('cockpit') },
    callouts: { enabled: on('callouts') },
    calendarView: { enabled: on('calendarView') },
    activity: { enabled: on('activity') },
    mentions: { enabled: on('mentions') },
    comments: { enabled: on('comments') },
    plugins,
  };
}

/**
 * Normalizes feature settings. PARA and Zettelkasten are the standard features and on unless turned off (or
 * disabled in `defaults`); recipe import is pre-enabled when its standard folder already exists in `existingFolders`.
 * Daily notes default to enabled with "0 Daily/YYYY/MM/YYYY-MM-DD.md" unless explicitly turned off.
 */
export function normalizeFeatures(raw: unknown, existingFolders: string[] = [], defaults?: FeatureDefaults): FeatureSettings {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawPara = obj.para && typeof obj.para === 'object' && !Array.isArray(obj.para) ? (obj.para as Record<string, unknown>) : undefined;
  const rawParaFolders =
    rawPara?.folders && typeof rawPara.folders === 'object' && !Array.isArray(rawPara.folders)
      ? (rawPara.folders as Record<string, unknown>)
      : undefined;
  const rawZettel = obj.zettel && typeof obj.zettel === 'object' && !Array.isArray(obj.zettel) ? (obj.zettel as Record<string, unknown>) : undefined;
  const rawRecipe = obj.recipe && typeof obj.recipe === 'object' && !Array.isArray(obj.recipe) ? (obj.recipe as Record<string, unknown>) : undefined;
  const rawDaily = obj.daily && typeof obj.daily === 'object' && !Array.isArray(obj.daily) ? (obj.daily as Record<string, unknown>) : undefined;
  const rawHeatmap =
    obj.heatmap && typeof obj.heatmap === 'object' && !Array.isArray(obj.heatmap) ? (obj.heatmap as Record<string, unknown>) : undefined;

  const hasExistingRecipe = hasFolderPrefix(existingFolders, DEFAULT_RECIPE_FOLDER);
  const def = (key: FeatureKey, builtIn: boolean) => (defaults && typeof defaults[key] === 'boolean' ? defaults[key] : builtIn);

  // PARA and Zettelkasten are the standard features: on unless turned off
  const paraEnabled = typeof rawPara?.enabled === 'boolean' ? rawPara.enabled : def('para', true);
  const zettelEnabled = typeof rawZettel?.enabled === 'boolean' ? rawZettel.enabled : def('zettel', true);
  const recipeEnabled = typeof rawRecipe?.enabled === 'boolean' ? rawRecipe.enabled : def('recipe', hasExistingRecipe);
  const dailyEnabled = typeof rawDaily?.enabled === 'boolean' ? rawDaily.enabled : def('daily', true);

  const defaultRecipeFolder =
    paraEnabled || hasExistingRecipe || hasFolderPrefix(existingFolders, DEFAULT_PARA_FOLDERS.resources)
      ? DEFAULT_RECIPE_FOLDER
      : STANDALONE_RECIPE_FOLDER;

  return {
    para: {
      enabled: paraEnabled,
      folders: {
        projects: cleanFeatureFolder(rawParaFolders?.projects, DEFAULT_PARA_FOLDERS.projects),
        areas: cleanFeatureFolder(rawParaFolders?.areas, DEFAULT_PARA_FOLDERS.areas),
        resources: cleanFeatureFolder(rawParaFolders?.resources, DEFAULT_PARA_FOLDERS.resources),
        archive: cleanFeatureFolder(rawParaFolders?.archive, DEFAULT_PARA_FOLDERS.archive),
      },
    },
    zettel: {
      enabled: zettelEnabled,
      folder: cleanFeatureFolder(rawZettel?.folder, DEFAULT_ZETTEL_FOLDER),
    },
    recipe: {
      enabled: recipeEnabled,
      folder: cleanFeatureFolder(rawRecipe?.folder, defaultRecipeFolder),
    },
    daily: {
      enabled: dailyEnabled,
      folder: cleanDailyFolder(rawDaily?.folder, DEFAULT_DAILY_FOLDER),
      format: cleanDailyFormat(rawDaily?.format, DEFAULT_DAILY_FORMAT),
    },
    weekly: periodicSettings(obj.weekly, DEFAULT_WEEKLY_FOLDER, DEFAULT_WEEKLY_FORMAT, def('weekly', false)),
    monthly: periodicSettings(obj.monthly, DEFAULT_MONTHLY_FOLDER, DEFAULT_MONTHLY_FORMAT, def('monthly', false)),
    heatmap: {
      enabled: typeof rawHeatmap?.enabled === 'boolean' ? rawHeatmap.enabled : def('heatmap', false),
    },
    review: {
      enabled: flagWithDefault(obj.review, def('review', false)),
    },
    favorites: {
      enabled: flagWithDefault(obj.favorites, def('favorites', false)),
    },
    writingStats: {
      enabled: flagWithDefault(obj.writingStats, def('writingStats', true)),
    },
    focus: {
      enabled: flagWithDefault(obj.focus, def('focus', true)),
      dim: !!obj.focus && typeof obj.focus === 'object' && (obj.focus as Record<string, unknown>).dim === true,
    },
    icons: {
      enabled: flagWithDefault(obj.icons, def('icons', false)),
    },
    memory: {
      enabled: flagWithDefault(obj.memory, def('memory', false)),
      folder: cleanFeatureFolder(obj.memory && typeof obj.memory === 'object' ? (obj.memory as Record<string, unknown>).folder : undefined, DEFAULT_MEMORY_FOLDER),
    },
    // Existed before features could be switched: stay on until turned off (new spaces start with them off)
    notifications: { enabled: flagWithDefault(obj.notifications, def('notifications', true)) },
    calendar: { enabled: flagWithDefault(obj.calendar, def('calendar', true)) },
    shortcuts: { enabled: flagWithDefault(obj.shortcuts, def('shortcuts', true)) },
    mcp: { enabled: flagWithDefault(obj.mcp, def('mcp', true)) },
    database: { enabled: flagWithDefault(obj.database, def('database', false)) },
    tickets: { enabled: flagWithDefault(obj.tickets, def('tickets', false)) },
    presentation: { enabled: flagWithDefault(obj.presentation, def('presentation', false)) },
    linkPreview: { enabled: flagWithDefault(obj.linkPreview, def('linkPreview', false)) },
    habits: { enabled: flagWithDefault(obj.habits, def('habits', false)) },
    minigame: { enabled: flagWithDefault(obj.minigame, def('minigame', false)) },
    cockpit: { enabled: flagWithDefault(obj.cockpit, def('cockpit', false)) },
    callouts: { enabled: flagWithDefault(obj.callouts, def('callouts', true)) },
    calendarView: { enabled: flagWithDefault(obj.calendarView, def('calendarView', true)) },
    activity: { enabled: flagWithDefault(obj.activity, def('activity', true)) },
    mentions: { enabled: flagWithDefault(obj.mentions, def('mentions', true)) },
    comments: { enabled: flagWithDefault(obj.comments, def('comments', true)) },
    plugins: pluginFlags(obj.plugins),
  };
}

const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONTHS_SHORT_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_DE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const DAYS_SHORT_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_SHORT_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** ISO 8601 week-numbering year: the year of the week's Thursday (2024-12-30 is in week 1 of 2025) */
export function isoWeekYear(d: Date): number {
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  date.setDate(date.getDate() + 3 - ((date.getDay() + 6) % 7));
  return date.getFullYear();
}

export function isoWeek(d: Date): number {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

/**
 * Formats a daily note path relative to the vault from folder + pattern.
 * Supported tokens: GGGG (ISO week year), YYYY, YY, MMMM, MMM, MM, M, DD, D, dddd, ddd, WW, W, plus [literal] escapes.
 */
export function resolveDailyNote(
  daily: Pick<DailySettings, 'folder' | 'format'>,
  date = new Date(),
  lang: 'de' | 'en' = 'de'
): { path: string; folder: string; name: string } {
  const folderRoot = cleanDailyFolder(daily.folder, '');
  const rawFormat = cleanDailyFormat(daily.format, DEFAULT_DAILY_FORMAT);
  const hadMd = /\.md$/i.test(rawFormat);
  const stemPattern = hadMd ? rawFormat.slice(0, -3) : rawFormat;

  const year = date.getFullYear();
  const monthIdx = date.getMonth();
  const month = monthIdx + 1;
  const day = date.getDate();
  const weekday = date.getDay();
  const week = isoWeek(date);
  const pad = (n: number) => String(n).padStart(2, '0');

  const tokens: Record<string, string> = {
    GGGG: String(isoWeekYear(date)),
    YYYY: String(year),
    YY: String(year).slice(-2),
    MMMM: (lang === 'en' ? MONTHS_EN : MONTHS_DE)[monthIdx],
    MMM: (lang === 'en' ? MONTHS_SHORT_EN : MONTHS_SHORT_DE)[monthIdx],
    MM: pad(month),
    M: String(month),
    DD: pad(day),
    D: String(day),
    dddd: (lang === 'en' ? DAYS_EN : DAYS_DE)[weekday],
    ddd: (lang === 'en' ? DAYS_SHORT_EN : DAYS_SHORT_DE)[weekday],
    WW: pad(week),
    W: String(week),
  };

  const formattedStem = stemPattern.replace(
    /\[([^[\]]*)\]|(GGGG|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|WW|W)/g,
    (full, literal: string | undefined, tok: string | undefined, offset: number, str: string) => {
      if (literal !== undefined) return literal;
      if (!tok) return full;
      const prev = offset > 0 ? str[offset - 1] : '';
      const next = offset + full.length < str.length ? str[offset + full.length] : '';
      const isNonTokenLetter = (ch: string) => !!ch && /\p{L}/u.test(ch) && !/[GYMDdW]/.test(ch);
      if (isNonTokenLetter(prev) || isNonTokenLetter(next)) return full;
      return tokens[tok] ?? full;
    }
  );

  const fallbackName = `${year}-${pad(month)}-${pad(day)}`;
  const relParts = `${formattedStem}.md`
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..');

  const rawFile = relParts.pop() ?? `${fallbackName}.md`;
  const cleanFileStem = rawFile.replace(/\.md$/i, '').trim() || fallbackName;
  const allParts = [...(folderRoot ? folderRoot.split('/') : []), ...relParts];
  if (allParts[0]?.toLowerCase() === '.kladde') allParts[0] = DEFAULT_DAILY_FOLDER;

  const fullPath = `${allParts.length ? `${allParts.join('/')}/` : ''}${cleanFileStem}.md`;
  const split = splitPath(fullPath);
  return { path: fullPath, folder: split.folder, name: split.name };
}

const ROLE_ORDER: ParaRole[] = ['inbox', 'archive', 'projects', 'areas', 'resources', 'zettel'];

export function roleOfFolder(folder: string, config: RoleFolderMap = PARA): ParaRole | null {
  if (!folder) return null;
  let bestRole: ParaRole | null = null;
  let bestLen = -1;
  for (const role of ROLE_ORDER) {
    const root = config[role];
    if (!root) continue;
    if ((folder === root || folder.startsWith(`${root}/`)) && root.length > bestLen) {
      bestRole = role;
      bestLen = root.length;
    }
  }
  return bestRole;
}

export const roleOfPath = (path: string, config: RoleFolderMap = PARA) => roleOfFolder(splitPath(path).folder, config);

/** Single-file project sitting directly inside the projects root (`<projects>/<Name>.md`) */
export function isSingleProjectFile(path: string, config: RoleFolderMap = PARA): boolean {
  if (!config.projects) return false;
  return splitPath(path).folder === config.projects;
}

/** Folder-based project represented by `<projects>/<ProjectFolder>/Home.md` (strictly one level deep) */
export function isFolderProjectHome(path: string, config: RoleFolderMap = PARA): boolean {
  if (!config.projects) return false;
  const { folder, name } = splitPath(path);
  if (name.toLowerCase() !== PROJECT_HOME_NAME.toLowerCase()) return false;
  const prefix = `${config.projects}/`;
  return folder.startsWith(prefix) && !folder.slice(prefix.length).includes('/');
}

/** True only for true project notes (single file in projects root OR `Home.md` in a direct project subfolder) */
export function isProjectNote(path: string, config: RoleFolderMap = PARA): boolean {
  return isSingleProjectFile(path, config) || isFolderProjectHome(path, config);
}

/** Display title for any note, using the project folder name for `<projects>/<Folder>/Home.md` */
export function projectTitleOf(path: string, content: string, config: RoleFolderMap = PARA): string {
  const { data } = parseFrontmatter(content);
  if (data.title) return data.title;
  const { folder, name } = splitPath(path);
  if (isFolderProjectHome(path, config)) return folder.split('/').pop() || name;
  return name;
}

export type ProjectStatus = 'aktiv' | 'pausiert' | 'fertig';
export const PROJECT_STATUSES: ProjectStatus[] = ['aktiv', 'pausiert', 'fertig'];

export type ZettelType = 'flüchtig' | 'literatur' | 'dauerhaft';
export const ZETTEL_TYPES: { id: ZettelType; label: string; hint: string }[] = [
  { id: 'flüchtig', label: 'Flüchtig', hint: 'Schneller Einfall, wird später ausgearbeitet oder verworfen' },
  { id: 'literatur', label: 'Literatur', hint: 'Gedanken zu einer Quelle, in eigenen Worten' },
  { id: 'dauerhaft', label: 'Dauerhaft', hint: 'Ein ausgearbeiteter Gedanke, mit anderen verknüpft' },
];

/** Where a folder goes when archived: "<archive>/<original path>" */
export function archiveTarget(folder: string, archiveFolder: string = PARA.archive): string {
  if (!folder) return archiveFolder;
  if (folder === archiveFolder || folder.startsWith(`${archiveFolder}/`)) return folder;
  return `${archiveFolder}/${folder}`;
}

/** The original folder of an archived one, or null if it is not inside the archive */
export function restoreTarget(folder: string, archiveFolder: string = PARA.archive): string | null {
  const prefix = `${archiveFolder}/`;
  return folder.startsWith(prefix) ? folder.slice(prefix.length) : null;
}

/** Zettel ids: year, month, day, hour, minute – sortable and unique enough for one person */
export function zettelId(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

export const ZETTEL_ID_PATTERN = /^(\d{12,14})\b/;
