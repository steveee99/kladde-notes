import { describe, expect, it } from 'vitest';
import { confluenceToMarkdown, isStorageFragment, markdownToConfluence, parseStorage, serializeStorage } from '../src';

const md = (body: string, spaceKey = 'DOC') => confluenceToMarkdown(body, { spaceKey, attachmentUrl: (f) => `https://wiki.example/download/attachments/1/${f}` });

describe('Confluence storage to Markdown', () => {
  it('turns text, headings, marks, links and breaks into Markdown', () => {
    const out = md('<h2>Plan &amp; Ziele</h2><p>Das ist <strong>wichtig</strong>, <em>bald</em> und <code>x &lt; y</code>.<br />Zweite Zeile mit <a href="https://a.example/x">Link</a>.</p><p><ac:link><ri:page ri:content-title="Andere Seite" /><ac:plain-text-link-body><![CDATA[dort]]></ac:plain-text-link-body></ac:link></p><hr />');
    expect(out).toBe('## Plan & Ziele\n\nDas ist **wichtig**, *bald* und `x < y`.\nZweite Zeile mit [Link](https://a.example/x).\n\n[[Andere Seite|dort]]\n\n---\n');
  });

  it('reads nested lists, tasks, tables, code and panels', () => {
    const out = md(
      '<ul><li>eins<ul><li>tief</li></ul></li><li><p>zwei</p></li></ul><ol><li>a</li><li>b</li></ol>' +
        '<ac:task-list><ac:task><ac:task-status>complete</ac:task-status><ac:task-body>fertig</ac:task-body></ac:task><ac:task><ac:task-status>incomplete</ac:task-status><ac:task-body>offen</ac:task-body></ac:task></ac:task-list>' +
        '<table><tbody><tr><th>A</th><th>B</th></tr><tr><td><p>1|2</p></td><td>x</td></tr></tbody></table>' +
        '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">js</ac:parameter><ac:plain-text-body><![CDATA[let a = 1;\n```]]></ac:plain-text-body></ac:structured-macro>' +
        '<ac:structured-macro ac:name="warning"><ac:parameter ac:name="title">Achtung</ac:parameter><ac:rich-text-body><p>heiß</p></ac:rich-text-body></ac:structured-macro>'
    );
    expect(out).toBe(
      [
        '- eins\n  - tief\n- zwei',
        '1. a\n2. b',
        '- [x] fertig\n- [ ] offen',
        '| A | B |\n| --- | --- |\n| 1\\|2 | x |',
        '````js\nlet a = 1;\n```\n````',
        '> [!danger] Achtung\n> heiß',
      ].join('\n\n') + '\n'
    );
  });

  it('keeps a backslash before a pipe in a table cell from swallowing the escape', () => {
    const md = confluenceToMarkdown('<table><tbody><tr><th>A</th></tr><tr><td>a\\|b</td></tr></tbody></table>');
    expect(md).toContain('| a\\\\\\|b |');
  });

  it('keeps what Markdown cannot say as a confluence block, which goes back unchanged', () => {
    const mention = '<p>Hallo <ac:link><ri:user ri:account-id="abc" /></ac:link>, siehe <ac:structured-macro ac:name="status"><ac:parameter ac:name="title">OK</ac:parameter></ac:structured-macro></p>';
    const out = md(`<p>vorher</p>${mention}<p>nachher</p>`);
    expect(out).toContain('```confluence\n');
    const page = markdownToConfluence('N/Seite.md', out);
    expect(page.body).toContain('<ri:user ri:account-id="abc" />');
    expect(page.body).toContain('<ac:parameter ac:name="title">OK</ac:parameter>');
    // A block that was edited into something unbalanced goes back as code instead
    expect(markdownToConfluence('N/S.md', '```confluence\n<p>offen\n```').body).toContain('ac:name="code"');
  });

  it('round-trips a page Kladde wrote without changing the Markdown', () => {
    const note = '# Seite\n\nText mit **fett** und [[Ziel]].\n\n- a\n  - b\n- [ ] Aufgabe\n\n| X | Y |\n| --- | --- |\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\n\n> [!tip] Hinweis\n> gut\n';
    const once = md(markdownToConfluence('N/Seite.md', note, { linkTitle: (t) => t, spaceKey: 'DOC' }).body);
    const twice = md(markdownToConfluence('N/Seite.md', once, { linkTitle: (t) => t, spaceKey: 'DOC' }).body);
    expect(twice).toBe(once);
    expect(once).toContain('[[Ziel]]');
    expect(once).toContain('- [ ] Aufgabe');
  });

  it('shows attachments through the given address and writes them back as attachments of the page', () => {
    const out = md('<p><ac:image ac:alt="Bild"><ri:attachment ri:filename="a b.png" /></ac:image></p>');
    expect(out).toBe('![Bild](https://wiki.example/download/attachments/1/a%20b.png)\n');
    const back = markdownToConfluence('N/S.md', out, { pageAttachment: (u) => (u.startsWith('https://wiki.example/download/attachments/1/') ? decodeURIComponent(u.split('/').pop()!) : null) });
    expect(back.body).toContain('<ri:attachment ri:filename="a b.png" />');
  });

  it('flattens layouts and links to other spaces stay storage', () => {
    const out = md('<ac:layout><ac:layout-section ac:type="two_equal"><ac:layout-cell><p>links</p></ac:layout-cell><ac:layout-cell><p><ac:link><ri:page ri:space-key="OTHER" ri:content-title="X" /></ac:link></p></ac:layout-cell></ac:layout-section></ac:layout>');
    expect(out.startsWith('links\n\n```confluence\n')).toBe(true);
  });

  it('parses sloppy input linearly and checks fragments', () => {
    const big = '<p>' + 'a<b>'.repeat(20_000);
    const t = Date.now();
    parseStorage(big);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(serializeStorage(parseStorage('<p a="x&quot;">1 &lt; 2</p>').children[0])).toBe('<p a="x&quot;">1 &lt; 2</p>');
    expect(isStorageFragment('<p>a<br/></p><ac:x><![CDATA[<y>]]></ac:x>')).toBe(true);
    expect(isStorageFragment('<p><b>a</p></b>')).toBe(false);
    expect(md('</p>stray &unknown; &#x1F600;')).toBe('stray &unknown; 😀\n');
  });
});
