/**
 * Completion of `{{…}}` placeholders in plain text fields (cockpit parameters, filters, action URLs).
 * Pure helpers: what is typed at the caret, which suggestions fit, and the text after picking one.
 */

export interface PlaceholderQuery {
  /** Index of the opening `{{` */
  from: number;
  /** What is typed after `{{` up to the caret */
  query: string;
}

/** The unclosed `{{` before the caret, if the caret is inside one */
export function placeholderAt(text: string, caret: number): PlaceholderQuery | null {
  const before = text.slice(0, caret);
  const from = before.lastIndexOf('{{');
  if (from === -1) return null;
  const query = before.slice(from + 2);
  if (query.includes('}') || query.includes('{') || query.length > 60 || /\s{2,}|\n/.test(query)) return null;
  return { from, query };
}

/** The suggestions that fit what is typed: those that start with it first, then those that contain it */
export function matchPlaceholders(suggestions: readonly string[], query: string, max = 8): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return suggestions.slice(0, max);
  const name = (s: string) => s.replace(/^(var:|this\.)/, '').toLowerCase();
  const starts = suggestions.filter((s) => s.toLowerCase().startsWith(q) || name(s).startsWith(q));
  const contains = suggestions.filter((s) => !starts.includes(s) && s.toLowerCase().includes(q));
  return [...starts, ...contains].slice(0, max);
}

/** The text with the typed placeholder replaced by `{{pick}}` (a `}}` right after the caret is taken over) and the new caret */
export function insertPlaceholder(text: string, at: PlaceholderQuery, caret: number, pick: string): { text: string; caret: number } {
  let end = caret;
  const rest = text.slice(caret);
  const close = /^[^{}\s]*\}\}/.exec(rest);
  if (close) end += close[0].length;
  const inserted = `{{${pick}}}`;
  return { text: text.slice(0, at.from) + inserted + text.slice(end), caret: at.from + inserted.length };
}

/** Suggestions for a widget from the variables it sees: `var:name` for variables, `this.key` for note properties, and `me` */
export function cockpitPlaceholders(vars: Record<string, string> | readonly string[]): string[] {
  const names = Array.isArray(vars) ? vars : Object.keys(vars);
  const own = names.filter((k) => k && !k.startsWith('this.')).map((k) => `var:${k}`);
  const props = names.filter((k) => k.startsWith('this.') && k.length > 5);
  return [...new Set([...own.sort(), ...props.sort(), 'me'])];
}
