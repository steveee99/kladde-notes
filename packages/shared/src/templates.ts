import { toDateString } from './tasks.js';

/** A user-made template for new notes; kept in the synced settings, there are none at first */
export interface Template {
  id: string;
  label: string;
  /** Folder new notes from this template go to */
  folder: string;
  /** A group (#58) the new notes belong to; `folder` is then a folder of the group. None: the own space */
  group?: string;
  content: string;
}

/**
 * Where a new note goes, as one value for a folder picker: `own:<folder>` for the own space, `group:<id>:<folder>` for a
 * group's folder (group ids are UUIDs and hold no colon)
 */
export function noteLocationValue(loc: { group?: string; folder: string }): string {
  return loc.group ? `group:${loc.group}:${loc.folder}` : `own:${loc.folder}`;
}

export function parseNoteLocation(value: string): { group?: string; folder: string } {
  if (value.startsWith('group:')) {
    const rest = value.slice('group:'.length);
    const i = rest.indexOf(':');
    if (i > 0) return { group: rest.slice(0, i), folder: rest.slice(i + 1) };
  }
  return { folder: value.startsWith('own:') ? value.slice('own:'.length) : value };
}

/** Settings key the templates are stored under */
export const TEMPLATES_SETTING = 'templates';

/** Settings key of the daily note template; it has no name or folder (the daily note settings decide those) */
export const DAILY_TEMPLATE_SETTING = 'dailyTemplate';

/** Content of new daily notes until the user edits it: empty, the note title already shows the date */
export const DEFAULT_DAILY_TEMPLATE = '';

/** Reads the stored daily note template; anything but a string falls back to the default */
export function normalizeDailyTemplate(value: unknown): string {
  return typeof value === 'string' ? value : DEFAULT_DAILY_TEMPLATE;
}

export const TEMPLATE_PLACEHOLDERS: { token: string; label: string }[] = [
  { token: '{{title}}', label: 'Titel der neuen Notiz' },
  { token: '{{date}}', label: 'heutiges Datum (YYYY-MM-DD)' },
  { token: '{{zid}}', label: 'Zettel-ID; die Notiz bekommt sie auch vor den Titel' },
];

/** Reads stored templates defensively: synced settings may come from older or broken clients */
export function normalizeTemplates(value: unknown): Template[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: Template[] = [];
  for (const t of value) {
    if (!t || typeof t !== 'object') continue;
    const { id, label, folder, group, content } = t as Record<string, unknown>;
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: typeof label === 'string' && label.trim() ? label.trim() : 'Ohne Namen',
      folder: typeof folder === 'string' ? folder : '',
      ...(typeof group === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(group) ? { group } : {}),
      content: typeof content === 'string' ? content : '',
    });
  }
  return out;
}

export function templateUsesZettelId(content: string): boolean {
  return content.includes('{{zid}}');
}

export function fillTemplate(content: string, vars: { title: string; date?: string; zid?: string }): string {
  const date = vars.date ?? toDateString(new Date());
  return content.replace(/\{\{title\}\}/g, vars.title).replace(/\{\{date\}\}/g, date).replace(/\{\{zid\}\}/g, vars.zid ?? '');
}
