import { describe, expect, it } from 'vitest';
import { arrangeHome, balanceColumns, homeRows, isHomeWide, moveHomeKey, normalizeHomeLayout, orderedHomeKeys, setHomeHidden, setHomeWide } from '../src/lib/homeLayout';

const keys = (list: { key: string }[]) => list.map((e) => e.key);
const entries = ['tasks', 'week', 'recent', 'plugin:logbook:today'].map((key) => ({ key }));

describe('home layout', () => {
  it('normalizes garbage into the default layout', () => {
    expect(normalizeHomeLayout(null)).toEqual({ order: [], hidden: [], wide: [], narrow: [] });
    expect(normalizeHomeLayout('x')).toEqual({ order: [], hidden: [], wide: [], narrow: [] });
    expect(normalizeHomeLayout({ order: ['a', 'a', 5, 'Bad Key', 'plugin:x:y'], hidden: 'nope', wide: ['week', 'week', 7], narrow: ['Bad Key', 'tasks'] })).toEqual({ order: ['a', 'plugin:x:y'], hidden: [], wide: ['week'], narrow: ['tasks'] });
  });

  it('keeps the incoming order by default (plugins after Kladde’s boxes)', () => {
    expect(keys(arrangeHome(entries, { order: [], hidden: [] }))).toEqual(['tasks', 'week', 'recent', 'plugin:logbook:today']);
  });

  it('orders chosen keys first, hides, ignores unknown keys and appends new boxes', () => {
    const layout = { order: ['plugin:logbook:today', 'gone', 'week'], hidden: ['recent', 'unknown'] };
    expect(keys(arrangeHome(entries, layout))).toEqual(['plugin:logbook:today', 'week', 'tasks']);
  });

  it('moves a key one step, not past the ends', () => {
    const all = ['a', 'b', 'c'];
    const base = { order: [], hidden: [] };
    expect(moveHomeKey(base, all, 'b', -1).order).toEqual(['b', 'a', 'c']);
    expect(moveHomeKey(base, all, 'c', 1)).toBe(base);
    expect(moveHomeKey(base, all, 'a', -1)).toBe(base);
    expect(orderedHomeKeys(all, { order: ['c'], hidden: ['a'] })).toEqual(['c', 'a', 'b']);
  });

  it('hides and shows a key', () => {
    const hidden = setHomeHidden({ order: [], hidden: [] }, 'week', true);
    expect(hidden.hidden).toEqual(['week']);
    expect(setHomeHidden(hidden, 'week', false).hidden).toEqual([]);
  });

  it('balances the columns like before: the first box top left', () => {
    const list = [2.2, 1.4, 1.1, 1.2].map((weight, i) => ({ weight, node: `n${i}` }));
    expect(balanceColumns(list)).toEqual({ left: ['n0', 'n3'], right: ['n1', 'n2'] });
    expect(balanceColumns([])).toEqual({ left: [], right: [] });
  });
  it('balances each section between wide boxes and preserves the chosen order on small screens', () => {
    const boxes = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => ({ key, node: key, weight: 1, wide: key === 'f' }));
    const layout = normalizeHomeLayout({ order: ['b', 'a', 'c'], hidden: ['g'], wide: ['c'] });
    const arranged = arrangeHome(boxes, layout);
    const rows = (singleColumn = false) => homeRows(arranged, layout, singleColumn).map((row) => row.columns.map(keys));
    expect(rows()).toEqual([[['b'], ['a']], [['c']], [['d'], ['e']], [['f']]]);
    expect(rows(true)).toEqual([[['b']], [['a']], [['c']], [['d']], [['e']], [['f']]]);
    expect(isHomeWide(setHomeWide(layout, 'f', false), 'f', true)).toBe(false);
    expect(isHomeWide(setHomeWide(layout, 'f', true), 'f')).toBe(true);
  });

});
