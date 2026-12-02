/**
 * The detail of one Jira ticket with everything Git knows about it (cockpit, `POST /api/cockpit/ticket`): its values
 * and merge requests like a `jira.git` row, its description as Markdown and the branches that carry its key. Shown
 * live like a note (`ticketDetailMarkdown`) and saved as a note on request. Jira descriptions arrive as Atlassian
 * Document Format (Cloud) or wiki markup (Data Center); both are turned into plain Markdown here, text only.
 */
import type { CockpitRow, CockpitValue } from './cockpit.js';

export interface TicketBranch {
  project: string;
  name: string;
  url?: string;
  /** Last commit */
  updated: number | null;
  author: string | null;
  commit: string | null;
  /** A merge request of the ticket starts from this branch */
  hasMr: boolean;
}

export interface CockpitTicketDetail {
  row: CockpitRow;
  /** Markdown */
  description: string;
  branches: TicketBranch[];
  /** Git was not read (no repositories named, or GitLab not connected) */
  gitMissing?: 'scope' | 'not_connected';
  partial?: boolean;
}

/** At most this much description (characters of Markdown) */
export const MAX_TICKET_DESCRIPTION = 20_000;

type Node = { type?: unknown; text?: unknown; content?: unknown; attrs?: unknown; marks?: unknown };
const asNode = (v: unknown): Node | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Node) : null);
const kids = (n: Node): Node[] => (Array.isArray(n.content) ? n.content.map(asNode).filter((x): x is Node => !!x) : []);
const attr = (n: Node, k: string): unknown => (n.attrs && typeof n.attrs === 'object' ? (n.attrs as Record<string, unknown>)[k] : undefined);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Only http(s) links stay links; anything else becomes its text */
const safeHref = (href: string): string | null => (/^https?:\/\/[^\s<>()]+$/i.test(href) ? href : null);
/** Markdown characters in plain text that would change its meaning */
const escapeInline = (s: string): string => s.replace(/([\\`*_[\]<>|])/g, '\\$1');

function inline(nodes: Node[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text': {
          let t = escapeInline(str(n.text));
          const marks = Array.isArray(n.marks) ? n.marks.map(asNode).filter((m): m is Node => !!m) : [];
          if (marks.some((m) => m.type === 'code')) t = '`' + str(n.text).replace(/`/g, "'") + '`';
          if (marks.some((m) => m.type === 'strong')) t = `**${t}**`;
          if (marks.some((m) => m.type === 'em')) t = `*${t}*`;
          if (marks.some((m) => m.type === 'strike')) t = `~~${t}~~`;
          const link = marks.find((m) => m.type === 'link');
          const href = link ? safeHref(str(attr(link, 'href'))) : null;
          return href ? `[${t}](${href})` : t;
        }
        case 'hardBreak':
          return '  \n';
        case 'mention':
          return `@${escapeInline(str(attr(n, 'text')).replace(/^@/, ''))}`;
        case 'emoji':
          return str(attr(n, 'text')) || str(attr(n, 'shortName'));
        case 'inlineCard': {
          const href = safeHref(str(attr(n, 'url')));
          return href ? `<${href}>` : '';
        }
        case 'status':
          return `\`${str(attr(n, 'text'))}\``;
        case 'date': {
          const ts = Number(attr(n, 'timestamp'));
          return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '';
        }
        default:
          return inline(kids(n));
      }
    })
    .join('');
}

