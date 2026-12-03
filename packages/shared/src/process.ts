/**
 * Guided development processes (part of the opt-in feature `cockpit`): a **process model** describes stages, the
 * steps in them and the ways between them; a **run** walks one piece of work (a feature, a bug) through a model.
 *
 * Both are hidden notes at the top of a space, as JSON in a fenced block (like cockpit dashboards):
 * - `_process-<uuid>.md` (`type: process`, block ```` ```process ````) holds a model;
 * - `_process-run-<uuid>.md` (`type: process-run`, block ```` ```process-run ````) holds a run.
 *
 * Single source of truth: a run only keeps references (URLs, the ticket key, repositories, the target branch),
 * decisions and the ids of finished steps. Whatever the sources say (Jira status, merge requests, branches, pipelines)
 * is read live through the cockpit's queries each time the run is shown; nothing is synced.
 *
 * Versions: a model counts its saves (`version`), every step remembers the version it came in (`since`). A running
 * run always follows the current model; a step added later to a stage the run already left shows as "to catch up"
 * when it is marked `retro`. Finishing a run (or a sub-workflow) stores a snapshot of its model in the run, so a
 * finished run keeps showing the process as it was.
 *
 * Stages are steps (`steps`), a decision between ways (`choice`, the picked value becomes a variable), a sub-workflow
 * (`sub`: another model of the same space runs inside, its end picks the way on), a loop (`loop`: runs the stages from
 * `body` again and again, counting the rounds, until a condition holds, `max` rounds passed or every item of a list
 * had its round) or an end (`end`). Any stage can carry a condition (`when`) on an earlier variable; a stage whose
 * condition fails is skipped.
 *
 * Scripts: a stage may run a small script when a run enters it (`onEnter`, in a loop once per round) and when it
 * leaves it (`onExit`), see shared/processScript.ts. Variables and steps change right away; notifications, new notes
 * and log lines become the run's `actions`, which the server carries out once.
 */
import { parseFrontmatter } from './markdown.js';
import { isCockpitSourceKind, normalizeWidget, type CockpitFilter, type CockpitParamValue, type CockpitSourceKind } from './cockpit.js';
import { assignedNames, cleanNotePath, PROCESS_ACTION_KINDS, runScript, scriptProblems, scriptText, type ProcessAction } from './processScript.js';

// ------------------------------------------------------------------ notes

export const PROCESS_TYPE = 'process';
export const PROCESS_RUN_TYPE = 'process-run';
export const PROCESS_BLOCK = 'process';
export const PROCESS_RUN_BLOCK = 'process-run';

const MODEL_NAME = /^_process(?:-[0-9a-f][0-9a-f-]{7,})?\.md$/i;
const RUN_NAME = /^_process-run(?:-[0-9a-f][0-9a-f-]{7,})?\.md$/i;

export const processFileName = (id: string): string => `_process-${id}.md`;
export const processRunFileName = (id: string): string => `_process-run-${id}.md`;

const fileOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const isProcessModelPath = (path: string): boolean => fileOf(path)[0] === '_' && MODEL_NAME.test(fileOf(path)) && !RUN_NAME.test(fileOf(path));
export const isProcessRunPath = (path: string): boolean => fileOf(path)[0] === '_' && RUN_NAME.test(fileOf(path));
/** Model or run: kept out of lists, the tree, search and the graph */
export const isProcessPath = (path: string): boolean => isProcessModelPath(path) || isProcessRunPath(path);

// ------------------------------------------------------------------ model

export type ProcessConditionOp = 'eq' | 'ne' | 'set' | 'unset';
export const PROCESS_CONDITION_OPS: ProcessConditionOp[] = ['eq', 'ne', 'set', 'unset'];

/** A condition on a run variable (a decision made earlier, a link set earlier) */
export interface ProcessCondition {
  var: string;
  op: ProcessConditionOp;
  value: string;
}

export type ProcessStepKind = 'task' | 'link' | 'check' | 'branch' | 'mr';
export const PROCESS_STEP_KINDS: ProcessStepKind[] = ['task', 'link', 'check', 'branch', 'mr'];

export type ProcessLinkSource = 'jira' | 'confluence' | 'gitlab' | 'kladde' | 'web';
export const PROCESS_LINK_SOURCES: ProcessLinkSource[] = ['jira', 'confluence', 'gitlab', 'kladde', 'web'];

/** A cockpit query as a check: the rows of a source after the filters; `{{run.x}}` is filled from the run */
export interface ProcessQuery {
  source: CockpitSourceKind;
  params: Record<string, CockpitParamValue>;
  filters: CockpitFilter[];
}

export interface ProcessStep {
  id: string;
  kind: ProcessStepKind;
  label: string;
  hint: string;
  /** Model version the step came in */
  since: number;
  /** Added to a stage a running run already left: it still has to be done there (shown as "to catch up") */
  retro: boolean;
  /** link: the run variable the pasted URL goes to */
  var: string;
  /** link: where the page is made */
  source: ProcessLinkSource;
  /** link: where "Create" leads (may use `{{run.x}}`); empty: no button */
  createUrl: string;
  /** check: the query */
  query: ProcessQuery | null;
  /** check: met when the query finds rows (`any`) or none (`none`) */
  expect: 'any' | 'none';
  /** mr: the merge request of the run's branch into the target branch is open (or merged), or merged, in every repository */
  mrState: 'opened' | 'merged';
}

export type ProcessStageKind = 'steps' | 'choice' | 'sub' | 'loop' | 'end';
export const PROCESS_STAGE_KINDS: ProcessStageKind[] = ['steps', 'choice', 'sub', 'loop', 'end'];

export interface ProcessOption {
  value: string;
  label: string;
  hint: string;
  to: string;
}

export interface ProcessTransition {
  to: string;
  label: string;
  /** Goes back to an earlier stage: its steps are open again */
  back: boolean;
  /** After a sub-workflow: taken when the sub-workflow ended with this end (empty: any end) */
  end: string;
}

export interface ProcessStage {
  id: string;
  title: string;
  description: string;
  kind: ProcessStageKind;
  /** Only when this holds; otherwise skipped */
  when: ProcessCondition | null;
  steps: ProcessStep[];
  /** choice: the variable the picked value goes to; loop: the variable that counts the rounds (1, 2, …) */
  var: string;
  options: ProcessOption[];
  /** sub: the key of the model that runs inside */
  process: string;
  /** sub: variables of the sub-workflow → variables of this run (empty: every variable the run does not have yet) */
  outputs: Record<string, string>;
  next: ProcessTransition[];
  /** end: the name of this end (a sub-workflow's caller picks its way by it) */
  end: string;
  /** loop: the first stage of a round; the round ends when a way leads back to the loop */
  body: string;
  /** loop: at most this many rounds */
  max: number;
  /** loop: stops before a round when this holds */
  until: ProcessCondition | null;
  /** loop: a variable holding a comma separated list; one round per item, the item is in `<var>_item` */
  over: string;
  /** Script run when a run enters the stage (a loop: at the start of every round) */
  onEnter: string;
  /** Script run when a run leaves the stage */
  onExit: string;
}

export interface ProcessModel {
  /** Stable name within its space; sub-workflows and runs refer to it */
  key: string;
  title: string;
  description: string;
  /** Counts the saves; steps remember the version they came in */
  version: number;
  /** First part of suggested branch names (`feature`, `bugfix`) */
  branchPrefix: string;
  /** Suggested branch name: `{{prefix}}`, `{{ticket}}`, `{{slug}}` (of the run's title), `{{target}}` / `{{targetBranch}}` */
  branchPattern: string;
  start: string;
  stages: ProcessStage[];
}

export const PROCESS_LIMITS = { stages: 60, steps: 40, options: 8, next: 8, text: 400, label: 160, rounds: 100, actions: 60 };
/** Rounds of a loop without `max` */
export const DEFAULT_LOOP_MAX = 10;
export const DEFAULT_BRANCH_PATTERN = '{{prefix}}/{{ticket}}-{{slug}}';

// ------------------------------------------------------------------ normalizing

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
// eslint-disable-next-line no-control-regex
const clean = (v: unknown, max: number = PROCESS_LIMITS.text): string => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const ID = /^[A-Za-z0-9_-]{1,60}$/;
const VAR = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const id = (v: unknown): string => (typeof v === 'string' && ID.test(v) ? v : '');
const varName = (v: unknown): string => (typeof v === 'string' && VAR.test(v) ? v : '');
const pick = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
const intOf = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e6 ? v : fallback);

