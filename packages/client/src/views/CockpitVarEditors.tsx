/**
 * Editors for the parts of a dashboard that set variables: the fields of a quick filter (in the widget editor) and
 * the dynamic variables (in the variables sheet). Both may read a source; its parameters are edited as JSON so every
 * source works, with `{{var:…}}` placeholders for cascades.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  COCKPIT_FILTER_FIELD_TYPES,
  COCKPIT_MAX_COMPUTED,
  COCKPIT_MAX_FILTER_FIELDS,
  FILTER_ALL,
  listCockpitSources,
  newWidgetId,
  normalizeComputed,
  normalizeFilterFields,
  sourceDef,
  type CockpitComputedVar,
  type CockpitFilterField,
  type CockpitParamValue,
  type CockpitSourceDef,
  type CockpitSourceKind,
} from '@kladde/shared';
import { ArrowDown, ArrowUp, Plus, Trash2 } from '../lib/icons';
import { tl, useLang, type I18nKey } from '../lib/i18n';
import { Dropdown } from './Dropdown';

const varName = (s: string) => s.replace(/[^\p{L}\p{N}_.-]/gu, '').slice(0, 60);

/** A source and its parameters as JSON; the JSON is applied once it parses */
function SourcePicker({
  kind,
  params,
  extra,
  onChange,
}: {
  kind: CockpitSourceKind;
  params: Record<string, CockpitParamValue>;
  extra?: readonly CockpitSourceDef[];
  onChange: (kind: CockpitSourceKind, params: Record<string, CockpitParamValue>) => void;
}) {
  const lang = useLang();
  const sources = useMemo(() => listCockpitSources(extra), [extra]);
  const [text, setText] = useState(() => JSON.stringify(params));
  const [bad, setBad] = useState(false);
  useEffect(() => setText(JSON.stringify(params)), [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const def = sourceDef(kind, extra);
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="block min-w-0">
        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.source')}</span>
        <Dropdown aria-label={tl(lang, 'cockpit.source')} value={kind} options={sources.map((s) => ({ value: s.kind, label: s.label[lang] }))} onChange={(k) => onChange(k as CockpitSourceKind, {})} />
      </label>
      <label className="block min-w-0">
        <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.vars.params')}</span>
        <input
          className={`input font-mono text-body-s ${bad ? '!border-red' : ''}`}
          value={text}
          placeholder={def ? `{"${def.params[0]?.key ?? 'project'}": "{{var:repo}}"}` : '{}'}
          aria-invalid={bad}
          onChange={(e) => {
            setText(e.target.value);
            try {
              const v: unknown = JSON.parse(e.target.value || '{}');
              if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('object');
              setBad(false);
              onChange(kind, v as Record<string, CockpitParamValue>);
            } catch {
              setBad(true);
            }
          }}
          data-source-params
        />
      </label>
      {def && def.params.length > 0 && (
        <p className="text-caption text-faint sm:col-span-2">
          {tl(lang, 'cockpit.vars.paramKeys')} <span className="font-mono">{def.params.map((p) => p.key).join(', ')}</span>
        </p>
      )}
    </div>
  );
}

const TYPE_KEYS: Record<CockpitFilterField['type'], I18nKey> = {
  select: 'cockpit.filter.type.select',
  multi: 'cockpit.filter.type.multi',
  toggle: 'cockpit.filter.type.toggle',
  text: 'cockpit.filter.type.text',
};

const optionLines = (f: CockpitFilterField) => f.options.map((o) => (o.label !== o.value ? `${o.value} = ${o.label}` : o.value)).join('\n');
const parseOptionLines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const at = l.indexOf('=');
      return at > 0 ? { value: l.slice(0, at).trim(), label: l.slice(at + 1).trim() } : { value: l, label: l };
    });

