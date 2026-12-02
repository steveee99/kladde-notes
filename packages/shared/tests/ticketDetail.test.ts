import { describe, expect, it } from 'vitest';
import { adfToMarkdown, jiraWikiToMarkdown, ticketDetailMarkdown, type CockpitTicketDetail } from '../src';

describe('Jira descriptions as Markdown', () => {
  it('turns the Atlassian Document Format into Markdown, text only', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Ziel' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Siehe ' },
            { type: 'text', text: 'Spec', marks: [{ type: 'link', attrs: { href: 'https://wiki.example.com/spec' } }] },
            { type: 'text', text: ' und ' },
            { type: 'text', text: 'evil', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
            { type: 'text', text: ', ' },
            { type: 'text', text: 'wichtig', marks: [{ type: 'strong' }] },
            { type: 'text', text: ' <b>|' },
          ],
        },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'eins' }] }, { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'tiefer' }] }] }] }] }] },
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const a = 1;' }] },
        { type: 'panel', attrs: { panelType: 'warning' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Achtung' }] }] },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x' } }] },
      ],
    };
    expect(adfToMarkdown(doc)).toBe(
      ['## Ziel', 'Siehe [Spec](https://wiki.example.com/spec) und evil, **wichtig** \\<b\\>\\|', '- eins\n  - tiefer', '```ts\nconst a = 1;\n```', '> [!warning]\n> Achtung'].join('\n\n')
    );
    expect(adfToMarkdown(null)).toBe('');
  });

  it('turns wiki markup into Markdown', () => {
    expect(jiraWikiToMarkdown('h2. Ziel\n* eins\n** tiefer\n# erst\n*fett* und _kursiv_ mit {{code}} und [Spec|https://x.example/s]\n{code:java}\nint a;\n{code}')).toBe(
      '### Ziel\n- eins\n  - tiefer\n1. erst\n**fett** und *kursiv* mit `code` und [Spec](https://x.example/s)\n```java\nint a;\n```'
    );
  });
});

describe('a ticket as a note', () => {
  const detail: CockpitTicketDetail = {
    row: {
      id: 'jira:PAY-412',
      url: 'https://jira.example.com/browse/PAY-412',
      values: { key: 'PAY-412', title: 'Rechnungsnummern', status: 'In Review', type: 'Story', assignee: 'Anna', fixVersions: ['10.101'], mergedInto: ['10.101'], expectedIn: ['10.101'], missingIn: [], openFor: 90_000 },
      related: [
        { id: 'a', ref: '!16', url: 'https://gl.example.com/team/api/-/merge_requests/16', project: 'team/api', title: 'PAY-412 Backport | 10.101', branch: 'cp-1', target: '10.101', state: 'merged', draft: false, conflicts: false, author: 'anna', created: 0, updated: 0, merged: 0, match: 'title', build: { status: 'success', job: 'j', number: 14 } },
      ],
    },
    description: 'Jeder Mandant.',
    branches: [{ project: 'team/api', name: 'bugfix/pay-412-rundung', updated: Date.UTC(2026, 11, 1), author: 'Ben', commit: 'fix: Rundung', hasMr: false }],
  };

  it('shows title, facts, description, merge requests and branches', () => {
    const md = ticketDetailMarkdown(detail, 'de', { hint: 'Fehlt in 10.100.' });
    expect(md).toContain('# PAY-412 Rechnungsnummern');
    expect(md).toContain('**Status:** In Review · **Typ:** Story · **Bearbeiter:** Anna · **Releases:** `10.101`');
    expect(md).toContain('> [!warning] Fehlt in 10.100.');
    expect(md).toContain('## Beschreibung\n\nJeder Mandant.');
    expect(md).toContain('**Zeiten:** offen seit erstem MR 1d 1h');
    expect(md).toContain('| [team/api!16](https://gl.example.com/team/api/-/merge_requests/16) | PAY-412 Backport \\\\| 10.101 | gemergt | `cp-1` → `10.101` | #14 success |');
    expect(md).toContain('| team/api | `bugfix/pay-412-rundung` | fix: Rundung (Ben, 2026-12-01) | nein |');
    // The live view has a button for Jira; only a saved copy carries the link and its frontmatter
    expect(md).not.toContain('](https://jira.example.com');
    expect(md.startsWith('---')).toBe(false);
  });

  it('saves a copy with frontmatter and the way back to Jira', () => {
    const md = ticketDetailMarkdown(detail, 'en', { snapshot: Date.UTC(2026, 11, 2, 20, 0) });
    expect(md.startsWith('---\njira: PAY-412\nsource: "https://jira.example.com/browse/PAY-412"\nsnapshot: 2026-12-02T20:00\ntags: [jira]\n---\n')).toBe(true);
    expect(md).toContain('[Open in Jira](https://jira.example.com/browse/PAY-412)');
    expect(md).toContain('*As of: 2026-12-02 20:00 UTC*');
    expect(ticketDetailMarkdown({ ...detail, branches: [], row: { ...detail.row, related: [] }, gitMissing: 'scope' }, 'en')).toContain('> [!info] No repositories or groups named');
  });
});
