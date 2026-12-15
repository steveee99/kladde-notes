// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EMPTY_META, type CatalogNote } from '@kladde/shared';
import { useVirtualWindow } from '../src/lib/virtual';
import { NoteCollection, useNoteViewMode, type NoteViewMode } from '../src/views/NoteList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let el: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  el?.remove();
  el = null;
  localStorage.clear();
});

function makeCatalogNotes(count: number): CatalogNote[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => ({
    id: `n-${i}`,
    path: `Folder/Note ${i}.md`,
    version: 1,
    createdAt: now - i * 1000,
    updatedAt: now - i * 1000,
    deleted: false,
    access: 'owner',
    canDelete: true,
    dirty: false,
    partial: true,
    meta: { ...EMPTY_META, title: `Note ${i}`, titled: true },
  }));
}

describe('useVirtualWindow', () => {
  it('renders a bounded slice and updates on scrollToIndex', () => {
    el = document.createElement('div');
    document.body.append(el);
    let latestScrollTo: ((i: number) => void) | null = null;

    function Demo() {
      const scrollRef = useRef<HTMLDivElement>(null);
      const win = useVirtualWindow({ count: 1200, rowHeight: 32, overscan: 10, scrollRef, enabled: true });
      latestScrollTo = win.scrollToIndex;
      return (
        <div ref={scrollRef} style={{ overflowY: 'auto', height: '400px' }}>
          <ul data-start={win.start} data-end={win.end}>
            {Array.from({ length: win.end - win.start }, (_, k) => (
              <li key={win.start + k} data-idx={win.start + k}>
                Row {win.start + k}
              </li>
            ))}
          </ul>
        </div>
      );
    }

    root = createRoot(el);
    act(() => root!.render(<Demo />));

    const ul = el.querySelector('ul')!;
    const rendered = el.querySelectorAll('li').length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(60);
    expect(Number(ul.dataset.start)).toBe(0);

    act(() => latestScrollTo!(900));
    const startAfter = Number(ul.dataset.start);
    const endAfter = Number(ul.dataset.end);
    expect(startAfter).toBeLessThanOrEqual(900);
    expect(endAfter).toBeGreaterThan(900);
  });
});

describe('NoteCollection virtualization', () => {
  it.each([
    ['list', 'ul > li:not([aria-hidden])'],
    ['cards', '[role="button"]'],
    ['table', 'tbody > tr:not([aria-hidden])'],
  ] as const)('renders only visible window for 1000 notes in %s mode', (mode, selector) => {
    el = document.createElement('div');
    el.style.overflowY = 'auto';
    el.style.height = '600px';
    document.body.append(el);

    function Wrapper({ mode, items }: { mode: NoteViewMode; items: CatalogNote[] }) {
      const [cur, setCur] = useNoteViewMode();
      if (cur !== mode) setCur(mode);
      return <NoteCollection notes={items} />;
    }

    const notes = makeCatalogNotes(1000);
    root = createRoot(el);
    act(() => root!.render(<Wrapper mode={mode} items={notes} />));

    const rendered = el.querySelectorAll(selector);
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(120);
  });
});
