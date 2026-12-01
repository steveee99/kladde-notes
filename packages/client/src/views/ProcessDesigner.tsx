/**
 * The graphical process designer: the model as a live graph on the left, the selected stage (or the model's own
 * settings) as a form on the right. Stages are added behind the selected one, connected by clicking "Connect" and
 * then the target in the graph, renamed with every reference, moved and removed; steps, options, ways, conditions,
 * sub-workflows, loops and scripts are edited in forms, so nobody has to write the JSON by hand. The JSON stays one
 * tab away for those who want it. Saving checks the model like the JSON editor and MCP do (`processProblems`).
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  addStage,
  assignedNames,
  blankCondition,
  blankStep,
  changeStageKind,
  connectStages,
  disconnectStages,
  freeStepId,
  isProcessId,
  listCockpitSources,
  modelVariables,
  moveItem,
  moveStage,
  normalizeProcess,
  parseScript,
  PROCESS_CONDITION_OPS,
  PROCESS_LIMITS,
  PROCESS_LINK_SOURCES,
  PROCESS_STAGE_KINDS,
  PROCESS_STEP_KINDS,
  processProblems,
  removeStage,
  renameStage,
  replaceStage,
  sourceDef,
  stageOf,
  type CockpitParamValue,
  type CockpitSourceKind,
  type ProcessCondition,
  type ProcessConditionOp,
  type ProcessModel,
  type ProcessStage,
  type ProcessStageKind,
  type ProcessStep,
  type ProcessStepKind,
} from '@kladde/shared';
import { useConnections } from '../data/cockpit';
import { modelsOfSpace, saveModel, type ModelRef } from '../data/processes';
import { vault } from '../data/vault';
import { ArrowDown, ArrowUp, Code, Link2, Plus, SlidersHorizontal, Trash2, X } from '../lib/icons';
import { tl, useLang, type I18nKey, type Lang } from '../lib/i18n';
import { useModal } from '../lib/modal';
import { showToast } from '../lib/toast';
import { FilterRow, ParamField } from './CockpitWidgetEditor';
import { Dropdown } from './Dropdown';
import { GraphLegend, ProcessGraph } from './ProcessGraph';
import { ScriptEditor } from './ScriptEditor';
import { Switch } from './Switch';

const T = (lang: Lang, key: string, vars?: Record<string, string | number>) => tl(lang, `pd.${key}` as I18nKey, vars);
const P = (lang: Lang, key: string, vars?: Record<string, string | number>) => tl(lang, `proc.${key}` as I18nKey, vars);

const OP_SIGNS: Record<ProcessConditionOp, string> = { eq: '=', ne: '≠', set: 'set', unset: 'unset' };

function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="mb-1 block text-label-m text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-caption text-faint">{hint}</span>}
    </label>
  );
}

function Group({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <fieldset className="space-y-2.5 border-t border-line pt-3">
      <legend className="float-left mb-0.5 flex w-full items-center gap-2">
        <span className="section-label min-w-0 flex-1">{title}</span>
        {action}
      </legend>
      <div className="clear-both space-y-2.5">{children}</div>
    </fieldset>
  );
}

function IconButton({ label, onClick, disabled, children, danger }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode; danger?: boolean }) {
  return (
    <button type="button" className={`btn-icon h-8 w-8 shrink-0 ${danger ? 'text-red' : ''}`} title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

/** A condition on a run variable, or none */
function ConditionField({ label, hint, value, onChange, vars, lang }: { label: string; hint?: string; value: ProcessCondition | null; onChange: (c: ProcessCondition | null) => void; vars: string[]; lang: Lang }) {
  const listId = useId();
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-3">
        <Switch label={label} checked={!!value} onChange={(on) => onChange(on ? blankCondition(vars[0] ?? '') : null)} />
        <span className="min-w-0 flex-1 text-body-m text-body">{label}</span>
      </div>
      {value && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input className="input w-36 min-w-0 flex-1 font-mono text-body-s" list={listId} aria-label={T(lang, 'condVar')} placeholder={T(lang, 'condVar')} value={value.var} onChange={(e) => onChange({ ...value, var: e.target.value.trim() })} />
          <datalist id={listId}>
            {vars.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
          <Dropdown aria-label={T(lang, 'condOp')} className="w-28" value={value.op} options={PROCESS_CONDITION_OPS.map((op) => ({ value: op, label: op === 'set' || op === 'unset' ? T(lang, `op.${op}`) : OP_SIGNS[op] }))} onChange={(op) => onChange({ ...value, op: op as ProcessConditionOp })} />
          {(value.op === 'eq' || value.op === 'ne') && <input className="input w-28 min-w-0 flex-1" aria-label={T(lang, 'condValue')} placeholder={T(lang, 'condValue')} value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} />}
        </div>
      )}
      {hint && <p className="text-caption text-faint">{hint}</p>}
    </div>
  );
}

