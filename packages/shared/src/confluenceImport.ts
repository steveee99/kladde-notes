/**
 * Confluence storage format (XHTML) → Kladde Markdown, for the two-way Confluence sync (#48). The reader is a small,
 * linear tokenizer (no regex over the whole body, no DOM), so it runs on the server and in tests alike.
 *
 * What Markdown can say (text, headings, lists, tasks, simple tables, code, callouts, links, images) becomes
 * Markdown. Anything else (mentions, status and Jira macros, inline comments, merged table cells, …) is kept as it is
 * in a ```` ```confluence ```` block: `markdownToConfluence` writes such a block back unchanged, so a round trip through
 * Kladde never drops it. Layout sections are flattened (their content stays). The output is deterministic, so the
 * Markdown of the same body is always the same text: the sync merges three versions line by line.
 */

export interface StorageNode {
  name: string;
  attrs: Record<string, string>;
  children: StorageChild[];
}
export type StorageChild = StorageNode | { text: string } | { cdata: string };

const isNode = (c: StorageChild): c is StorageNode => 'name' in c;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  bdquo: '„',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  euro: '€',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  times: '×',
  rarr: '→',
  larr: '←',
  deg: '°',
  sect: '§',
  para: '¶',
  shy: '',
  zwj: '',
  zwnj: '',
};

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const amp = text.indexOf('&', i);
    if (amp < 0) break;
    out += text.slice(i, amp);
    const semi = text.indexOf(';', amp);
    const name = semi > amp && semi - amp <= 10 ? text.slice(amp + 1, semi) : '';
    let value: string | undefined;
    if (/^#\d{1,7}$/.test(name)) value = safeCodePoint(Number(name.slice(1)));
    else if (/^#x[0-9a-f]{1,6}$/i.test(name)) value = safeCodePoint(parseInt(name.slice(2), 16));
    else if (name) value = ENTITIES[name];
    if (value === undefined) {
      out += '&';
      i = amp + 1;
    } else {
      out += value;
      i = semi + 1;
    }
  }
  return out + text.slice(i);
}

function safeCodePoint(n: number): string | undefined {
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : undefined;
}

const VOID = new Set(['br', 'hr', 'img', 'col', 'ri:attachment', 'ri:page', 'ri:url', 'ri:user', 'ri:space', 'ac:emoticon']);

