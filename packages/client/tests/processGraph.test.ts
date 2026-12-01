import { describe, expect, it } from 'vitest';
import { wrapLines } from '../src/views/ProcessGraph';

describe('process graph titles', () => {
  it('keeps short titles on one line', () => {
    expect(wrapLines('Test', 20)).toEqual(['Test']);
  });

  it('wraps long titles onto two lines at word boundaries', () => {
    expect(wrapLines('Fachliche Abnahme durch den Kunden', 20)).toEqual(['Fachliche Abnahme', 'durch den Kunden']);
  });

  it('ends the last line with an ellipsis when text is left over', () => {
    const lines = wrapLines('Implementierung und Code Review mit zwei Freigaben im Team', 20);
    expect(lines).toHaveLength(2);
    expect(lines[1].endsWith('…')).toBe(true);
    expect(lines.every((l) => l.length <= 20)).toBe(true);
  });

  it('splits words longer than a line', () => {
    expect(wrapLines('Donaudampfschifffahrtsgesellschaft', 12)).toEqual(['Donaudampfsc', 'hifffahrtsg…']);
  });
});