/** `s` without the characters of `chars` at both ends (a loop: no regex that backtracks on long runs) */
function trimChars(s: string, chars: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

export function processKey(text: string): string {
  const dashed = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-');
  return trimChars(trimChars(dashed, '-').slice(0, 40), '-') || 'prozess';
}

function normalizeCondition(raw: unknown): ProcessCondition | null {
  const o = obj(raw);
  const v = varName(o?.var);
  if (!o || !v) return null;
  return { var: v, op: pick(o.op, PROCESS_CONDITION_OPS, 'eq'), value: clean(o.value, PROCESS_LIMITS.label) };
}

function normalizeQuery(raw: unknown): ProcessQuery | null {
  const o = obj(raw);
  if (!o || !isCockpitSourceKind(o.source)) return null;
  // The cockpit's own rules for parameters and filters
  const w = normalizeWidget({ title: 'check', source: { kind: o.source, params: o.params ?? {} }, filters: o.filters ?? [] });
  if (!w) return null;
  return { source: w.source.kind, params: w.source.params, filters: w.filters };
}

function normalizeStep(raw: unknown, fallbackSince: number): ProcessStep | null {
  const o = obj(raw);
  const sid = id(o?.id);
  const label = clean(o?.label, PROCESS_LIMITS.label);
  if (!o || !sid || !label) return null;
  const kind = pick(o.kind, PROCESS_STEP_KINDS, 'task');
  const step: ProcessStep = {
    id: sid,
    kind,
    label,
    hint: clean(o.hint),
    since: intOf(o.since, fallbackSince),
    retro: o.retro === true,
    var: varName(o.var),
    source: pick(o.source, PROCESS_LINK_SOURCES, 'web'),
    createUrl: clean(o.createUrl, 1000),
    query: normalizeQuery(o.query),
    expect: o.expect === 'none' ? 'none' : 'any',
    mrState: o.mrState === 'merged' ? 'merged' : 'opened',
  };
  if (kind === 'link' && !step.var) return null;
  if (kind === 'check' && !step.query) return null;
  return step;
}

function normalizeStage(raw: unknown, version: number): ProcessStage | null {
  const o = obj(raw);
  const sid = id(o?.id);
  if (!o || !sid) return null;
  const kind = pick(o.kind, PROCESS_STAGE_KINDS, 'steps');
  const steps: ProcessStep[] = [];
  const seen = new Set<string>();
  for (const s of Array.isArray(o.steps) ? o.steps.slice(0, PROCESS_LIMITS.steps) : []) {
    const step = normalizeStep(s, version);
    if (step && !seen.has(step.id)) {
      seen.add(step.id);
      steps.push(step);
    }
  }
  const options: ProcessOption[] = [];
  for (const r of Array.isArray(o.options) ? o.options.slice(0, PROCESS_LIMITS.options) : []) {
    const opt = obj(r);
    const value = clean(opt?.value, 60);
    const to = id(opt?.to);
    if (opt && value && to && !options.some((x) => x.value === value)) options.push({ value, label: clean(opt.label, PROCESS_LIMITS.label) || value, hint: clean(opt.hint), to });
  }
  const next: ProcessTransition[] = [];
  for (const r of Array.isArray(o.next) ? o.next.slice(0, PROCESS_LIMITS.next) : []) {
    const t = obj(r);
    const to = id(t?.to);
    if (t && to) next.push({ to, label: clean(t.label, PROCESS_LIMITS.label), back: t.back === true, end: clean(t.end, 60) });
  }
  const outputs: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(o.outputs) ?? {}).slice(0, 30)) if (varName(k) && varName(v)) outputs[k] = v as string;
  return {
    id: sid,
    title: clean(o.title, PROCESS_LIMITS.label) || sid,
    description: clean(o.description),
    kind,
    when: normalizeCondition(o.when),
    steps: kind === 'steps' ? steps : [],
    var: kind === 'choice' || kind === 'loop' ? varName(o.var) || (kind === 'loop' ? 'runde' : sid.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z]/, 'v')) : '',
    options: kind === 'choice' ? options : [],
    process: kind === 'sub' ? clean(o.process, 40) : '',
    outputs: kind === 'sub' ? outputs : {},
    next: kind === 'end' ? [] : next,
    end: kind === 'end' ? clean(o.end, 60) || sid : '',
    body: kind === 'loop' ? id(o.body) : '',
    max: kind === 'loop' ? Math.min(PROCESS_LIMITS.rounds, Math.max(1, intOf(o.max, DEFAULT_LOOP_MAX))) : 0,
    until: kind === 'loop' ? normalizeCondition(o.until) : null,
    over: kind === 'loop' ? varName(o.over) : '',
    onEnter: scriptText(o.onEnter),
    onExit: kind === 'end' ? '' : scriptText(o.onExit),
  };
}

/** A model from untrusted JSON; ways to stages that do not exist are dropped */
export function normalizeProcess(raw: unknown): ProcessModel | null {
  const o = obj(raw);
  if (!o) return null;
  const version = Math.max(1, intOf(o.version, 1));
  const stages: ProcessStage[] = [];
  for (const s of Array.isArray(o.stages) ? o.stages.slice(0, PROCESS_LIMITS.stages) : []) {
    const st = normalizeStage(s, version);
    if (st && !stages.some((x) => x.id === st.id)) stages.push(st);
  }
  if (!stages.length) return null;
  const ids = new Set(stages.map((s) => s.id));
  for (const st of stages) {
    st.next = st.next.filter((t) => ids.has(t.to));
    st.options = st.options.filter((x) => ids.has(x.to));
    if (st.body && !ids.has(st.body)) st.body = '';
  }
  const title = clean(o.title, PROCESS_LIMITS.label) || 'Prozess';
  const start = id(o.start);
  return {
    key: processKey(clean(o.key, 40) || title),
    title,
    description: clean(o.description),
    version,
    branchPrefix: clean(o.branchPrefix, 40).replace(/[^A-Za-z0-9._-]/g, '') || 'feature',
    branchPattern: clean(o.branchPattern, 200) || DEFAULT_BRANCH_PATTERN,
    start: ids.has(start) ? start : stages[0].id,
    stages,
  };
}

/**
 * What `normalizeProcess` would drop or change in untrusted input, as sentences for whoever wrote it (an assistant
 * through MCP, the JSON editor). Empty when the input is taken as it is. `knownProcesses` are the model keys of the
 * space, to check sub-workflows.
 */
export function processProblems(raw: unknown, knownProcesses?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const o = obj(raw);
  if (!o) return ['Das Modell muss ein JSON-Objekt sein.'];
  if (!clean(o.title, PROCESS_LIMITS.label)) out.push('"title" fehlt.');
  const stages = Array.isArray(o.stages) ? o.stages : [];
  if (!stages.length) return [...out, '"stages" braucht mindestens eine Stufe.'];
  if (stages.length > PROCESS_LIMITS.stages) out.push(`Höchstens ${PROCESS_LIMITS.stages} Stufen; der Rest fällt weg.`);
  const ids = new Set<string>();
  for (const [i, r] of stages.entries()) {
    const st = obj(r);
    const sid = id(st?.id);
    if (!sid) {
      out.push(`Stufe ${i + 1}: "id" fehlt oder ist ungültig (Buchstaben, Ziffern, _ und -, höchstens 60 Zeichen).`);
      continue;
    }
    if (ids.has(sid)) out.push(`Stufe "${sid}" gibt es doppelt; nur die erste zählt.`);
    ids.add(sid);
  }
  const hasEnd = stages.some((r) => obj(r)?.kind === 'end');
  if (!hasEnd) out.push('Keine Stufe mit "kind": "end": ein Lauf kann nie abgeschlossen werden.');
  const start = id(o.start);
  if (o.start !== undefined && !ids.has(start)) out.push(`"start" verweist auf "${String(o.start)}", die Stufe gibt es nicht; der Lauf beginnt in der ersten Stufe.`);
  for (const r of stages) {
    const st = obj(r);
    const sid = id(st?.id);
    if (!st || !sid) continue;
    const at = `Stufe "${sid}"`;
    const kind = st.kind ?? 'steps';
    if (!PROCESS_STAGE_KINDS.includes(kind as ProcessStageKind)) out.push(`${at}: "kind" muss steps, choice, sub, loop oder end sein.`);
    for (const key of ['onEnter', 'onExit'] as const) {
      if (st[key] === undefined || st[key] === null || st[key] === '') continue;
      if (typeof st[key] !== 'string' && !Array.isArray(st[key])) out.push(`${at}: "${key}" muss ein Text oder eine Liste von Zeilen sein.`);
      else if (key === 'onExit' && kind === 'end') out.push(`${at}: eine Ende-Stufe hat kein "onExit".`);
      else for (const p of scriptProblems(scriptText(st[key]))) out.push(`${at}, ${key}: ${p}`);
    }
    if (kind === 'loop') {
      const body = id(st.body);
      if (!body) out.push(`${at}: eine Schleife braucht "body" (die erste Stufe einer Runde).`);
      else if (!ids.has(body)) out.push(`${at}: "body" verweist auf "${String(st.body)}", die Stufe gibt es nicht.`);
      else if (body === sid) out.push(`${at}: "body" darf nicht die Schleife selbst sein.`);
      else if (!loopReturns(stages, sid, body)) out.push(`${at}: keine Stufe ab "${body}" führt zurück zur Schleife; es gäbe nur eine Runde.`);
      if (st.var !== undefined && !varName(st.var)) out.push(`${at}: "var" ist kein gültiger Variablenname (Buchstabe, dann Buchstaben, Ziffern, _).`);
      if (st.over !== undefined && st.over !== '' && !varName(st.over)) out.push(`${at}: "over" muss der Name einer Variablen sein.`);
      if (st.until !== undefined && st.until !== null && !normalizeCondition(st.until)) out.push(`${at}: "until" braucht "var" und "op" (eq, ne, set, unset).`);
      if (st.max !== undefined && (typeof st.max !== 'number' || !Number.isInteger(st.max) || st.max < 1 || st.max > PROCESS_LIMITS.rounds)) out.push(`${at}: "max" muss eine ganze Zahl von 1 bis ${PROCESS_LIMITS.rounds} sein.`);
    }
    if (st.when !== undefined && st.when !== null && !normalizeCondition(st.when)) out.push(`${at}: "when" braucht "var" (ein Variablenname) und "op" (eq, ne, set, unset).`);
    for (const t of Array.isArray(st.next) ? st.next : []) {
      const to = obj(t)?.to;
      if (!ids.has(id(to))) out.push(`${at}: Weg zu "${String(to)}" führt ins Leere und fällt weg.`);
    }
    const ways = Array.isArray(st.next) ? st.next.filter((t) => obj(t)) : [];
    // After a sub-workflow any way counts (also one back, e.g. to test again); steps need one forward
    if (kind === 'sub' ? !ways.length : (kind === 'steps' || kind === 'loop') && !ways.some((t) => obj(t)!.back !== true)) out.push(`${at}: kein Weg ${kind === 'sub' ? 'nach dem Sub-Workflow' : kind === 'loop' ? 'nach der Schleife ("next")' : 'nach vorn ("next" ohne "back")'}.`);
    if (kind === 'choice') {
      const opts = Array.isArray(st.options) ? st.options : [];
      if (opts.length < 2) out.push(`${at}: eine Entscheidung braucht mindestens zwei "options".`);
      for (const x of opts) {
        const opt = obj(x);
        if (!clean(opt?.value, 60)) out.push(`${at}: eine Option ohne "value".`);
        else if (!ids.has(id(opt?.to))) out.push(`${at}: Option "${String(opt?.value)}" führt zu "${String(opt?.to)}", die Stufe gibt es nicht.`);
      }
      if (st.var !== undefined && !varName(st.var)) out.push(`${at}: "var" ist kein gültiger Variablenname (Buchstabe, dann Buchstaben, Ziffern, _).`);
    }
    if (kind === 'sub') {
      const key = clean(st.process, 40);
      if (!key) out.push(`${at}: ein Sub-Workflow braucht "process" (den key eines Modells).`);
      else if (knownProcesses && !knownProcesses.has(key)) out.push(`${at}: das Modell "${key}" gibt es in diesem Bereich nicht.`);
    }
    if (kind === 'steps') {
      const seen = new Set<string>();
      for (const [j, x] of (Array.isArray(st.steps) ? st.steps : []).entries()) {
        const step = obj(x);
        const stepId = id(step?.id);
        const where = `${at}, Schritt ${stepId ? `"${stepId}"` : j + 1}`;
        if (!stepId) out.push(`${where}: "id" fehlt oder ist ungültig.`);
        else if (seen.has(stepId)) out.push(`${where}: die id gibt es in der Stufe doppelt.`);
        if (stepId) seen.add(stepId);
        if (!clean(step?.label, PROCESS_LIMITS.label)) out.push(`${where}: "label" fehlt.`);
        const k = step?.kind ?? 'task';
        if (!PROCESS_STEP_KINDS.includes(k as ProcessStepKind)) out.push(`${where}: "kind" muss ${PROCESS_STEP_KINDS.join(', ')} sein.`);
        if (k === 'link' && !varName(step?.var)) out.push(`${where}: ein Verweis braucht "var" (wohin der Link gespeichert wird).`);
        if (k === 'check' && !normalizeQuery(step?.query)) out.push(`${where}: eine Prüfung braucht "query" mit einer gültigen Cockpit-Quelle ("source") und ihren Parametern.`);
      }
    }
  }
  return out;
}

