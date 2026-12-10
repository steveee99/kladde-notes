// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { normalizeWidget, type CockpitRow } from '@kladde/shared';
import logbook from '../../../examples/kladde-plugin-logbook/src/client';
import { setInstalledPlugins } from '../src/plugins/registry';
import type { InstalledClientPlugin } from '../src/plugins/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rows = vi.hoisted(
  (): CockpitRow[] => [
    { id: '1', values: { status: 'good', title: 'a' } },
    { id: '2', values: { status: 'bad', title: 'b' } },
  ]
);

vi.mock('../src/data/cockpit', async (orig) => {
  const actual = await orig<typeof import('../src/data/cockpit')>();
  const result = { rows, total: 2, fetchedAt: 0 };
  return {
    ...actual,
    ensureConnections: async () => null,
    runWidget: async () => result,
    widgetState: () => ({ result, lastRows: result, loading: false, at: 1 }),
  };
});

const installed = (plugin = logbook, over: Partial<InstalledClientPlugin> = {}): InstalledClientPlugin => ({ name: 'kladde-plugin-logbook', id: 'logbook', version: '0.1.0', api: '^1.6.0', defaultEnabled: true, plugin, ...over });

afterEach(() => setInstalledPlugins([]));

async function draw(view: string, extra: Record<string, unknown> = {}, tv = false) {
  const { WidgetCard } = await import('../src/views/CockpitWidget');
  const w = normalizeWidget({ title: 'Reviews', source: { kind: 'gitlab.mrs', params: {} }, view, groupBy: 'status', fields: ['title'], ...extra })!;
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(<WidgetCard widget={w} vars={{}} tv={tv} />));
  return { el, root };
}

describe('a widget with a plugin view', () => {
  it('draws the plugin view while the plugin is on', async () => {
    setInstalledPlugins([installed()]);
    const { el, root } = await draw('plugin:logbook:gauge', { viewOptions: { value: 'good' } });
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(el.textContent).toContain('50 %');
    });
    expect(el.querySelector('[data-cockpit-plugin-view="plugin:logbook:gauge"]')).not.toBeNull();
    expect(el.querySelector('[data-cockpit-plugin-missing]')).toBeNull();
    act(() => root.unmount());
  });

  it('falls back to a table with a note while the plugin is off', async () => {
    setInstalledPlugins([installed(logbook, { defaultEnabled: false })]);
    const { el, root } = await draw('plugin:logbook:gauge');
    expect(el.querySelector('[data-cockpit-plugin-missing]')?.textContent).toContain('Logbuch');
    expect(el.querySelector('table')).not.toBeNull();
    expect(el.querySelector('[data-cockpit-plugin-view]')).toBeNull();
    act(() => root.unmount());
  });

  it('shows a crashing view as an error inside its tile only', async () => {
    const Boom = () => {
      throw new Error('boom');
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setInstalledPlugins([installed({ ...logbook, cockpitViews: [{ ...logbook.cockpitViews![0], component: Boom }] })]);
    const { el, root } = await draw('plugin:logbook:gauge');
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect(el.querySelector('section[data-cockpit-widget]')).not.toBeNull();
    act(() => root.unmount());
    error.mockRestore();
  });

  it('offers only views with `tv` in TV mode', async () => {
    const noTv = { ...logbook, cockpitViews: [{ ...logbook.cockpitViews![0], tv: false }] };
    setInstalledPlugins([installed(noTv)]);
    const { el, root } = await draw('plugin:logbook:gauge', {}, true);
    expect(el.querySelector('[data-cockpit-plugin-view]')).toBeNull();
    expect(el.querySelector('table')).not.toBeNull();
    act(() => root.unmount());
  });
});
