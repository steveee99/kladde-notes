import { isHiddenPath, normalizeText, projectTitleOf, stemToken, tokenize } from '@kladde/shared';

const MAX_PREFIX_EXPANSIONS = 200;
const DEFAULT_SEARCH_LIMIT = 60;

/**
 * Interns repeated strings (folders, tags, tokens) and detaches short substrings from large note bodies
 * so V8 SlicedStrings do not retain multi-kilobyte note contents in memory.
 */
export class StringInterner {
  private readonly pool = new Map<string, string>();

  intern(value: string): string {
    if (!value) return '';
    const existing = this.pool.get(value);
    if (existing !== undefined) return existing;
    const detached = Buffer.from(value).toString('utf8');
    this.pool.set(detached, detached);
    return detached;
  }

  get size(): number {
    return this.pool.size;
  }

  clear(): void {
    this.pool.clear();
  }
}

export interface InvertedIndexNote {
  id: string;
  path: string;
  content: string;
  remoteText?: string;
  updatedAt: number;
}

export interface InvertedSearchHit {
  id: string;
  inTitle: boolean;
  updatedAt: number;
}

export interface InvertedSearchResult {
  hits: InvertedSearchHit[];
  nextCursor?: string;
}

export interface SerializedInvertedIndex {
  docIds: string[];
  updatedAt: Float64Array;
  tokens: string[];
  postingLens: Uint32Array;
  postingData: Uint32Array;
  stems: string[];
  stemLens: Uint32Array;
  stemData: Uint32Array;
}

interface SearchCursor {
  t: 0 | 1;
  u: number;
  id: string;
}

function encodeCursor(hit: InvertedSearchHit): string {
  const raw: SearchCursor = { t: hit.inTitle ? 1 : 0, u: hit.updatedAt, id: hit.id };
  return Buffer.from(JSON.stringify(raw)).toString('base64url');
}

export function decodeSearchCursor(cursor: string): SearchCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<SearchCursor>;
    if ((parsed.t !== 0 && parsed.t !== 1) || typeof parsed.u !== 'number' || typeof parsed.id !== 'string') return null;
    return { t: parsed.t, u: parsed.u, id: parsed.id };
  } catch {
    return null;
  }
}

function extractNoteTokens(n: InvertedIndexNote): { titleTokens: Set<string>; allTokens: Set<string> } {
  const title = projectTitleOf(n.path, n.content);
  const titleToks = tokenize(title, true, 1);
  const titleTokens = new Set<string>(titleToks);
  const allTokens = new Set<string>(titleToks);

  for (const t of tokenize(n.path, true, 1)) allTokens.add(t);
  for (const t of tokenize(n.content, true, 1)) allTokens.add(t);
  if (n.remoteText) {
    for (const t of tokenize(n.remoteText, true, 1)) allTokens.add(t);
  }
  return { titleTokens, allTokens };
}

