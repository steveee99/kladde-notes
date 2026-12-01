import { DatabaseSync } from 'node:sqlite';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DataCipher } from './crypto.js';

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
/** SVG logos stay small: they are text and are checked as a whole */
export const MAX_SVG_BYTES = 512 * 1024;
const ALLOWED_AVATAR_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
const SVG_MIME = 'image/svg+xml';

/** An SVG document: after an optional BOM, XML declaration, doctype and comments the root is `<svg` */
function looksLikeSvg(data: Buffer): boolean {
  const head = data.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '');
  let rest = head.trimStart();
  for (let i = 0; i < 20; i++) {
    if (rest.startsWith('<?xml')) rest = rest.slice(rest.indexOf('?>') + 2).trimStart();
    else if (rest.startsWith('<!--')) rest = rest.slice(rest.indexOf('-->') + 3).trimStart();
    else if (/^<!doctype/i.test(rest)) rest = rest.slice(rest.indexOf('>') + 1).trimStart();
    else break;
  }
  return /^<svg[\s>]/i.test(rest);
}

/**
 * SVG logos must be plain drawings: no scripts, event handlers, foreign HTML, entities or references to anything outside
 * the file (only `#fragment` links and `data:image/…` pictures). The file is also served with a sandboxing CSP.
 */
export function isSafeSvg(data: Buffer): boolean {
  // A request body may be a string or an array instead of the raw bytes
  if (typeof data === 'string' || Array.isArray(data) || !Buffer.isBuffer(data)) return false;
  if (data.length > MAX_SVG_BYTES || !looksLikeSvg(data)) return false;
  const text = data.toString('utf8');
  if (/<\s*(script|foreignObject|iframe|embed|object|audio|video|animate|set|handler|listener)\b/i.test(text)) return false;
  if (/\son[a-z]+\s*=/i.test(text)) return false;
  if (/<!ENTITY/i.test(text)) return false;
  if (/javascript:|vbscript:|data:(?!image\/(png|jpe?g|gif|webp))/i.test(text)) return false;
  // Links and styles may only point into the file itself
  for (const m of text.matchAll(/(?:href|src)\s*=\s*["']([^"']*)["']/gi)) if (!m[1].startsWith('#') && !/^data:image\/(png|jpe?g|gif|webp);/i.test(m[1])) return false;
  if (/url\(\s*["']?(?!#)/i.test(text) || /@import/i.test(text)) return false;
  return true;
}

/** Detects one of the allowed avatar image formats by its magic bytes, or null */
export function sniffAvatarMime(data: Buffer): string | null {
  if (typeof data === 'string' || Array.isArray(data) || !Buffer.isBuffer(data)) return null;
  const size = data.byteLength;
  if (size >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (size >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (size >= 6) {
    const hdr = data.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') return 'image/gif';
  }
  if (size >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (size >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp') return 'image/avif';
  return null;
}

function matchesImageMagic(mime: string, data: Buffer): boolean {
  return sniffAvatarMime(data) === mime;
}

/**
 * Profile pictures encrypted at rest below `<dataDir>/avatars` using DataCipher (AAD `avatar:${id}`).
 * Ids are random 128-bit base64url tokens rotated on every upload for clean immutable caching.
 */
export class AvatarStore {
  private readonly dir: string;

  constructor(
    private readonly db: DatabaseSync,
    private readonly cipher: DataCipher,
    dataDir: string
  ) {
    this.dir = path.join(dataDir, 'avatars');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  /** Saves a picture for a user or a group; `allowSvg` lets group logos be checked SVG drawings */
  save(userId: string, rawMime: string, data: Buffer, opts: { allowSvg?: boolean } = {}): { id: string; url: string; mime: string } {
    const mime = rawMime.split(';')[0].trim().toLowerCase();
    const svg = !!opts.allowSvg && mime === SVG_MIME;
    if (!ALLOWED_AVATAR_MIMES.has(mime) && !svg) {
      throw new Error(opts.allowSvg ? 'Nur PNG-, JPEG-, SVG-, WebP-, GIF- oder AVIF-Bilder sind erlaubt.' : 'Nur PNG-, JPEG-, WebP-, GIF- oder AVIF-Bilder sind erlaubt.');
    }
    if (typeof data === 'string' || Array.isArray(data) || !Buffer.isBuffer(data) || data.length === 0) {
      throw new Error('Bilddatei ist leer.');
    }
    if (data.length > (svg ? MAX_SVG_BYTES : MAX_AVATAR_BYTES)) {
      throw new Error(svg ? 'Das SVG ist zu groß (max. 512 KB).' : 'Das Bild ist zu groß (max. 5 MB).');
    }
    if (svg ? !isSafeSvg(data) : !matchesImageMagic(mime, data)) {
      throw new Error(svg ? 'Dieses SVG enthält Skripte, Verweise nach außen oder ist ungültig.' : 'Ungültige oder beschädigte Bilddatei.');
    }

    const prev = this.db.prepare('SELECT avatar_id FROM users WHERE id = ?').get(userId) as { avatar_id: string | null } | undefined;
    const id = crypto.randomBytes(16).toString('base64url');
    fs.writeFileSync(path.join(this.dir, id), this.cipher.encrypt(data, `avatar:${id}`), { mode: 0o600 });
    this.db.prepare('UPDATE users SET avatar_id = ?, avatar_mime = ? WHERE id = ?').run(id, mime, userId);

    if (prev?.avatar_id && prev.avatar_id !== id) {
      fs.rmSync(path.join(this.dir, prev.avatar_id), { force: true });
    }
    return { id, url: `/api/avatars/${id}`, mime };
  }

  remove(userId: string): boolean {
    const prev = this.db.prepare('SELECT avatar_id FROM users WHERE id = ?').get(userId) as { avatar_id: string | null } | undefined;
    if (!prev?.avatar_id) return false;
    this.db.prepare('UPDATE users SET avatar_id = NULL, avatar_mime = NULL WHERE id = ?').run(userId);
    fs.rmSync(path.join(this.dir, prev.avatar_id), { force: true });
    return true;
  }

  load(id: string): { mime: string; data: Buffer } | null {
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return null;
    const row = this.db.prepare('SELECT avatar_mime FROM users WHERE avatar_id = ? AND banned_at IS NULL').get(id) as
      | { avatar_mime: string | null }
      | undefined;
    if (!row?.avatar_mime) return null;
    try {
      return { mime: row.avatar_mime, data: this.cipher.decrypt(fs.readFileSync(path.join(this.dir, id)), `avatar:${id}`) };
    } catch {
      return null;
    }
  }
}
