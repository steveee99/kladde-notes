/**
 * Editing a process model step by step, for the graphical designer: new stages and steps with free ids, inserting a
 * stage after another, connecting two stages (a choice gets an option, a loop its round, anything else a way; a way
 * to a stage that leads back here is a way back), renaming a stage with every reference to it and removing one with
 * its ways. All functions are pure and return a new model; the result is checked like any other model
 * (`processProblems`, `normalizeProcess`) when it is saved.
 */
import {
  DEFAULT_LOOP_MAX,
  stageOf,
  type ProcessCondition,
  type ProcessModel,
  type ProcessStage,
  type ProcessStageKind,
  type ProcessStep,
  type ProcessStepKind,
} from './process.js';

const ID_RE = /^[A-Za-z0-9_-]{1,60}$/;
export const isProcessId = (id: string): boolean => ID_RE.test(id);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A free stage id: `base`, else `base-2`, `base-3`, … */
export function freeStageId(m: ProcessModel, base = 'stage'): string {
  // Dashes at both ends are cut in a loop: a regex like /-+$/ backtracks on long runs of dashes
  const dashed = base.slice(0, 200).replace(/[^A-Za-z0-9_-]+/g, '-');
  let a = 0;
  let b = dashed.length;
  while (a < b && dashed[a] === '-') a++;
  while (b > a && dashed[b - 1] === '-') b--;
  const clean = dashed.slice(a, b).slice(0, 50) || 'stage';
  const taken = new Set(m.stages.map((s) => s.id));
  if (!taken.has(clean)) return clean;
  for (let i = 2; ; i++) if (!taken.has(`${clean}-${i}`)) return `${clean}-${i}`;
}

/** A step id free in the whole model (scripts refer to steps by id): `s1`, `s2`, … */
export function freeStepId(m: ProcessModel): string {
  const taken = new Set(m.stages.flatMap((st) => st.steps.map((s) => s.id)));
  for (let i = 1; ; i++) if (!taken.has(`s${i}`)) return `s${i}`;
}

const varOf = (id: string): string => id.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z]+/, '').slice(0, 40) || 'wahl';

export function blankStep(id: string, kind: ProcessStepKind, label: string, version: number): ProcessStep {
  return {
    id,
    kind,
    label,
    hint: '',
    since: version,
    retro: false,
    var: kind === 'link' ? varOf(`${id}_url`) : '',
    source: 'web',
    createUrl: '',
    query: kind === 'check' ? { source: 'gitlab.mrs', params: {}, filters: [] } : null,
    expect: 'any',
    mrState: 'opened',
  };
}

export function blankStage(id: string, kind: ProcessStageKind, title: string): ProcessStage {
  return {
    id,
    title,
    description: '',
    kind,
    when: null,
    steps: [],
    var: kind === 'choice' ? varOf(id) : kind === 'loop' ? 'runde' : '',
    options: [],
    process: '',
    outputs: {},
    next: [],
    end: kind === 'end' ? id : '',
    body: '',
    max: kind === 'loop' ? DEFAULT_LOOP_MAX : 0,
    until: null,
    over: '',
    onEnter: '',
    onExit: '',
  };
}

/** A stage of another kind: title, description, condition, ways and scripts stay, the rest starts fresh */
export function changeStageKind(st: ProcessStage, kind: ProcessStageKind): ProcessStage {
  if (st.kind === kind) return st;
  const fresh = blankStage(st.id, kind, st.title);
  return {
    ...fresh,
    description: st.description,
    when: st.when,
    next: kind === 'end' ? [] : st.next,
    onEnter: st.onEnter,
    onExit: kind === 'end' ? '' : st.onExit,
    steps: kind === 'steps' ? st.steps : [],
    var: kind === 'choice' || kind === 'loop' ? (st.var || fresh.var) : '',
  };
}

export function replaceStage(m: ProcessModel, st: ProcessStage): ProcessModel {
  return { ...m, stages: m.stages.map((x) => (x.id === st.id ? st : x)) };
}

/** The stages reachable from `from` along ways forward, a loop's round and the options of choices */
function reachable(m: ProcessModel, from: string): Set<string> {
  const out = new Set<string>();
  const queue = [from];
  while (queue.length) {
    const at = queue.shift()!;
    if (out.has(at)) continue;
    out.add(at);
    const st = stageOf(m, at);
    if (!st) continue;
    for (const t of st.next) if (!t.back) queue.push(t.to);
    for (const o of st.options) queue.push(o.to);
    if (st.kind === 'loop' && st.body) queue.push(st.body);
  }
  return out;
}

/**
 * A new stage. With `after` it is inserted behind that stage: the stage's way forward now leads to the new one, and
 * the new one goes on where the old way led. Behind a choice, an end or without `after` it stays unconnected.
 */