function block(n: Node, depth = 0): string {
  const indent = '  '.repeat(depth);
  switch (n.type) {
    case 'paragraph':
      return inline(kids(n));
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(attr(n, 'level')) || 2)) + 1;
      return `${'#'.repeat(Math.min(6, level))} ${inline(kids(n))}`;
    }
    case 'bulletList':
    case 'orderedList':
      return kids(n)
        .map((item, i) => {
          const marker = n.type === 'orderedList' ? `${i + 1}.` : '-';
          const parts = kids(item).map((c) => (c.type === 'bulletList' || c.type === 'orderedList' ? block(c, depth + 1) : block(c, depth)));
          return `${indent}${marker} ${parts.join('\n')}`;
        })
        .join('\n');
    case 'taskList':
      return kids(n)
        .map((item) => `${indent}- [${attr(item, 'state') === 'DONE' ? 'x' : ' '}] ${inline(kids(item))}`)
        .join('\n');
    case 'codeBlock': {
      const lang = str(attr(n, 'language')).replace(/[^\w+-]/g, '');
      const code = kids(n)
        .map((c) => str(c.text))
        .join('');
      return '```' + lang + '\n' + code.replace(/```/g, "'''") + '\n```';
    }
    case 'blockquote':
      return kids(n)
        .map((c) => block(c, depth))
        .join('\n\n')
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n');
    case 'panel': {
      const kind = { info: 'info', note: 'note', warning: 'warning', error: 'danger', success: 'success' }[str(attr(n, 'panelType'))] ?? 'note';
      const body = kids(n)
        .map((c) => block(c, depth))
        .join('\n\n');
      return [`> [!${kind}]`, ...body.split('\n').map((l) => `> ${l}`)].join('\n');
    }
    case 'rule':
      return '---';
    case 'table':
      return kids(n)
        .map((row, i) => {
          const cells = kids(row).map((cell) => inline(kids(cell).flatMap(kids)).replace(/\n/g, ' ') || ' ');
          const line = `| ${cells.join(' | ')} |`;
          return i === 0 ? `${line}\n|${cells.map(() => ' --- ').join('|')}|` : line;
        })
        .join('\n');
    case 'mediaSingle':
    case 'mediaGroup':
      return '';
    default:
      return kids(n).length ? kids(n).map((c) => block(c, depth)).join('\n\n') : inline([n]);
  }
}

/** A Jira Cloud description (Atlassian Document Format) as Markdown */
export function adfToMarkdown(doc: unknown): string {
  const root = asNode(doc);
  if (!root) return '';
  return kids(root)
    .map((n) => block(n))
    .filter((s) => s.trim())
    .join('\n\n')
    .slice(0, MAX_TICKET_DESCRIPTION)
    .trim();
}

/** A Jira Data Center description (wiki markup) as Markdown: headings, lists, emphasis, code and links */
export function jiraWikiToMarkdown(text: string): string {
  const out: string[] = [];
  let code = false;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*\{(code|noformat)(:[^}]*)?\}\s*$/.test(raw)) {
      out.push(code ? '```' : '```' + (/\{code:([\w+-]+)/.exec(raw)?.[1] ?? ''));
      code = !code;
      continue;
    }
    if (code) {
      out.push(raw.replace(/```/g, "'''"));
      continue;
    }
    // Lists first: the Markdown headings made next start with `#` like wiki's numbered lists
    let line = raw
      .replace(/^(\*+|#+)\s+/, (m) => {
        const depth = m.trim().length - 1;
        return `${'  '.repeat(depth)}${m.trim()[0] === '#' ? '1.' : '-'} `;
      })
      .replace(/^h([1-6])\.\s+/, (_m, l: string) => `${'#'.repeat(Math.min(6, Number(l) + 1))} `)
      .replace(/^bq\.\s+/, '> ');
    line = line
      .replace(/\{\{([^}]+)\}\}/g, (_m, c: string) => '`' + c.replace(/`/g, "'") + '`')
      .replace(/\[([^|\]]+)\|(https?:\/\/[^\]\s]+)\]/g, '[$1]($2)')
      .replace(/\[(https?:\/\/[^\]\s]+)\]/g, '<$1>')
      .replace(/(^|\W)\*(\S[^*]*?\S|\S)\*(?=\W|$)/g, '$1**$2**')
      .replace(/(^|\W)_(\S[^_]*?\S|\S)_(?=\W|$)/g, '$1*$2*')
      .replace(/(^|\W)-(\S[^-]*?\S)-(?=\W|$)/g, '$1~~$2~~');
    out.push(line);
  }
  if (code) out.push('```');
  return out.join('\n').slice(0, MAX_TICKET_DESCRIPTION).trim();
}

