import { describe, expect, it } from 'vitest';
import { buildAhoCorasick, findAhoCorasickMatches, linkAllMentions } from '../src/index.js';

describe('Aho-Corasick auto-link matcher', () => {
  it('matches case-insensitively with Unicode word boundaries and excludes self', () => {
    const ac = buildAhoCorasick([
      { noteId: 'n1', name: 'Apollo', target: 'Apollo' },
      { noteId: 'n2', name: 'Apollo Launch', target: 'Apollo Launch' },
      { noteId: 'n3', name: 'Büro', target: 'Büro' },
    ]);

    const text = 'Visit Apollo and apollo launch at the Büro. Ignore Apollogetic, #Apollo, [[Apollo]], /Apollo.';
    const matches = findAhoCorasickMatches(ac, text);
    expect(matches.map((m) => ({ text: text.slice(m.from, m.to), target: m.target }))).toEqual([
      { text: 'Apollo', target: 'Apollo' },
      { text: 'apollo launch', target: 'Apollo Launch' },
      { text: 'Büro', target: 'Büro' },
    ]);

    const selfExcluded = findAhoCorasickMatches(ac, text, 'n1');
    expect(selfExcluded.map((m) => m.target)).toEqual(['Apollo Launch', 'Büro']);
  });

  it('matches the same plain mentions as linkAllMentions', () => {
    const targets = [
      { noteId: '1', name: 'Project Alpha', target: 'Project Alpha' },
      { noteId: '2', name: 'Alpha', target: 'Alpha' },
      { noteId: '3', name: 'Kladde', target: 'Kladde' },
    ];
    const ac = buildAhoCorasick(targets);
    const body = 'We discussed Project Alpha and Alpha inside Kladde today.';
    const matches = findAhoCorasickMatches(ac, body);

    let rebuilt = '';
    let last = 0;
    for (const m of matches) {
      rebuilt += body.slice(last, m.from);
      const orig = body.slice(m.from, m.to);
      rebuilt += orig === m.target ? `[[${m.target}]]` : `[[${m.target}|${orig}]]`;
      last = m.to;
    }
    rebuilt += body.slice(last);

    expect(rebuilt).toBe(linkAllMentions(body, targets));
  });
});
