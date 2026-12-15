import type { AutoLinkCandidate, GitlabCardResponse, NoteLinkHints, QueryResult, RemoteHost, VariableScope } from '@kladde/shared';
import type { EmbedNote } from './embedContext';
import type { TableView } from './datatable';
import { t } from '../lib/i18n';

/** An attachment as the editor links it */
export type UploadedFile = { url: string; name: string; mime: string };

/** Markdown for an attachment: images, PDFs, audio and video are embedded, other files become a plain link */
export function attachmentMarkdown(file: UploadedFile): string {
  const embed = /^(image|audio|video)\//.test(file.mime) || file.mime === 'application/pdf' || file.url.startsWith('kladde-pending:');
  const name = file.name.replace(/[[\]\n]/g, ' ');
  return `${embed ? '!' : ''}[${name}](${file.url})`;
}

/** What a ticket chip shows */
export interface TicketChip {
  noteId: string;
  title: string;
  status: string;
  category: 'open' | 'active' | 'done';
  blocked: boolean;
}

/** What the editor gets for a GitLab preview card; the extra states come from the device (no connection, too many requests, demo) */
export type GitlabCardState = GitlabCardResponse | { state: 'offline' | 'busy' | 'demo' };

/** What the editor widgets need from the app (set once by the app, read at render time) */
export interface EditorHost {
  openWiki(title: string): void;
  wikiExists(title: string, noteId?: string): boolean;
  openNote(id: string): void;
  prefetchWiki?(title: string): void;
  /** The note an embed `![[target]]` shows (resolved like links), null if the reader has none by that name */
  resolveEmbed(target: string): EmbedNote | null;
  /** The document of a remote note (embeds), prepared for showing */
  loadRemote(id: string): Promise<{ text: string } | { problem: string }>;
  /** "GitLab/GitHub note" from the slash menu: made next to the note, `onCreated` gets its title */
  newRemoteNote(besideId: string, onCreated: (title: string) => void): void;
  /** The GitLab/GitHub instances the server reads (empty until known; asks for them on first use) */
  remoteHosts(): readonly RemoteHost[];
  /** Calls `fn` when the instances became known or changed; returns the unsubscribe */
  onRemoteHosts(fn: () => void): () => void;
  /** The preview card of a GitLab address (shared/gitlabCard.ts) */
  loadGitlabCard(url: string, refresh?: boolean): Promise<GitlabCardState>;
  runQuery(src: string): QueryResult | { error: string } | { loading: true; progress?: number };
  loadMoreQuery?: (src: string) => void;
  queryTableView?: (src: string) => TableView | undefined;
  /** Development cockpit: mounts a ```cockpit block's widget into `el` (null while the feature is off); returns the unmount */
  mountCockpit: ((el: HTMLElement, src: string, doc: string, variables: VariableScope | null, onConfigure?: () => void) => () => void) | null;
  /** The development cockpit is on (offers /cockpit) */
  cockpitEnabled(): boolean;
  /** Opens the cockpit's widget editor for a ```cockpit block (`src` null: a new one); `onSave` gets the whole block */
  editCockpit(src: string | null, doc: string, variables: VariableScope | null, onSave: (block: string) => void): void;
  /** Build-time plugins: the expected height of the block an enabled plugin renders for ```<lang>, null when none does */
  pluginBlock(lang: string): number | null;
  /** Mounts that plugin's block into `el`; returns the unmount */
  mountPluginBlock(el: HTMLElement, lang: string, props: { source: string; noteId: string; setSource?: (next: string) => void }): () => void;
  /** Slash menu entries for the blocks of enabled plugins (`template`: the whole fenced block) */
  pluginSlashBlocks(): { label: string; detail: string; keywords: string; template: string }[];
  toggleTask(noteId: string, line: number): void;
  /** Opens the note a task lives in, scrolled to the task's line */
  openTask(noteId: string, line: number): void;
  setFrontmatter(noteId: string, updates: Record<string, string | null>): void;
  noteTitles(): string[];
  /** Known tags with their note counts, most used first */
  tags(): { tag: string; count: number }[];
  /** People who can see the note, for @mentions (#69); empty when mentions are off */
  people(noteId: string): { username: string; avatarUrl?: string | null }[];
  autoLinkTargets(excludeId?: string): { name: string; target: string }[];
  autoLinkCandidates?(): AutoLinkCandidate[];
  autoLinkIndexStamp?(): number;
  autoLinkHints?(noteId: string, version?: number): NoteLinkHints | undefined;
  noteVersion?(noteId: string): number;
  /** Project keys where tickets are on; ticket ids of these keys become status chips */
  ticketKeys(): string[];
  /** A ticket by its id (`KLD-118`), null when unknown */
  ticket(id: string): TicketChip | null;
  upload(file: File): Promise<UploadedFile>;
  /** Opens the list of the user's attachments; `onPick` gets the chosen (or newly uploaded) one */
  pickAttachment(onPick: (file: UploadedFile) => void): void;
  /** Local blob: URL of an attachment still waiting to be uploaded (`kladde-pending:<id>`), null when not on this device */
  pendingUrl(id: string): string | null;
  /** Records a voice note (#33); null when cancelled */
  recordVoice(): Promise<File | null>;
  /** Text of a voice note from the server's speech-to-text, null when the server has none */
  transcribe: ((url: string) => Promise<string>) | null;
  /** The link preview (#130) is on: hovering a [[link]] shows the target in a card */
  linkPreview(): boolean;
  registerFlush(fn: () => void): () => void;
  flush(): void;
  requestSave(): void;
}

const flushers = new Set<() => void>();

export const editorHost: EditorHost = {
  openWiki: () => {},
  linkPreview: () => false,
  wikiExists: () => true,
  openNote: () => {},
  resolveEmbed: () => null,
  loadRemote: () => Promise.resolve({ problem: t('editor.notAvailable') }),
  newRemoteNote: () => {},
  remoteHosts: () => [],
  onRemoteHosts: () => () => {},
  loadGitlabCard: () => Promise.resolve({ state: 'host_not_configured' }),
  runQuery: () => ({ error: t('editor.notAvailable') }),
  mountCockpit: null,
  cockpitEnabled: () => false,
  editCockpit: () => {},
  pluginBlock: () => null,
  mountPluginBlock: () => () => {},
  pluginSlashBlocks: () => [],
  toggleTask: () => {},
  openTask: () => {},
  setFrontmatter: () => {},
  noteTitles: () => [],
  tags: () => [],
  people: () => [],
  autoLinkTargets: () => [],
  ticketKeys: () => [],
  ticket: () => null,
  upload: () => Promise.reject(new Error(t('editor.notAvailable'))),
  pickAttachment: () => {},
  pendingUrl: () => null,
  recordVoice: () => Promise.resolve(null),
  transcribe: null,
  registerFlush: (fn) => {
    flushers.add(fn);
    return () => flushers.delete(fn);
  },
  flush: () => {
    flushers.forEach((fn) => fn());
  },
  requestSave: () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kladde:save'));
    }
  },
};
