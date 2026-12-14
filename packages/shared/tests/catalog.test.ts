import { describe, expect, it } from 'vitest';
import { noteMeta, parseAliases, projectTitleOfMeta } from '../src/index.js';

describe('catalog metadata (noteMeta)', () => {
  it('extracts frontmatter fields, aliases, tags, tasks, excerpt, and role', () => {
    const content = [
      '---',
      'title: Custom Display Title',
      'aliases:',
      '  - Alias One',
      '  - alias one',
      '  - Second Alias',
      'id: KLD-42',
      'type: ticket',
      'kind: bug',
      'status: in_progress',
      'due: 2026-12-20T10:00:00Z',
      'typ: permanent',
      'icon: 🚀',
      'tags: [work, urgent]',
      '---',
      '# Heading',
      '',
      'Body text with #inline/tag and enough words to verify excerpt trimming.',
      '',
      '- [ ] Open task',
      '- [x] Done task',
    ].join('\n');

    const meta = noteMeta('1 Projekte/Bug Report.md', content, { updatedAt: 123456 });
    expect(meta).toEqual({
      title: 'Custom Display Title',
      titled: true,
      aliases: ['Alias One', 'Second Alias'],
      id: 'KLD-42',
      tags: ['inline/tag', 'work', 'urgent'],
      type: 'ticket',
      kind: 'bug',
      status: 'in_progress',
      due: '2026-12-20',
      role: 'projects',
      zettelType: 'permanent',
      icon: '🚀',
      excerpt: expect.any(String),
      tasks: { open: 1, total: 2 },
      updatedAt: 123456,
    });
    expect(meta.excerpt!.length).toBeLessThanOrEqual(160);
  });

  it('parses comma-separated aliases and ignores code/missing frontmatter', () => {
    expect(parseAliases('No frontmatter\naliases: Foo, Bar')).toEqual([]);
    expect(parseAliases('---\naliases: Alpha, Beta, alpha\n---\nBody')).toEqual(['Alpha', 'Beta']);
  });

  it('extracts Zettel id prefix when frontmatter id is absent and handles project Home.md titles', () => {
    const zettel = noteMeta('Zettelkasten/202612141200 Note Name.md', 'Just text');
    expect(zettel.id).toBe('202612141200');
    expect(zettel.titled).toBeUndefined();
    expect(zettel.role).toBe('zettel');

    const bareHome = noteMeta('1 Projekte/Apollo/Home.md', '# Welcome');
    expect(bareHome.titled).toBeUndefined();
    expect(projectTitleOfMeta('1 Projekte/Apollo/Home.md', bareHome)).toBe('Apollo');

    const titledHome = noteMeta('1 Projekte/Apollo/Home.md', '---\ntitle: Project Apollo\n---\n');
    expect(titledHome.titled).toBe(true);
    expect(projectTitleOfMeta('1 Projekte/Apollo/Home.md', titledHome)).toBe('Project Apollo');
  });
});