const L = {
  de: {
    description: 'Beschreibung',
    noDescription: '*Keine Beschreibung.*',
    status: 'Status',
    type: 'Typ',
    assignee: 'Bearbeiter',
    releases: 'Releases',
    openInJira: 'In Jira öffnen',
    git: 'Git',
    mergedInto: 'Gemergt in',
    expectedIn: 'Erwartet in',
    missingIn: 'Fehlt in',
    times: 'Zeiten',
    cycle: 'MR bis Merge',
    openFor: 'offen seit erstem MR',
    mergeToDone: 'Merge bis Erledigt',
    mrs: 'Merge Requests',
    noMrs: 'Kein Merge Request nennt dieses Ticket.',
    mrCols: ['MR', 'Titel', 'Zustand', 'Branch → Ziel', 'Build'],
    branches: 'Branches',
    noBranches: 'Kein Branch trägt den Key.',
    branchCols: ['Repository', 'Branch', 'Letzter Commit', 'MR'],
    yes: 'ja',
    no: 'nein',
    gitScope: 'Ohne Repositories oder Gruppen wurden keine Merge Requests gelesen.',
    gitConnect: 'GitLab ist nicht verbunden: Merge Requests und Branches fehlen.',
    snapshot: 'Stand',
    states: { opened: 'offen', draft: 'Entwurf', merged: 'gemergt', closed: 'geschlossen', locked: 'gesperrt' } as Record<string, string>,
  },
  en: {
    description: 'Description',
    noDescription: '*No description.*',
    status: 'Status',
    type: 'Type',
    assignee: 'Assignee',
    releases: 'Releases',
    openInJira: 'Open in Jira',
    git: 'Git',
    mergedInto: 'Merged into',
    expectedIn: 'Expected in',
    missingIn: 'Missing in',
    times: 'Times',
    cycle: 'MR to merge',
    openFor: 'open since first MR',
    mergeToDone: 'merge to done',
    mrs: 'Merge requests',
    noMrs: 'No merge request names this issue.',
    mrCols: ['MR', 'Title', 'State', 'Branch → target', 'Build'],
    branches: 'Branches',
    noBranches: 'No branch carries the key.',
    branchCols: ['Repository', 'Branch', 'Last commit', 'MR'],
    yes: 'yes',
    no: 'no',
    gitScope: 'No repositories or groups named: no merge requests were read.',
    gitConnect: 'GitLab is not connected: merge requests and branches are missing.',
    snapshot: 'As of',
    states: { opened: 'open', draft: 'draft', merged: 'merged', closed: 'closed', locked: 'locked' } as Record<string, string>,
  },
};