function lowerBound(sorted: string[], target: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function appendUint32(arr: Uint32Array | undefined, value: number): Uint32Array {
  if (!arr) return new Uint32Array([value]);
  const next = new Uint32Array(arr.length + 1);
  next.set(arr);
  next[arr.length] = value;
  return next;
}

/**
 * Compact per-space inverted index mapping normalized tokens and stems to sorted `Uint32Array` postings lists.
 * Supports prefix matching via binary search on sorted vocabulary, title-before-body + recency ranking, and cursor paging.
 */
export class InvertedIndex {
  private idToDoc = new Map<string, number>();
  private docIds: string[] = [];
  private updatedAt = new Float64Array(64);
  private alive = new Uint8Array(64);
  private nextDocId = 0;
  private deadCount = 0;

  /** token -> sorted Uint32Array of `(docId << 1) | inTitleBit` */
  private postings = new Map<string, Uint32Array>();
  /** stem -> sorted Uint32Array of `docId` (shared with semantic search) */
  private stemPostings = new Map<string, Uint32Array>();

  private sortedTokensCache: string[] | null = null;
  private byteEstimate = 0;

  constructor(private readonly interner = new StringInterner()) {}

  private ensureCapacity(docId: number): void {
    if (docId < this.updatedAt.length) return;
    let cap = this.updatedAt.length;
    while (cap <= docId) cap *= 2;
    const nextUpdated = new Float64Array(cap);
    nextUpdated.set(this.updatedAt);
    this.updatedAt = nextUpdated;
    const nextAlive = new Uint8Array(cap);
    nextAlive.set(this.alive);
    this.alive = nextAlive;
  }

  /** Rebuilds the index in one pass from a full set of notes (used by worker/cold builds). */
  buildFrom(notes: Iterable<InvertedIndexNote>): void {
    this.idToDoc.clear();
    this.docIds = [];
    this.nextDocId = 0;
    this.deadCount = 0;
    this.postings.clear();
    this.stemPostings.clear();
    this.sortedTokensCache = null;

    const tempPostings = new Map<string, number[]>();
    const tempStems = new Map<string, number[]>();

    for (const n of notes) {
      if (isHiddenPath(n.path)) continue;
      const docId = this.nextDocId++;
      this.ensureCapacity(docId);
      const id = this.interner.intern(n.id);
      this.idToDoc.set(id, docId);
      this.docIds.push(id);
      this.updatedAt[docId] = n.updatedAt;
      this.alive[docId] = 1;

      const { titleTokens, allTokens } = extractNoteTokens(n);
      const docStems = new Set<string>();
      for (const rawTok of allTokens) {
        const tok = this.interner.intern(rawTok);
        const packed = (docId << 1) | (titleTokens.has(rawTok) ? 1 : 0);
        let list = tempPostings.get(tok);
        if (!list) tempPostings.set(tok, (list = []));
        list.push(packed);

        const stem = stemToken(rawTok);
        if (stem) docStems.add(this.interner.intern(stem));
      }
      for (const stem of docStems) {
        let sList = tempStems.get(stem);
        if (!sList) tempStems.set(stem, (sList = []));
        sList.push(docId);
      }
    }

    for (const [tok, list] of tempPostings) this.postings.set(tok, Uint32Array.from(list));
    for (const [stem, list] of tempStems) this.stemPostings.set(stem, Uint32Array.from(list));
    this.recomputeBytes();
  }

  upsert(n: InvertedIndexNote): void {
    this.remove(n.id);
    if (isHiddenPath(n.path)) return;

    const docId = this.nextDocId++;
    this.ensureCapacity(docId);
    const id = this.interner.intern(n.id);
    this.idToDoc.set(id, docId);
    this.docIds.push(id);
    this.updatedAt[docId] = n.updatedAt;
    this.alive[docId] = 1;

    const { titleTokens, allTokens } = extractNoteTokens(n);
    const docStems = new Set<string>();
    for (const rawTok of allTokens) {
      const tok = this.interner.intern(rawTok);
      const packed = (docId << 1) | (titleTokens.has(rawTok) ? 1 : 0);
      const prev = this.postings.get(tok);
      if (!prev) this.sortedTokensCache = null;
      this.postings.set(tok, appendUint32(prev, packed));

      const stem = stemToken(rawTok);
      if (stem) docStems.add(this.interner.intern(stem));
    }
    for (const stem of docStems) {
      this.stemPostings.set(stem, appendUint32(this.stemPostings.get(stem), docId));
    }

    if (this.deadCount > 1000 && this.deadCount * 5 > this.nextDocId) {
      this.compact();
    } else {
      this.recomputeBytes();
    }
  }

  remove(noteId: string): void {
    const docId = this.idToDoc.get(noteId);
    if (docId === undefined) return;
    this.idToDoc.delete(noteId);
    if (this.alive[docId]) {
      this.alive[docId] = 0;
      this.deadCount++;
    }
  }

  /** Strips dead docIds and re-packs dense docIds + Uint32Arrays. */
  compact(): void {
    if (this.deadCount === 0) return;
    const remap = new Int32Array(this.nextDocId).fill(-1);
    const newDocIds: string[] = [];
    const newIdToDoc = new Map<string, number>();
    const newUpdated = new Float64Array(Math.max(64, this.idToDoc.size));
    const newAlive = new Uint8Array(Math.max(64, this.idToDoc.size));

    let nextId = 0;
    for (let oldId = 0; oldId < this.nextDocId; oldId++) {
      if (!this.alive[oldId]) continue;
      const id = this.docIds[oldId];
      remap[oldId] = nextId;
      newIdToDoc.set(id, nextId);
      newDocIds.push(id);
      newUpdated[nextId] = this.updatedAt[oldId];
      newAlive[nextId] = 1;
      nextId++;
    }

    for (const [tok, arr] of this.postings) {
      const kept: number[] = [];
      for (let i = 0; i < arr.length; i++) {
        const packed = arr[i];
        const mapped = remap[packed >>> 1];
        if (mapped >= 0) kept.push((mapped << 1) | (packed & 1));
      }
      if (kept.length) this.postings.set(tok, Uint32Array.from(kept));
      else this.postings.delete(tok);
    }

    for (const [stem, arr] of this.stemPostings) {
      const kept: number[] = [];
      for (let i = 0; i < arr.length; i++) {
        const mapped = remap[arr[i]];
        if (mapped >= 0) kept.push(mapped);
      }
      if (kept.length) this.stemPostings.set(stem, Uint32Array.from(kept));
      else this.stemPostings.delete(stem);
    }

    this.idToDoc = newIdToDoc;
    this.docIds = newDocIds;
    this.updatedAt = newUpdated;
    this.alive = newAlive;
    this.nextDocId = nextId;
    this.deadCount = 0;
    this.sortedTokensCache = null;
    this.recomputeBytes();
  }

  private sortedTokens(): string[] {
    if (!this.sortedTokensCache) {
      this.sortedTokensCache = [...this.postings.keys()].sort();
    }
    return this.sortedTokensCache;
  }

  /** Returns docIds matching any of the given normalized stems (shared vocabulary with semantic search). */
  docsForStems(stems: Iterable<string>): Set<string> {
    const out = new Set<string>();
    for (const stem of stems) {
      const arr = this.stemPostings.get(stem);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const docId = arr[i];
        if (this.alive[docId]) out.add(this.docIds[docId]);
      }
    }
    return out;
  }

  search(query: string, opts: { filter?: (id: string) => boolean; limit?: number; cursor?: string } = {}): InvertedSearchResult {
    const terms = normalizeText(query).match(/[a-z0-9]+/g) ?? [];
    if (!terms.length || this.idToDoc.size === 0) return { hits: [] };

    const vocab = this.sortedTokens();
    const termMatches: Map<number, 0 | 1>[] = [];

    for (const term of terms) {
      const matched = new Map<number, 0 | 1>();
      let idx = lowerBound(vocab, term);
      let expanded = 0;
      while (idx < vocab.length && expanded < MAX_PREFIX_EXPANSIONS) {
        const tok = vocab[idx];
        if (!tok.startsWith(term)) break;
        expanded++;
        idx++;
        const arr = this.postings.get(tok);
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const packed = arr[i];
          const docId = packed >>> 1;
          if (!this.alive[docId]) continue;
          const inTitle = (packed & 1) as 0 | 1;
          const prev = matched.get(docId);
          if (prev === undefined || (inTitle === 1 && prev === 0)) matched.set(docId, inTitle);
        }
      }
      if (matched.size === 0) return { hits: [] };
      termMatches.push(matched);
    }

    // Intersect starting from the smallest candidate set
    termMatches.sort((a, b) => a.size - b.size);
    const [smallest, ...rest] = termMatches;
    let hits: InvertedSearchHit[] = [];

    for (const [docId, firstInTitle] of smallest) {
      let inTitle = firstInTitle === 1;
      let ok = true;
      for (let i = 0; i < rest.length; i++) {
        const m = rest[i].get(docId);
        if (m === undefined) {
          ok = false;
          break;
        }
        if (m === 0) inTitle = false;
      }
      if (!ok) continue;
      const id = this.docIds[docId];
      if (opts.filter && !opts.filter(id)) continue;
      hits.push({ id, inTitle, updatedAt: this.updatedAt[docId] });
    }

    hits.sort((a, b) => {
      if (a.inTitle !== b.inTitle) return a.inTitle ? -1 : 1;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    if (opts.cursor) {
      const cur = decodeSearchCursor(opts.cursor);
      if (cur) {
        hits = hits.filter((h) => {
          const t = h.inTitle ? 1 : 0;
          if (t !== cur.t) return t < cur.t;
          if (h.updatedAt !== cur.u) return h.updatedAt < cur.u;
          return h.id > cur.id;
        });
      }
    }

    const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_SEARCH_LIMIT, 200));
    const page = hits.slice(0, limit);
    const nextCursor = hits.length > limit && page.length > 0 ? encodeCursor(page[page.length - 1]) : undefined;
    return { hits: page, ...(nextCursor ? { nextCursor } : {}) };
  }

  serialize(): SerializedInvertedIndex {
    this.compact();
    const tokens = [...this.postings.keys()];
    const postingLens = new Uint32Array(tokens.length);
    let totalPostings = 0;
    for (let i = 0; i < tokens.length; i++) {
      const len = this.postings.get(tokens[i])!.length;
      postingLens[i] = len;
      totalPostings += len;
    }
    const postingData = new Uint32Array(totalPostings);
    let pOff = 0;
    for (let i = 0; i < tokens.length; i++) {
      const arr = this.postings.get(tokens[i])!;
      postingData.set(arr, pOff);
      pOff += arr.length;
    }

    const stems = [...this.stemPostings.keys()];
    const stemLens = new Uint32Array(stems.length);
    let totalStems = 0;
    for (let i = 0; i < stems.length; i++) {
      const len = this.stemPostings.get(stems[i])!.length;
      stemLens[i] = len;
      totalStems += len;
    }
    const stemData = new Uint32Array(totalStems);
    let sOff = 0;
    for (let i = 0; i < stems.length; i++) {
      const arr = this.stemPostings.get(stems[i])!;
      stemData.set(arr, sOff);
      sOff += arr.length;
    }

    return {
      docIds: this.docIds.slice(),
      updatedAt: this.updatedAt.slice(0, this.nextDocId),
      tokens,
      postingLens,
      postingData,
      stems,
      stemLens,
      stemData,
    };
  }

  static deserialize(data: SerializedInvertedIndex, interner = new StringInterner()): InvertedIndex {
    const idx = new InvertedIndex(interner);
    const n = data.docIds.length;
    idx.docIds = data.docIds.map((id) => interner.intern(id));
    idx.idToDoc = new Map();
    for (let i = 0; i < n; i++) idx.idToDoc.set(idx.docIds[i], i);
    idx.updatedAt = new Float64Array(Math.max(64, n));
    idx.updatedAt.set(data.updatedAt.subarray(0, n));
    idx.alive = new Uint8Array(Math.max(64, n));
    idx.alive.fill(1, 0, n);
    idx.nextDocId = n;
    idx.deadCount = 0;

    let pOff = 0;
    for (let i = 0; i < data.tokens.length; i++) {
      const len = data.postingLens[i];
      const tok = interner.intern(data.tokens[i]);
      idx.postings.set(tok, data.postingData.slice(pOff, pOff + len));
      pOff += len;
    }

    let sOff = 0;
    for (let i = 0; i < data.stems.length; i++) {
      const len = data.stemLens[i];
      const stem = interner.intern(data.stems[i]);
      idx.stemPostings.set(stem, data.stemData.slice(sOff, sOff + len));
      sOff += len;
    }

    idx.recomputeBytes();
    return idx;
  }

  private recomputeBytes(): void {
    let bytes = this.docIds.length * 48 + this.updatedAt.byteLength + this.alive.byteLength;
    for (const [tok, arr] of this.postings) bytes += tok.length * 2 + 48 + arr.byteLength;
    for (const [stem, arr] of this.stemPostings) bytes += stem.length * 2 + 48 + arr.byteLength;
    this.byteEstimate = bytes;
  }

  bytes(): number {
    return this.byteEstimate;
  }
}
