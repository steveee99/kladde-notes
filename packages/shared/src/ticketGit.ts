/**
 * Tickets and merge requests (cockpit source `jira.git`): a merge request belongs to a ticket when its title or its
 * source branch names the ticket's key. Branches often carry the title next to the key (`feature/PAY-412-invoices`,
 * `pay-412_invoices`), so a key counts anywhere in the text as long as no letter or digit sticks to its front and no
 * digit to its end: `PAY-41` is not found in `PAY-412`, `AY-412` not in `PAY-412`. Case does not matter.
 */
import type { CockpitRelated, CockpitRelationMatch, CockpitRow, CockpitValue } from './cockpit.js';

export type TicketMatchMode = 'both' | 'title' | 'branch';
/** A merge request before it is tied to a ticket */
export type TicketMergeRequest = Omit<CockpitRelated, 'match'>;

const NUMBERS = /-(\d{1,7})(?!\d)/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` names the ticket `key` (see above) */
export function mentionsTicket(text: string, key: string): boolean {
  if (!text || !key) return false;
  return new RegExp(`(?<![A-Za-z0-9])${escapeRe(key)}(?!\\d)`, 'i').test(text);
}

/** How the merge request names the ticket: by its title first, then by its branch; null when it does not */
export function ticketMatch(key: string, mr: Pick<TicketMergeRequest, 'title' | 'branch'>, mode: TicketMatchMode = 'both'): CockpitRelationMatch | null {
  if (mode !== 'branch' && mentionsTicket(mr.title, key)) return 'title';
  if (mode !== 'title' && mentionsTicket(mr.branch, key)) return 'branch';
  return null;
}

const ORDER: Record<string, number> = { opened: 0, locked: 1, merged: 2, closed: 3 };

/** What a ticket's merge requests add up to: `none`, `open` (one is open), `draft`, `merged` or `closed` */
export function gitStateOf(related: readonly CockpitRelated[]): string {
  if (!related.length) return 'none';
  const open = related.filter((m) => m.state === 'opened' || m.state === 'locked');
  if (open.some((m) => !m.draft)) return 'open';
  if (open.length) return 'draft';
  return related.some((m) => m.state === 'merged') ? 'merged' : 'closed';
}

/**
 * The ticket rows with their merge requests (`related`) and the values the widget shows about them: how many, which
 * branches they went into, which repositories. Merge requests are indexed by the numbers in their texts, so each
 * ticket only looks at the few that can name it.
 */
export function relateTickets(tickets: readonly CockpitRow[], mrs: readonly TicketMergeRequest[], mode: TicketMatchMode = 'both'): CockpitRow[] {
  const byNumber = new Map<string, TicketMergeRequest[]>();
  for (const mr of mrs) {
    const text = `${mode !== 'branch' ? mr.title : ''} ${mode !== 'title' ? mr.branch : ''}`;
    const seen = new Set<string>();
    for (const m of text.matchAll(NUMBERS)) {
      const n = String(Number(m[1]));
      if (seen.has(n)) continue;
      seen.add(n);
      const list = byNumber.get(n);
      if (list) list.push(mr);
      else byNumber.set(n, [mr]);
    }
  }
  return tickets.map((row) => {
    const key = typeof row.values.key === 'string' ? row.values.key : '';
    const number = /-(\d+)$/.exec(key)?.[1];
    const candidates = number ? (byNumber.get(String(Number(number))) ?? []) : [];
    const seen = new Set<string>();
    const related: CockpitRelated[] = [];
    for (const mr of candidates) {
      if (seen.has(mr.id)) continue;
      const match = ticketMatch(key, mr, mode);
      if (!match) continue;
      seen.add(mr.id);
      related.push({ ...mr, match });
    }
    related.sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || (b.updated ?? 0) - (a.updated ?? 0) || (a.id < b.id ? -1 : 1));
    const merged = related.filter((m) => m.state === 'merged');
    const targets = new Map<string, number>();
    for (const m of merged) if (m.target) targets.set(m.target, (targets.get(m.target) ?? 0) + 1);
    const lastMerge = merged.reduce<number | null>((max, m) => (m.merged !== null && (max === null || m.merged > max) ? m.merged : max), null);
    const values: Record<string, CockpitValue> = {
      ...row.values,
      mrs: related.length,
      openMrs: related.filter((m) => m.state === 'opened' || m.state === 'locked').length,
      mergedMrs: merged.length,
      gitState: gitStateOf(related),
      mergedInto: [...targets.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([t]) => t).slice(0, 20),
      repos: [...new Set(related.map((m) => m.project).filter(Boolean))].slice(0, 20),
      lastMerge,
    };
    return { ...row, values, related: related.slice(0, 50) };
  });
}
