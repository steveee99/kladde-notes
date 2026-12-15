import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  decodeCompactCatalog,
  encodeCompactCatalog,
  noteMeta,
  parseAliases,
  projectTitleOfMeta,
  type SyncedNote,
} from '../src/index.js';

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

describe('compact wire catalog', () => {
  it('round-trips own, shared, group, titled, zettel, non-md, and deleted entries losslessly', () => {
    const notes: SyncedNote[] = [
      {
        id: 'n1',
        path: 'RootNote.md',
        content: '',
        version: 3,
        createdAt: 1000,
        updatedAt: 1000,
        deleted: false,
        access: 'owner',
        partial: true,
        meta: {
          title: 'RootNote',
          updatedAt: 1000,
        },
      },
      {
        id: 'n2',
        path: '1 Projekte/Alpha/202612141200 Spec.md',
        content: '',
        version: 7,
        createdAt: 900,
        updatedAt: 1500,
        deleted: false,
        access: 'write',
        owner: 'alice',
        ownerAvatar: '/avatars/alice.png',
        canDelete: true,
        group: 'g1',
        versioning: true,
        partial: true,
        meta: {
          title: 'Alpha Specification',
          titled: true,
          aliases: ['Spec', 'Alpha'],
          id: '202612141200',
          tags: ['work', 'spec'],
          type: 'ticket',
          kind: 'feature',
          status: 'active',
          due: '2026-12-31',
          role: 'projects',
          zettelType: 'permanent',
          icon: '📘',
          excerpt: 'Short summary',
          tasks: { open: 2, total: 5 },
          updatedAt: 1500,
        },
      },
      {
        id: 'n3',
        path: '2 Bereiche/Ops/Runbook.txt',
        content: '',
        version: 2,
        createdAt: 1200,
        updatedAt: 1200,
        deleted: false,
        access: 'read',
        owner: 'bob',
        ownerAvatar: null,
        partial: true,
        meta: {
          title: 'Runbook.txt',
          role: undefined,
          id: undefined,
        },
      },
      {
        id: 'n4',
        path: 'Archive/Deleted.md',
        content: '',
        version: 9,
        createdAt: 500,
        updatedAt: 2000,
        deleted: true,
        access: 'owner',
      },
    ];

    const compact = encodeCompactCatalog(notes);
    expect(compact.folders).toEqual([
      '1 Projekte',
      [0, 'Alpha'],
      '2 Bereiche',
      [2, 'Ops'],
      'Archive',
    ]);
    const decoded = decodeCompactCatalog(compact);
    expect(decoded).toEqual(notes);
  });

  it('compresses 100k minimal catalog entries under 1 MB gzipped', () => {
    const notes: SyncedNote[] = new Array(100_000);
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 100_000; i++) {
      const folder = `1 Projekte/Team-${i % 20}/Sub-${i % 10}`;
      const name = `Note-${i}`;
      notes[i] = {
        id: `n-${i}`,
        path: `${folder}/${name}.md`,
        content: '',
        version: 1,
        createdAt: t0 + i,
        updatedAt: t0 + i,
        deleted: false,
        access: 'owner',
        partial: true,
        meta: {
          title: name,
          tags: i % 3 === 0 ? ['work'] : undefined,
          role: 'projects',
          updatedAt: t0 + i,
        },
      };
    }
    const compact = encodeCompactCatalog(notes);
    const gz = gzipSync(JSON.stringify(compact), { level: 6 });
    expect(gz.byteLength).toBeLessThan(1024 * 1024);
  });
});
