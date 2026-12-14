import { extractMeta, splitPath } from './markdown.js';
import type { CatalogMeta } from './catalog.js';
import { projectTitleOfMeta } from './catalog.js';
import { LinkIndex, LinkNote } from './links.js';
import { isHiddenPath } from './database.js';
import { PARA, RoleFolderMap, isProjectNote, projectTitleOf, roleOfFolder } from './para.js';
import { bucketOf, parseTasks } from './tasks.js';

export interface ReviewNote extends LinkNote {
  content?: string;
  meta?: CatalogMeta;
  updatedAt: number;
  createdAt: number;
}

export interface ProjectInfo {
  id: string;
  title: string;
  folder: string;
  status: string;
  openTasks: number;
  /** Ticked tasks in the project note (for its progress) */
  doneTasks: number;
  nextDue: string | null;
  updatedAt: number;
}

export interface Review {
  inbox: string[];
  overdueTasks: number;
  projects: ProjectInfo[];
  /** Active projects without an open task: what is the next step? */
  projectsWithoutNextStep: ProjectInfo[];
  /** Areas (top-level entries below configured areas folder) not touched for `staleDays` */
  staleAreas: { name: string; updatedAt: number }[];
  orphanZettel: string[];
  /** Other notes without any link in or out (not Zettel, inbox, archive or the excluded folders) */
  orphanNotes: string[];
  /** Fleeting notes older than a week: work them out or let them go */
  oldFleeting: string[];
}

const DAY = 86_400_000;

/** Project = a note directly in the projects folder or Home.md directly inside a project subfolder */
export function projectsOf(
  notes: ReviewNote[],
  today = new Date(),
  config: RoleFolderMap = PARA,
  opts?: { dueByNote?: Map<string, string | null> }
): ProjectInfo[] {
  if (!config.projects) return [];
  return notes
    .filter((n) => isProjectNote(n.path, config))
    .map((n) => {
      if (n.content !== undefined) {
        const meta = extractMeta(n.path, n.content);
        const all = parseTasks(n.content, today);
        const open = all.filter((t) => !t.done);
        const due = open.map((t) => t.due).filter((d): d is string => !!d).sort();
        return {
          id: n.id,
          title: projectTitleOf(n.path, n.content, config),
          folder: meta.folder,
          status: (meta.frontmatter.status ?? 'aktiv').toLowerCase(),
          openTasks: open.length,
          doneTasks: all.length - open.length,
          nextDue: due[0] ?? null,
          updatedAt: n.updatedAt,
        };
      }
      const { folder, name } = splitPath(n.path);
      const openTasks = n.meta?.tasks?.open ?? 0;
      const totalTasks = n.meta?.tasks?.total ?? 0;
      return {
        id: n.id,
        title: n.meta ? projectTitleOfMeta(n.path, n.meta, config) : name,
        folder,
        status: (n.meta?.status ?? 'aktiv').toLowerCase(),
        openTasks,
        doneTasks: Math.max(0, totalTasks - openTasks),
        nextDue: opts?.dueByNote?.get(n.id) ?? null,
        updatedAt: n.updatedAt,
      };
    })
    .filter((p) => p.status !== 'fertig');
}

export interface ReviewOptions {
  /** Folders whose notes are never counted as orphaned (e.g. daily notes) */
  orphanExcludeFolders?: string[];
  /** Precomputed overdue task count (e.g. from `onlineTasks` when note bodies are not loaded) */
  overdueTasks?: number;
  /** Precomputed orphan check (e.g. from `onlineGraph` when note bodies are not loaded) */
  isOrphan?: (id: string) => boolean;
}

export function buildReview(notes: ReviewNote[], now = Date.now(), staleDays = 30, config: RoleFolderMap = PARA, opts: ReviewOptions = {}): Review {
  const today = new Date(now);
  notes = notes.filter((n) => !isHiddenPath(n.path));
  const index = opts.isOrphan ? null : new LinkIndex(notes, config);
  const isOrphan = opts.isOrphan ?? ((id: string) => index!.isOrphan(id));
  const projects = projectsOf(notes, today, config);
  const areas = new Map<string, number>();
  const areasRoot = config.areas;
  if (areasRoot) {
    for (const n of notes) {
      const folder = splitPath(n.path).folder;
      if (roleOfFolder(folder, config) !== 'areas') continue;
      const rest = folder === areasRoot ? splitPath(n.path).name : folder.slice(areasRoot.length + 1).split('/')[0];
      areas.set(rest, Math.max(areas.get(rest) ?? 0, n.updatedAt));
    }
  }
  let overdue = opts.overdueTasks ?? 0;
  if (opts.overdueTasks === undefined) {
    for (const n of notes) {
      if (n.content === undefined) continue;
      for (const t of parseTasks(n.content, today)) if (!t.done && bucketOf(t, today) === 'overdue') overdue++;
    }
  }
  const zettel = config.zettel ? notes.filter((n) => roleOfFolder(splitPath(n.path).folder, config) === 'zettel') : [];
  return {
    inbox: notes.filter((n) => roleOfFolder(splitPath(n.path).folder, config) === 'inbox').map((n) => n.id),
    overdueTasks: overdue,
    projects,
    projectsWithoutNextStep: projects.filter((p) => p.status === 'aktiv' && p.openTasks === 0),
    staleAreas: [...areas].filter(([, at]) => at < now - staleDays * DAY).map(([name, updatedAt]) => ({ name, updatedAt })),
    orphanZettel: zettel.filter((n) => isOrphan(n.id)).map((n) => n.id),
    orphanNotes: notes
      .filter((n) => {
        const folder = splitPath(n.path).folder;
        const role = roleOfFolder(folder, config);
        if (role === 'zettel' || role === 'inbox' || role === 'archive') return false;
        if (opts.orphanExcludeFolders?.some((f) => f && (folder === f || folder.startsWith(`${f}/`)))) return false;
        return isOrphan(n.id);
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((n) => n.id),
    oldFleeting: zettel
      .filter((n) => {
        const typ = n.meta?.zettelType ?? (n.content !== undefined ? extractMeta(n.path, n.content).frontmatter.typ : '') ?? '';
        return typ.toLowerCase() === 'flüchtig' && n.createdAt < now - 7 * DAY;
      })
      .map((n) => n.id),
  };
}
