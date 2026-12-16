import { PROPERTY_TYPES, setCell, type DbProperty, type DbValue, type PropertyType } from './database.js';
import { setFrontmatter } from './markdown.js';
import { keepRemoteBody, remoteNoteOf } from './remoteNote.js';
import { isValidTag, normalizeTag } from './tags.js';
import {
  TASK_STATUSES,
  completeParents,
  parseTasks,
  setTaskStatus,
  statusOfMarker,
  TASK_LINE,
  toggleTask,
  type TaskStatus,
} from './tasks.js';
import { isTicketContent, setTicketFields } from './tickets.js';
import type { CatalogMeta } from './catalog.js';
import type { OnlineTaskNote, OnlineTaskTuple, SyncedNote } from './types.js';

export const TICKET_SET_FIELDS = [
  'status',
  'kind',
  'parent',
  'priority',
  'milestone',
  'assignee',
  'estimate',
  'labels',
  'docs',
  'blocks',
  'blockedBy',
  'rank',
] as const;

export type TicketSetField = (typeof TICKET_SET_FIELDS)[number];
const TICKET_SET_FIELD_SET = new Set<string>(TICKET_SET_FIELDS);
const PROPERTY_TYPE_SET = new Set<string>(PROPERTY_TYPES);
const TASK_STATUS_SET = new Set<string>(TASK_STATUSES);
const FM_KEY = /^[A-Za-z0-9_-]{1,100}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface TaskToggleOp {
  kind: 'task.toggle';
  noteId: string;
  line: number;
  text: string;
  status?: TaskStatus;
  completeParents?: boolean;
  baseVersion?: number;
}

export interface TicketSetOp {
  kind: 'ticket.set';
  noteId: string;
  fields: Partial<Record<TicketSetField, string | number | string[] | null>>;
  baseVersion?: number;
}

export interface DbSetCellOp {
  kind: 'db.setCell';
  noteId: string;
  property: string;
  propertyType?: PropertyType;
  value: DbValue;
  baseVersion?: number;
}

export interface FrontmatterSetOp {
  kind: 'frontmatter.set';
  noteId: string;
  updates: Record<string, string | null>;
  baseVersion?: number;
}

export interface TagRenameOp {
  kind: 'tag.rename';
  from: string;
  to: string;
}

export type OnlineOp = TaskToggleOp | TicketSetOp | DbSetCellOp | FrontmatterSetOp | TagRenameOp;
export type OnlineOpKind = OnlineOp['kind'];

export interface OnlineOpNoteDelta {
  id: string;
  path: string;
  version: number;
  seq: number;
  updatedAt: number;
  meta: CatalogMeta;
  tasks?: OnlineTaskTuple[];
  taskTitle?: string;
}

export type OnlineOpResult =
  | {
      status: 'ok';
      kind: Exclude<OnlineOpKind, 'tag.rename'>;
      noteId: string;
      version: number;
      seq: number;
      updatedAt: number;
      meta: CatalogMeta;
      tasks?: OnlineTaskTuple[];
      taskTitle?: string;
      content?: string;
      rejectedStatus?: string;
      automations?: string[];
    }
  | {
      status: 'ok';
      kind: 'tag.rename';
      changed: number;
      seq: number;
      deltas: OnlineOpNoteDelta[];
    }
  | {
      status: 'conflict' | 'invalid' | 'forbidden' | 'not_found';
      kind: Exclude<OnlineOpKind, 'tag.rename'>;
      noteId: string;
      reason?: string;
      serverVersion?: number;
      serverSeq?: number;
      serverUpdatedAt?: number;
      serverMeta?: CatalogMeta;
      serverContent?: string;
    };

export interface CatalogDeltaEvent {
  cursor: number;
  notes: SyncedNote[];
  revoked?: string[];
}

export interface TaskDeltaEvent {
  cursor: number;
  notes: OnlineTaskNote[];
}

