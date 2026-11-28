// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { formatRepeat } from '../src/editor/widgets';

describe('formatRepeat', () => {
  it('says a single step as an adverb', () => {
    expect(formatRepeat('week', 'de')).toBe('wöchentlich');
    expect(formatRepeat('täglich', 'de')).toBe('täglich');
    expect(formatRepeat('month', 'en')).toBe('monthly');
  });

  it('says several steps with "alle"/"every"', () => {
    expect(formatRepeat('3 tage', 'de')).toBe('alle 3 Tage');
    expect(formatRepeat('2 weeks', 'de')).toBe('alle 2 Wochen');
    expect(formatRepeat('3 days', 'en')).toBe('every 3 days');
  });

  it('names weekdays', () => {
    expect(formatRepeat('mo,do', 'de')).toBe('jeden Mo, Do');
    expect(formatRepeat('mo,th', 'en')).toBe('every Mon, Thu');
  });

  it('keeps unknown rules as written', () => {
    expect(formatRepeat('fortnightly', 'de')).toBe('fortnightly');
  });
});
