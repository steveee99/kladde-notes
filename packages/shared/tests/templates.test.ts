import { describe, expect, it } from 'vitest';
import { DEFAULT_DAILY_TEMPLATE, fillTemplate, normalizeDailyTemplate, normalizeTemplates, noteLocationValue, parseNoteLocation, templateUsesZettelId } from '../src/templates';

describe('normalizeTemplates', () => {
  it('starts empty and ignores anything that is not a list', () => {
    expect(normalizeTemplates(undefined)).toEqual([]);
    expect(normalizeTemplates({ id: 'x' })).toEqual([]);
  });

  it('drops broken entries and duplicate ids, fills missing fields', () => {
    const list = normalizeTemplates([
      { id: 'a', label: ' Projekt ', folder: '1 Projekte', content: '# {{title}}' },
      { id: 'a', label: 'Doppelt' },
      { label: 'ohne id' },
      null,
      { id: 'b', label: '', folder: 3, content: null },
    ]);
    expect(list).toEqual([
      { id: 'a', label: 'Projekt', folder: '1 Projekte', content: '# {{title}}' },
      { id: 'b', label: 'Ohne Namen', folder: '', content: '' },
    ]);
  });
  it('keeps the group a template creates its notes in', () => {
    const g = '8f14e45f-ceea-467f-a0e6-1b5d3f6c1a2b';
    expect(normalizeTemplates([{ id: 'g', label: 'Protokoll', folder: 'Meetings', group: g, content: '' }])[0]).toEqual({ id: 'g', label: 'Protokoll', folder: 'Meetings', group: g, content: '' });
    expect(normalizeTemplates([{ id: 'x', label: 'X', folder: '', group: 'not a/group', content: '' }])[0]).not.toHaveProperty('group');
  });

  it('encodes own and group folders as one picker value', () => {
    const g = '8f14e45f-ceea-467f-a0e6-1b5d3f6c1a2b';
    for (const loc of [{ folder: '' }, { folder: 'Projekte/A:B' }, { group: g, folder: '' }, { group: g, folder: 'Meetings/2026: Q4' }]) {
      expect(parseNoteLocation(noteLocationValue(loc))).toEqual(loc);
    }
  });
});

describe('fillTemplate', () => {
  it('replaces all placeholders', () => {
    expect(fillTemplate('# {{title}}\n{{date}} {{zid}} {{title}}', { title: 'X', date: '2026-11-08', zid: '202611081200' })).toBe(
      '# X\n2026-11-08 202611081200 X'
    );
    expect(templateUsesZettelId('id: {{zid}}')).toBe(true);
    expect(templateUsesZettelId('# {{title}}')).toBe(false);
  });
});

describe('normalizeDailyTemplate', () => {
  it('starts without a heading and keeps stored text', () => {
    expect(normalizeDailyTemplate(undefined)).toBe(DEFAULT_DAILY_TEMPLATE);
    expect(DEFAULT_DAILY_TEMPLATE).not.toMatch(/^#/);
    expect(normalizeDailyTemplate(42)).toBe(DEFAULT_DAILY_TEMPLATE);
    expect(normalizeDailyTemplate('## Aufgaben\n- [ ] ')).toBe('## Aufgaben\n- [ ] ');
  });
});