/** Parses a storage body into a tree; tolerant of stray closing tags and unclosed elements */
export function parseStorage(body: string): StorageNode {
  const root: StorageNode = { name: '#root', attrs: {}, children: [] };
  const stack: StorageNode[] = [root];
  const top = () => stack[stack.length - 1];
  const pushText = (text: string) => {
    if (!text) return;
    const kids = top().children;
    const last = kids[kids.length - 1];
    if (last && 'text' in last) last.text += text;
    else kids.push({ text });
  };
  let i = 0;
  const n = body.length;
  while (i < n) {
    const lt = body.indexOf('<', i);
    if (lt < 0) {
      pushText(decodeEntities(body.slice(i)));
      break;
    }
    if (lt > i) pushText(decodeEntities(body.slice(i, lt)));
    if (body.startsWith('<![CDATA[', lt)) {
      const end = body.indexOf(']]>', lt + 9);
      const stop = end < 0 ? n : end;
      top().children.push({ cdata: body.slice(lt + 9, stop) });
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (body.startsWith('<!--', lt)) {
      const end = body.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (body[lt + 1] === '!' || body[lt + 1] === '?') {
      const end = body.indexOf('>', lt);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const tag = readTag(body, lt);
    if (!tag) {
      pushText('<');
      i = lt + 1;
      continue;
    }
    i = tag.end;
    if (tag.closing) {
      // Close up to the matching element; a stray closing tag is ignored
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === tag.name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const node: StorageNode = { name: tag.name, attrs: tag.attrs, children: [] };
    top().children.push(node);
    if (!tag.selfClosing && !VOID.has(tag.name)) stack.push(node);
  }
  return root;
}

/** One tag at `at` (which holds '<'); null when it is no tag (a lone '<' in text) */
function readTag(s: string, at: number): { name: string; attrs: Record<string, string>; closing: boolean; selfClosing: boolean; end: number } | null {
  let i = at + 1;
  const closing = s[i] === '/';
  if (closing) i++;
  const nameStart = i;
  while (i < s.length && /[A-Za-z0-9:_.-]/.test(s[i])) i++;
  if (i === nameStart) return null;
  const name = s.slice(nameStart, i).toLowerCase();
  const attrs: Record<string, string> = {};
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) return { name, attrs, closing, selfClosing: false, end: s.length };
    if (s[i] === '>') return { name, attrs, closing, selfClosing: false, end: i + 1 };
    if (s[i] === '/' && s[i + 1] === '>') return { name, attrs, closing, selfClosing: true, end: i + 2 };
    const keyStart = i;
    while (i < s.length && !/[\s=>/]/.test(s[i])) i++;
    const key = s.slice(keyStart, i).toLowerCase();
    if (!key) {
      i++;
      continue;
    }
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '=') {
      attrs[key] = '';
      continue;
    }
    i++;
    while (i < s.length && /\s/.test(s[i])) i++;
    const q = s[i];
    if (q === '"' || q === "'") {
      const end = s.indexOf(q, i + 1);
      const stop = end < 0 ? s.length : end;
      attrs[key] = decodeEntities(s.slice(i + 1, stop));
      i = stop + 1;
    } else {
      const valStart = i;
      while (i < s.length && !/[\s>]/.test(s[i])) i++;
      attrs[key] = decodeEntities(s.slice(valStart, i));
    }
  }
}

const xml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (t: string) => xml(t).replace(/"/g, '&quot;');

/** The storage XML of a node (attributes in their original order) */
export function serializeStorage(c: StorageChild): string {
  if ('text' in c) return xml(c.text);
  if ('cdata' in c) return `<![CDATA[${c.cdata}]]>`;
  const attrs = Object.entries(c.attrs)
    .map(([k, v]) => ` ${k}="${xmlAttr(v)}"`)
    .join('');
  if (!c.children.length && (VOID.has(c.name) || c.name.startsWith('ri:'))) return `<${c.name}${attrs} />`;
  return `<${c.name}${attrs}>${c.children.map(serializeStorage).join('')}</${c.name}>`;
}

/** True when the text is a balanced storage fragment (a ```confluence block is only sent back when it is) */
export function isStorageFragment(text: string): boolean {
  const stack: string[] = [];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    const tag = readTag(text, lt);
    if (!tag) return false;
    i = tag.end;
    if (text[i - 1] !== '>') return false;
    if (tag.closing) {
      if (stack.pop() !== tag.name) return false;
    } else if (!tag.selfClosing && !VOID.has(tag.name)) stack.push(tag.name);
  }
  return stack.length === 0;
}

// ------------------------------------------------------------------ to Markdown

export interface StorageToMarkdownContext {
  /** URL a page attachment is shown with in Kladde (a Kladde file or Confluence's download address) */
  attachmentUrl?: (filename: string) => string;
  /** The page's space: links to pages of other spaces keep their storage form */
  spaceKey?: string;
}

const CALLOUT_OF: Record<string, string> = { info: 'info', tip: 'tip', note: 'warning', warning: 'danger' };
const INLINE_TRANSPARENT = new Set(['span', 'u', 'sup', 'sub', 'font', 'small', 'big', 'ins', 'mark', 'cite', 'abbr', 'time', 'ac:link-body', 'ac:plain-text-link-body']);
const BLOCK_TRANSPARENT = new Set(['div', 'section', 'article', 'ac:layout', 'ac:layout-section', 'ac:layout-cell', 'tbody', 'thead', 'tfoot', 'colgroup', 'center']);
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const BLOCKS = new Set(['p', 'ul', 'ol', 'table', 'blockquote', 'pre', 'hr', 'ac:task-list', 'ac:image', ...HEADINGS, ...BLOCK_TRANSPARENT]);

/** Inline Markdown; `lossy` when something in it has no Markdown form (the block is then kept as storage XML) */
interface Inline {
  md: string;
  lossy: boolean;
}

const textOf = (c: StorageChild): string => ('text' in c ? c.text : 'cdata' in c ? c.cdata : c.children.map(textOf).join(''));

const param = (macro: StorageNode, name: string): string | undefined => {
  const p = macro.children.find((c): c is StorageNode => isNode(c) && c.name === 'ac:parameter' && c.attrs['ac:name'] === name);
  return p ? textOf(p).trim() : undefined;
};
const child = (node: StorageNode, name: string) => node.children.find((c): c is StorageNode => isNode(c) && c.name === name);

const collapse = (s: string) => s.replace(/[\t\n\r ]+/g, ' ');
/** Characters that would end a Markdown link target */
const linkTarget = (url: string) => url.replace(/[\s()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

/** Turns a Confluence storage body into Markdown */
export function confluenceToMarkdown(body: string, ctx: StorageToMarkdownContext = {}): string {
  const root = parseStorage(body);
  const attachmentUrl = (filename: string) => ctx.attachmentUrl?.(filename) ?? filename;
  const ctxSpace = ctx.spaceKey ?? '';

  const fence = (node: StorageChild): string => {
    const raw = serializeStorage(node);
    let ticks = 3;
    for (const m of raw.matchAll(/`{3,}/g)) ticks = Math.max(ticks, m[0].length + 1);
    const f = '`'.repeat(ticks);
    return `${f}confluence\n${raw}\n${f}`;
  };

  const image = (node: StorageNode): Inline => {
    const alt = (node.attrs['ac:alt'] ?? node.attrs['ac:title'] ?? '').replace(/[[\]\n]/g, ' ').trim();
    const att = child(node, 'ri:attachment');
    const url = child(node, 'ri:url');
    // An image of another page keeps its storage form
    if (att && !child(att, 'ri:page') && att.attrs['ri:filename']) return { md: `![${alt}](${linkTarget(attachmentUrl(att.attrs['ri:filename']))})`, lossy: false };
    if (url?.attrs['ri:value'] && /^https?:\/\//i.test(url.attrs['ri:value'])) return { md: `![${alt}](${linkTarget(url.attrs['ri:value'])})`, lossy: false };
    return { md: '', lossy: true };
  };

  const link = (node: StorageNode): Inline => {
    const label = collapse(textOf(child(node, 'ac:plain-text-link-body') ?? child(node, 'ac:link-body') ?? { text: '' })).trim();
    const page = child(node, 'ri:page');
    const att = child(node, 'ri:attachment');
    if (node.attrs['ac:anchor'] && !page && !att) return { md: label || node.attrs['ac:anchor'], lossy: false };
    if (page?.attrs['ri:content-title']) {
      const title = page.attrs['ri:content-title'].replace(/[[\]|\n]/g, ' ').trim();
      // A page of another space keeps its storage form, the link would lose the space
      if (page.attrs['ri:space-key'] && ctxSpace && page.attrs['ri:space-key'] !== ctxSpace) return { md: '', lossy: true };
      return { md: label && label !== title ? `[[${title}|${label.replace(/[[\]|]/g, ' ')}]]` : `[[${title}]]`, lossy: false };
    }
    if (att?.attrs['ri:filename'] && !child(att, 'ri:page')) return { md: `[${(label || att.attrs['ri:filename']).replace(/[[\]]/g, ' ')}](${linkTarget(attachmentUrl(att.attrs['ri:filename']))})`, lossy: false };
    return { md: '', lossy: true };
  };

  const inline = (nodes: StorageChild[]): Inline => {
    let md = '';
    let lossy = false;
    const add = (r: Inline) => {
      md += r.md;
      lossy ||= r.lossy;
    };
    const wrap = (mark: string, node: StorageNode) => {
      const inner = inline(node.children);
      lossy ||= inner.lossy;
      const text = inner.md;
      const trimmed = text.trim();
      if (!trimmed) return void (md += text);
      // Markers hug the text; the spaces around stay outside
      const lead = text.slice(0, text.length - text.trimStart().length);
      const tail = text.slice(text.trimEnd().length);
      md += `${lead}${mark}${trimmed.replace(/\*\*|~~|`/g, '')}${mark}${tail}`;
    };
    for (const c of nodes) {
      if ('text' in c) {
        md += collapse(c.text);
        continue;
      }
      if ('cdata' in c) {
        md += collapse(c.cdata);
        continue;
      }
      switch (c.name) {
        case 'strong':
        case 'b':
          wrap('**', c);
          break;
        case 'em':
        case 'i':
          wrap('*', c);
          break;
        case 's':
        case 'del':
        case 'strike':
          wrap('~~', c);
          break;
        case 'code':
          md += `\`${collapse(textOf(c)).replace(/`/g, "'")}\``;
          break;
        case 'br':
          md += '\n';
          break;
        case 'a': {
          const href = c.attrs.href ?? '';
          const text = collapse(textOf(c)).trim();
          if (/^(https?:|mailto:)/i.test(href)) md += text && text !== href ? `[${text.replace(/[[\]]/g, ' ')}](${linkTarget(href)})` : href;
          else md += text;
          break;
        }
        case 'ac:link':
          add(link(c));
          break;
        case 'ac:image':
          add(image(c));
          break;
        case 'ac:emoticon':
          md += c.attrs['ac:emoji-fallback'] ?? (c.attrs['ac:name'] ? `:${c.attrs['ac:name']}:` : '');
          break;
        case 'ac:placeholder':
          break;
        default:
          if (INLINE_TRANSPARENT.has(c.name)) add(inline(c.children));
          else {
            // Mentions, inline macros, comment markers, …: no Markdown form
            lossy = true;
            md += collapse(textOf(c));
          }
      }
    }
    return { md, lossy };
  };

  /** Lines of a list (with nested lists indented); null when an item holds something a Markdown list cannot */
  const list = (node: StorageNode, indent: string): string[] | null => {
    const ordered = node.name === 'ol';
    const lines: string[] = [];
    let n = 0;
    for (const item of node.children) {
      if (!isNode(item)) {
        if (textOf(item).trim()) return null;
        continue;
      }
      if (item.name !== 'li') return null;
      n++;
      const marker = ordered ? `${n}. ` : '- ';
      const own: StorageChild[] = [];
      const nested: string[] = [];
      for (const c of item.children) {
        if (isNode(c) && (c.name === 'ul' || c.name === 'ol' || c.name === 'ac:task-list')) {
          const sub = c.name === 'ac:task-list' ? tasks(c, indent + ' '.repeat(marker.length)) : list(c, indent + ' '.repeat(marker.length));
          if (!sub) return null;
          nested.push(...sub);
        } else if (isNode(c) && c.name === 'p') {
          if (own.length) own.push({ text: ' ' });
          own.push(...c.children);
        } else if (isNode(c) && BLOCKS.has(c.name) && !INLINE_TRANSPARENT.has(c.name)) return null;
        else own.push(c);
      }
      const r = inline(own);
      if (r.lossy) return null;
      lines.push(`${indent}${marker}${r.md.trim().replace(/\n/g, ' ')}`, ...nested);
    }
    return lines;
  };

  const tasks = (node: StorageNode, indent: string): string[] | null => {
    const lines: string[] = [];
    for (const t of node.children) {
      if (!isNode(t)) continue;
      if (t.name !== 'ac:task') return null;
      const done = textOf(child(t, 'ac:task-status') ?? { text: '' }).trim() === 'complete';
      const body = child(t, 'ac:task-body');
      const own: StorageChild[] = [];
      const nested: string[] = [];
      for (const c of body?.children ?? []) {
        if (isNode(c) && (c.name === 'ul' || c.name === 'ol' || c.name === 'ac:task-list')) {
          const sub = c.name === 'ac:task-list' ? tasks(c, `${indent}  `) : list(c, `${indent}  `);
          if (!sub) return null;
          nested.push(...sub);
        } else if (isNode(c) && c.name === 'p') {
          if (own.length) own.push({ text: ' ' });
          own.push(...c.children);
        } else own.push(c);
      }
      const r = inline(own);
      if (r.lossy) return null;
      lines.push(`${indent}- [${done ? 'x' : ' '}] ${r.md.trim().replace(/\n/g, ' ')}`, ...nested);
    }
    return lines;
  };

  const table = (node: StorageNode): string | null => {
    const rows: StorageNode[] = [];
    const collect = (n: StorageNode) => {
      for (const c of n.children) {
        if (!isNode(c)) continue;
        if (c.name === 'tr') rows.push(c);
        else if (c.name === 'tbody' || c.name === 'thead' || c.name === 'tfoot') collect(c);
        else if (c.name !== 'colgroup' && c.name !== 'col') rows.push({ name: '#bad', attrs: {}, children: [] });
      }
    };
    collect(node);
    if (!rows.length || rows.some((r) => r.name !== 'tr')) return null;
    const cells: string[][] = [];
    for (const r of rows) {
      const line: string[] = [];
      for (const c of r.children) {
        if (!isNode(c)) continue;
        if ((c.name !== 'td' && c.name !== 'th') || (c.attrs.colspan && c.attrs.colspan !== '1') || (c.attrs.rowspan && c.attrs.rowspan !== '1')) return null;
        const own: StorageChild[] = [];
        for (const k of c.children) {
          if (isNode(k) && k.name === 'p') {
            if (own.length) own.push({ name: 'br', attrs: {}, children: [] });
            own.push(...k.children);
          } else if (isNode(k) && BLOCKS.has(k.name)) return null;
          else own.push(k);
        }
        const v = inline(own);
        if (v.lossy) return null;
        line.push(v.md.trim().replace(/\n/g, '<br>').replace(/(\\*)\|/g, (_, bs: string) => `${bs}${bs}\\|`) || ' ');
      }
      cells.push(line);
    }
    const width = Math.max(...cells.map((r) => r.length));
    const row = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill(' ')].join(' | ')} |`;
    return [row(cells[0]), `|${' --- |'.repeat(width)}`, ...cells.slice(1).map(row)].join('\n');
  };

  const macro = (node: StorageNode): string | null => {
    const name = node.attrs['ac:name'] ?? '';
    if (name === 'code' || name === 'noformat') {
      const lang = param(node, 'language') ?? '';
      const title = param(node, 'title');
      const code = textOf(child(node, 'ac:plain-text-body') ?? { text: '' }).replace(/\n$/, '');
      let ticks = 3;
      for (const m of code.matchAll(/`{3,}/g)) ticks = Math.max(ticks, m[0].length + 1);
      const f = '`'.repeat(ticks);
      const info = `${lang === 'text' ? '' : lang}${title ? ` title="${title.replace(/"/g, "'")}"` : ''}`;
      return `${f}${info}\n${code}\n${f}`;
    }
    const callout = CALLOUT_OF[name];
    if (callout) {
      const extra = node.children.some((c) => isNode(c) && c.name === 'ac:parameter' && !['title', 'icon'].includes(c.attrs['ac:name'] ?? ''));
      const body = child(node, 'ac:rich-text-body');
      if (extra || !body) return null;
      const lines: string[] = [];
      for (const c of body.children) {
        if (!isNode(c)) {
          if (textOf(c).trim()) lines.push(collapse(textOf(c)).trim());
          continue;
        }
        if (c.name !== 'p') return null;
        const r = inline(c.children);
        if (r.lossy) return null;
        if (r.md.trim()) lines.push(...r.md.trim().split('\n'));
      }
      const title = param(node, 'title');
      return [`> [!${callout}]${title ? ` ${title}` : ''}`, ...lines.map((l) => `> ${l}`)].join('\n');
    }
    if (name === 'toc' && node.children.every((c) => !isNode(c) || c.name === 'ac:parameter')) return '[[TOC]]';
    return null;
  };

  const blocks = (nodes: StorageChild[]): string[] => {
    const out: string[] = [];
    let loose: StorageChild[] = [];
    const flush = () => {
      if (!loose.length) return;
      const r = inline(loose);
      if (r.lossy) out.push(...loose.filter(isNode).map(fence));
      else if (r.md.trim()) out.push(r.md.trim());
      loose = [];
    };
    for (const c of nodes) {
      if (!isNode(c) || (!BLOCKS.has(c.name) && c.name !== 'ac:structured-macro')) {
        loose.push(c);
        continue;
      }
      flush();
      if (BLOCK_TRANSPARENT.has(c.name)) {
        out.push(...blocks(c.children));
        continue;
      }
      let md: string | null;
      switch (c.name) {
        case 'p': {
          const r = inline(c.children);
          md = r.lossy ? null : r.md.trim();
          if (md === '') continue;
          break;
        }
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
        case 'h5':
        case 'h6': {
          const r = inline(c.children);
          const text = r.md.replace(/\s+/g, ' ').trim();
          md = r.lossy ? null : text ? `${'#'.repeat(Number(c.name[1]))} ${text}` : '';
          if (md === '') continue;
          break;
        }
        case 'ul':
        case 'ol':
          md = list(c, '')?.join('\n') ?? null;
          break;
        case 'ac:task-list':
          md = tasks(c, '')?.join('\n') ?? null;
          break;
        case 'table':
          md = table(c);
          break;
        case 'blockquote': {
          const inner = blocks(c.children);
          md = inner.some((b) => b.startsWith('```')) ? null : inner.flatMap((b) => b.split('\n')).map((l) => (l ? `> ${l}` : '>')).join('\n');
          break;
        }
        case 'pre':
          md = `\`\`\`\n${textOf(c).replace(/\n$/, '')}\n\`\`\``;
          if (textOf(c).includes('```')) md = null;
          break;
        case 'hr':
          md = '---';
          break;
        case 'ac:image': {
          const r = image(c);
          md = r.lossy ? null : r.md;
          break;
        }
        default:
          md = macro(c);
      }
      out.push(md ?? fence(c));
    }
    flush();
    return out;
  };

  return blocks(root.children).join('\n\n') + '\n';
}
