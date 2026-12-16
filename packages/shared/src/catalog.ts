import { noteIconOf } from './icons.js';
import { excerpt, extractMeta, parseFrontmatter, splitPath } from './markdown.js';
import { isFolderProjectHome, PARA, roleOfPath, ZETTEL_ID_PATTERN, type ParaRole, type RoleFolderMap } from './para.js';
import { parseTasks } from './tasks.js';
import type { NoteAccess, SyncedNote } from './types.js';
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

/**
 * Folder prefix tree node in `OnlineCompactCatalog`.
 * A bare string is a top-level folder; `[parentIndex, name]` is a child folder.
 */
export type OnlineCatalogFolderNode = string | [parent: number, name: string];

/**
 * Compact tuple representation of a catalog `SyncedNote` (with trailing nulls trimmed).
 * Slots:
 *  0: id, 1: folderIdx (-1 = root), 2: name (`.md` stripped unless `notMd` flag),
 *  3: version, 4: updatedDelta (`updatedAt - t0`), 5: flags bitmask,
 *  6: title (only when `titled` or differs from `name`), 7: createdDelta (`createdAt - t0`, omitted if == updatedAt),
 *  8: tagIndices, 9: aliases, 10: idOverride (omitted if == Zettel prefix of name; '' = explicitly undefined),
 * 11: typeIdx, 12: kindIdx, 13: statusIdx, 14: due,
 * 15: roleIdx (omitted if == `roleOfPath(path, PARA)`; -1 = explicitly undefined),
 * 16: zettelTypeIdx, 17: iconIdx, 18: excerpt, 19: tasks `[open, total]`,
 * 20: ownerIdx, 21: ownerAvatar (`false` = explicit `null`, `null` = omitted/undefined),
 * 22: groupIdx, 23: metaUpdatedDelta (`meta.updatedAt - t0`, omitted if == updatedAt; `null` = undefined).
 */
export type OnlineCatalogTuple = [
  id: string,
  folderIdx: number,
  name: string,
  version: number,
  updatedDelta: number,
  flags: number,
  ...rest: unknown[],
];

export interface OnlineCompactCatalog {
  t0: number;
  folders: OnlineCatalogFolderNode[];
  strings: string[];
  notes: OnlineCatalogTuple[];
}

const FLAG_DELETED = 4;
const FLAG_CAN_DELETE = 8;
const FLAG_TITLED = 16;
const FLAG_VERSIONING = 32;
const FLAG_NOT_MD = 64;
const FLAG_HAS_META = 128;
const FLAG_PARTIAL = 256;
const FLAG_META_UPDATED_SAME = 512;

const ACCESS_TO_CODE: Record<NoteAccess, number> = { owner: 0, write: 1, read: 2 };
const CODE_TO_ACCESS: NoteAccess[] = ['owner', 'write', 'read'];

