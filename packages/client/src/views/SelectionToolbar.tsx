import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { EditorView } from '@codemirror/view';
import { Bold, CheckSquare, Code, Heading, Link2, List } from '../lib/icons';
import { insertAtLineStart, toggleCode, toggleWrap, wrapSelection } from '../editor/Editor';
import { t, type Lang } from '../lib/i18n';

const IS_APPLE = /Mac|iPhone|iPad/.test(navigator.platform);

/** Where the bar sits: above the start of the selection, kept inside the window */
function placeOf(view: EditorView): { left: number; top: number } | null {
  if (!view.hasFocus) return null;
  const sel = view.state.selection.main;
  if (sel.empty) return null;
  const start = view.coordsAtPos(sel.from);
  const end = view.coordsAtPos(sel.to);
  if (!start || !end) return null;
  const editor = view.dom.getBoundingClientRect();
  // The middle of the selection when it is on one line, else its start
  const x = start.top === end.top ? (start.left + end.left) / 2 : start.left;
  const top = start.top - 44;
  if (start.bottom < editor.top || start.top > window.innerHeight) return null;
  return { left: Math.max(8, Math.min(x - 120, window.innerWidth - 248)), top: Math.max(8, top) };
}

/**
 * Formatting on the desktop (`nav:` screen): a small bar that appears above selected text and disappears while
 * typing, instead of a bar that always covers the bottom of the note. Phones keep the fixed bar above the keyboard.
 */
export function SelectionToolbar({ view, lang }: { view: EditorView | null; lang: Lang }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!view) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setPos(placeOf(view)));
    };
    // Typing hides the bar until the next selection with the mouse or Shift+arrows
    const onKey = (e: KeyboardEvent) => (e.shiftKey || e.key === 'Shift' ? update() : setPos(null));
    const dom = view.dom;
    const scroller = view.scrollDOM.closest('.overflow-y-auto') ?? window;
    dom.addEventListener('mouseup', update);
    dom.addEventListener('keyup', onKey);
    dom.addEventListener('focusout', update);
    scroller.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      dom.removeEventListener('mouseup', update);
      dom.removeEventListener('keyup', onKey);
      dom.removeEventListener('focusout', update);
      scroller.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [view]);

  if (!view || !pos) return null;
  const mod = IS_APPLE ? '⌘' : lang === 'en' ? 'Ctrl' : 'Strg';
  const run = (fn: () => void) => {
    fn();
    view.focus();
    setPos(placeOf(view));
  };
  const btn = (Icon: typeof Bold, title: string, fn: () => void) => (
    <button key={title} type="button" title={title} aria-label={title} className="btn-icon h-7 w-7" onMouseDown={(e) => e.preventDefault()} onClick={() => run(fn)}>
      <Icon size={16} />
    </button>
  );
  return createPortal(
    <div
      role="toolbar"
      aria-label={t('note.toolbarLabel')}
      style={{ left: pos.left, top: pos.top }}
      className="selection-toolbar no-print fixed z-40 hidden items-center gap-0.5 rounded-lg border border-line2 bg-bar p-1 text-soft nav:flex"
    >
      {btn(Bold, `${t('note.toolbarBold')} (${mod}+B)`, () => toggleWrap(view, '**'))}
      {btn(Link2, `${t('note.toolbarWiki')} (${mod}+Shift+L)`, () => wrapSelection(view, '[[', ']]'))}
      {btn(Code, `${t('note.toolbarCode')} (${mod}+Shift+M)`, () => toggleCode(view))}
      <span aria-hidden className="mx-0.5 h-5 w-px bg-line2" />
      {btn(Heading, t('note.toolbarHeading'), () => insertAtLineStart(view, '## '))}
      {btn(List, t('note.toolbarList'), () => insertAtLineStart(view, '- '))}
      {btn(CheckSquare, t('note.toolbarTask'), () => insertAtLineStart(view, '- [ ] '))}
    </div>,
    document.body
  );
}
