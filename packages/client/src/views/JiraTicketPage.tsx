/**
 * A Jira ticket opened by a click (`/jira/<KEY>`): a note that only exists while it is shown. It looks like a remote
 * note with a Jira ticket as its source (title, the source's frame with reload and the way to Jira, the ticket below)
 * and is never saved; "Embed as note" is what a remote note with the same source would do for good.
 */
import { useMemo, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { jiraRemoteNoteMarkdown } from '@kladde/shared';
import { useJiraNote, ticketNoteSource } from '../data/jiraNotes';
import { useConnections } from '../data/cockpit';
import { t, useLang } from '../lib/i18n';
import { navigate } from '../lib/router';
import { ArrowLeft } from '../lib/icons';
import { JiraNotePanel } from './RemoteNotePanel';

export function JiraTicketPage({ ticketKey }: { ticketKey: string }) {
  const lang = useLang();
  const { connections } = useConnections();
  const [, setView] = useState<EditorView | null>(null);
  const source = ticketNoteSource(ticketKey, connections?.jira?.url ?? null);
  const sourceKey = source ? JSON.stringify(source) : '';
  // The note exists only here: its content names the ticket and where to look for Git
  const note = useMemo(
    () => (source ? { id: `jira:${ticketKey}`, content: jiraRemoteNoteMarkdown(source.url, source.context) } : undefined),
    // `sourceKey` stands for the source
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ticketKey, sourceKey]
  );
  const view = useJiraNote(note, lang);
  const title = view?.jira.loaded.state === 'ok' ? `${ticketKey} ${String(view.jira.loaded.detail.row.values.title ?? '')}` : ticketKey;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto scrollbar-thin">
        <div className="content-container mx-auto w-full flex-1 px-4 pt-4 nav:px-7 nav:pt-5" data-jira-ticket-page={ticketKey}>
          <div className="no-print mb-3 flex items-center gap-2">
            <button type="button" className="btn-icon" onClick={() => (history.length > 1 ? history.back() : navigate('/cockpit'))} title={t('common.back')} aria-label={t('common.back')}>
              <ArrowLeft size={18} />
            </button>
            <span className="font-mono text-label-m text-muted">{ticketKey}</span>
          </div>
          <h1 className="note-title mb-2 break-words text-[30px] leading-[38px] nav:text-[36px] nav:leading-[44px]">{title}</h1>
          {note && view ? (
            <JiraNotePanel note={{ id: note.id, content: note.content } as never} view={view} canEdit={false} stamp={0} callouts onView={setView} virtual />
          ) : (
            <p role="alert" className="mt-6 rounded-lg border border-line bg-panel px-4 py-8 text-center text-body-m text-muted">
              {connections ? t('jiraNote.noJira') : t('jiraNote.loading')}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