/** Encodes catalog `SyncedNote[]` into a compact tuple + folder prefix tree + string table payload */
export function encodeCompactCatalog(notes: readonly SyncedNote[]): OnlineCompactCatalog {
  const folders: OnlineCatalogFolderNode[] = [];
  const folderMap = new Map<string, number>();
  const strings: string[] = [];
  const stringMap = new Map<string, number>();

  let t0 = notes.length ? notes[0].updatedAt : 0;
  for (let i = 1; i < notes.length; i++) {
    if (notes[i].updatedAt < t0) t0 = notes[i].updatedAt;
  }

  const internFolder = (folder: string): number => {
    if (!folder) return -1;
    const existing = folderMap.get(folder);
    if (existing !== undefined) return existing;
    const parts = folder.split('/');
    let parent = -1;
    let prefix = '';
    for (const seg of parts) {
      prefix = prefix ? `${prefix}/${seg}` : seg;
      let idx = folderMap.get(prefix);
      if (idx === undefined) {
        idx = folders.length;
        folders.push(parent === -1 ? seg : [parent, seg]);
        folderMap.set(prefix, idx);
      }
      parent = idx;
    }
    return parent;
  };

  const internStr = (value: string | undefined): number | null => {
    if (value === undefined) return null;
    let idx = stringMap.get(value);
    if (idx === undefined) {
      idx = strings.length;
      strings.push(value);
      stringMap.set(value, idx);
    }
    return idx;
  };

  const tuples: OnlineCatalogTuple[] = new Array(notes.length);
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const slash = n.path.lastIndexOf('/');
    const folder = slash >= 0 ? n.path.slice(0, slash) : '';
    const file = slash >= 0 ? n.path.slice(slash + 1) : n.path;
    const notMd = !file.endsWith('.md');
    const name = notMd ? file : file.slice(0, -3);
    const folderIdx = internFolder(folder);

    let flags = ACCESS_TO_CODE[n.access] ?? 0;
    if (n.deleted) flags |= FLAG_DELETED;
    if (n.canDelete) flags |= FLAG_CAN_DELETE;
    if (n.versioning) flags |= FLAG_VERSIONING;
    if (notMd) flags |= FLAG_NOT_MD;
    if (n.partial) flags |= FLAG_PARTIAL;

    const meta = n.meta;
    if (meta) {
      flags |= FLAG_HAS_META;
      if (meta.titled) flags |= FLAG_TITLED;
      if (meta.updatedAt === n.updatedAt) flags |= FLAG_META_UPDATED_SAME;
    }

    const row: unknown[] = [n.id, folderIdx, name, n.version, n.updatedAt - t0, flags];

    // Optional slots 6..23
    const titleVal = meta && (meta.titled || meta.title !== name) ? meta.title : null;
    const createdDelta = n.createdAt !== n.updatedAt ? n.createdAt - t0 : null;
    const tagIndices = meta?.tags?.length ? meta.tags.map((t) => internStr(t)!) : null;
    const aliases = meta?.aliases?.length ? meta.aliases : null;

    let idOverride: string | null = null;
    if (meta) {
      const zettelId = ZETTEL_ID_PATTERN.exec(name)?.[1] || undefined;
      if (meta.id !== zettelId) {
        idOverride = meta.id ?? '';
      }
    }

    const typeIdx = internStr(meta?.type);
    const kindIdx = internStr(meta?.kind);
    const statusIdx = internStr(meta?.status);
    const due = meta?.due ?? null;

    let roleIdx: number | null = null;
    if (meta) {
      const defaultRole = roleOfPath(n.path, PARA) ?? undefined;
      if (meta.role !== defaultRole) {
        roleIdx = meta.role ? internStr(meta.role) : -1;
      }
    }

    const zettelTypeIdx = internStr(meta?.zettelType);
    const iconIdx = internStr(meta?.icon);
    const excerptVal = meta?.excerpt ?? null;
    const tasksVal = meta?.tasks ? [meta.tasks.open, meta.tasks.total] : null;
    const ownerIdx = internStr(n.owner);
    const ownerAvatarVal = n.ownerAvatar === undefined ? null : n.ownerAvatar === null ? false : n.ownerAvatar;
    const groupIdx = internStr(n.group);
    const metaUpdatedDelta =
      meta && meta.updatedAt !== undefined && meta.updatedAt !== n.updatedAt ? meta.updatedAt - t0 : null;

    const tail = [
      titleVal,
      createdDelta,
      tagIndices,
      aliases,
      idOverride,
      typeIdx,
      kindIdx,
      statusIdx,
      due,
      roleIdx,
      zettelTypeIdx,
      iconIdx,
      excerptVal,
      tasksVal,
      ownerIdx,
      ownerAvatarVal,
      groupIdx,
      metaUpdatedDelta,
    ];
    let lastNonNull = -1;
    for (let j = tail.length - 1; j >= 0; j--) {
      if (tail[j] !== null) {
        lastNonNull = j;
        break;
      }
    }
    for (let j = 0; j <= lastNonNull; j++) {
      row.push(tail[j]);
    }
    tuples[i] = row as OnlineCatalogTuple;
  }

  return { t0, folders, strings, notes: tuples };
}

