/**
 * The quick filter of a dashboard: fields that write dashboard variables while the dashboard is open. A choice is
 * never saved; "save as default" (for those who may edit) turns the current values into the defaults that apply when
 * it opens. Only widgets that use a changed variable ask the server again (`widgetKey` holds just their variables).
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { FILTER_ALL, toggleFilterValue, type CockpitFilterField, type CockpitLayoutWidget } from '@kladde/shared';
import type { DashboardFilterState } from '../data/cockpitFilters';
import { RefreshCw, SlidersHorizontal } from '../lib/icons';
import { tl, useLang } from '../lib/i18n';
import { Dropdown } from './Dropdown';
import { Switch } from './Switch';

/** Up to this many options show as buttons; more go into a menu */
const INLINE_OPTIONS = 6;

function TextField({ field, value, onCommit }: { field: CockpitFilterField; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      className="input h-8 w-56 max-w-full"
      aria-label={field.label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (draft !== value) onCommit(draft);
        }
      }}
      data-filter-input={field.var}
    />
  );
}

function FieldControl({ field, state }: { field: CockpitFilterField; state: DashboardFilterState }) {
  const lang = useLang();
  const value = state.values[field.id];
  const options = state.options[field.id];
  const set = (v: string) => state.setValue(field.var, v);
  if (field.type === 'toggle') {
    return <Switch label={field.label} checked={value === field.on} onChange={(on) => set((on ? field.on : field.off) ?? '')} />;
  }
  if (field.type === 'text') return <TextField field={field} value={value ?? ''} onCommit={set} />;
  if (!options) {
    return (
      <span className="flex h-8 items-center gap-1.5 text-caption text-muted" role="status">
        <RefreshCw size={13} className="animate-spin" /> {tl(lang, 'cockpit.filter.loadingOptions')}
      </span>
    );
  }
  if (!options.length) return <span className="flex h-8 items-center text-caption text-muted">{tl(lang, 'cockpit.filter.noOptions')}</span>;
  if (field.type === 'select') {
    return options.length <= INLINE_OPTIONS ? (
      <div className="segmented" role="group" aria-label={field.label}>
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => set(o.value)} data-filter-option={o.value}>
            {o.label}
          </button>
        ))}
      </div>
    ) : (
      <Dropdown aria-label={field.label} value={value ?? ''} options={options} onChange={set} className="min-w-40" />
    );
  }
  // multi
  const chosen = new Set((value ?? '').split(',').filter(Boolean));
  if (options.length > INLINE_OPTIONS * 2) {
    return (
      <Dropdown
        aria-label={field.label}
        value=""
        values={[...chosen]}
        placeholder={tl(lang, 'cockpit.filter.none')}
        options={options}
        onToggle={(v) => set(toggleFilterValue(value ?? '', v))}
        className="min-w-48"
      />
    );
  }
  const all = options.every((o) => chosen.has(o.value));
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={field.label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`chip h-8 ${chosen.has(o.value) ? 'bg-acc-bg text-acc-hi' : ''}`}
          aria-pressed={chosen.has(o.value)}
          onClick={() => set(toggleFilterValue(value ?? '', o.value))}
          data-filter-option={o.value}
        >
          {o.label}
        </button>
      ))}
      <button type="button" className="btn-text !h-8 !px-2 text-caption" onClick={() => set(all ? '' : options.map((o) => o.value).join(','))}>
        {tl(lang, all ? 'cockpit.filter.none' : 'cockpit.filter.all')}
      </button>
    </div>
  );
}

/** The defaults the current values become ("save as default"): a multi field that has everything keeps `*` */
export function defaultsFromState(fields: CockpitFilterField[], state: DashboardFilterState): CockpitFilterField[] {
  return fields.map((f) => {
    const v = state.values[f.id];
    if (v === undefined) return f;
    if (f.type === 'toggle') return { ...f, default: v === f.on ? 'on' : 'off' };
    if (f.type === 'multi') {
      const opts = state.options[f.id] ?? [];
      const chosen = new Set(v.split(',').filter(Boolean));
      return { ...f, default: opts.length && opts.every((o) => chosen.has(o.value)) ? FILTER_ALL : v };
    }
    return { ...f, default: v };
  });
}

export function FilterBar({
  widget,
  state,
  actions,
  onSaveDefaults,
  className = '',
  style,
}: {
  widget: CockpitLayoutWidget;
  state: DashboardFilterState;
  actions?: ReactNode;
  /** Only for those who may edit the dashboard */
  onSaveDefaults?: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  const lang = useLang();
  const fields = widget.fields ?? [];
  const changed = fields.some((f) => f.var in state.selection);
  return (
    <section aria-label={widget.title || tl(lang, 'cockpit.layout.filter')} className={`flex min-w-0 flex-col rounded-lg border border-acc-line bg-panel ${className}`} style={style} data-cockpit-quickfilter={widget.id}>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3.5 py-1.5">
        <SlidersHorizontal size={16} className="text-muted" />
        <h2 className="min-w-0 flex-1 truncate text-title-s text-text">{widget.title || tl(lang, 'cockpit.layout.filter')}</h2>
        <span className="hidden text-caption text-faint sm:inline">{tl(lang, 'cockpit.filter.whileOpen')}</span>
        <button type="button" className="btn-text !h-7 !px-2 text-caption" disabled={!changed} onClick={state.reset} data-filter-reset>
          {tl(lang, 'cockpit.filter.reset')}
        </button>
        {onSaveDefaults && (
          <button type="button" className="btn-text !h-7 !px-2 text-caption" disabled={!changed} onClick={onSaveDefaults} title={tl(lang, 'cockpit.filter.saveDefaultsHint')} data-filter-save-defaults>
            {tl(lang, 'cockpit.filter.saveDefaults')}
          </button>
        )}
        {actions}
      </div>
      {fields.length === 0 ? (
        <p className="px-3.5 py-3 text-body-s text-muted">{tl(lang, 'cockpit.filter.empty')}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3 px-3.5 py-3">
          {fields.map((f) => (
            <div key={f.id} className="flex min-w-0 flex-col gap-1" data-filter-field={f.var}>
              <span className="text-label-m text-muted">{f.label}</span>
              <FieldControl field={f} state={state} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
