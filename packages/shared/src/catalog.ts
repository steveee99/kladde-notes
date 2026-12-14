import { noteIconOf } from './icons.js';
import { excerpt, extractMeta, parseFrontmatter, splitPath } from './markdown.js';
import { isFolderProjectHome, PARA, roleOfPath, ZETTEL_ID_PATTERN, type ParaRole, type RoleFolderMap } from './para.js';
import { parseTasks } from './tasks.js';
import { readFrontmatterYaml } from './yaml.js';

export interface CatalogTaskCounts {
  open: number;
  total: number;
}

/**
 * Compact per-note metadata carried in the online catalog and stored encrypted in `notes.meta`.
 * Computed by a single shared function (`noteMeta`) so offline `NoteMemo` and server `light=1` pulls agree.
 */
export interface CatalogMeta {
  title: string;
  /** True only when frontmatter `title:` is explicitly set (distinguishes `title: Home` from bare `Home.md`) */
  titled?: true;
  aliases?: string[];
  id?: string;
  tags?: string[];
  type?: string;
  kind?: string;
  status?: string;
  due?: string;
  role?: ParaRole;
  zettelType?: string;
  icon?: string;
  excerpt?: string;
  tasks?: CatalogTaskCounts;
  updatedAt?: number;
}

/** Reads `aliases` (YAML list or comma-separated string) from frontmatter, deduplicated case-insensitively */
export function parseAliases(content: string): string[] {
  if (!content.startsWith('---')) return [];
  const end = content.indexOf('\n---', 3);
  const head = end >= 0 ? content.slice(0, end) : content.slice(0, 2000);
  if (!/^aliases\s*:/im.test(head)) return [];
  const parsed = readFrontmatterYaml(content);
  const raw = parsed?.data.aliases;
  if (raw === undefined || raw === null) return [];

  const candidates: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') candidates.push(item);
      else if (typeof item === 'number') candidates.push(String(item));
    }
  } else if (typeof raw === 'string') {
    for (const part of raw.split(',')) candidates.push(part);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const trimmed = c.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Computes `CatalogMeta` for a note from its path and full Markdown content */
export function noteMeta(
  path: string,
  content: string,
  opts?: { updatedAt?: number; config?: RoleFolderMap }
): CatalogMeta {
  const { name } = splitPath(path);
  const { data } = parseFrontmatter(content);
  const extracted = extractMeta(path, content);
  const fmTitle = typeof data.title === 'string' ? data.title.trim() : '';
  const aliases = parseAliases(content);
  const id = (typeof data.id === 'string' && data.id.trim()) || ZETTEL_ID_PATTERN.exec(name)?.[1] || undefined;
  const rawDue = (data.due ?? data.deadline ?? data.date)?.trim();
  const due = rawDue ? (/^\d{4}-\d{2}-\d{2}/.test(rawDue) ? rawDue.slice(0, 10) : rawDue) : undefined;
  const role = roleOfPath(path, opts?.config ?? PARA) ?? undefined;
  const icon = noteIconOf(content) ?? undefined;
  const short = excerpt(content, 160);
  const parsedTasks = parseTasks(content);
  const open = parsedTasks.filter((t) => !t.done).length;

  const meta: CatalogMeta = {
    title: fmTitle || name,
  };
  if (fmTitle) meta.titled = true;
  if (aliases.length) meta.aliases = aliases;
  if (id) meta.id = id;
  if (extracted.tags.length) meta.tags = extracted.tags;
  if (data.type?.trim()) meta.type = data.type.trim();
  if (data.kind?.trim()) meta.kind = data.kind.trim();
  if (data.status?.trim()) meta.status = data.status.trim();
  if (due) meta.due = due;
  if (role) meta.role = role;
  if (data.typ?.trim()) meta.zettelType = data.typ.trim();
  if (icon) meta.icon = icon;
  if (short) meta.excerpt = short;
  if (parsedTasks.length) meta.tasks = { open, total: parsedTasks.length };
  if (opts?.updatedAt !== undefined) meta.updatedAt = opts.updatedAt;
  return meta;
}

/** Display title for a note, using its parent folder name when it is a folder-based project `Home.md` without an explicit `title:` */
export function projectTitleOfMeta(
  path: string,
  meta: Pick<CatalogMeta, 'title' | 'titled'>,
  config: RoleFolderMap = PARA
): string {
  if (meta.titled) return meta.title;
  if (isFolderProjectHome(path, config)) {
    return splitPath(path).folder.split('/').pop() || meta.title;
  }
  return meta.title;
}
