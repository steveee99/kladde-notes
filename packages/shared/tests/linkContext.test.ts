import { describe, expect, it } from 'vitest';
import { linkContext } from '../src/markdown';
import { projectsOf } from '../src/review';

describe('linkContext', () => {
  it('returns the line that links to the note, as plain text', () => {
    const content = '---\ntags: x\n---\n# Release\n\nIntro without link.\n- Vor dem Release muss [[Sync-Protokoll v3|das Protokoll]] stehen.';
    expect(linkContext(content, ['Sync-Protokoll v3'])).toBe('Vor dem Release muss das Protokoll stehen.');
  });

  it('matches targets case-insensitively and with a heading', () => {
    expect(linkContext('Siehe [[sync-protokoll v3#Fehlerfälle]].', ['Sync-Protokoll v3'])).toBe('Siehe sync-protokoll v3.');
  });

  it('returns null without a link to the targets', () => {
    expect(linkContext('Nur [[Andere Notiz]] hier.', ['Sync-Protokoll v3'])).toBeNull();
    expect(linkContext('Sync-Protokoll v3 als Text.', ['Sync-Protokoll v3'])).toBeNull();
    expect(linkContext('[[X]]', [])).toBeNull();
  });

  it('cuts long lines around the link', () => {
    const long = `${'a '.repeat(100)}[[Ziel]] ${'b '.repeat(100)}`;
    const text = linkContext(long, ['Ziel'], 40)!;
    expect(text).toContain('Ziel');
    expect(text.startsWith('… ')).toBe(true);
    expect(text.endsWith(' …')).toBe(true);
    expect(text.length).toBeLessThanOrEqual(46);
  });
});

describe('projectsOf progress', () => {
  it('counts done and open tasks of a project note', () => {
    const notes = [{ id: 'p', path: '1 Projekte/Umzug.md', content: '- [x] Kartons\n- [ ] Möbel\n- [ ] Schlüssel', updatedAt: 1 }];
    const [p] = projectsOf(notes);
    expect(p.openTasks).toBe(2);
    expect(p.doneTasks).toBe(1);
  });
});
