import { describe, expect, it } from 'vitest';
import { cockpitPlaceholders, insertPlaceholder, matchPlaceholders, placeholderAt } from '../src/lib/placeholderComplete';

describe('placeholder completion', () => {
  it('finds an unclosed {{ before the caret', () => {
    expect(placeholderAt('group/{{re', 10)).toEqual({ from: 6, query: 're' });
    expect(placeholderAt('{{', 2)).toEqual({ from: 0, query: '' });
    expect(placeholderAt('{{var:repo}} x', 14)).toBeNull();
    expect(placeholderAt('plain', 5)).toBeNull();
  });

  it('suggests variables, note properties and me', () => {
    const all = cockpitPlaceholders({ repo: 'a', team: '', 'this.jira': 'X-1' });
    expect(all).toEqual(['var:repo', 'var:team', 'this.jira', 'me']);
    expect(matchPlaceholders(all, 're')).toEqual(['var:repo']);
    expect(matchPlaceholders(all, 'var:t')).toEqual(['var:team']);
    expect(matchPlaceholders(all, '')).toEqual(all);
  });

  it('inserts the chosen placeholder and takes over a closing }} after the caret', () => {
    expect(insertPlaceholder('a/{{re', { from: 2, query: 're' }, 6, 'var:repo')).toEqual({ text: 'a/{{var:repo}}', caret: 14 });
    expect(insertPlaceholder('{{re}}/x', { from: 0, query: 're' }, 4, 'var:repo')).toEqual({ text: '{{var:repo}}/x', caret: 12 });
  });
});
