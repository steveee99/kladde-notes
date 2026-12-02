/**
 * Remote notes with a Jira ticket as their source (`source: https://jira…/browse/PAY-412`): the ticket with
 * everything Git knows about it, read live with the user's own connections (`POST /api/cockpit/ticket`) and shown
 * read only like the document of any remote note. A click on a ticket in the cockpit opens such a note at
 * `/jira/<KEY>` without saving it; the context it came from (Jira address, repositories, patterns) is remembered for
 * the tab, and otherwise taken from a project with Jira as its source.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  jiraIssueKeyOfUrl,
  jiraNoteContext,
  jiraNoteParams,
  parseFrontmatter,
  remoteNoteOf,
  ticketDetailMarkdown,
  type CockpitParamValue,
  type CockpitProblem,
  type CockpitTicketDetail,
  type JiraNoteContext,
} from '@kladde/shared';
import { api, ApiError } from '../lib/api';
import { tl, type I18nKey, type Lang } from '../lib/i18n';
import { navigate } from '../lib/router';
import type { LocalNote } from './db';
import type { RemoteNoteView, RemoteState } from './remoteNotes';
import { projects } from './tickets';

export type JiraLoaded = { state: 'loading' } | { state: 'ok'; detail: CockpitTicketDetail; fetchedAt: number } | { state: 'problem'; problem: CockpitProblem; detail?: string; provider?: string };

/** What a remote note view carries for a Jira ticket */
export interface JiraNoteInfo {
  key: string;
  url: string;
  loaded: JiraLoaded;
}

export type JiraNoteView = RemoteNoteView & { jira: JiraNoteInfo };

async function loadTicket(key: string, url: string, params: Record<string, CockpitParamValue>): Promise<JiraLoaded> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { state: 'problem', problem: 'offline' };
  try {
    const detail = await api<CockpitTicketDetail>('/cockpit/ticket', { method: 'POST', json: { key, url, params } });
    return { state: 'ok', detail, fetchedAt: Date.now() };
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
export function ticketHint(d: CockpitTicketDetail, lang: Lang): string {
  const h = d.row.values.hygiene;
  if (typeof h !== 'string' || !h) return '';
  const versions = Array.isArray(d.row.values.missingIn) ? d.row.values.missingIn.join(', ') : '';
  return tl(lang, `cockpit.hygieneHint.${h}` as I18nKey, { versions, days: String(d.row.values.staleDays ?? '') });
}

/** The remote-note state the rest of the note view understands (exports, read-only, outline) */
function remoteStateOf(l: JiraLoaded, text: string, url: string, key: string): RemoteState {
  if (l.state === 'loading') return { state: 'loading' };
  if (l.state === 'ok') return { state: 'ok', text, url, commit: null, fetchedAt: l.fetchedAt, base: { kind: 'gitlab', host: new URL(url).origin, project: key, ref: '', path: '' } };
  if (l.problem === 'offline' || l.problem === 'busy') return { state: l.problem };
  if (l.problem === 'not_found') return { state: 'not_found' };
  if (l.problem === 'not_connected' || l.problem === 'no_access') return { state: 'no_access' };
  return { state: 'unreachable' };
}

/** A Jira ticket note's view, null for every other note. `lang` writes the text in the reader's language */
export function useJiraNote(note: Pick<LocalNote, 'id' | 'content'> | undefined, lang: Lang): JiraNoteView | null {
  const source = useMemo(() => (note ? remoteNoteOf(note.content) : null), [note]);
  const url = source?.source ?? '';
  const key = url ? jiraIssueKeyOfUrl(url) : null;
  const context = useMemo<JiraNoteContext | null>(() => (note && key ? jiraNoteContext(parseFrontmatter(note.content).data) : null), [note, key]);
  const contextKey = context ? JSON.stringify(context) : '';
  const [loaded, setLoaded] = useState<{ for: string; value: JiraLoaded } | null>(null);
  const [tick, setTick] = useState(0);
  const want = key ? `${key}\n${contextKey}\n${tick}` : '';
  useEffect(() => {
    if (!key || !context) return;
    let live = true;
    void loadTicket(key, url, jiraNoteParams(context)).then((value) => live && setLoaded({ for: want, value }));
    return () => {
      live = false;
    };
    // `want` covers the key, the context and a reload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // While reloading the last answer stays shown
  const [shown, setShown] = useState<JiraLoaded>({ state: 'loading' });
  useEffect(() => {
    if (loaded?.for === want) setShown(loaded.value);
  }, [loaded, want]);
  const current = loaded?.for === want ? loaded.value : shown;
  const text = useMemo(() => (current.state === 'ok' ? ticketDetailMarkdown(current.detail, lang, { hint: ticketHint(current.detail, lang), heading: false }) : ''), [current, lang]);
  if (!key || !source) return null;
  return {
    source,
    resolved: { url, ref: '', complete: true },
    result: remoteStateOf(current, text, url, key),
    text,
    loading: loaded?.for !== want,
    reload,
    sync: null,
    jira: { key, url, loaded: current },
  };
}

// ------------------------------------------------------------------ opening a ticket

interface Remembered {
  url: string;
  context: JiraNoteContext;
}

const STORE_KEY = 'kladde_jira_tickets';

function readStore(): Record<string, Remembered> {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, Remembered>) : {};
  } catch {
    return {};
  }
}

const strings = (v: CockpitParamValue | undefined): string[] => (Array.isArray(v) ? v : []);

/**
 * Opens a ticket as a note that only exists while it is shown: its Jira address and the Git context of the widget it
 * was clicked in are remembered for this tab, so a reload shows the same.
 */
export function openTicketNote(key: string, url: string, params: Record<string, CockpitParamValue>): void {
  const context: JiraNoteContext = { repos: strings(params.projects), gitGroups: strings(params.groups), releaseBranches: strings(params.releaseBranches), jenkins: strings(params.jenkins) };
  try {
    const store = readStore();
    store[key] = { url, context };
    // A tab opens a few dozen tickets at most; keep the newest
    const keys = Object.keys(store);
    for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete store[k];
    sessionStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // without storage a reload falls back to the projects
  }
  navigate(`/jira/${encodeURIComponent(key)}`);
}

/** How to show a ticket opened at `/jira/<KEY>`: as clicked, else from a Jira project with its key, else Jira alone */
export function ticketNoteSource(key: string, jiraUrl: string | null): Remembered | null {
  const remembered = readStore()[key];
  if (remembered) return remembered;
  const prefix = key.split('-')[0];
  const project = projects().find((p) => p.config.jira && p.config.key === prefix);
  if (!jiraUrl) return null;
  const url = `${jiraUrl.replace(/\/+$/, '')}/browse/${key}`;
  const jira = project?.config.jira;
  return { url, context: { repos: jira?.repos ?? [], gitGroups: jira?.gitGroups ?? [], releaseBranches: jira?.releaseBranches ?? [], jenkins: jira?.jenkins ?? [] } };
}
