import { describe, expect, it } from 'vitest';
import { pageQueryResult, parseQuery, runQuery } from '../src/query';
import { extractMeta } from '../src/markdown';

const notes = [
  { id: '1', path: '1 Projekte/Haus.md', content: '---\nstatus: aktiv\nprio: 2\n---\n# Haus #bau\n- [ ] Dach 📅 2026-11-10', createdAt: 1, updatedAt: 3 },
  { id: '2', path: '1 Projekte/Garten.md', content: '---\nstatus: fertig\nprio: 10\n---\nText #bau [[Haus]]', createdAt: 2, updatedAt: 2 },
  { id: '3', path: '3 Ressourcen/Rezept.md', content: 'Lecker', createdAt: 3, updatedAt: 1 },
];

describe('query', () => {
  it('parses all clauses', () => {
    const q = parseQuery('TABLE title, status FROM "1 Projekte" WHERE status = aktiv OR prio > 5 SORT prio DESC LIMIT 5');
    expect(q).toMatchObject({ mode: 'table', fields: ['title', 'status'], from: '1 Projekte', limit: 5, sort: { field: 'prio', desc: true } });
    expect(q.where).toHaveLength(2);
  });

  it('filters, sorts numerically and limits', () => {
    const r = runQuery('TABLE title, prio FROM "1 Projekte" SORT prio ASC', notes);
    expect(r.rows.map((x) => x.values.title)).toEqual(['Haus', 'Garten']);
    expect(runQuery('LIST WHERE tags contains bau AND status != fertig', notes).rows.map((x) => x.noteId)).toEqual(['1']);
    expect(runQuery('LIST LIMIT 1', notes).rows[0].noteId).toBe('1');
  });

  it('lists tasks', () => {
    const r = runQuery('TASKS WHERE done = false', notes);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].values.text).toBe('Dach');
  });

  it('knows subtasks and dependencies across notes (#75)', () => {
    const vault = [
      { id: 'a', path: 'A.md', content: '- [ ] Angebot 🆔 angebot\n  - [x] Preise\n  - [ ] Text', createdAt: 1, updatedAt: 1 },
      { id: 'b', path: 'Sub/B.md', content: '- [ ] Bestellen ⛔ angebot\n- [ ] Frei', createdAt: 1, updatedAt: 1 },
    ];
    const next = runQuery('TASKS FROM "Sub" WHERE waiting = false', vault);
    expect(next.rows.map((r) => r.values.text)).toEqual(['Frei']);
    const all = runQuery('TASKS WHERE subtasks != ""', vault);
    expect(all.rows.map((r) => [r.values.text, r.values.subtasks])).toEqual([['Angebot', '1/2']]);
    expect(runQuery('TASKS WHERE parent = Angebot', vault).rows).toHaveLength(2);
  });

  it('builds kanban lanes in the given order, case-insensitively', () => {
    const r = runQuery('KANBAN BY status VALUES "fertig", "Aktiv", "offen" FROM "1 Projekte"', notes);
    expect(r.lanes?.map((l) => [l.value, l.rows.map((x) => x.noteId)])).toEqual([
      ['fertig', ['2']],
      ['Aktiv', ['1']],
      ['offen', []],
    ]);
  });

  it('derives kanban lanes from the found values and needs a field', () => {
    const r = runQuery('KANBAN status', notes);
    expect(r.lanes?.map((l) => l.value)).toEqual(['', 'aktiv', 'fertig']);
    expect(() => parseQuery('KANBAN')).toThrow();
    expect(() => parseQuery('KANBAN FROM "x"')).toThrow();
  });

  it('aggregates a TABLE in a footer (#77)', () => {
    const r = runQuery('TABLE title, SUM(prio), AVG( prio ), MIN(prio), MAX (prio), COUNT FROM "1 Projekte"', notes);
    expect(r.columns).toEqual(['title', 'sum(prio)', 'avg(prio)', 'min(prio)', 'max(prio)', 'count']);
    expect(r.totals).toEqual({ 'sum(prio)': 12, 'avg(prio)': 6, 'min(prio)': '2', 'max(prio)': '10', count: 2 });
    // Rows show the aggregated field's value
    expect(r.rows.map((x) => x.values['sum(prio)'])).toEqual(['2', '10']);
    expect(r.groups).toBeUndefined();
    expect(runQuery('TABLE title, SUM(prio) FROM "3 Ressourcen"', notes).totals).toEqual({ 'sum(prio)': '' });
  });

  it('groups TABLE and LIST rows (#77)', () => {
    const list = runQuery('LIST GROUP BY status', notes);
    expect(list.groups?.map((g) => [g.key, g.rows.map((x) => x.noteId)])).toEqual([
      ['aktiv', ['1']],
      ['fertig', ['2']],
      ['', ['3']],
    ]);
    const summary = runQuery('TABLE status, COUNT, SUM(prio) GROUP BY status SORT status DESC', notes);
    expect(summary.summary).toBe(true);
    expect(summary.groups?.map((g) => [g.key, g.aggregates])).toEqual([
      ['fertig', { count: 1, 'sum(prio)': 10 }],
      ['aktiv', { count: 1, 'sum(prio)': 2 }],
      ['', { count: 1, 'sum(prio)': '' }],
    ]);
    expect(summary.totals).toEqual({ count: 3, 'sum(prio)': 12 });
    // A note is in the group of each of its tags; other columns keep the notes
    const tags = runQuery('TABLE title, COUNT GROUP BY tags', notes);
    expect(tags.summary).toBe(false);
    expect(tags.groups?.map((g) => [g.key, g.aggregates.count])).toEqual([['bau', 2], ['', 1]]);
    expect(runQuery('TABLE COUNT GROUP BY folder', notes).columns).toEqual(['folder', 'count']);
  });

  it('keeps `group` as a field name and rejects bad aggregates', () => {
    expect(parseQuery('TABLE group, title').fields).toEqual(['group', 'title']);
    expect(parseQuery('TABLE title GROUP BY status').groupBy).toBe('status');
    expect(() => parseQuery('TABLE SUM()')).toThrow();
    expect(() => parseQuery('TASKS GROUP BY due')).toThrow();
    expect(() => parseQuery('LIST GROUP BY')).toThrow();
  });

  it('extracts meta', () => {
    expect(extractMeta('a/b.md', 'x #Tag `#no` [[Link|Alias]]')).toMatchObject({ title: 'b', folder: 'a', tags: ['tag'], links: ['Link'] });
  });

  it('pages list, table, grouped, summary, and kanban results with cursor/limit', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      id: `n-${i}`,
      path: `1 Projekte/Item ${i}.md`,
      content: `---\nstatus: ${i % 2 === 0 ? 'aktiv' : 'fertig'}\nprio: ${i + 1}\n---\nText`,
      createdAt: i,
      updatedAt: 10 - i,
    }));

    // Flat table with totals
    const tableRes = runQuery('TABLE title, sum(prio) FROM "1 Projekte" SORT prio ASC', many);
    const page1 = pageQueryResult(tableRes, undefined, 2);
    expect(page1.rows).toHaveLength(2);
    expect(page1.total).toBe(5);
    expect(page1.totals).toEqual({ 'sum(prio)': 15 });
    expect(page1.nextCursor).toBe('2');

    const page2 = pageQueryResult(tableRes, page1.nextCursor, 2);
    expect(page2.rows).toHaveLength(2);
    expect(page2.nextCursor).toBe('4');

    const page3 = pageQueryResult(tableRes, page2.nextCursor, 2);
    expect(page3.rows).toHaveLength(1);
    expect(page3.nextCursor).toBeUndefined();

    // Summary grouped table
    const summaryRes = runQuery('TABLE status, count() FROM "1 Projekte" GROUP BY status', many);
    const sPage1 = pageQueryResult(summaryRes, undefined, 1);
    expect(sPage1.groups).toHaveLength(1);
    expect(sPage1.total).toBe(2);
    expect(sPage1.nextCursor).toBe('1');
    const sPage2 = pageQueryResult(summaryRes, sPage1.nextCursor, 1);
    expect(sPage2.groups).toHaveLength(1);
    expect(sPage2.nextCursor).toBeUndefined();

    // Non-summary grouped table
    const groupedRes = runQuery('TABLE title, prio FROM "1 Projekte" GROUP BY status', many);
    const gPage1 = pageQueryResult(groupedRes, undefined, 2);
    expect(gPage1.rows).toHaveLength(2);
    expect(gPage1.groups!.reduce((s, g) => s + g.rows.length, 0)).toBe(2);
    expect(gPage1.nextCursor).toBe('2');

    // Kanban lanes
    const kanbanRes = runQuery('KANBAN status FROM "1 Projekte"', many);
    const kPage1 = pageQueryResult(kanbanRes, undefined, 2);
    expect(kPage1.lanes!.every((l) => l.rows.length <= 2)).toBe(true);
    expect(kPage1.nextCursor).toBe('2');
    const kPage2 = pageQueryResult(kanbanRes, kPage1.nextCursor, 2);
    expect(kPage2.nextCursor).toBeUndefined();

    expect(() => pageQueryResult(tableRes, 'bad-cursor', 2)).toThrow();
  });
});
