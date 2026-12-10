import { describe, expect, it } from 'vitest';
import { isPluginView, normalizeParamValues, normalizeWidget, parseCockpitBlock, viewsOf, type CockpitPluginViewDef, type CockpitSourceDef } from '../src/cockpit';

const widget = (extra: Record<string, unknown> = {}) => ({ title: 'T', source: { kind: 'gitlab.mrs', params: {} }, ...extra });

describe('plugin views in widgets', () => {
  it('keeps a plugin view without knowing the plugin', () => {
    const w = normalizeWidget(widget({ view: 'plugin:logbook:gauge', groupBy: 'status', splitBy: 'author', valueField: 'iid' }))!;
    expect(w.view).toBe('plugin:logbook:gauge');
    expect(w).toMatchObject({ groupBy: 'status', splitBy: 'author', valueField: 'iid' });
  });

  it('sanitises the options of a plugin view and drops them for built-in views', () => {
    const w = normalizeWidget(
      widget({ view: 'plugin:logbook:gauge', viewOptions: { value: 'good', n: 3, on: true, list: ['a', 7, ''], 'bad key': 'x', nested: { a: 1 }, long: 'x'.repeat(900), empty: '' } })
    )!;
    expect(w.viewOptions).toEqual({ value: 'good', n: 3, on: true, list: ['a', '7'], long: 'x'.repeat(500) });
    expect(normalizeWidget(widget({ view: 'table', viewOptions: { a: 1 } }))!.viewOptions).toBeUndefined();
    expect(normalizeWidget(widget({ view: 'plugin:logbook:gauge', viewOptions: { 'bad key': 1 } }))!.viewOptions).toBeUndefined();
  });

  it('turns an invalid plugin view name into the list', () => {
    expect(normalizeWidget(widget({ view: 'plugin:Bad:x' }))!.view).toBe('list');
    expect(normalizeWidget(widget({ view: 'plugin:logbook' }))!.view).toBe('list');
    expect(isPluginView('plugin:logbook:gauge')).toBe(true);
    expect(isPluginView('pie')).toBe(false);
  });

  it('reads a plugin view from JSON and YAML blocks', () => {
    expect(parseCockpitBlock('{"source":{"kind":"gitlab.mrs","params":{}},"view":"plugin:logbook:gauge","viewOptions":{"value":"x"}}')).toMatchObject({ view: 'plugin:logbook:gauge', viewOptions: { value: 'x' } });
    const y = parseCockpitBlock('source: gitlab.mrs\nview: plugin:logbook:gauge\nviewOptions:\n  value: good\n');
    expect(y).toMatchObject({ view: 'plugin:logbook:gauge', viewOptions: { value: 'good' } });
    expect(y!.source.params).toEqual(expect.not.objectContaining({ viewOptions: expect.anything() }));
  });
});

describe('viewsOf with plugin views', () => {
  const gauge: CockpitPluginViewDef = { view: 'plugin:logbook:gauge', label: { de: 'Anzeige', en: 'Gauge' }, needs: { groupBy: ['state'] } };
  const only: CockpitPluginViewDef = { view: 'plugin:logbook:only', label: { de: 'x', en: 'x' }, sources: ['plugin:logbook:entries'] };
  const source = (fields: { key: string; type: 'state' | 'text' }[]): CockpitSourceDef =>
    ({ kind: 'plugin:logbook:entries', provider: 'plugin', label: { de: 'E', en: 'E' }, description: { de: '', en: '' }, params: [], fields: fields.map((f) => ({ ...f, label: { de: f.key, en: f.key } })), defaultFields: [], titleField: fields[0].key }) as unknown as CockpitSourceDef;

  it('keeps the built-in list and adds what a source matches', () => {
    expect(viewsOf('gitlab.mrs')).not.toContain('plugin:logbook:gauge');
    expect(viewsOf('gitlab.mrs', { views: [gauge, only] })).toContain('plugin:logbook:gauge');
    // `needs` asks for a field type; a source without it does not get the view
    expect(viewsOf('plugin:logbook:entries', { views: [gauge], sources: [source([{ key: 'text', type: 'text' }])] })).not.toContain('plugin:logbook:gauge');
    expect(viewsOf('plugin:logbook:entries', { views: [gauge], sources: [source([{ key: 'mood', type: 'state' }])] })).toContain('plugin:logbook:gauge');
    // `sources` limits by kind
    expect(viewsOf('gitlab.mrs', { views: [only] })).not.toContain('plugin:logbook:only');
    expect(viewsOf('plugin:logbook:entries', { views: [only] })).toContain('plugin:logbook:only');
    expect(viewsOf('gitlab.mrs', { views: [{ ...gauge, view: 'plugin:Bad:x' as never }] })).toEqual(viewsOf('gitlab.mrs'));
  });
});

describe('normalizeParamValues', () => {
  it('checks values against definitions', () => {
    const defs = [
      { key: 'mode', label: { de: 'm', en: 'm' }, type: 'enum' as const, options: [{ value: 'a', label: { de: 'a', en: 'a' } }, { value: 'b', label: { de: 'b', en: 'b' } }], default: 'a' },
      { key: 'n', label: { de: 'n', en: 'n' }, type: 'number' as const, min: 1, max: 5 },
      { key: 'flag', label: { de: 'f', en: 'f' }, type: 'bool' as const },
    ];
    expect(normalizeParamValues(defs, { mode: 'zzz', n: 99, flag: 'true', extra: 1 })).toEqual({ mode: 'a', n: 5, flag: true });
    expect(normalizeParamValues(defs, undefined)).toEqual({ mode: 'a' });
  });
});
