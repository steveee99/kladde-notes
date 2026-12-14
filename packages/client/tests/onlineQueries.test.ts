// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { QueryResult } from '@kladde/shared';
import { mergePagedQueryResult } from '../src/data/onlineQueries';

describe('mergePagedQueryResult', () => {
  it('merges flat rows, grouped rows, kanban lanes, and clears nextCursor on final page', () => {
    const page1: QueryResult = {
      query: { mode: 'table', fields: ['title', 'status'], where: [], from: '', groupBy: 'status', columnValues: [] },
      columns: ['title', 'status'],
      rows: [{ noteId: 'n1', path: 'A.md', values: { title: 'A', status: 'open' } }],
      groups: [{ key: 'open', rows: [{ noteId: 'n1', path: 'A.md', values: { title: 'A', status: 'open' } }], aggregates: {} }],
      total: 2,
      nextCursor: '1',
    };
    const page2: QueryResult = {
      query: page1.query,
      columns: ['title', 'status'],
      rows: [{ noteId: 'n2', path: 'B.md', values: { title: 'B', status: 'open' } }],
      groups: [{ key: 'open', rows: [{ noteId: 'n2', path: 'B.md', values: { title: 'B', status: 'open' } }], aggregates: {} }],
      total: 2,
    };

    const merged = mergePagedQueryResult(page1, page2);
    expect(merged.rows.map((r) => r.noteId)).toEqual(['n1', 'n2']);
    expect(merged.groups?.[0].rows.map((r) => r.noteId)).toEqual(['n1', 'n2']);
    expect(merged.total).toBe(2);
    expect(merged.nextCursor).toBeUndefined();
  });
});
