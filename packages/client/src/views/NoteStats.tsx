import { useMemo } from 'react';
import type { EditorView } from '@codemirror/view';
import { countWords, writingStats } from '@kladde/shared';
import { t, type Lang } from '../lib/i18n';

/**
 * Words and reading time of the note (the character count in the tooltip; frontmatter and code blocks are not
 * counted), right of the breadcrumb on the desktop and under the title on phones; with a selection also its word count. `tick` changes whenever the editor's text or
 * selection changed, so the numbers follow typing before the note is saved.
 */
export function NoteStats({ content, view, tick, lang }: { content: string; view: EditorView | null; tick: number; lang: Lang }) {
  const { stats, selected } = useMemo(() => {
    const text = view ? view.state.doc.toString() : content;
    const sel = view ? view.state.selection.ranges.filter((r) => !r.empty).map((r) => view.state.sliceDoc(r.from, r.to)) : [];
    return { stats: writingStats(text), selected: sel.length ? countWords(sel.join('\n')) : null };
    // `tick` stands for changes inside `view`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, view, tick]);
  const fmt = (n: number) => n.toLocaleString(lang === 'en' ? 'en-US' : 'de-DE');
  // Words and reading time on the line; the character count in the tooltip
  const parts = [t(stats.words === 1 ? 'stats.word' : 'stats.words', { n: fmt(stats.words) })];
  if (stats.minutes) parts.push(t('stats.readingTime', { n: fmt(stats.minutes) }));
  const chars = t(stats.chars === 1 ? 'stats.char' : 'stats.chars', { n: fmt(stats.chars) });
  return (
    <div role="status" aria-live="off" title={[...parts, chars].join(' · ')} className="note-stats flex min-w-0 items-center gap-2 font-mono text-[11px] tabular-nums text-muted">
      {selected !== null && (
        <span className="pill shrink-0 bg-acc-bg text-acc-hi">
          {t(selected === 1 ? 'stats.selectedOne' : 'stats.selected', { n: fmt(selected) })}
        </span>
      )}
      <span className="truncate">{parts.join(' · ')}</span>
    </div>
  );
}