function StepEditor({ step, index, count, onChange, onMove, onRemove, lang }: { step: ProcessStep; index: number; count: number; onChange: (s: ProcessStep) => void; onMove: (d: -1 | 1) => void; onRemove: () => void; lang: Lang }) {
  const { connections } = useConnections();
  const pluginSources = connections?.pluginSources;
  const sources = useMemo(() => listCockpitSources(pluginSources), [pluginSources]);
  const q = step.query;
  const def = q ? sourceDef(q.source, pluginSources) : undefined;
  const setKind = (kind: ProcessStepKind) => {
    const fresh = blankStep(step.id, kind, step.label, step.since);
    onChange({ ...fresh, hint: step.hint, retro: step.retro, var: kind === 'link' ? step.var || fresh.var : '', query: kind === 'check' ? step.query ?? fresh.query : null });
  };
  const setParam = (key: string, v: CockpitParamValue | undefined) => {
    if (!q) return;
    const params = { ...q.params };
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete params[key];
    else params[key] = v;
    onChange({ ...step, query: { ...q, params } });
  };
  return (
    <div className="space-y-2 rounded-md border border-line bg-bg/60 p-2.5" data-designer-step={step.id}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Dropdown aria-label={T(lang, 'stepKind')} className="w-36" value={step.kind} options={PROCESS_STEP_KINDS.map((k) => ({ value: k, label: P(lang, `kind.${k}`) }))} onChange={(k) => setKind(k as ProcessStepKind)} />
        <input className="input min-w-0 flex-1 basis-32" aria-label={T(lang, 'stepLabel')} placeholder={T(lang, 'stepLabel')} maxLength={PROCESS_LIMITS.label} value={step.label} onChange={(e) => onChange({ ...step, label: e.target.value })} data-designer-step-label />
        <IconButton label={T(lang, 'moveUp')} disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp size={15} />
        </IconButton>
        <IconButton label={T(lang, 'moveDown')} disabled={index === count - 1} onClick={() => onMove(1)}>
          <ArrowDown size={15} />
        </IconButton>
        <IconButton label={T(lang, 'removeStep')} onClick={onRemove}>
          <Trash2 size={15} />
        </IconButton>
      </div>
      <input className="input w-full" aria-label={T(lang, 'stepHint')} placeholder={T(lang, 'stepHint')} maxLength={PROCESS_LIMITS.text} value={step.hint} onChange={(e) => onChange({ ...step, hint: e.target.value })} />
      {step.kind === 'link' && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={T(lang, 'linkVar')}>
            <input className="input font-mono text-body-s" value={step.var} onChange={(e) => onChange({ ...step, var: e.target.value.trim() })} />
          </Field>
          <Field label={T(lang, 'linkSource')}>
            <Dropdown aria-label={T(lang, 'linkSource')} value={step.source} options={PROCESS_LINK_SOURCES.map((s) => ({ value: s, label: s === 'web' ? 'Web' : s === 'kladde' ? 'Kladde' : s[0].toUpperCase() + s.slice(1) }))} onChange={(s) => onChange({ ...step, source: s as ProcessStep['source'] })} />
          </Field>
          <Field label={T(lang, 'createUrl')} hint={T(lang, 'createUrlHint')} className="sm:col-span-2">
            <input className="input font-mono text-body-s" placeholder="https://…" maxLength={1000} value={step.createUrl} onChange={(e) => onChange({ ...step, createUrl: e.target.value })} />
          </Field>
        </div>
      )}
      {step.kind === 'check' && q && (
        <div className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label={T(lang, 'checkSource')}>
              <Dropdown
                aria-label={T(lang, 'checkSource')}
                value={q.source}
                options={sources.map((s) => ({ value: s.kind, label: s.label[lang] }))}
                onChange={(kind) => onChange({ ...step, query: { source: kind as CockpitSourceKind, params: {}, filters: [] } })}
              />
            </Field>
            <Field label={T(lang, 'expect')}>
              <Dropdown
                aria-label={T(lang, 'expect')}
                value={step.expect}
                options={[
                  { value: 'any', label: T(lang, 'expect.any') },
                  { value: 'none', label: T(lang, 'expect.none') },
                ]}
                onChange={(v) => onChange({ ...step, expect: v === 'none' ? 'none' : 'any' })}
              />
            </Field>
          </div>
          {def && def.params.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {def.params.map((p) => (
                <ParamField key={p.key} def={p} value={q.params[p.key]} lang={lang} onChange={(v) => setParam(p.key, v)} />
              ))}
            </div>
          )}
          {q.filters.map((f, i) => (
            <FilterRow
              key={i}
              kind={q.source}
              filter={f}
              lang={lang}
              extraSources={pluginSources}
              onChange={(nf) => onChange({ ...step, query: { ...q, filters: q.filters.map((x, j) => (j === i ? nf : x)) } })}
              onRemove={() => onChange({ ...step, query: { ...q, filters: q.filters.filter((_, j) => j !== i) } })}
            />
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-text !h-7 !px-2" onClick={() => onChange({ ...step, query: { ...q, filters: [...q.filters, { field: def?.fields[0]?.key ?? 'title', op: 'contains', value: '' }] } })}>
              <Plus size={14} /> {T(lang, 'addFilter')}
            </button>
            <span className="text-caption text-faint">{T(lang, 'runVarsHint')}</span>
          </div>
        </div>
      )}
      {step.kind === 'mr' && (
        <Field label={T(lang, 'mrState')}>
          <Dropdown
            aria-label={T(lang, 'mrState')}
            value={step.mrState}
            options={[
              { value: 'opened', label: T(lang, 'mrState.opened') },
              { value: 'merged', label: T(lang, 'mrState.merged') },
            ]}
            onChange={(v) => onChange({ ...step, mrState: v === 'merged' ? 'merged' : 'opened' })}
          />
        </Field>
      )}
      <div className="flex items-center gap-3">
        <Switch label={T(lang, 'retro')} checked={step.retro} onChange={(retro) => onChange({ ...step, retro })} />
        <span className="min-w-0 flex-1 text-body-s text-muted">{T(lang, 'retro')}</span>
      </div>
    </div>
  );
}

function StageInspector({ model, stage, keys, onModel, onSelect, onConnect, lang }: { model: ProcessModel; stage: ProcessStage; keys: string[]; onModel: (m: ProcessModel) => void; onSelect: (id: string) => void; onConnect: () => void; lang: Lang }) {
  const [idDraft, setIdDraft] = useState(stage.id);
  useEffect(() => setIdDraft(stage.id), [stage.id]);
  const set = (p: Partial<ProcessStage>) => onModel(replaceStage(model, { ...stage, ...p }));
  const vars = useMemo(() => modelVariables(model), [model]);
  const stageOptions = model.stages.map((s) => ({ value: s.id, label: `${s.title} · ${s.id}` }));
  const idOk = idDraft === stage.id || (isProcessId(idDraft) && !model.stages.some((s) => s.id === idDraft));
  const commitId = () => {
    if (idDraft === stage.id) return;
    const next = renameStage(model, stage.id, idDraft);
    if (!next) return setIdDraft(stage.id);
    onModel(next);
    onSelect(idDraft);
  };
  const hints = {
    variables: [...new Set([...vars, ...assignedNames(stage.onEnter), ...assignedNames(stage.onExit)])].sort(),
    steps: model.stages.flatMap((x) => x.steps).map((x) => ({ id: x.id, label: x.label })),
    templates: vault.templates().map((tp) => tp.label),
    people: [...new Set([vault.actorName].filter(Boolean))],
    lang,
  };
  const scriptErrors = (text: string) => (text.trim() ? parseScript(text).errors.length : 0);
  return (
    <div className="space-y-3.5" data-designer-stage={stage.id}>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <Field label={T(lang, 'stageTitle')} className="sm:col-span-2">
          <input className="input" maxLength={PROCESS_LIMITS.label} value={stage.title} onChange={(e) => set({ title: e.target.value })} data-designer-title />
        </Field>
        <Field label={T(lang, 'stageKind')}>
          <Dropdown
            aria-label={T(lang, 'stageKind')}
            value={stage.kind}
            options={PROCESS_STAGE_KINDS.map((k) => ({ value: k, label: T(lang, `kind.${k}`), description: T(lang, `kindDesc.${k}`) }))}
            onChange={(k) => onModel(replaceStage(model, changeStageKind(stage, k as ProcessStageKind)))}
            menuClassName="max-w-sm"
          />
        </Field>
        <Field label={T(lang, 'stageId')} hint={idOk ? undefined : T(lang, 'idTaken')}>
          <input
            className={`input font-mono text-body-s ${idOk ? '' : 'border-red'}`}
            value={idDraft}
            aria-invalid={!idOk}
            onChange={(e) => setIdDraft(e.target.value.trim())}
            onBlur={commitId}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commitId())}
          />
        </Field>
        <Field label={T(lang, 'description')} className="sm:col-span-2">
          <textarea className="input min-h-[3.5rem] resize-y py-1.5" maxLength={PROCESS_LIMITS.text} value={stage.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
      </div>
      <ConditionField label={T(lang, 'when')} hint={T(lang, 'whenHint')} value={stage.when} onChange={(when) => set({ when })} vars={vars} lang={lang} />

      {stage.kind === 'steps' && (
        <Group
          title={`${T(lang, 'steps')} · ${stage.steps.length}`}
          action={
            <button
              type="button"
              className="btn-text !h-7 !px-2"
              disabled={stage.steps.length >= PROCESS_LIMITS.steps}
              onClick={() => set({ steps: [...stage.steps, blankStep(freeStepId(model), 'task', T(lang, 'newStep'), model.version)] })}
              data-designer-add-step
            >
              <Plus size={14} /> {T(lang, 'addStep')}
            </button>
          }
        >
          {stage.steps.length === 0 && <p className="text-body-s text-faint">{T(lang, 'noSteps')}</p>}
          {stage.steps.map((s, i) => (
            <StepEditor
              key={s.id}
              step={s}
              index={i}
              count={stage.steps.length}
              lang={lang}
              onChange={(next) => set({ steps: stage.steps.map((x, j) => (j === i ? next : x)) })}
              onMove={(d) => set({ steps: moveItem(stage.steps, i, d) })}
              onRemove={() => set({ steps: stage.steps.filter((_, j) => j !== i) })}
            />
          ))}
        </Group>
      )}

      {stage.kind === 'choice' && (
        <Group
          title={T(lang, 'options')}
          action={
            <button type="button" className="btn-text !h-7 !px-2" disabled={stage.options.length >= PROCESS_LIMITS.options} onClick={onConnect}>
              <Link2 size={14} /> {T(lang, 'addOption')}
            </button>
          }
        >
          <Field label={T(lang, 'choiceVar')}>
            <input className="input font-mono text-body-s" value={stage.var} onChange={(e) => set({ var: e.target.value.trim() })} />
          </Field>
          {stage.options.map((o, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5 rounded-md border border-line bg-bg/60 p-2" data-designer-option={o.value}>
              <input className="input font-mono text-body-s" aria-label={T(lang, 'optValue')} placeholder={T(lang, 'optValue')} value={o.value} onChange={(e) => set({ options: stage.options.map((x, j) => (j === i ? { ...x, value: e.target.value.trim() } : x)) })} />
              <input className="input" aria-label={T(lang, 'optLabel')} placeholder={T(lang, 'optLabel')} value={o.label} onChange={(e) => set({ options: stage.options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
              <IconButton label={T(lang, 'removeOption')} onClick={() => set({ options: stage.options.filter((_, j) => j !== i) })}>
                <Trash2 size={15} />
              </IconButton>
              <div className="col-span-3 flex items-center gap-1.5">
                <span className="text-caption text-muted">{T(lang, 'leadsTo')}</span>
                <Dropdown aria-label={T(lang, 'leadsTo')} className="min-w-0 flex-1" value={o.to} options={stageOptions} onChange={(to) => set({ options: stage.options.map((x, j) => (j === i ? { ...x, to } : x)) })} />
              </div>
            </div>
          ))}
          {stage.options.length === 0 && <p className="text-body-s text-faint">{T(lang, 'noOptions')}</p>}
        </Group>
      )}

      {stage.kind === 'sub' && (
        <Group title={T(lang, 'kind.sub')}>
          <Field label={T(lang, 'subProcess')}>
            <Dropdown aria-label={T(lang, 'subProcess')} value={stage.process} placeholder={T(lang, 'pick')} options={keys.filter((k) => k !== model.key).map((k) => ({ value: k, label: k }))} onChange={(process) => set({ process })} />
          </Field>
          <span className="block text-label-m text-muted">{T(lang, 'outputs')}</span>
          {Object.entries(stage.outputs).map(([from, to], i) => (
            <div key={from} className="flex items-center gap-1.5">
              <input className="input min-w-0 flex-1 font-mono text-body-s" aria-label={T(lang, 'outFrom')} placeholder={T(lang, 'outFrom')} defaultValue={from} onBlur={(e) => {
                const entries = Object.entries(stage.outputs);
                entries[i] = [e.target.value.trim(), to];
                set({ outputs: Object.fromEntries(entries.filter(([k]) => k)) });
              }} />
              <span className="text-muted">→</span>
              <input className="input min-w-0 flex-1 font-mono text-body-s" aria-label={T(lang, 'outTo')} placeholder={T(lang, 'outTo')} value={to} onChange={(e) => set({ outputs: { ...stage.outputs, [from]: e.target.value.trim() } })} />
              <IconButton label={T(lang, 'removeOutput')} onClick={() => set({ outputs: Object.fromEntries(Object.entries(stage.outputs).filter(([k]) => k !== from)) })}>
                <Trash2 size={15} />
              </IconButton>
            </div>
          ))}
          <button type="button" className="btn-text !h-7 !px-2" onClick={() => set({ outputs: { ...stage.outputs, [`var${Object.keys(stage.outputs).length + 1}`]: `var${Object.keys(stage.outputs).length + 1}` } })}>
            <Plus size={14} /> {T(lang, 'addOutput')}
          </button>
          <p className="text-caption text-faint">{T(lang, 'outputsHint')}</p>
        </Group>
      )}

      {stage.kind === 'loop' && (
        <Group title={T(lang, 'kind.loop')}>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <Field label={T(lang, 'loopBody')}>
              <Dropdown aria-label={T(lang, 'loopBody')} value={stage.body} placeholder={T(lang, 'pick')} options={stageOptions.filter((o) => o.value !== stage.id)} onChange={(body) => set({ body })} />
            </Field>
            <Field label={T(lang, 'loopMax')}>
              <input className="input" type="number" min={1} max={PROCESS_LIMITS.rounds} value={stage.max} onChange={(e) => set({ max: Math.max(1, Math.min(PROCESS_LIMITS.rounds, Number(e.target.value) || 1)) })} />
            </Field>
            <Field label={T(lang, 'loopVar')}>
              <input className="input font-mono text-body-s" value={stage.var} onChange={(e) => set({ var: e.target.value.trim() })} />
            </Field>
            <Field label={T(lang, 'loopOver')} hint={T(lang, 'loopOverHint')}>
              <input className="input font-mono text-body-s" value={stage.over} onChange={(e) => set({ over: e.target.value.trim() })} />
            </Field>
          </div>
          <ConditionField label={T(lang, 'until')} value={stage.until} onChange={(until) => set({ until })} vars={vars} lang={lang} />
        </Group>
      )}

      {stage.kind === 'end' && (
        <Field label={T(lang, 'endName')} hint={T(lang, 'endHint')}>
          <input className="input font-mono text-body-s" maxLength={60} value={stage.end} onChange={(e) => set({ end: e.target.value })} />
        </Field>
      )}

      {stage.kind !== 'end' && (
        <Group
          title={T(lang, 'ways')}
          action={
            <button type="button" className="btn-text !h-7 !px-2" disabled={stage.next.length >= PROCESS_LIMITS.next} onClick={onConnect} data-designer-connect-inline>
              <Link2 size={14} /> {T(lang, 'addWay')}
            </button>
          }
        >
          {stage.next.length === 0 && <p className="text-body-s text-faint">{stage.kind === 'choice' ? T(lang, 'noWaysChoice') : T(lang, 'noWays')}</p>}
          {stage.next.map((t, i) => (
            <div key={i} className="space-y-1.5 rounded-md border border-line bg-bg/60 p-2" data-designer-way={t.to}>
              <div className="flex items-center gap-1.5">
                <span className="text-caption text-muted">{T(lang, 'leadsTo')}</span>
                <Dropdown aria-label={T(lang, 'leadsTo')} className="min-w-0 flex-1" value={t.to} options={stageOptions} onChange={(to) => set({ next: stage.next.map((x, j) => (j === i ? { ...x, to } : x)) })} />
                <IconButton label={T(lang, 'removeWay')} onClick={() => onModel(disconnectStages(model, stage.id, t.to))}>
                  <Trash2 size={15} />
                </IconButton>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <input className="input min-w-0 flex-1 basis-32" aria-label={T(lang, 'wayLabel')} placeholder={T(lang, 'wayLabel')} maxLength={PROCESS_LIMITS.label} value={t.label} onChange={(e) => set({ next: stage.next.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                <span className="flex items-center gap-2">
                  <Switch label={T(lang, 'wayBack')} checked={t.back} onChange={(back) => set({ next: stage.next.map((x, j) => (j === i ? { ...x, back } : x)) })} />
                  <span className="text-body-s text-muted">{T(lang, 'wayBack')}</span>
                </span>
                {stage.kind === 'sub' && (
                  <input className="input w-32 font-mono text-body-s" aria-label={T(lang, 'wayEnd')} placeholder={T(lang, 'wayEnd')} value={t.end} onChange={(e) => set({ next: stage.next.map((x, j) => (j === i ? { ...x, end: e.target.value.trim() } : x)) })} />
                )}
              </div>
            </div>
          ))}
        </Group>
      )}

      <Group title={T(lang, 'scripts')}>
        {(stage.kind === 'end' ? (['onEnter'] as const) : (['onEnter', 'onExit'] as const)).map((slot) => (
          <details key={`${stage.id}-${slot}`} open={!!stage[slot]} className="rounded-md border border-line bg-bg/60 px-2.5 py-1.5">
            <summary className="cursor-pointer text-label-m text-text">
              {P(lang, slot)}
              {scriptErrors(stage[slot]) > 0 && <span className="ml-2 text-caption text-red">{T(lang, 'scriptErrors', { n: scriptErrors(stage[slot]) })}</span>}
            </summary>
            <div className="mt-2">
              <ScriptEditor value={stage[slot]} onChange={(v) => set({ [slot]: v } as Partial<ProcessStage>)} hints={hints} label={P(lang, 'scriptEditorLabel', { stage: stage.title, when: P(lang, slot) })} placeholderText={P(lang, 'scriptPlaceholder')} />
            </div>
          </details>
        ))}
      </Group>
    </div>
  );
}

function ModelInspector({ model, onModel, lang }: { model: ProcessModel; onModel: (m: ProcessModel) => void; lang: Lang }) {
  const set = (p: Partial<ProcessModel>) => onModel({ ...model, ...p });
  return (
    <div className="space-y-3" data-designer-model>
      <Field label={T(lang, 'modelTitle')}>
        <input className="input" maxLength={PROCESS_LIMITS.label} value={model.title} onChange={(e) => set({ title: e.target.value })} data-designer-model-title />
      </Field>
      <Field label={T(lang, 'description')}>
        <textarea className="input min-h-[4.5rem] resize-y py-1.5" maxLength={PROCESS_LIMITS.text} value={model.description} onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <Field label={T(lang, 'modelKey')} hint={T(lang, 'keyHint')}>
        <input className="input font-mono text-body-s" value={model.key} readOnly aria-readonly />
      </Field>
      <Field label={T(lang, 'startStage')}>
        <Dropdown aria-label={T(lang, 'startStage')} value={model.start} options={model.stages.map((s) => ({ value: s.id, label: `${s.title} · ${s.id}` }))} onChange={(start) => set({ start })} />
      </Field>
      <div className="grid gap-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
        <Field label={T(lang, 'branchPrefix')}>
          <input className="input font-mono text-body-s" maxLength={40} value={model.branchPrefix} onChange={(e) => set({ branchPrefix: e.target.value.replace(/[^A-Za-z0-9._-]/g, '') })} />
        </Field>
        <Field label={T(lang, 'branchPattern')} hint={T(lang, 'branchPatternHint')}>
          <input className="input font-mono text-body-s" maxLength={200} value={model.branchPattern} onChange={(e) => set({ branchPattern: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}

export function ProcessDesigner({ refModel, onClose }: { refModel: ModelRef; onClose: () => void }) {
  const lang = useLang();
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useModal(panel, onClose);
  const [model, setModel] = useState<ProcessModel>(() => JSON.parse(JSON.stringify(refModel.model)) as ProcessModel);
  /** '' is the model's own settings */
  const [sel, setSel] = useState<string>(refModel.model.start);
  const [tab, setTab] = useState<'visual' | 'json'>('visual');
  const [json, setJson] = useState('');
  const [jsonError, setJsonError] = useState('');
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState('');
  const [busy, setBusy] = useState(false);
  const keys = useMemo(() => [...new Set([...modelsOfSpace(refModel.group).keys(), model.key])].sort(), [refModel.group, model.key]);
  const problems = useMemo(() => processProblems(model, new Set(keys)), [model, keys]);
  const stage = sel ? stageOf(model, sel) : undefined;
  const dirty = useMemo(() => JSON.stringify(model) !== JSON.stringify(refModel.model), [model, refModel.model]);

  const edit = (m: ProcessModel) => {
    setModel(m);
    setAcknowledged('');
  };

  const pick = (id: string) => {
    if (connectFrom) {
      edit(connectStages(model, connectFrom, id));
      setConnectFrom(null);
      setSel(connectFrom);
      return;
    }
    setSel(id);
  };

  const add = (kind: ProcessStageKind) => {
    if (model.stages.length >= PROCESS_LIMITS.stages) return;
    const { model: next, id } = addStage(model, kind, T(lang, `kind.${kind}`), stage?.id);
    if (kind === 'steps') {
      const st = stageOf(next, id)!;
      st.steps = [blankStep(freeStepId(next), 'task', T(lang, 'newStep'), next.version)];
    }
    edit(next);
    setSel(id);
  };

  const toJson = () => {
    setJson(JSON.stringify(model, null, 2));
    setJsonError('');
    setTab('json');
  };
  const fromJson = (): ProcessModel | null => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch (err) {
      setJsonError(P(lang, 'jsonInvalid', { detail: (err as Error).message }));
      return null;
    }
    const m = normalizeProcess(parsed);
    if (!m) {
      setJsonError(P(lang, 'modelInvalid'));
      return null;
    }
    return m;
  };
  const toVisual = () => {
    const m = fromJson();
    if (!m) return;
    edit(m);
    if (!stageOf(m, sel)) setSel(m.start);
    setTab('visual');
  };

  const save = async () => {
    const m = tab === 'json' ? fromJson() : model;
    if (!m) return;
    const found = processProblems(m, new Set(keys));
    const sig = found.join('\n');
    if (found.length && sig !== acknowledged) {
      setAcknowledged(sig);
      if (tab === 'json') setModel(m);
      return;
    }
    const clean = normalizeProcess(JSON.parse(JSON.stringify(m)));
    if (!clean) return showToast(P(lang, 'modelInvalid'), 'danger');
    setBusy(true);
    try {
      const saved = await saveModel(refModel.noteId, clean);
      showToast(saved.version > refModel.model.version ? P(lang, 'savedVersion', { v: saved.version }) : P(lang, 'savedSame'));
      onClose();
    } catch (err) {
      showToast((err as Error).message, 'danger');
    } finally {
      setBusy(false);
    }
  };

  const showProblems = !!acknowledged && problems.length > 0;
  const connectName = connectFrom ? stageOf(model, connectFrom)?.title ?? connectFrom : '';

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:p-3">
      <div className="fixed inset-0 bg-scrim/[0.32] anim-fade-in" onClick={onClose} />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="relative flex h-full w-full max-w-[120rem] flex-col overflow-hidden border border-line2 bg-panel shadow-elevation-3 outline-none anim-sheet sm:rounded-xl" data-process-designer>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-headline-s">
            {T(lang, 'title')} · {model.title}
          </h2>
          <div className="segmented" role="tablist" aria-label={T(lang, 'title')}>
            <button type="button" role="tab" aria-selected={tab === 'visual'} aria-pressed={tab === 'visual'} onClick={() => tab === 'json' && toVisual()} data-designer-tab="visual">
              {T(lang, 'tab.visual')}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'json'} aria-pressed={tab === 'json'} onClick={() => tab === 'visual' && toJson()} data-designer-tab="json">
              <Code size={14} /> JSON
            </button>
          </div>
          <button type="button" className="btn-icon shrink-0" onClick={onClose} title={P(lang, 'cancel')} aria-label={tl(lang, 'common.close')}>
            <X size={18} />
          </button>
        </div>

        {tab === 'visual' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto nav:flex-row nav:overflow-hidden">
            <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-4 nav:overflow-auto">
              <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label={T(lang, 'toolbar')}>
                <Dropdown
                  aria-label={T(lang, 'addStage')}
                  className="w-52"
                  value=""
                  placeholder={stage ? T(lang, 'addAfter') : T(lang, 'addStage')}
                  leadingIcon={<Plus size={15} />}
                  options={PROCESS_STAGE_KINDS.map((k) => ({ value: k, label: T(lang, `kind.${k}`), description: T(lang, `kindDesc.${k}`) }))}
                  onChange={(k) => add(k as ProcessStageKind)}
                  menuClassName="max-w-sm"
                />
                <button
                  type="button"
                  className={connectFrom ? 'btn-tonal' : 'btn-outlined'}
                  disabled={!stage || stage.kind === 'end'}
                  aria-pressed={!!connectFrom}
                  onClick={() => setConnectFrom(connectFrom ? null : stage?.id ?? null)}
                  data-designer-connect
                >
                  <Link2 size={15} /> {T(lang, 'connect')}
                </button>
                <button type="button" className="btn-outlined" disabled={!stage} onClick={() => stage && edit(moveStage(model, stage.id, -1))} title={T(lang, 'moveUp')}>
                  <ArrowUp size={15} />
                </button>
                <button type="button" className="btn-outlined" disabled={!stage} onClick={() => stage && edit(moveStage(model, stage.id, 1))} title={T(lang, 'moveDown')}>
                  <ArrowDown size={15} />
                </button>
                <button
                  type="button"
                  className="btn-outlined text-red"
                  disabled={!stage || model.stages.length <= 1}
                  onClick={() => {
                    if (!stage) return;
                    const next = removeStage(model, stage.id);
                    edit(next);
                    setSel(next.start);
                  }}
                  data-designer-delete-stage
                >
                  <Trash2 size={15} /> {T(lang, 'deleteStage')}
                </button>
                <span className="flex-1" />
                <button type="button" className={sel === '' ? 'btn-tonal' : 'btn-outlined'} aria-pressed={sel === ''} onClick={() => setSel('')} data-designer-model-settings>
                  <SlidersHorizontal size={15} /> {T(lang, 'modelSettings')}
                </button>
              </div>
              {connectFrom && (
                <p className="rounded-md border border-acc-line bg-acc-bg px-3 py-2 text-body-s text-acc-hi" role="status">
                  {T(lang, 'connectHint', { name: connectName })}
                  <button type="button" className="btn-text ml-2 !h-6 !px-1.5" onClick={() => setConnectFrom(null)}>
                    {P(lang, 'cancel')}
                  </button>
                </p>
              )}
              <ProcessGraph model={model} selected={sel} onSelect={pick} from={connectFrom ?? undefined} />
              <GraphLegend />
              <p className="text-caption text-faint">{T(lang, 'graphHint')}</p>
            </div>
            <aside className="flex min-w-0 flex-col border-t border-line bg-bg nav:w-[30rem] nav:shrink-0 nav:border-l nav:border-t-0 xl:w-[34rem]" aria-label={T(lang, 'inspector')}>
              <div className="min-h-0 flex-1 p-4 nav:overflow-y-auto">
                {stage ? (
                  <StageInspector model={model} stage={stage} keys={keys} onModel={edit} onSelect={setSel} onConnect={() => setConnectFrom(stage.id)} lang={lang} />
                ) : (
                  <ModelInspector model={model} onModel={edit} lang={lang} />
                )}
              </div>
            </aside>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
            <p className="text-body-s text-muted">{P(lang, 'editHint')}</p>
            <textarea
              className={`input min-h-0 w-full flex-1 resize-none py-2 font-mono text-[11.5px] leading-5 ${jsonError ? 'border-red' : ''}`}
              value={json}
              onChange={(e) => (setJson(e.target.value), setJsonError(''))}
              spellCheck={false}
              aria-label={P(lang, 'editModel')}
              data-process-json
            />
            {jsonError && <p className="text-body-s text-red">{jsonError}</p>}
          </div>
        )}

        {showProblems && (
          <div className="mx-4 mb-1 max-h-32 overflow-y-auto rounded-md border border-amber/40 bg-amber-bg px-3 py-2 text-body-s text-amber-hi" role="alert" data-process-problems>
            <p>{P(lang, 'problemsHint')}</p>
            <ul className="mt-1 list-disc pl-4">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2.5">
          <span className={`text-body-s ${problems.length ? 'text-amber' : 'text-muted'}`} data-designer-problem-count={problems.length}>
            {problems.length ? T(lang, 'problemCount', { n: problems.length }) : T(lang, 'noProblems')}
          </span>
          {problems.length > 0 && !showProblems && (
            <button type="button" className="btn-text !h-7 !px-2" onClick={() => setAcknowledged(problems.join('\n'))}>
              {T(lang, 'showProblems')}
            </button>
          )}
          <span className="flex-1" />
          <button type="button" className="btn-text" onClick={onClose}>
            {P(lang, 'cancel')}
          </button>
          <button type="button" className="btn-primary" disabled={busy || (!dirty && tab === 'visual')} onClick={() => void save()} data-process-json-save data-designer-save>
            {showProblems ? P(lang, 'saveAnyway') : P(lang, 'save')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

