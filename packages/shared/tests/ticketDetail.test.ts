import { describe, expect, it } from 'vitest';
import { adfToMarkdown, jiraIssueKeyOfUrl, jiraNoteContext, jiraNoteParams, jiraRemoteNoteMarkdown, jiraWikiToMarkdown, parseFrontmatter, parseMarkdownTable, ticketDetailMarkdown, type CockpitTicketDetail } from '../src';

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
    expect(md).toContain('| [team/api!16](https://gl.example.com/team/api/-/merge_requests/16) | PAY-412 Backport \\| 10.101 | gemergt | `cp-1` → `10.101` | #14 success |');
    expect(md).toContain('| team/api | `bugfix/pay-412-rundung` | fix: Rundung (Ben, 2026-12-01) | nein |');
    // The live view has a button for Jira; only a saved copy carries the link and its frontmatter
    expect(md).not.toContain('](https://jira.example.com');
    expect(md.startsWith('---')).toBe(false);
  });

  it('escapes pipes and backslashes in table cells without breaking the table or hanging on spaces', () => {
    const spaces = ' '.repeat(25_000);
    const md = ticketDetailMarkdown(
      {
        ...detail,
        row: {
          ...detail.row,
          related: [
            { ...detail.row.related![0], title: `a\\|b${spaces}\n${spaces}c`, branch: 'feat\\|1', target: 'main' },
          ],
        },
        branches: [{ ...detail.branches[0], commit: `fix\\|pipe\nline2` }],
      },
      'en'
    );
    const mrStart = md.indexOf('| MR |');
    const mrTable = parseMarkdownTable(md.slice(mrStart, md.indexOf('\n\n### Branches', mrStart)));
    expect(mrTable?.rows).toHaveLength(1);
    expect(mrTable?.rows[0]).toHaveLength(5);
    expect(mrTable?.rows[0][1]).toBe('a\\\\|b c');
    expect(mrTable?.rows[0][3]).toBe('`feat\\\\|1` → `main`');
    const branchTable = parseMarkdownTable(md.slice(md.indexOf('| Repository |')));
    expect(branchTable?.rows[0][2]).toBe('fix\\\\|pipe line2 (Ben, 2026-12-01)');
  });

  it('makes a remote note of a Jira ticket and reads its Git context back', () => {
    expect(jiraIssueKeyOfUrl('https://jira.example.com/jira/browse/pay-412?focus=1')).toBe('PAY-412');
    expect(jiraIssueKeyOfUrl('https://gitlab.example.com/team/api/-/blob/main/README.md')).toBeNull();
    const ctx = { repos: ['team/api'], gitGroups: ['team'], releaseBranches: ['release/{version}*'], jenkins: [] };
    const content = jiraRemoteNoteMarkdown('https://jira.example.com/browse/PAY-412', ctx);
    expect(jiraNoteContext(parseFrontmatter(content).data)).toEqual(ctx);
    expect(jiraNoteParams(ctx)).toEqual({ projects: ['team/api'], groups: ['team'], releaseBranches: ['release/{version}*'] });
    expect(ticketDetailMarkdown({ ...detail, branches: [], row: { ...detail.row, related: [] }, gitMissing: 'scope' }, 'en', { heading: false })).not.toContain('# PAY-412');
  });
});
