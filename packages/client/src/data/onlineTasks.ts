import { toDateString, type OnlineBuildingResponse, type OnlineTaskNote, type OnlineTasks, type OnlineTaskTuple, type Task, type TaskStatus } from '@kladde/shared';
import { api } from '../lib/api';
import { isBuilding } from './online';
import { vault } from './vault';

/**
 * Online mode: the tasks of the notes whose text is not on the device, from the server's index
 * (`GET /api/online/tasks`). Asked once per sync of the vault; after the first answer only notes changed since come.
 */
class OnlineTaskStore {
  /** Tasks by note id (notes without tasks are not kept) */
  readonly notes = new Map<string, OnlineTaskNote>();
  /** Changes with every answer that changed `notes` */
  stamp = 0;
  building = false;
  progress: number | null = null;
  private cursor = 0;
  private sig = '';
  private user = '';
  /** `vault.lastSync` of the last question (undefined: ask on the next call) */
  private askedFor: number | null | undefined = undefined;
  private running = false;
  private generation = 0;
  private again = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  /** Clears all cached online tasks and cursors (e.g. on mode switch) */
  reset(): void {
    this.generation++;
    this.running = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.notes.clear();
    this.stamp++;
    this.cursor = 0;
    this.sig = '';
    this.user = '';
    this.askedFor = undefined;
    this.building = false;
    this.progress = null;
    this.again = false;
  }

  /** Asks the server for the tasks changed since the last answer, once per sync; the views update when they come */
  want(): void {
    if (!vault.online) return;
    const user = vault.localDb()?.userId ?? '';
    if (user !== this.user) {
      this.reset();
      this.user = user;
    }
    // After the first sync: the catalog (paths) comes first, the tasks need it
    if (!user || vault.lastSync === null || vault.lastSync === this.askedFor) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.askedFor = vault.lastSync;
    this.running = true;
    const generation = this.generation;
    api<OnlineTasks | OnlineBuildingResponse>(`/online/tasks?since=${this.cursor}&sig=${encodeURIComponent(this.sig)}`)
      .then((res) => {
        if (generation !== this.generation) return;
        if (isBuilding(res)) {
          this.building = true;
          this.progress = res.progress;
          this.askedFor = undefined;
          vault.refreshViews();
          if (!this.retryTimer) {
            this.retryTimer = setTimeout(() => {
              this.retryTimer = null;
              this.want();
            }, 250);
          }
          return;
        }
        const wasBuilding = this.building;
        this.building = false;
        this.progress = null;
        if (res.reset) this.notes.clear();
        for (const n of res.notes) {
          if (n.tasks.length) this.notes.set(n.id, n);
          else this.notes.delete(n.id);
        }
        this.cursor = res.cursor;
        this.sig = res.sig;
        if (wasBuilding || res.reset || res.notes.length) {
          this.stamp++;
          vault.refreshViews();
        }
      })
      .catch(() => {
        if (generation !== this.generation) return;
        // Not reachable: asked again with the next sync
        if (this.building) {
          this.building = false;
          this.progress = null;
          vault.refreshViews();
        }
      })
      .finally(() => {
        if (generation !== this.generation) return;
        this.running = false;
        if (this.again) {
          this.again = false;
          this.want();
        }
      });
  }

  /** Applies an incremental task delta from SSE or a confirmed online operation */
  applyDelta(delta: { cursor?: number; notes: OnlineTaskNote[] }): void {
    const user = vault.localDb()?.userId ?? '';
    if (!user) return;
    if (user !== this.user) this.user = user;
    let changed = false;
    for (const n of delta.notes) {
      if (n.tasks.length) this.notes.set(n.id, n);
      else this.notes.delete(n.id);
      changed = true;
    }
    if (delta.cursor !== undefined && delta.cursor > this.cursor) this.cursor = delta.cursor;
    if (changed) {
      this.stamp++;
      vault.refreshViews();
    }
  }

  /** Optimistically updates a task status in memory and returns a snapshot for rollback */
  optimisticToggle(
    noteId: string,
    line: number,
    text: string,
    status?: TaskStatus,
    today = new Date()
  ): OnlineTaskNote | undefined {
    const cur = this.notes.get(noteId);
    if (!cur) return undefined;
    const prev: OnlineTaskNote = {
      id: cur.id,
      ...(cur.title ? { title: cur.title } : {}),
      tasks: cur.tasks.map((t) => [...t] as OnlineTaskTuple),
    };
    let idx = cur.tasks.findIndex((t) => t[0] === line && t[2] === text);
    if (idx < 0) {
      let bestDist = Infinity;
      cur.tasks.forEach((t, i) => {
        if (t[2] !== text) return;
        const d = Math.abs(t[0] - line);
        if (d < bestDist) {
          bestDist = d;
          idx = i;
        }
      });
    }
    if (idx < 0) return prev;
    const nextTasks = cur.tasks.map((t, i) => {
      if (i !== idx) return t;
      const nextStatus: TaskStatus = status ?? (t[1] === 'done' ? 'open' : 'done');
      const copy = [...t] as OnlineTaskTuple;
      copy[1] = nextStatus;
      const doneDate = nextStatus === 'done' ? toDateString(today) : null;
      if (doneDate) {
        while (copy.length < 7) copy.push(null);
        copy[6] = doneDate;
      } else if (copy.length > 6) {
        copy[6] = null;
        while (copy.length > 3 && (copy[copy.length - 1] === null || (copy.length === 8 && copy[7] === '- '))) {
          copy.pop();
        }
      }
      return copy;
    });
    this.notes.set(noteId, { ...cur, tasks: nextTasks });
    this.stamp++;
    vault.refreshViews();
    return prev;
  }

  /** Restores a note's tasks after a failed optimistic update */
  restoreNote(noteId: string, prev?: OnlineTaskNote): void {
    if (prev && prev.tasks.length) this.notes.set(noteId, prev);
    else this.notes.delete(noteId);
    this.stamp++;
    vault.refreshViews();
  }
}

export const onlineTasks = new OnlineTaskStore();

/** A task from the server's tuple; `defaultDue` as `parseTasks` applies it (a daily note's date) */
export function taskOfTuple(tuple: OnlineTaskTuple, defaultDue: string | null): Task {
  const [line, status, text, due = null, repeat = null, time = null, doneDate = null, indent = '- ', id = null, after = null] = tuple;
  return {
    line,
    text,
    done: status === 'done',
    status,
    doneDate,
    due: due ?? defaultDue,
    repeat,
    time,
    indent,
    ...(!due && defaultDue ? { dueFromNote: true } : {}),
    ...(id ? { id } : {}),
    ...(after ? { after: after.split(',') } : {}),
  };
}