export interface IndexStampEvent {
  ownerId: string;
  seq: number;
  graphStamp?: string;
}

export interface NoteDeltaEvent {
  seq: number;
  note: SyncedNote;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validNoteId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 128;
}

function validBaseVersion(v: unknown): number | undefined | null {
  if (v === undefined) return undefined;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

function validStringArray(v: unknown, maxLen = 200, maxItem = 400): v is string[] {
  return Array.isArray(v) && v.length <= maxLen && v.every((s) => typeof s === 'string' && s.length <= maxItem);
}

/** Validates and normalizes an untrusted online operation payload */
export function validateOnlineOp(raw: unknown): OnlineOp | null {
  if (!isPlainObject(raw) || typeof raw.kind !== 'string') return null;

  if (raw.kind === 'tag.rename') {
    if (typeof raw.from !== 'string' || typeof raw.to !== 'string' || raw.from.length > 200 || raw.to.length > 200) {
      return null;
    }
    const from = normalizeTag(raw.from);
    const to = normalizeTag(raw.to);
    if (!from || !to || from === to || !isValidTag(from) || !isValidTag(to)) return null;
    return { kind: 'tag.rename', from, to };
  }

  if (!validNoteId(raw.noteId)) return null;
  const baseVersion = validBaseVersion(raw.baseVersion);
  if (baseVersion === null) return null;

  switch (raw.kind) {
    case 'task.toggle': {
      if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 0) return null;
      if (typeof raw.text !== 'string' || raw.text.length > 2000) return null;
      if (raw.status !== undefined && (typeof raw.status !== 'string' || !TASK_STATUS_SET.has(raw.status))) return null;
      if (raw.completeParents !== undefined && typeof raw.completeParents !== 'boolean') return null;
      return {
        kind: 'task.toggle',
        noteId: raw.noteId,
        line: raw.line,
        text: raw.text,
        ...(raw.status !== undefined ? { status: raw.status as TaskStatus } : {}),
        ...(raw.completeParents !== undefined ? { completeParents: raw.completeParents } : {}),
        ...(baseVersion !== undefined ? { baseVersion } : {}),
      };
    }

    case 'ticket.set': {
      if (!isPlainObject(raw.fields)) return null;
      const entries = Object.entries(raw.fields);
      if (entries.length === 0 || entries.length > TICKET_SET_FIELDS.length) return null;
      const fields: Partial<Record<TicketSetField, string | number | string[] | null>> = {};
      for (const [k] of entries) if (!TICKET_SET_FIELD_SET.has(k)) return null;
      const src = raw.fields;
      // Iterate the constant list so that no property name comes from the request
      for (const field of TICKET_SET_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(src, field)) continue;
        const v = src[field];
        if (v === null || (typeof v === 'string' && v.length <= 2000) || (typeof v === 'number' && Number.isFinite(v)) || validStringArray(v)) {
          fields[field] = v;
        } else {
          return null;
        }
      }
      return { kind: 'ticket.set', noteId: raw.noteId, fields, ...(baseVersion !== undefined ? { baseVersion } : {}) };
    }

    case 'db.setCell': {
      const { property } = raw;
      if (typeof property !== 'string' || !property || property.length > 100) return null;
      if (/[\r\n]/.test(property) || RESERVED_KEYS.has(property)) return null;
      if (raw.propertyType !== undefined && (typeof raw.propertyType !== 'string' || !PROPERTY_TYPE_SET.has(raw.propertyType))) {
        return null;
      }
      const v = raw.value;
      const validVal =
        v === null ||
        typeof v === 'boolean' ||
        (typeof v === 'number' && Number.isFinite(v)) ||
        (typeof v === 'string' && v.length <= 4000) ||
        validStringArray(v);
      if (!validVal) return null;
      return {
        kind: 'db.setCell',
        noteId: raw.noteId,
        property,
        ...(raw.propertyType !== undefined ? { propertyType: raw.propertyType as PropertyType } : {}),
        value: v as DbValue,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
      };
    }

    case 'frontmatter.set': {
      if (!isPlainObject(raw.updates)) return null;
      const entries = Object.entries(raw.updates);
      if (entries.length === 0 || entries.length > 50) return null;
      for (const [k, v] of entries) {
        if (!FM_KEY.test(k) || RESERVED_KEYS.has(k)) return null;
        if (v !== null && (typeof v !== 'string' || v.length > 4000 || /[\r\n]/.test(v))) return null;
      }
      const updates = Object.fromEntries(entries) as Record<string, string | null>;
      return { kind: 'frontmatter.set', noteId: raw.noteId, updates, ...(baseVersion !== undefined ? { baseVersion } : {}) };
    }

    default:
      return null;
  }
}

