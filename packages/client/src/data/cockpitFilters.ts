/**
 * Quick filters and dynamic variables of an open dashboard (#cockpit). What a person picks lives only in this hook's
 * state: it is never written to the dashboard note and starts from the fields' defaults whenever the dashboard opens.
 * The variables are worked out by `resolveDashboardVars`; the source reads they need (options of a field, a dynamic
 * variable) run through the widgets' own request path, so they share its cache and offline handling.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { resolveDashboardVars, type CockpitDashboard, type CockpitRow, type CockpitWidget, type DashboardVarsResult } from '@kladde/shared';
import { runWidget, useResults, widgetState } from './cockpit';

export interface DashboardFilterState extends DashboardVarsResult {
  /** What was picked while the dashboard is open, by variable */
  selection: Record<string, string>;
  setValue: (name: string, value: string) => void;
  /** Back to the defaults */
  reset: () => void;
}

/** Rows of a read that answered; an answer with a problem counts as no rows (the field then offers nothing) */
function rowsOf(w: CockpitWidget, vars: Record<string, string>): readonly CockpitRow[] | null {
  const st = widgetState(w, vars);
  const r = st.result ?? st.lastRows;
  if (!r) return null;
  return 'rows' in r ? r.rows : [];
}

/** The variables of an open dashboard with its quick filters; `key` (the dashboard note) starts a fresh selection */
export function useDashboardFilters(d: Pick<CockpitDashboard, 'vars' | 'widgets' | 'computed'> | undefined, key: string): DashboardFilterState | null {
  const version = useResults();
  const [state, setState] = useState<{ key: string; selection: Record<string, string> }>({ key, selection: {} });
  const selection = state.key === key ? state.selection : {};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const resolved = useMemo(() => (d ? resolveDashboardVars(d, selection, rowsOf) : null), [d, selection, version]);

  const requestKey = resolved ? JSON.stringify(resolved.requests.map((r) => [r.widget.id, r.vars])) : '';
  useEffect(() => {
    for (const r of resolved?.requests ?? []) void runWidget(r.widget, r.vars);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const setValue = useCallback((name: string, value: string) => setState((s) => ({ key, selection: { ...(s.key === key ? s.selection : {}), [name]: value } })), [key]);
  const reset = useCallback(() => setState({ key, selection: {} }), [key]);
  return resolved ? { ...resolved, selection, setValue, reset } : null;
}
