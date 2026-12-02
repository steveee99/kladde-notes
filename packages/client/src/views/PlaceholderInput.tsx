import { useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { insertPlaceholder, matchPlaceholders, placeholderAt, type PlaceholderQuery } from '../lib/placeholderComplete';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string;
  onValue: (value: string) => void;
  /** Inner texts of the placeholders offered after `{{` (`var:repo`, `this.jira`, `me`); none: a plain field */
  suggestions?: readonly string[];
  /** Classes of the wrapper (its size in a flex row); the field fills it */
  wrapperClassName?: string;
};

/**
 * A text field that offers placeholders as soon as `{{` is typed: arrow keys choose, Enter or Tab inserts
 * `{{name}}`, Escape closes the list.
 */
export function PlaceholderInput({ value, onValue, suggestions, className = '', wrapperClassName = '', onKeyDown, onBlur, ...rest }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [at, setAt] = useState<PlaceholderQuery | null>(null);
  const [active, setActive] = useState(0);
  const caretAfter = useRef<number | null>(null);
  const hits = at && suggestions?.length ? matchPlaceholders(suggestions, at.query) : [];
  const open = hits.length > 0;

  useLayoutEffect(() => {
    if (caretAfter.current === null || !input.current) return;
    input.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  }, [value]);

  // In a scrolling sheet the list may open below the fold: bring it into view once
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (open) list.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);

  const look = (el: HTMLInputElement) => {
    const next = placeholderAt(el.value, el.selectionStart ?? el.value.length);
    setAt(next);
    if (next?.query !== at?.query) setActive(0);
  };

  const pick = (s: string) => {
    if (!at || !input.current) return;
    const done = insertPlaceholder(value, at, input.current.selectionStart ?? value.length, s);
    caretAfter.current = done.caret;
    setAt(null);
    onValue(done.text);
  };

  return (
    <span className={`relative block min-w-0 ${wrapperClassName}`}>
      <input
        {...rest}
        ref={input}
        className={`${className} w-full`}
        value={value}
        autoComplete="off"
        // Stays a textbox (aria-autocomplete would make it a combobox); the list is announced through the active option
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onChange={(e) => {
          onValue(e.target.value);
          look(e.target);
        }}
        onSelect={(e) => look(e.currentTarget)}
        onBlur={(e) => {
          setAt(null);
          onBlur?.(e);
        }}
        onKeyDown={(e) => {
          if (open) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pick(hits[active] ?? hits[0]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setAt(null);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {open && (
        <ul ref={list} id={`${id}-list`} role="listbox" aria-label={rest['aria-label']} className="absolute left-0 top-full z-30 mt-1 max-h-60 min-w-full overflow-y-auto rounded-lg border border-line2 bg-raised p-1 shadow-elevation-2" data-placeholder-list>
          {hits.map((s, i) => (
            <li
              key={s}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 font-mono text-body-s ${i === active ? 'bg-line text-text' : 'text-body hover:bg-line/60'}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
              onMouseEnter={() => setActive(i)}
            >
              {`{{${s}}}`}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
