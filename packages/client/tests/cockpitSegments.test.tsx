// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { normalizeWidget, sourceDef, type CockpitRow, type CockpitWidget } from '@kladde/shared';
import { SegmentsView } from '../src/views/CockpitCharts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rows: CockpitRow[] = [
  { id: '1', values: { image: 'api', size: 4, tag: 'v1' } },
  { id: '2', values: { image: 'api', size: 2, tag: 'v2' } },
  { id: '3', values: { image: 'web', size: 3, tag: 'v1' } },
  { id: '4', values: { image: 'docs', size: 1, tag: 'v1' } },
];

const widget = (extra: Partial<CockpitWidget> = {}): CockpitWidget =>
  normalizeWidget({ title: 'Registry', source: { kind: 'gitlab.registry', params: {} }, view: 'segments', groupBy: 'image', valueField: 'size', mainField: 'image', fields: ['image', 'size', 'tag'], ...extra })!;

let root: Root | null = null;
let el: HTMLElement;

function render(w: CockpitWidget) {
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  act(() => root!.render(<SegmentsView w={w} rows={rows} lang="en" def={sourceDef('gitlab.registry')} />));
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  el.remove();
});

describe('SegmentsView', () => {
  it('splits the width by the sum and shows the main field bold', () => {
    render(widget());
    const segs = [...el.querySelectorAll<HTMLElement>('[data-segment]')];
    expect(segs.map((s) => s.style.width)).toEqual(['60%', '30%', '10%']);
    expect(segs.map((s) => s.dataset.share)).toEqual(['60.0', '30.0', '10.0']);
    expect(segs[0].querySelector('.font-semibold')?.textContent).toBe('api');
  });

  it('colors a segment by its highlight rule', () => {
    render(widget({ highlight: [{ when: { field: 'image', op: 'eq', value: 'api' }, tone: 'red', color: '#ff0000' }] }));
    const api = el.querySelector<HTMLElement>('[data-segment="api"]')!;
    expect(api.style.boxShadow).toMatch(/#ff0000|rgb\(255, 0, 0\)/);
  });

  it('lists the rows of a clicked segment', () => {
    render(widget());
    expect(el.querySelector('[data-cockpit-drill]')).toBeNull();
    act(() => el.querySelector<HTMLElement>('[data-segment="web"]')!.click());
    expect(el.querySelector('[data-cockpit-drill]')).not.toBeNull();
  });
});