/** Whether a way from the stages starting at `body` leads back to the loop (raw JSON, for the checks) */
function loopReturns(stages: unknown[], loopId: string, body: string): boolean {
  const byId = new Map<string, Obj>();
  for (const r of stages) {
    const st = obj(r);
    if (st && id(st.id)) byId.set(id(st.id), st);
  }
  const seen = new Set<string>();
  const queue = [body];
  while (queue.length) {
    const at = queue.shift()!;
    if (seen.has(at)) continue;
    seen.add(at);
    const st = byId.get(at);
    if (!st) continue;
    const ways = [...(Array.isArray(st.next) ? st.next : []), ...(Array.isArray(st.options) ? st.options : [])].map((t) => id(obj(t)?.to)).filter(Boolean);
    if (ways.includes(loopId)) return true;
    queue.push(...ways);
  }
  return false;
}

/** The stages of a loop's round: reachable from `body` without passing the loop */
export function loopBody(m: ProcessModel, loop: ProcessStage): Set<string> {
  const out = new Set<string>();
  if (!loop.body) return out;
  const queue = [loop.body];
  while (queue.length) {
    const at = queue.shift()!;
    if (at === loop.id || out.has(at)) continue;
    const st = stageOf(m, at);
    if (!st) continue;
    out.add(at);
    for (const t of st.next) if (!t.back) queue.push(t.to);
    for (const o of st.options) queue.push(o.to);
    if (st.kind === 'loop' && st.body) queue.push(st.body);
  }
  return out;
}

/**
 * The model to save after an edit: the version goes up when anything changed, and every step that is new (by stage
 * and step id) gets the new version as `since`; steps that were there keep theirs.
 */
export function nextProcessVersion(before: ProcessModel | null, edited: ProcessModel): ProcessModel {
  const next = normalizeProcess(JSON.parse(JSON.stringify(edited)))!;
  if (!before) {
    for (const st of next.stages) for (const s of st.steps) s.since = next.version;
    return next;
  }
  const old = new Map<string, ProcessStep>();
  for (const st of before.stages) for (const s of st.steps) old.set(`${st.id}/${s.id}`, s);
  const strip = (m: ProcessModel) => JSON.stringify({ ...m, version: 0, stages: m.stages.map((st) => ({ ...st, steps: st.steps.map((s) => ({ ...s, since: 0 })) })) });
  if (strip(before) === strip(next)) return { ...next, version: before.version, stages: before.stages };
  const version = before.version + 1;
  for (const st of next.stages) for (const s of st.steps) s.since = old.get(`${st.id}/${s.id}`)?.since ?? version;
  return { ...next, version };
}

const block = (name: string) => new RegExp(`^(\`{3,}|~{3,})[ \\t]*${name}[ \\t]*\\n([\\s\\S]*?)\\n\\1[ \\t]*$`, 'm');
const MODEL_BLOCK_RE = block(PROCESS_BLOCK);
const RUN_BLOCK_RE = block(PROCESS_RUN_BLOCK);

function readBlock(content: string, type: string, re: RegExp): unknown {
  const { data, body } = parseFrontmatter(content);
  if (data.type && data.type !== type) return null;
  const m = re.exec(body);
  if (!m) return null;
  try {
    return JSON.parse(m[2]);
  } catch {
    return null;
  }
}

export function parseProcessNote(content: string): ProcessModel | null {
  return normalizeProcess(readBlock(content, PROCESS_TYPE, MODEL_BLOCK_RE));
}

export function serializeProcess(m: ProcessModel): string {
  return `---\ntype: ${PROCESS_TYPE}\n---\n\n\`\`\`${PROCESS_BLOCK}\n${JSON.stringify(normalizeProcess(m), null, 2)}\n\`\`\`\n`;
}

// ------------------------------------------------------------------ runs

export interface ProcessHistoryEntry {
  stage: string;
  at: number;
  by: string;
  /** choice: the picked value */
  pick?: string;
  /** The stage's condition failed: it was passed over */
  skipped?: boolean;
  /** Left through a way back */
  back?: boolean;
  /** Went on although steps were open */
  forced?: boolean;
  /** sub: the end the sub-workflow reached */
  subEnd?: string;
  /** loop: the round that started (1, 2, …) */
  round?: number;
  /** loop: left after this many rounds */
  rounds?: number;
}

/** The part a run and a sub-workflow inside it share */
export interface ProcessRunNode {
  /** Key of the model */
  model: string;
  state: 'running' | 'done';
  /** Model version when the node started */
  started: number;
  /** Model version whose changes the user has seen */
  seen: number;
  stage: string;
  vars: Record<string, string>;
  /** Finished steps (tasks, links; checks when the stage was left) */
  done: string[];
  hist: ProcessHistoryEntry[];
  /** The end reached (finished nodes) */
  end?: string;
  /** The model as it was when the node finished; a finished node is shown with it */
  snapshot?: ProcessModel;
  /** The running sub-workflow */
  child?: ProcessRunNode;
  /** Finished sub-workflows, oldest first */
  children: ProcessRunNode[];
}

export interface ProcessRun extends ProcessRunNode {
  title: string;
  /** Jira key or other ticket id (part of the branch name) */
  ticket: string;
  /** The branch the work goes into */
  target: string;
  /** GitLab repositories (`group/project`) the work touches */
  repos: string[];
  /** The work's branch (suggested from the model's pattern, can be changed) */
  branch: string;
  owner: string;
  createdAt: number;
  closedAt?: number;
  /** What the stage scripts asked for outside the run (newest last); the server carries each out once */
  actions: ProcessAction[];
  /** Counts the actions (part of their ids) */
  nextAction: number;
}

