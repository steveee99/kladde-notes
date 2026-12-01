import { describe, expect, it } from 'vitest';
import { initialFeatures, isFeatureDefaultOn, normalizeFeatures, parseFeatureDefaults } from '../src/index.js';

describe('DEFAULT_FEATURES parsing and feature defaults', () => {
  it('parses enabled, disabled, key=value and plugin defaults case-insensitively', () => {
    const { defaults, unknown } = parseFeatureDefaults('cockpit, -para, +habits, calendarview=off, !zettel, plugin:logbook, nope, bad=maybe');
    expect(defaults).toEqual({
      cockpit: true,
      para: false,
      habits: true,
      calendarView: false,
      zettel: false,
      'plugin:logbook': true,
    });
    expect(unknown).toEqual(['nope', 'bad=maybe']);
  });

  it('builds initialFeatures for new spaces using defaults while preserving other defaults', () => {
    const { defaults } = parseFeatureDefaults('cockpit,-para,mcp=on,plugin:logbook');
    const f = initialFeatures(defaults);
    expect(f.cockpit.enabled).toBe(true);
    expect(f.para.enabled).toBe(false);
    expect(f.mcp.enabled).toBe(true);
    expect(f.recipe.folder).toBe('Rezepte');
    expect(f.daily.enabled).toBe(true);
    expect(f.habits.enabled).toBe(false);
    expect(f.plugins.logbook).toBe(true);
    expect(isFeatureDefaultOn('cockpit', defaults)).toBe(true);
    expect(isFeatureDefaultOn('para', defaults)).toBe(false);
  });

  it('applies defaults in normalizeFeatures only when a user has not explicitly saved a flag', () => {
    const { defaults } = parseFeatureDefaults('cockpit,-para');
    const fresh = normalizeFeatures(undefined, [], defaults);
    expect(fresh.cockpit.enabled).toBe(true);
    expect(fresh.para.enabled).toBe(false);

    const overridden = normalizeFeatures({ cockpit: { enabled: false }, para: { enabled: true } }, [], defaults);
    expect(overridden.cockpit.enabled).toBe(false);
    expect(overridden.para.enabled).toBe(true);
  });
});
