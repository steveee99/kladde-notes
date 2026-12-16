import type { AutoLinkMatch } from './types.js';

export interface AutoLinkCandidate {
  noteId?: string;
  name: string;
  target: string;
}

interface PatternEntry {
  noteId?: string;
  len: number;
  target: string;
}

export interface AhoCorasickAutomaton {
  children: Map<number, number>[];
  fail: Int32Array;
  output: Int32Array;
  dict: Int32Array;
  patterns: PatternEntry[];
}

const BOUNDARY_PREV = /[\p{L}\p{N}\[#@/]/u;
const BOUNDARY_NEXT = /[\p{L}\p{N}\]]/u;

function prevCharAt(text: string, idx: number): string {
  if (idx <= 0) return '';
  const code = text.charCodeAt(idx - 1);
  if (code >= 0xdc00 && code <= 0xdfff && idx >= 2) {
    return text.slice(idx - 2, idx);
  }
  return text[idx - 1];
}

function nextCharAt(text: string, idx: number): string {
  if (idx >= text.length) return '';
  const code = text.charCodeAt(idx);
  if (code >= 0xd800 && code <= 0xdbff && idx + 1 < text.length) {
    return text.slice(idx, idx + 2);
  }
  return text[idx];
}

/**
 * Builds a case-insensitive Aho-Corasick automaton over auto-link candidates.
 * Deduplicates by lowercased candidate name (first entry wins).
 */
export function buildAhoCorasick(candidates: readonly AutoLinkCandidate[]): AhoCorasickAutomaton {
  const children: Map<number, number>[] = [new Map()];
  const outList: number[] = [-1];
  const patterns: PatternEntry[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const trimmed = c.name.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const patIdx = patterns.length;
    patterns.push({ noteId: c.noteId, len: key.length, target: c.target });

    let node = 0;
    for (let j = 0; j < key.length; j++) {
      const ch = key.charCodeAt(j);
      let next = children[node].get(ch);
      if (next === undefined) {
        next = children.length;
        children[node].set(ch, next);
        children.push(new Map());
        outList.push(-1);
      }
      node = next;
    }
    outList[node] = patIdx;
  }

  const size = children.length;
  const fail = new Int32Array(size);
  const dict = new Int32Array(size).fill(-1);
  const output = Int32Array.from(outList);

  const queue: number[] = [];
  for (const [, child] of children[0]) {
    fail[child] = 0;
    queue.push(child);
  }

  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    for (const [ch, next] of children[curr]) {
      let f = fail[curr];
      while (f !== 0 && !children[f].has(ch)) {
        f = fail[f];
      }
      const fNext = children[f].get(ch) ?? 0;
      fail[next] = fNext;
      dict[next] = output[fNext] !== -1 ? fNext : dict[fNext];
      queue.push(next);
    }
  }

  return { children, fail, output, dict, patterns };
}

function buildLowerMap(text: string): { lower: string; toOrig: Int32Array | null } {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return { lower, toOrig: null };
  const toOrig = new Int32Array(lower.length + 1);
  let li = 0;
  let oi = 0;
  while (oi < text.length) {
    const cp = text.codePointAt(oi)!;
    const charLen = cp > 0xffff ? 2 : 1;
    const low = text.slice(oi, oi + charLen).toLowerCase();
    for (let k = 0; k < low.length && li < lower.length; k++) {
      toOrig[li++] = oi;
    }
    oi += charLen;
  }
  toOrig[lower.length] = text.length;
  return { lower, toOrig };
}

/**
 * Finds non-overlapping, word-boundary-checked auto-link matches in `text`.
 * Resolves overlaps leftmost-then-longest.
 */
export function findAhoCorasickMatches(
  automaton: AhoCorasickAutomaton,
  text: string,
  excludeNoteId?: string
): AutoLinkMatch[] {
  if (!automaton.patterns.length || !text) return [];

  const { children, fail, output, dict, patterns } = automaton;
  const { lower, toOrig } = buildLowerMap(text);
  const raw: AutoLinkMatch[] = [];

  let node = 0;
  for (let i = 0; i < lower.length; i++) {
    const ch = lower.charCodeAt(i);
    while (node !== 0 && !children[node].has(ch)) {
      node = fail[node];
    }
    node = children[node].get(ch) ?? 0;

    let d = output[node] !== -1 ? node : dict[node];
    while (d !== -1) {
      const pat = patterns[output[d]];
      if (!excludeNoteId || pat.noteId !== excludeNoteId) {
        const lFrom = i - pat.len + 1;
        const lTo = i + 1;
        const from = toOrig ? toOrig[lFrom] : lFrom;
        const to = toOrig ? toOrig[lTo] : lTo;
        const prev = prevCharAt(text, from);
        const next = nextCharAt(text, to);
        if ((!prev || !BOUNDARY_PREV.test(prev)) && (!next || !BOUNDARY_NEXT.test(next))) {
          raw.push({ from, to, target: pat.target });
        }
      }
      d = dict[d];
    }
  }

  if (raw.length <= 1) return raw;

  raw.sort((a, b) => (a.from !== b.from ? a.from - b.from : b.to - a.to));
  const merged: AutoLinkMatch[] = [];
  let lastEnd = -1;
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i];
    if (m.from >= lastEnd) {
      merged.push(m);
      lastEnd = m.to;
    }
  }
  return merged;
}