function normalizeActions(raw: unknown): ProcessAction[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-PROCESS_LIMITS.actions).flatMap((r): ProcessAction[] => {
    const o = obj(r);
    const aid = id(o?.id);
    const stage = id(o?.stage);
    if (!o || !aid || !stage || !PROCESS_ACTION_KINDS.includes(o.kind as ProcessAction['kind'])) return [];
    const a: ProcessAction = { id: aid, kind: o.kind as ProcessAction['kind'], stage, on: o.on === 'exit' ? 'exit' : 'enter', at: typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : 0, by: clean(o.by, 80) };
    if (a.kind === 'notify') {
      a.to = clean(o.to, 300);
      a.text = clean(o.text, 1000);
      if (!a.to || !a.text) return [];
    } else if (a.kind === 'note') {
      a.path = cleanNotePath(clean(o.path, 300));
      if (!a.path) return [];
      const tpl = clean(o.template, 160);
      if (tpl) a.template = tpl;
    } else {
      a.text = clean(o.text, 1000);
      if (o.error === true) a.error = true;
    }
    return [a];
  });
}

const strList = (v: unknown, max: number, len: number): string[] => (Array.isArray(v) ? v.map((x) => clean(x, len)).filter(Boolean).slice(0, max) : []);

function normalizeHist(raw: unknown): ProcessHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-500).flatMap((r): ProcessHistoryEntry[] => {
    const o = obj(r);
    const stage = id(o?.stage);
    if (!o || !stage) return [];
    const e: ProcessHistoryEntry = { stage, at: typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : 0, by: clean(o.by, 80) };
    if (typeof o.pick === 'string') e.pick = clean(o.pick, 60);
    if (o.skipped === true) e.skipped = true;
    if (o.back === true) e.back = true;
    if (o.forced === true) e.forced = true;
    if (typeof o.subEnd === 'string') e.subEnd = clean(o.subEnd, 60);
    if (typeof o.round === 'number') e.round = intOf(o.round, 0);
    if (typeof o.rounds === 'number') e.rounds = intOf(o.rounds, 0);
    return [e];
  });
}

function normalizeNode(o: Obj, depth: number): ProcessRunNode | null {
  const model = processKey(clean(o.model, 40));
  const stage = id(o.stage);
  if (!stage) return null;
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(o.vars) ?? {}).slice(0, 80)) if (varName(k) && typeof v === 'string') vars[k] = clean(v, 1000);
  const node: ProcessRunNode = {
    model,
    state: o.state === 'done' ? 'done' : 'running',
    started: Math.max(1, intOf(o.started, 1)),
    seen: Math.max(1, intOf(o.seen, intOf(o.started, 1))),
    stage,
    vars,
    done: strList(o.done, 500, 60).filter((s) => ID.test(s)),
    hist: normalizeHist(o.hist),
    children: [],
  };
  if (typeof o.end === 'string') node.end = clean(o.end, 60);
  const snap = o.snapshot ? normalizeProcess(o.snapshot) : null;
  if (snap) node.snapshot = snap;
  if (depth < 3) {
    const child = obj(o.child) && normalizeNode(obj(o.child)!, depth + 1);
    if (child) node.child = child;
    for (const c of Array.isArray(o.children) ? o.children.slice(-20) : []) {
      const n = obj(c) && normalizeNode(obj(c)!, depth + 1);
      if (n) node.children.push(n);
    }
  }
  return node;
}

export function normalizeRun(raw: unknown): ProcessRun | null {
  const o = obj(raw);
  const node = o && normalizeNode(o, 0);
  if (!o || !node) return null;
  const run: ProcessRun = {
    ...node,
    title: clean(o.title, PROCESS_LIMITS.label) || 'Lauf',
    ticket: clean(o.ticket, 60),
    target: cleanBranch(clean(o.target, 200)),
    repos: strList(o.repos, 30, 250).filter((r) => /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/.test(r) && !r.includes('..')),
    branch: cleanBranch(clean(o.branch, 200)),
    owner: clean(o.owner, 80),
    createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
    actions: normalizeActions(o.actions),
    nextAction: intOf(o.nextAction, 0),
  };
  if (typeof o.closedAt === 'number') run.closedAt = o.closedAt;
  return run;
}

export function parseRunNote(content: string): ProcessRun | null {
  return normalizeRun(readBlock(content, PROCESS_RUN_TYPE, RUN_BLOCK_RE));
}

export function serializeRun(r: ProcessRun): string {
  return `---\ntype: ${PROCESS_RUN_TYPE}\n---\n\n\`\`\`${PROCESS_RUN_BLOCK}\n${JSON.stringify(normalizeRun(r), null, 2)}\n\`\`\`\n`;
}

// ------------------------------------------------------------------ branches

