import { describe, expect, it } from 'vitest';
import { blankWidget, gitStateOf, mentionsTicket, normalizeWidget, relateTickets, ticketMatch, viewsOf, type CockpitRow, type TicketMergeRequest } from '../src';

const mr = (over: Partial<TicketMergeRequest> & { id: string }): TicketMergeRequest => ({
  url: undefined,
  ref: '!1',
  project: 'team/api',
  title: '',
  branch: '',
  target: 'main',
  state: 'opened',
  draft: false,
  conflicts: false,
  author: 'anna',
  updated: 1000,
  merged: null,
  ...over,
});
const ticket = (key: string): CockpitRow => ({ id: `jira:${key}`, values: { key, title: `Ticket ${key}`, status: 'In Arbeit' } });

describe('ticket keys in merge requests', () => {
  it('finds a key in titles and branches that carry the title too', () => {
    expect(mentionsTicket('PAY-412 Rechnungsnummern', 'PAY-412')).toBe(true);
    expect(mentionsTicket('feat(PAY-412): Rundung', 'PAY-412')).toBe(true);
    expect(mentionsTicket('feature/PAY-412-rechnungsnummern', 'PAY-412')).toBe(true);
    expect(mentionsTicket('feature/pay-412_rechnungsnummern', 'PAY-412')).toBe(true);
    expect(mentionsTicket('PAY-412', 'PAY-412')).toBe(true);
  });

  it('does not take a longer number or a longer project key for the key', () => {
    expect(mentionsTicket('PAY-4120 Export', 'PAY-412')).toBe(false);
    expect(mentionsTicket('PAY-41 Export', 'PAY-412')).toBe(false);
    expect(mentionsTicket('XPAY-412 Export', 'PAY-412')).toBe(false);
    expect(mentionsTicket('PAY-412', 'AY-412')).toBe(false);
    expect(mentionsTicket('', 'PAY-412')).toBe(false);
  });

  it('prefers the title and honours the match mode', () => {
    const both = { title: 'PAY-1 Fix', branch: 'feature/PAY-1-fix' };
    expect(ticketMatch('PAY-1', both)).toBe('title');
    expect(ticketMatch('PAY-1', both, 'branch')).toBe('branch');
    expect(ticketMatch('PAY-1', { title: 'Fix', branch: 'pay-1-fix' })).toBe('branch');
    expect(ticketMatch('PAY-1', { title: 'Fix', branch: 'pay-1-fix' }, 'title')).toBeNull();
    expect(ticketMatch('PAY-1', { title: 'PAY-1 Fix', branch: 'x' }, 'branch')).toBeNull();
  });
});

describe('relateTickets', () => {
  const mrs: TicketMergeRequest[] = [
    mr({ id: 'a', ref: '!12', title: 'PAY-412 Rechnungsnummern', branch: 'feature/PAY-412-rechnungsnummern', state: 'merged', merged: 5000, updated: 5000 }),
    mr({ id: 'b', ref: '!16', title: 'PAY-412 Backport', branch: 'cherry-pick-4f2a', target: '10.101', state: 'merged', merged: 7000, updated: 7000 }),
    mr({ id: 'c', ref: '!9', project: 'team/web', title: 'Rechnungsnummer im PDF', branch: 'feature/pay-412-pdf', state: 'opened', updated: 6000 }),
    mr({ id: 'd', ref: '!4', title: 'PAY-4120 Anderes', branch: 'x', state: 'opened' }),
    mr({ id: 'e', ref: '!5', title: 'WIP: PAY-421 Export', branch: 'feature/PAY-421-csv', draft: true }),
    mr({ id: 'f', ref: '!6', title: 'PAY-398 Alt', branch: 'feature/PAY-398', state: 'closed' }),
  ];

  it('links each ticket to the merge requests that name it', () => {
    const [pay412, pay421, pay398, none] = relateTickets([ticket('PAY-412'), ticket('PAY-421'), ticket('PAY-398'), ticket('PAY-999')], mrs);
    expect(pay412.related?.map((m) => [m.ref, m.match])).toEqual([
      ['!9', 'branch'],
      ['!16', 'title'],
      ['!12', 'title'],
    ]);
    expect(pay412.values).toMatchObject({ mrs: 3, openMrs: 1, mergedMrs: 2, gitState: 'open', mergedInto: ['10.101', 'main'], repos: ['team/web', 'team/api'], lastMerge: 7000 });
    expect(pay412.values.title).toBe('Ticket PAY-412');
    expect(pay421.values).toMatchObject({ mrs: 1, gitState: 'draft', mergedInto: [] });
    expect(pay398.values).toMatchObject({ gitState: 'closed' });
    expect(none.related).toEqual([]);
    expect(none.values).toMatchObject({ mrs: 0, gitState: 'none', lastMerge: null });
  });

  it('only uses titles or branches when asked to', () => {
    const [byTitle] = relateTickets([ticket('PAY-412')], mrs, 'title');
    expect(byTitle.related?.map((m) => m.ref)).toEqual(['!16', '!12']);
    const [byBranch] = relateTickets([ticket('PAY-412')], mrs, 'branch');
    expect(byBranch.related?.map((m) => [m.ref, m.match])).toEqual([
      ['!9', 'branch'],
      ['!12', 'branch'],
    ]);
  });

  it('sums up the git state', () => {
    expect(gitStateOf([])).toBe('none');
    const rel = (state: string, draft = false) => ({ ...mr({ id: state + draft, state, draft }), match: 'title' as const });
    expect(gitStateOf([rel('merged'), rel('opened')])).toBe('open');
    expect(gitStateOf([rel('merged'), rel('opened', true)])).toBe('draft');
    expect(gitStateOf([rel('merged'), rel('closed')])).toBe('merged');
  });
});

describe('jira.git widgets', () => {
  it('start in the relations view, which only this source offers', () => {
    const w = blankWidget('jira.git');
    expect(w.view).toBe('relations');
    expect(w.source.params).toMatchObject({ match: 'both', since: '90d' });
    expect(viewsOf('jira.git')).toContain('relations');
    expect(viewsOf('gitlab.mrs')).not.toContain('relations');
    expect(normalizeWidget({ ...blankWidget('gitlab.mrs'), view: 'relations' })?.view).toBe('list');
    const parsed = normalizeWidget({ ...w, source: { kind: 'jira.git', params: { jql: 'project = PAY', projects: 'team/api, team/web', groups: ['team/shop'] } } });
    expect(parsed?.source.params).toMatchObject({ projects: ['team/api', 'team/web'], groups: ['team/shop'] });
  });
});
