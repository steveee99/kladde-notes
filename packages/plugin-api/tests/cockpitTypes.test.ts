import { describe, expect, it } from 'vitest';
import type { PluginCockpitRow as FromClient, PluginCockpitField as FieldFromClient } from '../src/client';
import type { PluginCockpitRow as FromServer, PluginCockpitParam } from '../src/server';
import { PLUGIN_API_VERSION } from '../src/compat';

describe('cockpit types', () => {
  it('are the same on /server and /client (since 1.6 they live in one module)', () => {
    const row: FromServer = { id: '1', values: { a: 'x' } };
    const same: FromClient = row;
    const field: FieldFromClient = { key: 'a', label: 'A', type: 'text' };
    const param: PluginCockpitParam = { key: 'p', label: 'P', type: 'text' };
    expect([same.id, field.key, param.key]).toEqual(['1', 'a', 'p']);
    expect(PLUGIN_API_VERSION).toBe('1.6.0');
  });
});