/** A name git accepts as a branch: allowed characters only, no `..`, no leading or trailing `/` or `.` */
export function cleanBranch(name: string): string {
  const collapsed = name
    .replace(/[^A-Za-z0-9._/-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/\/{2,}/g, '/')
    .replace(/-{2,}/g, '-');
  const trimmed = trimChars(collapsed, '/.-');
  return trimChars((trimmed.toLowerCase().endsWith('.lock') ? trimmed.slice(0, -5) : trimmed).slice(0, 120), '/.-');
}

export function branchSlug(title: string, max = 40): string {
  const s = processKey(title);
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const at = cut.lastIndexOf('-');
  return at > 0 ? cut.slice(0, at) : cut;
}

/** The branch name the model suggests for a run */
export function suggestBranch(model: Pick<ProcessModel, 'branchPrefix' | 'branchPattern'>, run: { ticket: string; title: string; target?: string }): string {
  const name = (model.branchPattern || DEFAULT_BRANCH_PATTERN)
    .replace(/\{\{\s*prefix\s*\}\}/g, model.branchPrefix)
    .replace(/\{\{\s*ticket\s*\}\}/g, run.ticket.trim())
    .replace(/\{\{\s*(?:target|targetBranch|target_branch)\s*\}\}/g, (run.target ?? '').trim())
    .replace(/\{\{\s*slug\s*\}\}/g, branchSlug(run.title));
  // An empty part leaves "feature/-titel" or "feature/ABC-1-": tidy the joints
  return cleanBranch(
    cleanBranch(name)
      .split('/')
      .map((part) => trimChars(part, '-'))
      .join('/')
  );
}

const trimEnd = (url: string): string => {
  let b = url.length;
  while (b > 0 && url[b - 1] === '/') b--;
  return url.slice(0, b);
};

/** Where GitLab makes a branch from `ref`, prefilled */
export function newBranchUrl(gitlabUrl: string, repo: string, branch: string, ref: string): string {
  return `${trimEnd(gitlabUrl)}/${repo.split('/').map(encodeURIComponent).join('/')}/-/branches/new?branch_name=${encodeURIComponent(branch)}&ref=${encodeURIComponent(ref)}`;
}

/** Where GitLab opens a merge request from `branch` into `target`, prefilled */
export function newMergeRequestUrl(gitlabUrl: string, repo: string, branch: string, target: string): string {
  return `${trimEnd(gitlabUrl)}/${repo.split('/').map(encodeURIComponent).join('/')}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}&merge_request%5Btarget_branch%5D=${encodeURIComponent(target)}`;
}

// ------------------------------------------------------------------ variables

/**
 * The variables of a run node as `{{run.x}}` sees them: the run's own fields (`title`, `ticket`, `target`, `branch`,
 * `repos`), its variables and, inside a sub-workflow, `nested` and the sub-workflow's own variables.
 */
export function runVars(run: ProcessRun, node: ProcessRunNode = run): Record<string, string> {
  const own = { title: run.title, ticket: run.ticket, target: run.target, branch: run.branch, repos: run.repos.join(',') };
  // `nested` tells a sub-workflow's conditions that it runs inside another process
  return node === run ? { ...own, ...run.vars } : { ...own, ...run.vars, nested: 'ja', ...node.vars };
}

const RUN_VAR = /\{\{\s*run\.([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\}/g;

/** Fills `{{run.x}}` (missing ones are named in `missing`) */
export function fillRunVars(text: string, vars: Record<string, string>, missing?: Set<string>): string {
  return text.replace(RUN_VAR, (_, name: string) => {
    const v = vars[name];
    if (!v) missing?.add(name);
    return v ?? '';
  });
}

/**
 * A check's query with the run's values: `{{run.x}}` in parameters and filter values. A list parameter that is just
 * `{{run.repos}}` becomes the run's repositories.
 */
export function fillQuery(q: ProcessQuery, vars: Record<string, string>): { query: ProcessQuery; missing: string[] } {
  const missing = new Set<string>();
  const params: Record<string, CockpitParamValue> = {};
  for (const [k, v] of Object.entries(q.params)) {
    if (typeof v === 'string') params[k] = fillRunVars(v, vars, missing);
    else if (Array.isArray(v)) params[k] = v.flatMap((x) => (/^\{\{\s*run\.repos\s*\}\}$/.test(x) ? (vars.repos ? vars.repos.split(',') : (missing.add('repos'), [])) : [fillRunVars(x, vars, missing)])).filter(Boolean);
    else params[k] = v;
  }
  const filters = q.filters.map((f) => ({ ...f, value: fillRunVars(f.value, vars, missing) }));
  return { query: { source: q.source, params, filters }, missing: [...missing] };
}

export function checkCondition(c: ProcessCondition, vars: Record<string, string>): boolean | null {
  const v = vars[c.var] ?? '';
  if (c.op === 'set') return v !== '';
  if (c.op === 'unset') return v === '';
  if (v === '') return null;
  return c.op === 'eq' ? v === c.value : v !== c.value;
}

export function conditionText(c: ProcessCondition, lang: 'de' | 'en' = 'de'): string {
  if (c.op === 'set') return `${c.var} ${lang === 'de' ? 'gesetzt' : 'set'}`;
  if (c.op === 'unset') return `${c.var} ${lang === 'de' ? 'leer' : 'empty'}`;
  return `${c.var} ${c.op === 'eq' ? '=' : '≠'} ${c.value}`;
}

/** The run's own fields, readable everywhere */
export const RUN_FIELDS = ['title', 'ticket', 'target', 'branch', 'repos'];

/**
 * The variables a model knows, for the script editor: the run's fields, links, decisions, loop counters and items,
 * outputs of sub-workflows and the names its scripts assign (sorted, without the run's fields)
 */
export function modelVariables(m: ProcessModel): string[] {
  const out = new Set<string>();
  for (const st of m.stages) {
    for (const s of st.steps) if (s.kind === 'link' && s.var) out.add(s.var);
    if (st.kind === 'choice' && st.var) out.add(st.var);
    if (st.kind === 'loop' && st.var) {
      out.add(st.var);
      if (st.over) out.add(`${st.var}_item`);
    }
    if (st.kind === 'loop' && st.over) out.add(st.over);
    for (const v of Object.values(st.outputs)) out.add(v);
    for (const n of [...assignedNames(st.onEnter), ...assignedNames(st.onExit)]) out.add(n);
    if (st.when) out.add(st.when.var);
  }
  for (const f of RUN_FIELDS) out.delete(f);
  return [...out].sort();
}

// ------------------------------------------------------------------ walking

export const stageOf = (m: ProcessModel, stageId: string): ProcessStage | undefined => m.stages.find((s) => s.id === stageId);
/** The way on from a stage (not back, not bound to a sub-workflow's end) */
export const forwardOf = (st: ProcessStage): ProcessTransition | undefined => st.next.find((t) => !t.back && !t.end) ?? st.next.find((t) => !t.back);

/** Where a way to `to` lands: stages whose condition fails are passed over */
export function resolveStage(m: ProcessModel, vars: Record<string, string>, to: string): { to: string; skipped: string[] } {
  const skipped: string[] = [];
  let at = to;
  for (let guard = 0; guard < PROCESS_LIMITS.stages; guard++) {
    const st = stageOf(m, at);
    if (!st || !st.when || checkCondition(st.when, vars) !== false) break;
    const fwd = st.kind === 'choice' ? (st.options[0] ? { to: st.options[0].to } : undefined) : forwardOf(st);
    if (!fwd || skipped.includes(at)) break;
    skipped.push(at);
    at = fwd.to;
  }
  return { to: at, skipped };
}

export type PredictedStage = { id: string; skipped?: boolean; maybe?: boolean; loop?: boolean } | { open: 'choice' | 'sub' };

/** The stages still ahead of a node, as far as its variables tell (`vars`: `runVars` of the node) */
export function predictStages(m: ProcessModel, node: ProcessRunNode, vars: Record<string, string> = node.vars): PredictedStage[] {
  const out: PredictedStage[] = [];
  const seen = new Set<string>([node.stage]);
  let at = node.stage;
  for (let guard = 0; guard < PROCESS_LIMITS.stages; guard++) {
    const st = stageOf(m, at);
    if (!st || st.kind === 'end') break;
    let to: string | undefined;
    if (st.kind === 'choice') {
      const targets = [...new Set(st.options.map((o) => o.to))];
      const picked = vars[st.var];
      if (targets.length === 1) to = targets[0];
      else if (picked) to = st.options.find((o) => o.value === picked)?.to;
      if (!to) {
        out.push({ open: 'choice' });
        break;
      }
    } else if (st.kind === 'loop') {
      // A loop still to come runs its round first; one that is passed through goes on
      to = st.body && !seen.has(st.body) ? st.body : forwardOf(st)?.to;
    } else if (st.kind === 'sub') {
      const ends = new Set(st.next.filter((t) => !t.back).map((t) => t.to));
      if (ends.size !== 1) {
        out.push({ open: 'sub' });
        break;
      }
      to = [...ends][0];
    } else to = forwardOf(st)?.to;
    if (!to) break;
    for (let g = 0; g < PROCESS_LIMITS.stages; g++) {
      const t = stageOf(m, to);
      if (!t) break;
      const ok = t.when ? checkCondition(t.when, vars) : true;
      if (ok !== false && t.kind === 'loop' && seen.has(t.id) && forwardOf(t)) {
        // Back at a loop: the next round looks like this one, so show the way out
        out.push({ id: to, loop: true });
        to = forwardOf(t)!.to;
        continue;
      }
      if (ok === false) {
        out.push({ id: to, skipped: true });
        const f = t.kind === 'choice' ? t.options[0]?.to : forwardOf(t)?.to;
        if (!f) break;
        to = f;
        continue;
      }
      out.push(ok === null ? { id: to, maybe: true } : { id: to });
      break;
    }
    if (!to || seen.has(to)) break;
    seen.add(to);
    at = to;
  }
  return out;
}

/** Stages the node went through (not the skipped ones) */
export const passedStages = (node: ProcessRunNode): Set<string> => new Set(node.hist.filter((h) => !h.skipped).map((h) => h.stage));

/** Steps added later to stages the node already left that still have to be done */
export function catchUpSteps(m: ProcessModel, node: ProcessRunNode): { stage: ProcessStage; step: ProcessStep }[] {
  if (node.state !== 'running') return [];
  const passed = passedStages(node);
  const out: { stage: ProcessStage; step: ProcessStep }[] = [];
  for (const st of m.stages) {
    if (!passed.has(st.id) || st.id === node.stage) continue;
    for (const s of st.steps) if (s.retro && s.since > node.started && !node.done.includes(s.id)) out.push({ stage: st, step: s });
  }
  return out;
}

/** Steps that came in after the version the user has seen */
export function changedSteps(m: ProcessModel, node: ProcessRunNode): { stage: ProcessStage; step: ProcessStep }[] {
  if (node.state !== 'running' || m.version <= node.seen) return [];
  return m.stages.flatMap((st) => st.steps.filter((s) => s.since > node.seen).map((step) => ({ stage: st, step })));
}

/** The models a node is shown with: its snapshot when finished, otherwise the current one by key */
export function modelFor(node: ProcessRunNode, models: ReadonlyMap<string, ProcessModel>): ProcessModel | null {
  return node.snapshot ?? models.get(node.model) ?? null;
}

/** The node the user works in: the running sub-workflow, if the run is inside one */
export function activeNode(run: ProcessRun): ProcessRunNode {
  let n: ProcessRunNode = run;
  for (let d = 0; d < 3 && n.child && n.child.state === 'running'; d++) n = n.child;
  return n;
}

/** The node that holds `child` (the run itself for its direct sub-workflow) */
function parentOf(run: ProcessRun, child: ProcessRunNode): ProcessRunNode | null {
  let n: ProcessRunNode = run;
  for (let d = 0; d < 3 && n.child; d++) {
    if (n.child === child) return n;
    n = n.child;
  }
  return null;
}

export interface StepInput {
  by: string;
  now: number;
}

export type ProcessError = 'no_model' | 'no_stage' | 'no_way' | 'no_choice' | 'not_running';

export class ProcessMoveError extends Error {
  constructor(readonly problem: ProcessError) {
    super(problem);
  }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Finds the node in a cloned run that matches the path of `node` in the original */
function sameNode(original: ProcessRun, copy: ProcessRun, node: ProcessRunNode): ProcessRunNode {
  let a: ProcessRunNode = original;
  let b: ProcessRunNode = copy;
  for (let d = 0; d < 3 && a !== node && a.child && b.child; d++) {
    a = a.child;
    b = b.child;
  }
  return b;
}

/** Steps of a stage (and the reopened stages) are open again after going back */
function reopen(m: ProcessModel, node: ProcessRunNode, stageIds: string[]): void {
  const ids = new Set(m.stages.filter((s) => stageIds.includes(s.id)).flatMap((s) => s.steps.filter((x) => x.kind !== 'link').map((x) => x.id)));
  node.done = node.done.filter((d) => !ids.has(d));
}

/** The run's own fields: a script cannot overwrite them */
const RESERVED_VARS = new Set(['title', 'ticket', 'target', 'branch', 'repos', 'nested']);

/** Runs a stage's script in `node`: variables and steps change, actions go to the run */
function applyScript(run: ProcessRun, node: ProcessRunNode, st: ProcessStage, on: 'enter' | 'exit', input: StepInput): void {
  const source = on === 'enter' ? st.onEnter : st.onExit;
  if (!source.trim()) return;
  const fx = runScript(source, runVars(run, node));
  for (const [k, v] of Object.entries(fx.changed)) {
    if (RESERVED_VARS.has(k)) continue;
    if (v) node.vars[k] = v;
    else delete node.vars[k];
  }
  const undone = new Set(fx.undone);
  node.done = node.done.filter((d) => !undone.has(d));
  for (const d of fx.done) if (!node.done.includes(d)) node.done.push(d);
  const add = (a: Omit<ProcessAction, 'id' | 'stage' | 'on' | 'at' | 'by'>) => {
    run.nextAction = (run.nextAction ?? 0) + 1;
    run.actions = [...(run.actions ?? []), { id: `a${run.nextAction}-${Math.max(0, input.now).toString(36)}`, stage: st.id, on, at: input.now, by: input.by, ...a }].slice(-PROCESS_LIMITS.actions);
  };
  for (const a of fx.actions) add(a);
  for (const e of fx.errors) add({ kind: 'log', text: `${st.title}: ${e}`, error: true });
}

/**
 * Enters `to` in `node` (coming from the stage `from`): skipped stages go into the history, the stage's script runs,
 * a sub-workflow starts its own node, a loop starts a round or lets the run out, the end of a sub-workflow finishes
 * it and moves its caller on.
 */
function enter(run: ProcessRun, node: ProcessRunNode, to: string, models: ReadonlyMap<string, ProcessModel>, input: StepInput, from?: string, depth = 0): void {
  // Loops whose rounds are skipped entirely and sub-workflows that end at once could go on forever
  if (depth > PROCESS_LIMITS.rounds * 2) throw new ProcessMoveError('no_way');
  const m = modelFor(node, models);
  if (!m) throw new ProcessMoveError('no_model');
  const vars = runVars(run, node);
  const { to: landed, skipped } = resolveStage(m, vars, to);
  for (const s of skipped) node.hist.push({ stage: s, at: input.now, by: input.by, skipped: true });
  node.stage = landed;
  const st = stageOf(m, landed);
  if (!st) throw new ProcessMoveError('no_stage');
  // Where the way into a skipped stage came from does not matter for a loop: it is entered from outside
  const cameFrom = skipped.length ? skipped[skipped.length - 1] : from;
  if (st.kind === 'loop') return enterLoop(run, node, m, st, models, input, cameFrom, depth);
  // A decision reached again (after a way back) is made again
  if (st.kind === 'choice') delete node.vars[st.var];
  applyScript(run, node, st, 'enter', input);
  if (st.kind === 'sub') {
    const sub = models.get(st.process);
    if (!sub) throw new ProcessMoveError('no_model');
    const child: ProcessRunNode = { model: sub.key, state: 'running', started: sub.version, seen: sub.version, stage: sub.start, vars: {}, done: [], hist: [], children: [] };
    node.child = child;
    enter(run, child, sub.start, models, input, undefined, depth + 1);
    return;
  }
  if (st.kind === 'end' && node !== run) {
    // A sub-workflow reached an end: freeze it, hand its variables to the caller, go on there
    node.hist.push({ stage: st.id, at: input.now, by: input.by });
    node.state = 'done';
    node.end = st.end;
    node.snapshot = clone(m);
    const parent = parentOf(run, node);
    if (!parent) return;
    const pm = modelFor(parent, models);
    const pst = pm && stageOf(pm, parent.stage);
    if (!pm || !pst) throw new ProcessMoveError('no_stage');
    const outputs = Object.keys(pst.outputs).length ? pst.outputs : Object.fromEntries(Object.keys(node.vars).filter((k) => !(k in parent.vars)).map((k) => [k, k]));
    for (const [from, toVar] of Object.entries(outputs)) if (node.vars[from]) parent.vars[toVar] = node.vars[from];
    parent.hist.push({ stage: pst.id, at: input.now, by: input.by, subEnd: st.end });
    parent.children.push(node);
    delete parent.child;
    const way = pst.next.find((t) => t.end === st.end) ?? pst.next.find((t) => !t.end && !t.back) ?? pst.next[0];
    if (!way) throw new ProcessMoveError('no_way');
    applyScript(run, parent, pst, 'exit', input);
    if (way.back) reopen(pm, parent, [way.to]);
    enter(run, parent, way.to, models, input, pst.id, depth + 1);
  }
}

/** A loop: another round (its stages open again) or, when it is over, the way out */
function enterLoop(run: ProcessRun, node: ProcessRunNode, m: ProcessModel, st: ProcessStage, models: ReadonlyMap<string, ProcessModel>, input: StepInput, from: string | undefined, depth: number): void {
  const body = loopBody(m, st);
  // Coming in from outside starts counting anew; coming back from a round goes on counting
  const rounds = from && body.has(from) ? Math.max(0, Number.parseInt(node.vars[st.var] ?? '0', 10) || 0) : 0;
  const vars = runVars(run, node);
  const items = st.over ? (vars[st.over] ?? '').split(',').map((x) => x.trim()).filter(Boolean) : null;
  const over = !st.body || rounds >= st.max || (items !== null && rounds >= items.length) || (st.until !== null && checkCondition(st.until, vars) === true);
  if (over) {
    node.hist.push({ stage: st.id, at: input.now, by: input.by, rounds });
    applyScript(run, node, st, 'exit', input);
    const way = forwardOf(st);
    if (!way) throw new ProcessMoveError('no_way');
    enter(run, node, way.to, models, input, st.id, depth + 1);
    return;
  }
  const round = rounds + 1;
  node.vars[st.var] = String(round);
  if (items) node.vars[`${st.var}_item`.slice(0, 40)] = items[round - 1].slice(0, 1000);
  node.hist.push({ stage: st.id, at: input.now, by: input.by, round });
  // A new round: the steps of its stages are open again, its decisions are made again
  reopen(m, node, [...body]);
  applyScript(run, node, st, 'enter', input);
  enter(run, node, st.body, models, input, st.id, depth + 1);
}

/** Open steps of the node's stage that `done` (including passing checks) does not cover */
export function openSteps(st: ProcessStage, done: ReadonlySet<string>): ProcessStep[] {
  return st.steps.filter((s) => !done.has(s.id));
}

/**
 * Moves the active node on: through the stage's way forward, the picked option of a decision, or a way back
 * (`back` is the target stage). `passing` are the ids of checks that are met right now (they are stored as done).
 */
export function advanceRun(
  run: ProcessRun,
  models: ReadonlyMap<string, ProcessModel>,
  move: { back?: string; forced?: boolean; passing?: string[] },
  input: StepInput
): ProcessRun {
  if (run.state !== 'running') throw new ProcessMoveError('not_running');
  const copy = clone(run);
  const node = sameNode(run, copy, activeNode(run));
  const m = modelFor(node, models);
  if (!m) throw new ProcessMoveError('no_model');
  const st = stageOf(m, node.stage);
  if (!st) throw new ProcessMoveError('no_stage');
  const entry: ProcessHistoryEntry = { stage: st.id, at: input.now, by: input.by };
  for (const p of move.passing ?? []) if (!node.done.includes(p)) node.done.push(p);
  let to: string | undefined;
  if (move.back) {
    const way = st.next.find((t) => t.back && t.to === move.back);
    if (!way) throw new ProcessMoveError('no_way');
    to = way.to;
    entry.back = true;
  } else if (st.kind === 'choice') {
    const value = node.vars[st.var];
    const opt = st.options.find((o) => o.value === value);
    if (!opt) throw new ProcessMoveError('no_choice');
    entry.pick = opt.value;
    to = opt.to;
  } else if (st.kind === 'end' || st.kind === 'sub' || st.kind === 'loop') {
    throw new ProcessMoveError('no_way');
  } else {
    to = forwardOf(st)?.to;
    if (!to) throw new ProcessMoveError('no_way');
    if (move.forced && openSteps(st, new Set(node.done)).length) entry.forced = true;
  }
  node.hist.push(entry);
  applyScript(copy, node, st, 'exit', input);
  if (move.back) reopen(m, node, [to, st.id]);
  enter(copy, node, to, models, input, st.id);
  return copy;
}

/** Picks a decision's option (the variable is set; `advanceRun` then takes the way) */
export function pickOption(run: ProcessRun, models: ReadonlyMap<string, ProcessModel>, value: string): ProcessRun {
  const copy = clone(run);
  const node = sameNode(run, copy, activeNode(run));
  const m = modelFor(node, models);
  const st = m && stageOf(m, node.stage);
  if (!st || st.kind !== 'choice' || !st.options.some((o) => o.value === value)) throw new ProcessMoveError('no_choice');
  node.vars[st.var] = value;
  return copy;
}

/** Sets a step's state or a link's value in the active node (or the run itself for a step to catch up) */
export function setStep(run: ProcessRun, models: ReadonlyMap<string, ProcessModel>, stepId: string, change: { done: boolean; value?: string }): ProcessRun {
  const copy = clone(run);
  const active = sameNode(run, copy, activeNode(run));
  for (let n: ProcessRunNode | undefined = active; n; n = n === copy ? undefined : (parentOf(copy, n) ?? undefined)) {
    const m = modelFor(n, models);
    const step = m?.stages.flatMap((s) => s.steps).find((s) => s.id === stepId);
    if (!step) continue;
    if (step.kind === 'link') {
      const value = (change.value ?? '').trim();
      if (change.done && value) n.vars[step.var] = value.slice(0, 1000);
      else delete n.vars[step.var];
    }
    n.done = n.done.filter((d) => d !== stepId);
    if (change.done && (step.kind !== 'link' || n.vars[step.var])) n.done.push(stepId);
    return copy;
  }
  return copy;
}

/** Marks the latest model changes as seen in the active node and the run */
export function markSeen(run: ProcessRun, models: ReadonlyMap<string, ProcessModel>): ProcessRun {
  const copy = clone(run);
  for (let n: ProcessRunNode | undefined = copy; n; n = n.child) {
    const m = models.get(n.model);
    if (m && n.state === 'running') n.seen = m.version;
  }
  return copy;
}

/** Puts a run whose stage is gone from the model onto a stage of the user's choice */
export function moveToStage(run: ProcessRun, models: ReadonlyMap<string, ProcessModel>, stageId: string, input: StepInput): ProcessRun {
  const copy = clone(run);
  const node = sameNode(run, copy, activeNode(run));
  const m = modelFor(node, models);
  if (!m || !stageOf(m, stageId)) throw new ProcessMoveError('no_stage');
  enter(copy, node, stageId, models, input);
  return copy;
}

/** Finishes a run at an end stage: it keeps its model from now on */
export function closeRun(run: ProcessRun, models: ReadonlyMap<string, ProcessModel>, input: StepInput): ProcessRun {
  const m = models.get(run.model);
  const st = m && stageOf(m, run.stage);
  if (!m || !st || st.kind !== 'end' || run.state !== 'running') throw new ProcessMoveError('no_way');
  const copy = clone(run);
  copy.hist.push({ stage: st.id, at: input.now, by: input.by });
  copy.state = 'done';
  copy.end = st.end;
  copy.snapshot = clone(m);
  copy.seen = m.version;
  copy.closedAt = input.now;
  return copy;
}

/** A new run at the model's first stage */
export function startRun(
  model: ProcessModel,
  models: ReadonlyMap<string, ProcessModel>,
  init: { title: string; ticket: string; target: string; repos: string[]; branch?: string },
  input: StepInput
): ProcessRun {
  const run: ProcessRun = {
    model: model.key,
    state: 'running',
    started: model.version,
    seen: model.version,
    stage: model.start,
    vars: {},
    done: [],
    hist: [],
    children: [],
    title: init.title.trim().slice(0, PROCESS_LIMITS.label) || model.title,
    ticket: init.ticket.trim().slice(0, 60),
    target: cleanBranch(init.target.trim()),
    repos: [...new Set(init.repos.map((r) => r.trim()).filter(Boolean))].slice(0, 30),
    branch: '',
    owner: input.by,
    createdAt: input.now,
    actions: [],
    nextAction: 0,
  };
  run.branch = cleanBranch(init.branch?.trim() || suggestBranch(model, run));
  const all = new Map(models);
  all.set(model.key, model);
  enter(run, run, model.start, all, input);
  return normalizeRun(run)!;
}

// ------------------------------------------------------------------ format

/** The model format in words, for assistants (MCP `process_guide`) */
export const PROCESS_FORMAT = `A process model is JSON:
{ "key": "hotfix", "title": "Hotfix", "description": "…", "branchPrefix": "hotfix", "branchPattern": "{{prefix}}/{{ticket}}-{{slug}}", "start": "<stage id>", "stages": [ … ] }

Stages ("id": letters, digits, _ and -; "title"; "description"; "kind"):
- "steps" (default): "steps": [ … ], "next": [{ "to": "<stage>" }, { "to": "<earlier stage>", "back": true, "label": "Zurück zu …" }]
- "choice": "var": "<variable>", "options": [{ "value": "kritisch", "label": "Kritisch", "hint": "…", "to": "<stage>" }, …] (at least two; the picked value goes to the variable)
- "sub": "process": "<key of another model in the same space>", "outputs": { "<sub variable>": "<variable of this run>" }, "next": [{ "to": "<stage>", "end": "<end name of the sub-workflow>" }, …]
- "loop": "body": "<first stage of a round>", "var": "<counter, default runde>", "max": <rounds, default 10, at most 100>, optional "until": { condition } (checked before every round), optional "over": "<variable with a comma separated list>" (one round per item, the item is in <var>_item), "next": [{ "to": "<stage after the loop>" }]. A round ends when a way from its stages leads back to the loop stage ("next": [{ "to": "<loop id>" }]); the steps of the round's stages are open again and its decisions are made again. The loop never waits: it starts a round or lets the run out at once.
- "end": "end": "<name of this end>" (a run finishes here; a sub-workflow's caller picks its way by it)
Any stage may have "when": { "var": "<variable>", "op": "eq" | "ne" | "set" | "unset", "value": "…" }: when it does not hold, the stage is skipped (its first way forward is taken). A run always needs an end stage.

Scripts: any stage may have "onEnter" (runs when the run enters it; in a loop at the start of every round) and, except an end, "onExit" (runs when the run leaves it), as one string with lines or a list of lines. One statement per line, "#" starts a comment:
  notify("owner", "Test für {{run.title}} beginnt")      # "owner" (who started the run), "me" (who moves it), "all" (everyone who sees the run) or user names "@anna @ben"
  protokoll = note("Projekte/{{run.ticket}}/Testprotokoll", "Testprotokoll")   # creates the note in the run's space (optionally from a template of the person moving the run), returns its path; an existing note is left alone
  versuch = versuch + 1      # also set("name", "value"), inc("name"), clear("name")
  done("t1")                 # ticks a step off (undone("t1") opens it)
  log("Test gestartet")      # a line in the run's actions
  if testergebnis == "fehler": notify("all", "Fehler in {{run.title}}")   # ==, !=, <, <=, >, >=, and, or, not
Strings fill {{run.x}}; bare names (ticket, run.ticket) are run variables. Notifications and notes are carried out by Kladde once, after the change is saved; they are listed in the run's "actions".

Steps ("id" unique in the stage; "label"; "hint"; "kind"):
- "task": a checkbox ticked by hand.
- "link": a page made elsewhere is linked; "var": where the URL is kept, "source": jira | confluence | gitlab | kladde | web, optional "createUrl" (may use {{run.x}}).
- "check": a live cockpit query, "query": { "source": "jira.issues" | "gitlab.mrs" | "gitlab.jobs" | "gitlab.branches" | "gitlab.tags" | "gitlab.registry" | "gitlab.packages" | "gitlab.compare" | "gitlab.projects" | "gitlab.groups", "params": { … }, "filters": [{ "field": "…", "op": "eq", "value": "…" }] }, "expect": "any" (met when rows are found) or "none" (met when none are).
- "branch": the run's branch exists in every repository of the run.
- "mr": the merge request from the run's branch into the target branch is open ("mrState": "opened") or merged ("merged") in every repository.
- "retro": true makes a step that is added later to a stage running runs already left a step they must catch up.
Variables: {{run.title}}, {{run.ticket}}, {{run.target}}, {{run.branch}}, {{run.repos}} (in a list parameter: all repositories), the links ("var") and decisions; inside a sub-workflow also {{run.nested}} ("ja").
Version and "since" are kept by Kladde: saving raises the version and gives new steps the new one.`;

// ------------------------------------------------------------------ examples

type Lang = 'de' | 'en';

function step(lang: Lang, s: Partial<ProcessStep> & { id: string; kind: ProcessStepKind; de: string; en: string; hintDe?: string; hintEn?: string }): Partial<ProcessStep> {
  const { de, en, hintDe, hintEn, ...rest } = s;
  return { ...rest, label: lang === 'de' ? de : en, hint: (lang === 'de' ? hintDe : hintEn) ?? '' };
}

/** The example models a new account gets: a waterfall development and a bug fix (which the waterfall calls when a test fails) */
export function exampleProcesses(lang: Lang = 'de'): ProcessModel[] {
  const L = (de: string, en: string) => (lang === 'de' ? de : en);
  const ticketJql = 'key = "{{run.ticket}}"';
  const waterfall = normalizeProcess({
    key: 'wasserfall',
    title: L('Wasserfall-Entwicklung', 'Waterfall development'),
    description: L(
      'Anforderung, Konzept, Design, Umsetzung, Test, Abnahme und Release nacheinander. Schlägt der Test fehl, läuft eine Fehlerbehebung als Sub-Workflow.',
      'Requirement, concept, design, implementation, test, acceptance and release in order. When the test fails, a bug fix runs as a sub-workflow.'
    ),
    version: 1,
    branchPrefix: 'feature',
    branchPattern: DEFAULT_BRANCH_PATTERN,
    start: 'anforderung',
    stages: [
      {
        id: 'anforderung',
        title: L('Anforderung', 'Requirement'),
        description: L('Die Anforderung steht als Ticket in Jira. Kladde merkt sich nur den Link.', 'The requirement is a Jira ticket. Kladde only keeps the link.'),
        steps: [
          step(lang, { id: 'a1', kind: 'link', de: 'Anforderung in Jira verlinken', en: 'Link the requirement in Jira', var: 'anforderung', source: 'jira' }),
          step(lang, {
            id: 'a2',
            kind: 'check',
            de: 'Ticket ist eingeplant',
            en: 'Ticket is planned',
            hintDe: 'Jira: Status nicht mehr „To Do“',
            hintEn: 'Jira: status no longer “To Do”',
            query: { source: 'jira.issues', params: { jql: `${ticketJql} AND statusCategory != "To Do"` }, filters: [] },
            expect: 'any',
          }),
        ],
        next: [{ to: 'konzept' }],
      },
      {
        id: 'konzept',
        title: L('Konzept', 'Concept'),
        description: L('Das Konzept entsteht in Confluence. Hier nur die fertige Seite verlinken.', 'The concept is written in Confluence. Link the finished page here.'),
        steps: [
          step(lang, { id: 'k1', kind: 'link', de: 'Konzeptseite verlinken', en: 'Link the concept page', var: 'konzept', source: 'confluence' }),
          step(lang, { id: 'k2', kind: 'task', de: 'Konzept vom Fachbereich abgenommen', en: 'Concept approved by the business side' }),
        ],
        next: [{ to: 'design' }],
      },
      {
        id: 'design',
        title: L('Design', 'Design'),
        description: L('Oberfläche und technischer Entwurf. Das Ergebnis liegt dort, wo es gepflegt wird.', 'User interface and technical design. The result lives where it is maintained.'),
        steps: [
          step(lang, { id: 'd1', kind: 'link', de: 'Design verlinken (Figma, Confluence …)', en: 'Link the design (Figma, Confluence …)', var: 'design', source: 'web' }),
          step(lang, { id: 'd2', kind: 'task', de: 'Design-Review durchgeführt', en: 'Design review held' }),
        ],
        next: [{ to: 'umsetzung' }, { to: 'konzept', back: true, label: L('Zurück zum Konzept', 'Back to the concept') }],
      },
      {
        id: 'umsetzung',
        title: L('Umsetzung', 'Implementation'),
        description: L('Der Branch geht vom Ziel-Branch ab, in jedem betroffenen Repository.', 'The branch starts from the target branch, in every affected repository.'),
        steps: [
          step(lang, { id: 'u1', kind: 'branch', de: 'Branch in allen Repositories angelegt', en: 'Branch created in every repository' }),
          step(lang, { id: 'u2', kind: 'mr', de: 'Merge Request je Repository geöffnet', en: 'Merge request opened in every repository', mrState: 'opened' }),
        ],
        next: [{ to: 'test' }],
      },
      {
        id: 'test',
        title: L('Test', 'Test'),
        description: L('Das Testprotokoll entsteht im Testwerkzeug oder in Confluence. Die Pipelines des Branches müssen grün sein.', 'The test report lives in the test tool or in Confluence. The branch’s pipelines must be green.'),
        steps: [
          step(lang, { id: 't1', kind: 'link', de: 'Testprotokoll verlinken', en: 'Link the test report', var: 'testprotokoll', source: 'confluence' }),
          step(lang, {
            id: 't2',
            kind: 'check',
            de: 'Keine roten CI-Jobs auf dem Branch',
            en: 'No red CI jobs on the branch',
            hintDe: 'GitLab: letzte Läufe der letzten 7 Tage',
            hintEn: 'GitLab: latest runs of the last 7 days',
            query: { source: 'gitlab.jobs', params: { projects: ['{{run.repos}}'], ref: '{{run.branch}}', since: '7d', latestOnly: true }, filters: [] },
            expect: 'none',
          }),
        ],
        next: [{ to: 'testergebnis' }],
      },
      {
        id: 'testergebnis',
        kind: 'choice',
        title: L('Testergebnis', 'Test result'),
        description: L('Bestanden geht es zur Abnahme. Gefundene Fehler laufen durch die Fehlerbehebung und danach zurück in den Test.', 'Passed goes on to acceptance. Bugs found go through the bug fix and then back to the test.'),
        var: 'testergebnis',
        options: [
          { value: 'bestanden', label: L('Bestanden', 'Passed'), hint: L('Weiter zur Abnahme', 'On to acceptance'), to: 'abnahme' },
          { value: 'fehler', label: L('Fehler gefunden', 'Bugs found'), hint: L('Fehlerbehebung als Sub-Workflow', 'Bug fix as a sub-workflow'), to: 'fehler' },
        ],
      },
      {
        id: 'fehler',
        kind: 'sub',
        title: L('Fehlerbehebung', 'Bug fix'),
        description: L('Läuft als eigener Workflow „Fehlerbehebung“. Danach wird erneut getestet.', 'Runs as its own workflow “Bug fix”. The test runs again afterwards.'),
        process: 'fehlerbehebung',
        outputs: { bug: 'fehlerticket' },
        next: [{ to: 'test', back: true, label: L('Erneut testen', 'Test again') }],
      },
      {
        id: 'abnahme',
        title: L('Abnahme', 'Acceptance'),
        description: L('Der Fachbereich nimmt das Ergebnis ab.', 'The business side accepts the result.'),
        steps: [
          step(lang, { id: 'n1', kind: 'link', de: 'Abnahmeprotokoll verlinken', en: 'Link the acceptance record', var: 'abnahme', source: 'confluence' }),
          step(lang, { id: 'n2', kind: 'task', de: 'Abnahme durch den Fachbereich', en: 'Accepted by the business side' }),
        ],
        next: [{ to: 'release' }, { to: 'umsetzung', back: true, label: L('Nacharbeit nötig', 'Rework needed') }],
      },
      {
        id: 'release',
        title: L('Release', 'Release'),
        description: L('Gemergt in den Ziel-Branch, Release Notes in Confluence.', 'Merged into the target branch, release notes in Confluence.'),
        steps: [
          step(lang, { id: 'r1', kind: 'mr', de: 'Merge Requests gemergt', en: 'Merge requests merged', mrState: 'merged' }),
          step(lang, { id: 'r2', kind: 'link', de: 'Release Notes verlinken', en: 'Link the release notes', var: 'releasenotes', source: 'confluence' }),
        ],
        next: [{ to: 'ende' }],
      },
      { id: 'ende', kind: 'end', title: L('Abgeschlossen', 'Done'), description: L('Alle Verweise sind beisammen.', 'All references are in one place.'), end: 'fertig' },
    ],
  })!;
  const bugfix = normalizeProcess({
    key: 'fehlerbehebung',
    title: L('Fehlerbehebung', 'Bug fix'),
    description: L(
      'Bug anlegen, umsetzen, abnehmen. Kritische Fehler brauchen eine Hotfix-Freigabe. Läuft allein oder als Sub-Workflow im Test der Wasserfall-Entwicklung.',
      'Create the bug, fix it, accept it. Critical bugs need a hotfix approval. Runs on its own or as a sub-workflow in the waterfall’s test.'
    ),
    version: 1,
    branchPrefix: 'bugfix',
    branchPattern: DEFAULT_BRANCH_PATTERN,
    start: 'bug',
    stages: [
      {
        id: 'bug',
        title: L('Bug angelegt', 'Bug created'),
        description: L('Der Fehler steht als Bug in Jira, mit Schritten zum Nachstellen.', 'The bug is a Jira issue with steps to reproduce.'),
        steps: [
          step(lang, { id: 'b1', kind: 'link', de: 'Bug in Jira verlinken', en: 'Link the bug in Jira', var: 'bug', source: 'jira' }),
          step(lang, { id: 'b2', kind: 'task', de: 'Fehler nachgestellt', en: 'Bug reproduced' }),
        ],
        next: [{ to: 'schwere' }],
      },
      {
        id: 'schwere',
        kind: 'choice',
        title: L('Schwere', 'Severity'),
        description: L('Die Wahl verzweigt nicht. Sie entscheidet, ob vor der Abnahme eine Hotfix-Freigabe nötig ist.', 'The choice does not branch. It decides whether a hotfix approval is needed before acceptance.'),
        var: 'schwere',
        options: [
          { value: 'normal', label: L('Normal', 'Normal'), hint: L('Regulär mit dem nächsten Release', 'With the next regular release'), to: 'umsetzung' },
          { value: 'kritisch', label: L('Kritisch', 'Critical'), hint: L('Hotfix mit Freigabe', 'Hotfix with approval'), to: 'umsetzung' },
        ],
      },
      {
        id: 'umsetzung',
        title: L('Umsetzung', 'Fix'),
        description: L('Fix auf eigenem Branch vom Ziel-Branch, in jedem betroffenen Repository.', 'Fix on its own branch from the target branch, in every affected repository.'),
        steps: [
          step(lang, { id: 'f1', kind: 'branch', de: 'Branch in allen Repositories angelegt', en: 'Branch created in every repository' }),
          step(lang, { id: 'f2', kind: 'mr', de: 'Merge Request je Repository geöffnet', en: 'Merge request opened in every repository', mrState: 'opened' }),
          step(lang, { id: 'f3', kind: 'task', de: 'Regressionstest ergänzt', en: 'Regression test added' }),
        ],
        next: [{ to: 'hotfix' }],
      },
      {
        id: 'hotfix',
        title: L('Hotfix-Freigabe', 'Hotfix approval'),
        description: L('Nur bei kritischen Fehlern.', 'Only for critical bugs.'),
        when: { var: 'schwere', op: 'eq', value: 'kritisch' },
        steps: [step(lang, { id: 'h1', kind: 'task', de: 'Freigabe durch die Teamleitung', en: 'Approved by the team lead' })],
        next: [{ to: 'abnahme' }],
      },
      {
        id: 'abnahme',
        title: L('Abnahme', 'Acceptance'),
        description: L('Der Melder bestätigt den Fix.', 'The reporter confirms the fix.'),
        steps: [step(lang, { id: 'n1', kind: 'task', de: 'Melder hat den Fix bestätigt', en: 'Reporter confirmed the fix' })],
        next: [{ to: 'merge' }, { to: 'umsetzung', back: true, label: L('Fehler besteht weiter', 'Bug still there') }],
      },
      {
        id: 'merge',
        title: L('Merge', 'Merge'),
        description: L(
          'Nur als eigener Lauf: Als Sub-Workflow wird mit dem umgebenden Prozess gemergt.',
          'Only as a run of its own: as a sub-workflow the merge happens with the surrounding process.'
        ),
        when: { var: 'nested', op: 'unset', value: '' },
        steps: [step(lang, { id: 'm1', kind: 'mr', de: 'Merge Requests gemergt', en: 'Merge requests merged', mrState: 'merged' })],
        next: [{ to: 'behoben' }],
      },
      { id: 'behoben', kind: 'end', title: L('Behoben', 'Fixed'), description: L('Der Fehler ist behoben.', 'The bug is fixed.'), end: 'behoben' },
    ],
  })!;
  return [waterfall, bugfix];
}
