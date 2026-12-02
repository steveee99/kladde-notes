/**
 * The detail of one Jira ticket, shown like a note: title, facts, what stands out, the description from Jira and
 * everything Git knows (branches it went into, releases, times, merge requests with their builds, branches with the
 * key). Read live with the user's connections each time it opens; "Save as note" keeps a copy in the inbox.
 */
import { useEffect, useState } from 'react';
import { INBOX_FOLDER, ticketDetailMarkdown, type CockpitParamValue, type CockpitProblem, type CockpitTicketDetail } from '@kladde/shared';
import { api, ApiError } from '../lib/api';
import { vault } from '../data/vault';
import { navigate } from '../lib/router';
import { tl, useLang, type I18nKey, type Lang } from '../lib/i18n';
import { ExternalLink, FileText, RefreshCw } from '../lib/icons';
import { Editor } from '../editor/Editor';
import { Sheet } from './Dialogs';
import { problemText } from './CockpitWidget';

type Loaded = { state: 'loading' } | { state: 'ok'; detail: CockpitTicketDetail } | { state: 'problem'; problem: CockpitProblem; detail?: string; provider?: string };

async function loadDetail(key: string, params: Record<string, CockpitParamValue>): Promise<Loaded> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { state: 'problem', problem: 'offline' };
  try {
    return { state: 'ok', detail: await api<CockpitTicketDetail>('/cockpit/ticket', { method: 'POST', json: { key, params } }) };
  } catch (err) {
    if (!(err instanceof ApiError) || err.status === 0) return { state: 'problem', problem: 'offline' };
    if (err.status === 429) return { state: 'problem', problem: 'busy' };
    const body = (err.data ?? {}) as { problem?: CockpitProblem; detail?: string };
    // `detail` names the provider when a connection is missing
    if (body.problem === 'not_connected') return { state: 'problem', problem: 'not_connected', provider: body.detail ?? 'jira' };
    return { state: 'problem', problem: body.problem ?? 'unreachable', detail: body.detail, provider: 'jira' };
  }
}

/** What stands out, in the reader's words (the same hint the relations view shows) */
function hintOf(d: CockpitTicketDetail, lang: Lang): string {
  const h = d.row.values.hygiene;
  if (typeof h !== 'string' || !h) return '';
  const versions = Array.isArray(d.row.values.missingIn) ? d.row.values.missingIn.join(', ') : '';
  return tl(lang, `cockpit.hygieneHint.${h}` as I18nKey, { versions, days: String(d.row.values.staleDays ?? '') });
}

export function TicketDetailSheet({ ticketKey, params, onClose }: { ticketKey: string; params: Record<string, CockpitParamValue>; onClose: () => void }) {
  const lang = useLang();
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [round, setRound] = useState(0);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    setLoaded({ state: 'loading' });
    void loadDetail(ticketKey, params).then((r) => live && setLoaded(r));
    return () => {
      live = false;
    };
    // params come from the widget and only change with it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketKey, round]);
  const detail = loaded.state === 'ok' ? loaded.detail : null;
  const markdown = detail ? ticketDetailMarkdown(detail, lang, { hint: hintOf(detail, lang) }) : '';
  const save = async () => {
    if (!detail) return;
    setSaving(true);
    try {
      const title = `${ticketKey} ${String(detail.row.values.title ?? '')}`.replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
      const note = await vault.create(INBOX_FOLDER, title, ticketDetailMarkdown(detail, lang, { hint: hintOf(detail, lang), snapshot: Date.now() }));
      onClose();
      navigate(`/n/${note.id}`);
    } finally {
      setSaving(false);
    }
  };
  const jiraUrl = detail?.row.url;
  return (
    <Sheet title={tl(lang, 'cockpit.detail.title', { key: ticketKey })} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2 pb-3" data-ticket-detail={ticketKey}>
        {jiraUrl && (
          <a className="btn-text" href={jiraUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} /> {tl(lang, 'cockpit.detail.openJira')}
          </a>
        )}
        <button type="button" className="btn-text" onClick={() => setRound((n) => n + 1)} disabled={loaded.state === 'loading'}>
          <RefreshCw size={16} /> {tl(lang, 'cockpit.detail.reload')}
        </button>
        <span className="flex-1" />
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={!detail || saving} data-ticket-save>
          <FileText size={16} /> {tl(lang, 'cockpit.detail.save')}
        </button>
      </div>
      {detail?.partial && <p className="mb-2 text-body-s text-muted">{tl(lang, 'cockpit.detail.partial')}</p>}
      <div className="pb-5">
        {loaded.state === 'ok' ? (
          <Editor docKey={`jira-detail:${ticketKey}:${round}`} value={markdown} readOnly foreign />
        ) : loaded.state === 'loading' ? (
          <p role="status" className="rounded-lg border border-line bg-bg px-4 py-8 text-center text-body-m text-muted">
            {tl(lang, 'cockpit.detail.loading')}
          </p>
        ) : (
          <p role="alert" className="rounded-lg border border-line bg-bg px-4 py-8 text-center text-body-m text-muted">
            {problemText({ problem: loaded.problem, ...(loaded.detail ? { detail: loaded.detail } : {}), ...(loaded.provider ? { provider: loaded.provider as 'jira' } : {}) }, lang)}
          </p>
        )}
      </div>
    </Sheet>
  );
}
