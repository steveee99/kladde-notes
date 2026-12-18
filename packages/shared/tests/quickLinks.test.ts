import { describe, expect, it } from 'vitest';
import { normalizeQuickLinks, quickLinkUrl } from '../src/quickLinks';

describe('quick links', () => {
  it('accepts app routes and absolute web URLs', () => {
    for (const href of ['/tasks', '/f/Team%2FDocs', '/search?saved=abc', '/cockpit/a?tv=1', 'https://example.org/a#b', 'http://example.org']) {
      expect(quickLinkUrl(href)).toBe(href);
    }
  });

  it('rejects unsafe or ambiguous URLs', () => {
    for (const href of ['javascript:alert(1)', 'java\tscript:alert(1)', 'mailto:a@example.org', '//example.org', '/\\example.org', '/a/..//example.org', 'https:example.org', 'https:///example.org', '/n/%zz', 'example.org']) {
      expect(quickLinkUrl(href)).toBeNull();
    }
  });

  it('keeps normalized links in order and removes invalid or duplicate records', () => {
    const link = { id: 'team', label: 'Team', href: '/g/id', icon: 'Users' };
    expect(normalizeQuickLinks([
      { ...link, label: ' Team ' },
      { ...link, label: 'Duplicate' },
      { ...link, id: 'invalid:url' },
      { ...link, id: 'unsafe', href: '//example.org' },
      { id: 'b', label: 'Board', href: 'https://example.org', icon: '<svg>' },
    ])).toEqual([link, { id: 'b', label: 'Board', href: 'https://example.org' }]);
  });
});
