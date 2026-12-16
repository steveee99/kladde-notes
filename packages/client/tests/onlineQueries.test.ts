// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { OnlineQueryAnswer, QueryResult } from '@kladde/shared';
import { mergePagedQueryResult, onlineQueries } from '../src/data/onlineQueries';
import * as apiMod from '../src/lib/api';
import { vault } from '../src/data/vault';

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

describe('OnlineQueryStore.loadMore', () => {
  it('re-fetches page 1 without cursor when the server stamp changed', async () => {
    const query = { mode: 'table' as const, fields: ['title'], where: [], from: '', columnValues: [] };
    const page1Old: QueryResult = {
      query,
      columns: ['title'],
      rows: [{ noteId: 'n1', path: 'A.md', values: { title: 'A' } }],
      total: 2,
      nextCursor: '1',
    };
    const page1New: QueryResult = {
      query,
      columns: ['title'],
      rows: [
        { noteId: 'n0', path: '0.md', values: { title: 'Zero' } },
        { noteId: 'n1', path: 'A.md', values: { title: 'A' } },
      ],
      total: 2,
    };

    const calls: unknown[] = [];
    const apiSpy = vi.spyOn(apiMod, 'api').mockImplementation((async (_path: string, opts?: { json?: { cursor?: string } }) => {
      calls.push(opts?.json);
      if (calls.length === 1) {
        return { same: false, stamp: 's1', result: page1Old } satisfies OnlineQueryAnswer;
      }
      if (calls.length === 2) {
        // loadMore with old cursor hits new stamp s2 and returns offset rows
        return { same: false, stamp: 's2', result: { ...page1New, rows: [page1New.rows[1]] } } satisfies OnlineQueryAnswer;
      }
      // Re-fetch of page 1 without cursor
      return { same: false, stamp: 's2', result: page1New } satisfies OnlineQueryAnswer;
    }) as typeof apiMod.api);
    const refreshSpy = vi.spyOn(vault, 'refreshViews').mockImplementation(() => {});

    try {
      const src = 'TABLE title FROM ""';
      onlineQueries.get(src);
      await new Promise((r) => setTimeout(r, 0));

      onlineQueries.loadMore(src);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      expect(calls).toHaveLength(3);
      expect((calls[1] as { cursor?: string }).cursor).toBe('1');
      expect((calls[2] as { cursor?: string }).cursor).toBeUndefined();
      const ans = onlineQueries.get(src);
      expect('rows' in ans && ans.rows.map((r) => r.noteId)).toEqual(['n0', 'n1']);
    } finally {
      apiSpy.mockRestore();
      refreshSpy.mockRestore();
    }
  });
});