function FieldEditor({ field, extra, index, count, onChange, onMove, onRemove }: {
  field: CockpitFilterField;
  extra?: readonly CockpitSourceDef[];
  index: number;
  count: number;
  onChange: (f: CockpitFilterField) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const lang = useLang();
  const [optText, setOptText] = useState(() => optionLines(field));
  const patch = (p: Partial<CockpitFilterField>) => onChange({ ...field, ...p });
  const hasOptions = field.type === 'select' || field.type === 'multi';
  const srcDef = field.source ? sourceDef(field.source.kind, extra) : undefined;
  const fieldOptions = (srcDef?.fields ?? []).map((f) => ({ value: f.key, label: f.label[lang] }));
  return (
    <div className="space-y-2.5 rounded-lg border border-line p-3" data-filter-field-editor={field.var}>
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <label className="block min-w-0">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.label')}</span>
          <input className="input" value={field.label} maxLength={80} onChange={(e) => patch({ label: e.target.value })} data-filter-label />
        </label>
        <label className="block min-w-0">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.var')}</span>
          <input className="input font-mono text-body-s" value={field.var} maxLength={60} onChange={(e) => patch({ var: varName(e.target.value) })} data-filter-var />
        </label>
        <div className="flex items-end gap-0.5">
          <button type="button" className="btn-icon h-9 w-9" disabled={index === 0} onClick={() => onMove(index - 1)} aria-label={tl(lang, 'cockpit.moveUp')} title={tl(lang, 'cockpit.moveUp')}>
            <ArrowUp size={15} />
          </button>
          <button type="button" className="btn-icon h-9 w-9" disabled={index === count - 1} onClick={() => onMove(index + 1)} aria-label={tl(lang, 'cockpit.moveDown')} title={tl(lang, 'cockpit.moveDown')}>
            <ArrowDown size={15} />
          </button>
          <button type="button" className="btn-icon h-9 w-9" onClick={onRemove} aria-label={tl(lang, 'common.delete')} title={tl(lang, 'common.delete')}>
            <Trash2 size={15} />
          </button>
        </div>
      </div>
      <div className="segmented" role="group" aria-label={tl(lang, 'cockpit.filter.type')}>
        {COCKPIT_FILTER_FIELD_TYPES.map((t) => (
          <button key={t} type="button" aria-pressed={field.type === t} onClick={() => onChange(normalizeFilterFields([{ ...field, type: t, default: t === 'toggle' ? 'off' : '' }], extra)[0] ?? field)} data-filter-type={t}>
            {tl(lang, TYPE_KEYS[t])}
          </button>
        ))}
      </div>
      {hasOptions && (
        <>
          <div className="segmented" role="group" aria-label={tl(lang, 'cockpit.filter.optionsFrom')}>
            <button type="button" aria-pressed={!field.source} onClick={() => patch({ source: undefined })}>
              {tl(lang, 'cockpit.filter.fixed')}
            </button>
            <button type="button" aria-pressed={!!field.source} onClick={() => !field.source && patch({ source: { kind: 'gitlab.projects', params: { group: '' }, value: 'path' } })} data-filter-dynamic>
              {tl(lang, 'cockpit.filter.fromSource')}
            </button>
          </div>
          {field.source ? (
            <div className="space-y-2">
              <SourcePicker
                kind={field.source.kind}
                params={field.source.params}
                extra={extra}
                onChange={(kind, params) => {
                  const def = sourceDef(kind, extra);
                  const keep = field.source && kind === field.source.kind;
                  patch({ source: { kind, params, value: keep ? field.source!.value : (def?.titleField ?? 'name'), ...(keep && field.source!.label ? { label: field.source!.label } : {}) } });
                }}
              />
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block min-w-0">
                  <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.valueField')}</span>
                  <Dropdown aria-label={tl(lang, 'cockpit.filter.valueField')} value={field.source.value} options={fieldOptions} onChange={(value) => patch({ source: { ...field.source!, value } })} />
                </label>
                <label className="block min-w-0">
                  <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.labelField')}</span>
                  <Dropdown
                    aria-label={tl(lang, 'cockpit.filter.labelField')}
                    value={field.source.label ?? ''}
                    options={[{ value: '', label: tl(lang, 'cockpit.filter.sameAsValue') }, ...fieldOptions]}
                    onChange={(label) => patch({ source: { ...field.source!, label: label || undefined } })}
                  />
                </label>
              </div>
              <p className="text-caption text-faint">{tl(lang, 'cockpit.filter.cascadeHint')}</p>
            </div>
          ) : (
            <label className="block">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.options')}</span>
              <textarea
                className="input min-h-[5.5rem] py-2 font-mono text-body-s"
                value={optText}
                placeholder={'7d = 7 Tage\n14d = 14 Tage'}
                onChange={(e) => {
                  setOptText(e.target.value);
                  patch({ options: parseOptionLines(e.target.value) });
                }}
                data-filter-options
              />
            </label>
          )}
        </>
      )}
      {field.type === 'toggle' ? (
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="block min-w-0">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.onValue')}</span>
            <input className="input font-mono text-body-s" value={field.on ?? ''} onChange={(e) => patch({ on: e.target.value })} />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.offValue')}</span>
            <input className="input font-mono text-body-s" value={field.off ?? ''} onChange={(e) => patch({ off: e.target.value })} />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.default')}</span>
            <Dropdown
              aria-label={tl(lang, 'cockpit.filter.default')}
              value={field.default}
              options={[
                { value: 'off', label: tl(lang, 'cockpit.filter.off') },
                { value: 'on', label: tl(lang, 'cockpit.filter.on') },
              ]}
              onChange={(v) => patch({ default: v })}
            />
          </label>
        </div>
      ) : (
        <label className="block">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.filter.default')}</span>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="input min-w-0 flex-1"
              value={field.default === FILTER_ALL ? '' : field.default}
              disabled={field.type === 'multi' && field.default === FILTER_ALL}
              placeholder={field.type === 'multi' ? 'team/api, team/web' : ''}
              onChange={(e) => patch({ default: e.target.value })}
              data-filter-default
            />
            {field.type === 'multi' && (
              <label className="flex items-center gap-1.5 text-body-s text-soft">
                <input type="checkbox" checked={field.default === FILTER_ALL} onChange={(e) => patch({ default: e.target.checked ? FILTER_ALL : '' })} />
                {tl(lang, 'cockpit.filter.allOptions')}
              </label>
            )}
          </div>
          <span className="mt-1 block text-caption text-faint">{tl(lang, 'cockpit.filter.defaultHint')}</span>
        </label>
      )}
    </div>
  );
}

/** The fields of a quick filter */
export function FilterFieldsEditor({ fields, extra, onChange }: { fields: CockpitFilterField[]; extra?: readonly CockpitSourceDef[]; onChange: (f: CockpitFilterField[]) => void }) {
  const lang = useLang();
  const free = (base: string) => {
    let n = 1;
    while (fields.some((f) => f.var === (n === 1 ? base : `${base}${n}`))) n++;
    return n === 1 ? base : `${base}${n}`;
  };
  return (
    <div className="space-y-2.5" data-filter-fields>
      {fields.map((f, i) => (
        <FieldEditor
          key={f.id}
          field={f}
          extra={extra}
          index={i}
          count={fields.length}
          onChange={(next) => onChange(fields.map((x) => (x.id === f.id ? next : x)))}
          onMove={(to) => {
            const next = [...fields];
            next.splice(i, 1);
            next.splice(to, 0, f);
            onChange(next);
          }}
          onRemove={() => onChange(fields.filter((x) => x.id !== f.id))}
        />
      ))}
      {fields.length < COCKPIT_MAX_FILTER_FIELDS && (
        <button
          type="button"
          className="btn-text"
          onClick={() => onChange([...fields, { id: newWidgetId(), label: tl(lang, 'cockpit.filter.newField'), var: free('filter'), type: 'select', options: [], default: '' }])}
          data-filter-add-field
        >
          <Plus size={16} /> {tl(lang, 'cockpit.filter.addField')}
        </button>
      )}
      <p className="text-caption text-faint">{tl(lang, 'cockpit.filter.fieldsHint')}</p>
    </div>
  );
}

const FROM_KEYS: Record<CockpitComputedVar['from'], I18nKey> = {
  map: 'cockpit.vars.from.map',
  since: 'cockpit.vars.from.since',
  source: 'cockpit.vars.from.source',
};

function blankComputed(from: CockpitComputedVar['from'], name: string): CockpitComputedVar {
  if (from === 'map') return { name, from, input: '', map: [] };
  if (from === 'since') return { name, from, input: '' };
  return { name, from, source: { kind: 'gitlab.tags', params: { project: '' } }, field: 'name' };
}

function ComputedRow({ c, value, extra, onChange, onRemove }: { c: CockpitComputedVar; value?: string; extra?: readonly CockpitSourceDef[]; onChange: (c: CockpitComputedVar) => void; onRemove: () => void }) {
  const lang = useLang();
  const [mapText, setMapText] = useState(() => (c.from === 'map' ? c.map.map((m) => `${m.key} = ${m.value}`).join('\n') : ''));
  const srcDef = c.from === 'source' ? sourceDef(c.source.kind, extra) : undefined;
  return (
    <div className="space-y-2 rounded-lg border border-line p-3" data-computed-var={c.name}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="block w-40">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.varName')}</span>
          <input className="input font-mono text-body-s" value={c.name} onChange={(e) => onChange({ ...c, name: varName(e.target.value) })} data-computed-name />
        </label>
        <label className="block min-w-48 flex-1">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.vars.from')}</span>
          <Dropdown
            aria-label={tl(lang, 'cockpit.vars.from')}
            value={c.from}
            options={(['map', 'since', 'source'] as const).map((f) => ({ value: f, label: tl(lang, FROM_KEYS[f]) }))}
            onChange={(f) => f !== c.from && onChange(blankComputed(f as CockpitComputedVar['from'], c.name))}
          />
        </label>
        <button type="button" className="btn-icon h-9 w-9" aria-label={tl(lang, 'common.delete')} title={tl(lang, 'common.delete')} onClick={onRemove}>
          <Trash2 size={15} />
        </button>
      </div>
      {(c.from === 'map' || c.from === 'since') && (
        <label className="block">
          <span className="mb-1 block text-label-m text-muted">{tl(lang, c.from === 'map' ? 'cockpit.vars.input' : 'cockpit.vars.spanInput')}</span>
          <input className="input font-mono text-body-s" value={c.input} placeholder={c.from === 'map' ? 'bereich' : 'zeitraum'} onChange={(e) => onChange({ ...c, input: varName(e.target.value) })} data-computed-input />
        </label>
      )}
      {c.from === 'map' && (
        <div className="grid gap-2 sm:grid-cols-[2fr_1fr]">
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.vars.mapping')}</span>
            <textarea
              className="input min-h-[5rem] py-2 font-mono text-body-s"
              value={mapText}
              placeholder={'kern = team\nshop = team/shop'}
              onChange={(e) => {
                setMapText(e.target.value);
                const map = e.target.value
                  .split('\n')
                  .map((l) => l.split('='))
                  .filter((p) => p.length >= 2 && p[0].trim())
                  .map(([k, ...v]) => ({ key: k.trim(), value: v.join('=').trim() }));
                onChange({ ...c, map });
              }}
              data-computed-map
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.vars.fallback')}</span>
            <input className="input" value={c.fallback ?? ''} onChange={(e) => onChange({ ...c, fallback: e.target.value || undefined })} />
          </label>
        </div>
      )}
      {c.from === 'source' && (
        <>
          <SourcePicker kind={c.source.kind} params={c.source.params} extra={extra} onChange={(kind, params) => onChange({ ...c, source: { kind, params }, field: kind === c.source.kind ? c.field : (sourceDef(kind, extra)?.titleField ?? 'name') })} />
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block min-w-0">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.vars.field')}</span>
              <Dropdown aria-label={tl(lang, 'cockpit.vars.field')} value={c.field} options={(srcDef?.fields ?? []).map((f) => ({ value: f.key, label: f.label[lang] }))} onChange={(field) => onChange({ ...c, field })} />
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-label-m text-muted">{tl(lang, 'cockpit.vars.firstBy')}</span>
              <Dropdown
                aria-label={tl(lang, 'cockpit.vars.firstBy')}
                value={c.sort ? `${c.sort.dir}:${c.sort.field}` : ''}
                options={[
                  { value: '', label: tl(lang, 'cockpit.sortNone') },
                  ...(srcDef?.fields ?? []).flatMap((f) => [
                    { value: `desc:${f.key}`, label: `${f.label[lang]} ↓` },
                    { value: `asc:${f.key}`, label: `${f.label[lang]} ↑` },
                  ]),
                ]}
                onChange={(v) => {
                  const [dir, field] = v.split(':');
                  onChange({ ...c, sort: v ? { field, dir: dir === 'asc' ? 'asc' : 'desc' } : undefined });
                }}
              />
            </label>
          </div>
        </>
      )}
      <p className="text-caption text-muted">
        {tl(lang, 'cockpit.vars.current')} <span className="font-mono text-soft" data-computed-value>{value === undefined ? '–' : value || '""'}</span>
      </p>
    </div>
  );
}

/** The dynamic variables of a dashboard (worked out in order, each may use the ones before) */
export function ComputedVarsEditor({ computed, current, extra, onChange }: { computed: CockpitComputedVar[]; current: Record<string, string>; extra?: readonly CockpitSourceDef[]; onChange: (c: CockpitComputedVar[]) => void }) {
  const lang = useLang();
  // Keys stay stable while names are typed
  const [ids] = useState(() => new Map<CockpitComputedVar, string>());
  const idOf = (c: CockpitComputedVar, i: number) => ids.get(c) ?? `c${i}`;
  return (
    <div className="space-y-2.5" data-computed-vars>
      {computed.map((c, i) => (
        <ComputedRow
          key={idOf(c, i)}
          c={c}
          value={current[c.name]}
          extra={extra}
          onChange={(next) => {
            ids.set(next, idOf(c, i));
            onChange(computed.map((x, j) => (j === i ? next : x)));
          }}
          onRemove={() => onChange(computed.filter((_, j) => j !== i))}
        />
      ))}
      {computed.length < COCKPIT_MAX_COMPUTED && (
        <button type="button" className="btn-text" onClick={() => onChange([...computed, blankComputed('map', `var${computed.length + 1}`)])} data-computed-add>
          <Plus size={16} /> {tl(lang, 'cockpit.vars.addComputed')}
        </button>
      )}
    </div>
  );
}

/** What is kept when saving: complete definitions only */
export const cleanComputed = (c: CockpitComputedVar[], extra?: readonly CockpitSourceDef[]) => normalizeComputed(c, extra);