/** Decodes an `OnlineCompactCatalog` back into `SyncedNote[]` */
export function decodeCompactCatalog(compact: OnlineCompactCatalog): SyncedNote[] {
  const { t0, folders, strings, notes } = compact;
  const resolvedFolders: string[] = new Array(folders.length);
  for (let i = 0; i < folders.length; i++) {
    const node = folders[i];
    if (typeof node === 'string') {
      resolvedFolders[i] = node;
    } else {
      const parentPath = resolvedFolders[node[0]];
      resolvedFolders[i] = parentPath ? `${parentPath}/${node[1]}` : node[1];
    }
  }

  const out: SyncedNote[] = new Array(notes.length);
  for (let i = 0; i < notes.length; i++) {
    const t = notes[i];
    const id = t[0];
    const folderIdx = t[1];
    const name = t[2];
    const version = t[3];
    const updatedAt = t0 + t[4];
    const flags = t[5];

    const access = CODE_TO_ACCESS[flags & 3] ?? 'owner';
    const deleted = (flags & FLAG_DELETED) !== 0;
    const canDelete = (flags & FLAG_CAN_DELETE) !== 0;
    const titled = (flags & FLAG_TITLED) !== 0;
    const versioning = (flags & FLAG_VERSIONING) !== 0;
    const notMd = (flags & FLAG_NOT_MD) !== 0;
    const hasMeta = (flags & FLAG_HAS_META) !== 0;
    const partial = (flags & FLAG_PARTIAL) !== 0;
    const metaUpdatedSame = (flags & FLAG_META_UPDATED_SAME) !== 0;

    const folder = folderIdx >= 0 ? resolvedFolders[folderIdx] : '';
    const file = notMd ? name : `${name}.md`;
    const path = folder ? `${folder}/${file}` : file;

    const slot = (idx: number): unknown => (idx < t.length ? t[idx] : null);
    const titleVal = slot(6) as string | null;
    const createdDelta = slot(7) as number | null;
    const createdAt = createdDelta !== null ? t0 + createdDelta : updatedAt;

    const ownerIdx = slot(20) as number | null;
    const ownerAvatarRaw = slot(21) as string | false | null;
    const groupIdx = slot(22) as number | null;

    const note: SyncedNote = {
      id,
      path,
      content: '',
      version,
      createdAt,
      updatedAt,
      deleted,
      access,
    };
    if (partial) note.partial = true;
    if (canDelete) note.canDelete = true;
    if (versioning) note.versioning = true;
    if (ownerIdx !== null) note.owner = strings[ownerIdx];
    if (ownerAvatarRaw === false) note.ownerAvatar = null;
    else if (typeof ownerAvatarRaw === 'string') note.ownerAvatar = ownerAvatarRaw;
    if (groupIdx !== null) note.group = strings[groupIdx];

    if (hasMeta) {
      const meta: CatalogMeta = {
        title: titleVal ?? name,
      };
      if (titled) meta.titled = true;

      const aliases = slot(9) as string[] | null;
      if (aliases) meta.aliases = aliases;

      const idOverride = slot(10) as string | null;
      if (idOverride === null) {
        const zettelId = ZETTEL_ID_PATTERN.exec(name)?.[1];
        if (zettelId) meta.id = zettelId;
      } else if (idOverride !== '') {
        meta.id = idOverride;
      }

      const tagIndices = slot(8) as number[] | null;
      if (tagIndices) meta.tags = tagIndices.map((idx) => strings[idx]);

      const typeIdx = slot(11) as number | null;
      if (typeIdx !== null) meta.type = strings[typeIdx];
      const kindIdx = slot(12) as number | null;
      if (kindIdx !== null) meta.kind = strings[kindIdx];
      const statusIdx = slot(13) as number | null;
      if (statusIdx !== null) meta.status = strings[statusIdx];
      const due = slot(14) as string | null;
      if (due !== null) meta.due = due;

      const roleIdx = slot(15) as number | null;
      if (roleIdx === null) {
        const defaultRole = roleOfPath(path, PARA);
        if (defaultRole) meta.role = defaultRole;
      } else if (roleIdx >= 0) {
        meta.role = strings[roleIdx] as ParaRole;
      }

      const zettelTypeIdx = slot(16) as number | null;
      if (zettelTypeIdx !== null) meta.zettelType = strings[zettelTypeIdx];
      const iconIdx = slot(17) as number | null;
      if (iconIdx !== null) meta.icon = strings[iconIdx];
      const excerptVal = slot(18) as string | null;
      if (excerptVal !== null) meta.excerpt = excerptVal;
      const tasksVal = slot(19) as [number, number] | null;
      if (tasksVal) meta.tasks = { open: tasksVal[0], total: tasksVal[1] };

      const metaUpdatedDelta = slot(23) as number | null;
      if (metaUpdatedSame) meta.updatedAt = updatedAt;
      else if (metaUpdatedDelta !== null) meta.updatedAt = t0 + metaUpdatedDelta;

      note.meta = meta;
    }

    out[i] = note;
  }
  return out;
}