/** One line of a table cell: no pipes or line breaks */
const cell = (s: string): string => s.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim() || ' ';
const code = (s: string): string => '`' + s.replace(/`/g, "'") + '`';
const day = (ms: number | null): string => (ms === null ? '–' : new Date(ms).toISOString().slice(0, 10));
const list = (v: CockpitValue | undefined): string[] => (Array.isArray(v) ? v : []);
const text = (v: CockpitValue | undefined): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** Seconds as "3d 4h" / "5h" / "12 min" */
export function spanText(seconds: number): string {
  if (seconds >= 86_400) {
    const d = Math.floor(seconds / 86_400);
    const h = Math.floor((seconds % 86_400) / 3600);
    return h ? `${d}d ${h}h` : `${d}d`;
  }
  if (seconds >= 3600) return `${Math.round(seconds / 3600)}h`;
  return `${Math.max(1, Math.round(seconds / 60))} min`;
}

/**
 * The ticket as a note: title, facts, what stands out (as a callout, `hints` written by the caller in the reader's
 * language), the description, then Git: branches it went into, releases, times, merge requests and branches.
 * `snapshot` (a time) adds frontmatter for a saved copy: it names the ticket and when it was taken.
 */
export function ticketDetailMarkdown(d: CockpitTicketDetail, lang: 'de' | 'en' = 'de', opts: { hint?: string; snapshot?: number } = {}): string {
  const l = L[lang];
  const v = d.row.values;
  const key = text(v.key);
  const out: string[] = [];
  if (opts.snapshot !== undefined) {
    out.push('---', `jira: ${key}`, ...(d.row.url ? [`source: "${d.row.url.replace(/"/g, '')}"`] : []), `snapshot: ${new Date(opts.snapshot).toISOString().slice(0, 16)}`, 'tags: [jira]', '---', '');
  }
  out.push(`# ${key} ${text(v.title)}`.trim(), '');
  const facts = [
    v.status ? `**${l.status}:** ${escapeInline(text(v.status))}` : '',
    v.type ? `**${l.type}:** ${escapeInline(text(v.type))}` : '',
    v.assignee ? `**${l.assignee}:** ${escapeInline(text(v.assignee))}` : '',
    list(v.fixVersions).length ? `**${l.releases}:** ${list(v.fixVersions).map(code).join(', ')}` : '',
  ].filter(Boolean);
  if (facts.length) out.push(facts.join(' · '), '');
  // The live view has its own button; a saved note keeps the way back
  if (opts.snapshot !== undefined && d.row.url && safeHref(d.row.url)) out.push(`[${l.openInJira}](${d.row.url})`, '');
  if (opts.hint) out.push(`> [!warning] ${escapeInline(opts.hint)}`, '');
  out.push(`## ${l.description}`, '', d.description.trim() || l.noDescription, '');
  out.push(`## ${l.git}`, '');
  if (d.gitMissing) out.push(`> [!info] ${d.gitMissing === 'scope' ? l.gitScope : l.gitConnect}`, '');
  const git = [
    list(v.mergedInto).length ? `**${l.mergedInto}:** ${list(v.mergedInto).map(code).join(', ')}` : '',
    list(v.expectedIn).length ? `**${l.expectedIn}:** ${list(v.expectedIn).map(code).join(', ')}` : '',
    list(v.missingIn).length ? `**${l.missingIn}:** ${list(v.missingIn).map(code).join(', ')}` : '',
  ].filter(Boolean);
  if (git.length) out.push(git.join(' · '), '');
  const times = (
    [
      [l.cycle, v.cycleTime],
      [l.openFor, v.openFor],
      [l.mergeToDone, v.mergeToDone],
    ] as const
  )
    .filter(([, s]) => typeof s === 'number')
    .map(([label, s]) => `${label} ${spanText(s as number)}`);
  if (times.length) out.push(`**${l.times}:** ${times.join(' · ')}`, '');
  const related = d.row.related ?? [];
  out.push(`### ${l.mrs}`, '');
  if (related.length) {
    out.push(`| ${l.mrCols.join(' | ')} |`, `|${l.mrCols.map(() => ' --- ').join('|')}|`);
    for (const m of related) {
      const ref = `${m.project}${m.ref}`;
      const state = l.states[m.state === 'opened' && m.draft ? 'draft' : m.state] ?? m.state;
      const build = m.build ? `${m.build.number !== null ? `#${m.build.number} ` : ''}${m.build.status}` : '–';
      out.push(
        `| ${m.url && safeHref(m.url) ? `[${cell(ref)}](${m.url})` : cell(ref)} | ${cell(escapeInline(m.title))} | ${cell(state)}${m.conflicts ? ' ⚠' : ''} | ${code(cell(m.branch))} → ${code(cell(m.target))} | ${cell(build)} |`
      );
    }
  } else out.push(l.noMrs);
  out.push('', `### ${l.branches}`, '');
  if (d.branches.length) {
    out.push(`| ${l.branchCols.join(' | ')} |`, `|${l.branchCols.map(() => ' --- ').join('|')}|`);
    for (const b of d.branches) {
      const name = b.url && safeHref(b.url) ? `[${cell(b.name)}](${b.url})` : code(cell(b.name));
      const commit = [b.commit ? escapeInline(b.commit) : '', b.author ? `(${escapeInline(b.author)}, ${day(b.updated)})` : b.updated ? day(b.updated) : ''].filter(Boolean).join(' ');
      out.push(`| ${cell(b.project)} | ${name} | ${cell(commit || '–')} | ${b.hasMr ? l.yes : l.no} |`);
    }
  } else out.push(l.noBranches);
  if (opts.snapshot !== undefined) out.push('', `*${l.snapshot}: ${new Date(opts.snapshot).toISOString().slice(0, 16).replace('T', ' ')} UTC*`);
  return `${out.join('\n').trim()}\n`;
}
