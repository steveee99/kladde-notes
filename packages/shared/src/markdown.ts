/** Lightweight metadata extraction, used for the note list, search, backlinks and queries */

export interface NoteMeta {
  title: string;
  folder: string;
  tags: string[];
  links: string[];
  frontmatter: Record<string, string>;
}

export function splitPath(path: string): { folder: string; name: string } {
  const i = path.lastIndexOf('/');
  const file = i === -1 ? path : path.slice(i + 1);
  return { folder: i === -1 ? '' : path.slice(0, i), name: file.replace(/\.md$/i, '') };
}

export function joinPath(folder: string, name: string): string {
  const clean = name.replace(/[\\/]/g, '-').trim() || 'Unbenannt';
  return `${folder ? `${folder}/` : ''}${clean}.md`;
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

export function parseFrontmatter(content: string): { data: Record<string, string>; body: string } {
  const m = FRONTMATTER.exec(content);
  if (!m) return { data: {}, body: content };
  const data: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    // The value is trimmed in code: `:\s*(.*)$` lets both parts match the same spaces (quadratic backtracking)
    const kv = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (kv) data[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, '').trim();
  }
  return { data, body: content.slice(m[0].length) };
}

/** Strips fenced code so tags and links inside code are not counted */
function withoutCode(text: string): string {
  return text.replace(/```[\s\S]*?(```|$)/g, '').replace(/`[^`\n]*`/g, '');
}

export function extractMeta(path: string, content: string): NoteMeta {
  const { folder, name } = splitPath(path);
  const { data, body } = parseFrontmatter(content);
  const prose = withoutCode(body);
  const tags = new Set<string>();
  for (const m of prose.matchAll(/(^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
    if (!/^\d+$/.test(m[2])) tags.add(m[2].toLowerCase());
  }
  for (const t of (data.tags ?? '').replace(/[[\]]/g, '').split(',')) {
    if (t.trim()) tags.add(t.trim().replace(/^#/, '').toLowerCase());
  }
  const links = new Set<string>();
  // Links in the frontmatter count too (a ticket's `milestone`, `parent`, `docs`, `blocks`; a memory note's `sources`)
  const head = content.slice(0, content.length - body.length);
  for (const text of [head, prose]) for (const m of text.matchAll(/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g)) links.add(m[1].trim());
  return { title: data.title || name, folder, tags: [...tags], links: [...links], frontmatter: data };
}

/**
 * The wikilinks of one line, found by hand in one pass (no backtracking regex on untrusted text): their targets and
 * the line with every link replaced by what a reader sees (the alias, else the target without its heading anchor).
 */
function plainLinks(line: string): { text: string; targets: string[] } {
  const targets: string[] = [];
  let text = '';
  let from = 0;
  for (;;) {
    const open = line.indexOf('[[', from);
    if (open < 0) break;
    const close = line.indexOf(']]', open + 2);
    if (close < 0) break;
    const inner = line.slice(open + 2, close);
    // A "[" inside means the link starts later ("[[a [[b]]"): keep the text and look again from there
    const nested = inner.lastIndexOf('[[');
    if (nested >= 0) {
      text += line.slice(from, open + 2 + nested);
      from = open + 2 + nested;
      continue;
    }
    const bar = inner.indexOf('|');
    const ref = bar < 0 ? inner : inner.slice(0, bar);
    const hash = ref.indexOf('#');
    const target = (hash < 0 ? ref : ref.slice(0, hash)).trim();
    if (target) targets.push(target);
    text += line.slice(from, open) + (bar >= 0 ? inner.slice(bar + 1) : target);
    from = close + 2;
  }
  return { text: text + line.slice(from), targets };
}

/** Markdown links `[text](url)` → text, images dropped; by hand in one pass like `plainLinks` */
function plainMarkdownLinks(line: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const open = line.indexOf('[', from);
    if (open < 0) break;
    const mid = line.indexOf('](', open + 1);
    if (mid < 0) break;
    const end = line.indexOf(')', mid + 2);
    if (end < 0) break;
    const label = line.slice(open + 1, mid);
    // Another "[" before "](" starts the link later: keep the text up to it
    const later = label.lastIndexOf('[');
    if (later >= 0) {
      out += line.slice(from, open + 1 + later);
      from = open + 1 + later;
      continue;
    }
    const image = open > 0 && line[open - 1] === '!';
    out += line.slice(from, image ? open - 1 : open) + (image ? '' : label);
    from = end + 1;
  }
  return out + line.slice(from);
}

/** One line of Markdown as a reader sees it: no list, task or heading marker, no task metadata, no inline marks */
function plainLine(line: string): string {
  return plainMarkdownLinks(line)
    .replace(/^#+[ \t]*/, '')
    .replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+(?:\[[ xXoOhH]\][ \t]+)?/, '')
    .replace(/(?:📅 ?|\bdue:)\d{4}-\d{2}-\d{2}|(?:🔁 ?|\bevery:)\S+|✅ ?\d{4}-\d{2}-\d{2}/g, '')
    .replace(/[*_`>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The line of `content` that links to one of `targets` (`[[Target]]`, `[[Target|alias]]`, `[[Target#heading]]`), as
 * plain text with the link in the middle of at most `length` characters; null when no line links there. Backlink
 * lists show it instead of the start of the note, so one sees why the note links here.
 */