/**
 * Resolves a task's current 0-based line number: checks `line` first, then falls back to the closest task
 * with exact matching `text` (for concurrent edits that shifted lines). Returns `null` if none match.
 */
export function resolveTaskLine(content: string, line: number, text: string, today = new Date()): number | null {
  const tasks = parseTasks(content, today);
  const exact = tasks.find((t) => t.line === line && t.text === text);
  if (exact) return exact.line;
  let bestLine: number | null = null;
  let bestDist = Infinity;
  for (const t of tasks) {
    if (t.text !== text) continue;
    const dist = Math.abs(t.line - line);
    if (dist < bestDist) {
      bestDist = dist;
      bestLine = t.line;
    }
  }
  return bestLine;
}

/** Applies a `task.toggle` operation with line-shift fallback and optional parent completion */
export function applyTaskToggleOp(
  content: string,
  op: Pick<TaskToggleOp, 'line' | 'text' | 'status' | 'completeParents'>,
  today = new Date()
): { ok: true; content: string; line: number } | { ok: false; reason: 'conflict' } {
  const resolvedLine = resolveTaskLine(content, op.line, op.text, today);
  if (resolvedLine === null) return { ok: false, reason: 'conflict' };

  const beforeLines = content.split('\n').length;
  let next = op.status ? setTaskStatus(content, resolvedLine, op.status, today) : toggleTask(content, resolvedLine, today);
  if (op.completeParents && next !== content) {
    const shiftedLine = resolvedLine + (next.split('\n').length - beforeLines);
    const m = TASK_LINE.exec(next.split('\n')[shiftedLine] ?? '');
    if (m && statusOfMarker(m[2]) === 'done') {
      next = completeParents(next, shiftedLine, today);
    }
  }
  return { ok: true, content: next, line: resolvedLine };
}

/** Applies a single-note online operation to `content` */
export function applyOnlineOpContent(
  content: string,
  op: Exclude<OnlineOp, TagRenameOp>,
  opts?: { dbProperty?: DbProperty; today?: Date }
): { ok: true; content: string } | { ok: false; reason: 'conflict' | 'invalid' } {
  switch (op.kind) {
    case 'task.toggle': {
      if (remoteNoteOf(content)) return { ok: false, reason: 'invalid' };
      const res = applyTaskToggleOp(content, op, opts?.today);
      return res.ok ? { ok: true, content: res.content } : res;
    }
    case 'ticket.set': {
      if (!isTicketContent(content)) return { ok: false, reason: 'conflict' };
      return { ok: true, content: keepRemoteBody(content, setTicketFields(content, op.fields)) };
    }
    case 'db.setCell': {
      const prop: DbProperty = opts?.dbProperty ?? {
        name: op.property,
        type: op.propertyType ?? 'text',
        options: [],
        default: '',
      };
      return { ok: true, content: keepRemoteBody(content, setCell(content, prop, op.value)) };
    }
    case 'frontmatter.set': {
      return { ok: true, content: keepRemoteBody(content, setFrontmatter(content, op.updates)) };
    }
  }
}
