import { describe, expect, it } from 'vitest';
import { buildReview, noteMeta, projectsOf } from '../src/index.js';

describe('review with CatalogMeta', () => {
  const now = new Date('2026-12-14T12:00:00Z').getTime();
  const old = now - 10 * 86_400_000;

  it('matches full-content projectsOf and buildReview when content is omitted', () => {
    const full = [
      {
        id: 'p1',
        path: '1 Projekte/Alpha/Home.md',
        content: '---\ntitle: Alpha Project\nstatus: aktiv\n---\n- [ ] Next step 📅 2026-12-20\n',
        updatedAt: now,
        createdAt: old,
      },
      {
        id: 'p2',
        path: '1 Projekte/Beta.md',
        content: '---\nstatus: aktiv\n---\nNo open tasks yet\n',
        updatedAt: now,
        createdAt: old,
      },
      {
        id: 'z1',
        path: '4 Zettel/202612011000 Fleeting.md',
        content: '---\ntyp: flüchtig\n---\nIdea without links\n',
        updatedAt: old,
        createdAt: old,
      },
      {
        id: 'i1',
        path: '0 Inbox/Quick.md',
        content: 'Needs sorting',
        updatedAt: now,
        createdAt: now,
      },
      {
        id: 'a1',
        path: '2 Bereiche/Health/Note.md',
        content: 'Orphan note',
        updatedAt: old,
        createdAt: old,
      },
    ];

    const catalogOnly = full.map((n) => ({
      id: n.id,
      path: n.path,
      meta: noteMeta(n.path, n.content, { updatedAt: n.updatedAt }),
      updatedAt: n.updatedAt,
      createdAt: n.createdAt,
    }));

    const dueByNote = new Map<string, string | null>([['p1', '2026-12-20']]);
    expect(projectsOf(catalogOnly, new Date(now), undefined, { dueByNote })).toEqual(projectsOf(full, new Date(now)));

    const fullReview = buildReview(full, now);
    const catalogReview = buildReview(catalogOnly, now, 30, undefined, {
      overdueTasks: fullReview.overdueTasks,
      isOrphan: () => true,
    });
    expect({ ...catalogReview, projects: catalogReview.projects.map(({ nextDue: _, ...p }) => p) }).toEqual({
      ...fullReview,
      projects: fullReview.projects.map(({ nextDue: _, ...p }) => p),
    });
  });
});
