import { useEffect, useMemo } from 'react';
import { MR_TODOS, mrTodo, normalizeWidget, safeUrl, type CockpitRow, type CockpitWidget, type MrTodo } from '@kladde/shared';
import { ArrowRight, ExternalLink, Merge, RefreshCw } from '../lib/icons';
import { ensureConnections, runWidget, useConnections, useResults, widgetState } from '../data/cockpit';
import { navigate } from '../lib/router';
import { t, useLang, type I18nKey } from '../lib/i18n';
import { relativeTime } from './CockpitWidget';

/*
 * Start page: the open merge requests the connected GitLab account has to act on, read through the cockpit's own
 * query (the same cache and limits as a dashboard): ones to review, own ones to merge or rework, and own ones without
 * a reviewer. Shown only with the feature `cockpit` and a GitLab connection.
 */

const REFRESH_MS = 5 * 60_000;
/** Rows shown per group; the rest is counted */
const SHOWN = 5;

const LABELS: Record<MrTodo, I18nKey> = {
  review: 'home.mr.review',
  merge: 'home.mr.merge',
  changes: 'home.mr.changes',
  reviewer: 'home.mr.reviewer',
};
const TONES: Record<MrTodo, string> = {
  review: 'bg-acc-bg text-acc-hi',
  merge: 'bg-green-bg text-green',
  changes: 'bg-amber-bg text-amber-hi',
  reviewer: 'bg-violet-bg text-violet',
};

const mrWidget = (scope: 'review_requested' | 'authored'): CockpitWidget =>
  normalizeWidget({
    title: scope,
    source: { kind: 'gitlab.mrs', params: { scope, state: 'opened', draft: 'no' } },
    // The review fields make the server read the reviewers' states
    fields: ['iid', 'title', 'project', 'reviewers', 'reviewState', 'myReview', 'phase', 'updated'],
    limit: 50,
  })!;

const REVIEW = mrWidget('review_requested');
const AUTHORED = mrWidget('authored');

export interface MrTodoRow {
  todo: MrTodo;
  row: CockpitRow;
}

/** The rows of both lists by what is to do, oldest change first within a group (it has waited longest) */
export function groupTodos(review: CockpitRow[], authored: CockpitRow[]): Map<MrTodo, CockpitRow[]> {
  const out = new Map<MrTodo, CockpitRow[]>(MR_TODOS.map((k) => [k, []]));
  const seen = new Set<string>();
  const add = (rows: CockpitRow[], role: 'reviewer' | 'author') => {
    for (const row of rows) {
      const todo = mrTodo(row.values, role);
      if (!todo || seen.has(row.id)) continue;
      seen.add(row.id);
      out.get(todo)!.push(row);
    }
  };
  add(review, 'reviewer');
  add(authored, 'author');
  const updated = (r: CockpitRow) => (typeof r.values.updated === 'number' ? r.values.updated : 0);
  for (const list of out.values()) list.sort((a, b) => updated(a) - updated(b));
  return out;
}

export function HomeMergeRequests() {
  const lang = useLang();
  useResults();
  const { connections } = useConnections();
  const connected = !!connections?.gitlab;

  useEffect(() => {
    void ensureConnections();
  }, []);

  useEffect(() => {
    if (!connected) return;
    const load = (fresh = false) => {
      void runWidget(REVIEW, {}, fresh);
      void runWidget(AUTHORED, {}, fresh);
    };
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [connected]);

  const review = widgetState(REVIEW, {});
  const authored = widgetState(AUTHORED, {});
  const rowsOf = (s: typeof review) => (s.lastRows && 'rows' in s.lastRows ? s.lastRows.rows : []);
  const reviewRows = rowsOf(review);
  const authoredRows = rowsOf(authored);
  const groups = useMemo(() => groupTodos(reviewRows, authoredRows), [reviewRows, authoredRows]);
  if (!connected) return null;

  const loading = review.loading || authored.loading;
  const problem = [review.result, authored.result].find((r) => r && 'problem' in r);
  const first = !review.lastRows && !authored.lastRows;
  const total = [...groups.values()].reduce((n, l) => n + l.length, 0);
  const refresh = () => {
    void runWidget(REVIEW, {}, true);
    void runWidget(AUTHORED, {}, true);
  };

  return (
    <section aria-labelledby="home-mrs-heading" className="card flex min-w-0 flex-col" data-home-mrs>
      <div className="flex items-center gap-2 border-b border-line px-3.5 py-2">
        <Merge size={16} className="shrink-0 text-muted" />
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h2 id="home-mrs-heading" className="min-w-0 truncate text-title-s text-text">
            {t('home.mr.title')}
          </h2>
          {!first && <span className="font-mono text-[11px] text-muted">{total}</span>}
        </div>
        <button type="button" className="btn-icon h-7 w-7" onClick={refresh} disabled={loading} title={t('home.mr.refresh')} aria-label={t('home.mr.refresh')}>
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
        </button>
        <button type="button" className="btn-text !h-7 !px-2 text-label-m" onClick={() => navigate('/cockpit')} title={t('home.mr.cockpit')}>
          <span className="hidden sm:inline">{t('home.mr.cockpit')}</span> <ArrowRight size={14} />
        </button>
      </div>
      {problem && <p className="border-b border-line px-3.5 py-2 text-body-s text-amber">{t('home.mr.problem')}</p>}
      {first ? (
        <p className="px-3.5 py-4 text-body-s text-muted">{t('home.mr.loading')}</p>
      ) : total === 0 ? (
        <p className="px-3.5 py-4 text-body-m text-muted">{t('home.mr.none')}</p>
      ) : (
        <div className="pb-1">
          {MR_TODOS.map((todo) => {
            const rows = groups.get(todo)!;
            if (!rows.length) return null;
            return (
              <div key={todo} data-mr-todo={todo}>
                <h3 className="flex items-center gap-2 px-3.5 pb-1 pt-2.5 text-label-m text-muted">
                  {t(LABELS[todo])}
                  <span className="font-mono text-[11px]">{rows.length}</span>
                </h3>
                <ul>
                  {rows.slice(0, SHOWN).map((row) => {
                    const href = row.url ? safeUrl(row.url) : '';
                    const title = String(row.values.title ?? '');
                    const updated = typeof row.values.updated === 'number' ? row.values.updated : null;
                    return (
                      <li key={row.id} className="border-b border-line last:border-b-0">
                        <a
                          href={href || undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group flex items-center gap-3 px-3.5 py-2 no-underline outline-none hover:bg-raised/60 focus-visible:bg-raised"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body-m text-text">{title}</span>
                            <span className="block truncate font-mono text-[11px] text-muted">
                              {String(row.values.project ?? '')} {String(row.values.iid ?? '')}
                              {updated !== null && ` · ${relativeTime(updated, lang)}`}
                            </span>
                          </span>
                          <span className={`pill shrink-0 ${TONES[todo]}`}>{t(`home.mr.pill.${todo}` as I18nKey)}</span>
                          <ExternalLink size={14} className="shrink-0 text-faint opacity-0 group-hover:opacity-100" />
                        </a>
                      </li>
                    );
                  })}
                </ul>
                {rows.length > SHOWN && <p className="px-3.5 py-1.5 text-caption text-muted">{t('home.mr.more', { n: rows.length - SHOWN })}</p>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