export function linkContext(content: string, targets: string[], length = 120): string | null {
  const names = targets.map((n) => n.trim().toLowerCase()).filter(Boolean);
  if (!names.length) return null;
  const { body } = parseFrontmatter(content);
  for (const line of body.split('\n')) {
    const { text: plain, targets: linked } = plainLinks(line);
    if (!linked.some((target) => names.includes(target.toLowerCase()))) continue;
    const text = plainLine(plain);
    if (!text) continue;
    if (text.length <= length) return text;
    // Center the window on the first link target that appears in the plain text
    const lower = text.toLowerCase();
    const at = Math.max(0, ...names.map((n) => lower.indexOf(n)).filter((i) => i >= 0).slice(0, 1));
    const start = Math.max(0, Math.min(at - Math.floor(length / 3), text.length - length));
    return `${start > 0 ? '… ' : ''}${text.slice(start, start + length).trim()}${start + length < text.length ? ' …' : ''}`;
  }
  return null;
}

/** First lines of text without markup, for list previews */
export function excerpt(content: string, length = 140): string {
  const { body } = parseFrontmatter(content);
  return body
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    // The table-of-contents marker and table separator rows carry no text
    .replace(/^[ \t]*(?:##TOC##|\[\[TOC\]\])[ \t]*$/gim, '')
    .replace(/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/gm, '')
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xXoOhH]\]\s+)?/gm, '')
    .replace(/(?:📅\s*|\bdue:)\d{4}-\d{2}-\d{2}|(?:🔁\s*|\bevery:)\S+|✅\s*\d{4}-\d{2}-\d{2}/g, '')
    .replace(/[*_`>~]|!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]*)(\|([^\]]*))?\]\]/g, (_, a, __, b) => b || a)
    // Table cells: the pipes go, the cell text stays (after wikilinks, whose alias also uses "|")
    .replace(/[ \t]*\|[ \t]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, length);
}

/**
 * Sets (or with null removes) frontmatter keys, creating the block if needed.
 * Values are written as plain `key: value` lines, other lines stay untouched.
 */
export function setFrontmatter(content: string, updates: Record<string, string | null>): string {
  const m = FRONTMATTER.exec(content);
  const lines = m ? m[1].split('\n') : [];
  const body = m ? content.slice(m[0].length) : content;
  for (const [key, value] of Object.entries(updates)) {
    const prefix = `${key}:`.toLowerCase();
    const i = lines.findIndex((l) => l.slice(0, prefix.length).toLowerCase() === prefix);
    if (value === null) {
      if (i >= 0) lines.splice(i, 1);
    } else if (i >= 0) lines[i] = `${key}: ${value}`;
    else lines.push(`${key}: ${value}`);
  }
  if (!lines.length) return body;
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

/** Runs `fn` on every piece of text outside fenced and inline code, keeping the code as it is */
export function mapOutsideCode(content: string, fn: (text: string) => string): string {
  return content
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : fn(part)))
    .join('');
}

export interface NoteHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  /** 1-based line number */
  line: number;
  /** 0-based character offset of the line start in `content` */
  from: number;
}

/** Standalone anchor line (`##TOC##` or `[[TOC]]`) that inserts an automatic table of contents */
export const TOC_ANCHOR_RE = /^\s*(?:##TOC##|\[\[TOC\]\])\s*$/i;

export function cleanHeadingText(raw: string): string {
  return raw
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target: string, alias?: string) => (alias ?? target).trim())
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // A variable's name keeps its underscores
    .replace(/(\{\{var:[^{}\n]{1,600}\}\})|\*\*|__|~~|\*|_/g, (_, variable?: string) => variable ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Title ##" → "Title": optional closing hashes of an ATX heading (they need a space in front) */
function withoutClosingHashes(raw: string): string {
  const s = raw.trimEnd();
  let i = s.length;
  while (i > 0 && s[i - 1] === '#') i--;
  if (i === s.length || i === 0 || (s[i - 1] !== ' ' && s[i - 1] !== '\t')) return s.trim();
  return s.slice(0, i).trim();
}

/** Extracts ATX headings (# .. ######) outside frontmatter and fenced code blocks */
export function extractHeadings(content: string): NoteHeading[] {
  const lines = content.split('\n');
  let i = 0;
  let offset = 0;

  if (lines.length > 1 && lines[0].replace(/\r$/, '') === '---') {
    let fmOffset = lines[0].length + 1;
    for (let j = 1; j < lines.length; j++) {
      if (lines[j].replace(/\r$/, '') === '---') {
        offset = fmOffset + lines[j].length + 1;
        i = j + 1;
        break;
      }
      fmOffset += lines[j].length + 1;
    }
  }

  const out: NoteHeading[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (; i < lines.length; i++) {
    const raw = lines[i];
    const lineText = raw.replace(/\r$/, '');
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(lineText);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen && /^\s*(`{3,}|~{3,})\s*$/.test(lineText)) {
        inFence = false;
      }
      offset += raw.length + 1;
      continue;
    }

    if (!inFence) {
      // Closing hashes ("## Title ##") are cut off in code; a regex with `\s+(.+?)(?:\s+#+\s*)?$` backtracks quadratically
      const m = /^[ \t]{0,3}(#{1,6})[ \t](.*)$/.exec(lineText);
      if (m) {
        const text = cleanHeadingText(withoutClosingHashes(m[2]));
        if (text) {
          out.push({
            level: m[1].length as 1 | 2 | 3 | 4 | 5 | 6,
            text,
            line: i + 1,
            from: offset,
          });
        }
      }
    }
    offset += raw.length + 1;
  }

  return out;
}