export function addStage(m: ProcessModel, kind: ProcessStageKind, title: string, after?: string): { model: ProcessModel; id: string } {
  const id = freeStageId(m, kind === 'end' ? 'ende' : kind === 'choice' ? 'entscheidung' : kind === 'loop' ? 'schleife' : kind === 'sub' ? 'unterprozess' : 'stufe');
  const fresh = blankStage(id, kind, title);
  const next = clone(m);
  const prev = after ? stageOf(next, after) : undefined;
  if (prev && prev.kind !== 'end' && prev.kind !== 'choice') {
    const fwd = prev.next.findIndex((t) => !t.back);
    if (fwd >= 0) {
      const onward = prev.next[fwd].to;
      // A decision's ways are its options: the way the stage went on becomes the first one
      if (kind === 'choice') fresh.options = [{ value: varOf(onward).toLowerCase(), label: stageOf(next, onward)?.title ?? onward, hint: '', to: onward }];
      else if (kind !== 'end') fresh.next = [{ to: onward, label: '', back: false, end: '' }];
      prev.next[fwd] = { ...prev.next[fwd], to: id };
    } else {
      prev.next.push({ to: id, label: '', back: false, end: '' });
    }
  }
  const at = prev ? next.stages.findIndex((s) => s.id === prev.id) + 1 : next.stages.length;
  next.stages.splice(at, 0, fresh);
  return { model: next, id };
}

/**
 * Connects two stages: a choice gets an option to `to`, a loop without a round gets `to` as its round, an end gets
 * nothing; anything else gets a way, a way back when `to` leads back to `from`. A way that is already there is kept.
 */
export function connectStages(m: ProcessModel, from: string, to: string): ProcessModel {
  const st = stageOf(m, from);
  const target = stageOf(m, to);
  if (!st || !target || st.kind === 'end') return m;
  const next = clone(m);
  const s = stageOf(next, from)!;
  if (s.kind === 'choice') {
    if (s.options.some((o) => o.to === to)) return m;
    let value = varOf(to).toLowerCase();
    for (let i = 2; s.options.some((o) => o.value === value); i++) value = `${varOf(to).toLowerCase()}${i}`;
    s.options.push({ value, label: target.title, hint: '', to });
    return next;
  }
  if (s.kind === 'loop' && !s.body && to !== from) {
    s.body = to;
    return next;
  }
  if (s.next.some((t) => t.to === to)) return m;
  const back = to === from || reachable(m, to).has(from);
  s.next.push({ to, label: '', back, end: '' });
  return next;
}

/** Removes every way, option and round from `from` to `to` */
export function disconnectStages(m: ProcessModel, from: string, to: string): ProcessModel {
  return {
    ...m,
    stages: m.stages.map((st) =>
      st.id !== from ? st : { ...st, next: st.next.filter((t) => t.to !== to), options: st.options.filter((o) => o.to !== to), body: st.body === to ? '' : st.body }
    ),
  };
}

/** Renames a stage and every reference to it (ways, options, rounds, the start); refused for a taken or invalid id */
export function renameStage(m: ProcessModel, from: string, to: string): ProcessModel | null {
  if (from === to) return m;
  if (!isProcessId(to) || m.stages.some((s) => s.id === to) || !stageOf(m, from)) return null;
  const ref = (id: string) => (id === from ? to : id);
  return {
    ...m,
    start: ref(m.start),
    stages: m.stages.map((st) => ({
      ...st,
      id: ref(st.id),
      end: st.kind === 'end' && st.end === from ? to : st.end,
      body: st.body ? ref(st.body) : st.body,
      next: st.next.map((t) => ({ ...t, to: ref(t.to) })),
      options: st.options.map((o) => ({ ...o, to: ref(o.to) })),
    })),
  };
}

/**
 * Removes a stage and every reference to it. A stage that led only to it is joined to where the removed stage went
 * on, so a chain stays a chain; the start moves to the next stage. The last stage cannot be removed.
 */
export function removeStage(m: ProcessModel, id: string): ProcessModel {
  const gone = stageOf(m, id);
  if (!gone || m.stages.length <= 1) return m;
  const onward = gone.next.find((t) => !t.back && t.to !== id)?.to;
  const stages = m.stages
    .filter((s) => s.id !== id)
    .map((st) => {
      const next = st.next.flatMap((t) => (t.to !== id ? [t] : !t.back && onward && onward !== st.id && !st.next.some((x) => x.to === onward) ? [{ ...t, to: onward }] : []));
      return { ...st, next, options: st.options.filter((o) => o.to !== id), body: st.body === id ? '' : st.body };
    });
  const start = m.start === id ? (onward && stages.some((s) => s.id === onward) ? onward : stages[0].id) : m.start;
  return { ...m, start, stages };
}

/** Moves a stage one place up or down in the list (the order of the JSON and of stages in a column) */
export function moveStage(m: ProcessModel, id: string, delta: -1 | 1): ProcessModel {
  const i = m.stages.findIndex((s) => s.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= m.stages.length) return m;
  const stages = [...m.stages];
  [stages[i], stages[j]] = [stages[j], stages[i]];
  return { ...m, stages };
}

/** Moves an item of a list one place up or down */
export function moveItem<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const j = index + delta;
  if (index < 0 || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[index], out[j]] = [out[j], out[index]];
  return out;
}

export const blankCondition = (variable = ''): ProcessCondition => ({ var: variable, op: 'eq', value: '' });
