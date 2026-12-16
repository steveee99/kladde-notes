import { DatabaseSync } from 'node:sqlite';
import crypto from 'crypto';
import { normalizeAccent, PASSWORD_MIN_LENGTH, USERNAME_PATTERN, type Accent, type AdminUser, type SpaceMode } from '@kladde/shared';
import { randomToken, sha256 } from './crypto.js';

/** Sessions unused for this long stop working */
export const SESSION_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
/** Unused invite codes stop working after this */
export const INVITE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** A code for adding a new device works this long */
export const DEVICE_LINK_MAX_AGE_MS = 15 * 60 * 1000;

export class AccountError extends Error {
  constructor(
    message: string,
    public readonly status = 400
  ) {
    super(message);
  }
}

export interface UserRecord {
  id: string;
  username: string;
  createdAt: number;
  bannedAt: number | null;
  isAdmin: boolean;
  hasPassword: boolean;
  avatarUrl: string | null;
  /** Accent color of the Werkbank design (always a valid preset, the default when none was picked) */
  accent: Accent;
  /** Optional name shown instead of the username (set by the user, or taken from GitLab) */
  displayName: string | null;
  /** Per-account sync mode override (`null` = inherit server `KLADDE_MODE`) */
  onlineMode: SpaceMode | null;
}

/** A sign-in through another service (e.g. GitLab) linked to an account */
export interface ExternalLogin {
  provider: string;
  /** The user's name at the provider, for display */
  username: string;
  createdAt: number;
}

export interface StoredCredential {
  id: string;
  userId: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface InviteInfo {
  code: string;
  note: string;
  createdAt: number;
  expiresAt: number;
  usedBy: string | null;
  usedAt: number | null;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Upper case without dashes or spaces, so "abcd-efgh" and "ABCDEFGH" are the same code */
export function normalizeCode(code: unknown): string {
  return typeof code === 'string' ? code.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

export const formatCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** Runs in the libuv thread pool, so a login does not block other requests */
function scrypt(password: string, salt: Buffer, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, length, (err, key) => (err ? reject(err) : resolve(key))));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${(await scrypt(password, salt, 64)).toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

/** Checked against for unknown usernames, so the answer takes as long as for a wrong password */
const DUMMY_HASH = `scrypt$${'00'.repeat(16)}$${'00'.repeat(64)}`;

export function checkPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    throw new AccountError(`Das Passwort braucht mindestens ${PASSWORD_MIN_LENGTH} Zeichen.`);
  }
  if (password.length > 200) throw new AccountError('Das Passwort ist zu lang.');
  return password;
}

/** Readable random password for admin resets (no 0/O/1/l mix-ups) */
export function randomPassword(length = 12): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';
  for (let i = 0; i < length; i++) result += alphabet[crypto.randomInt(alphabet.length)];
  return result;
}

function randomCode(): string {
  let code = '';
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Longest display name that is kept */
export const MAX_DISPLAY_NAME = 80;

/** One line without control characters, at most `MAX_DISPLAY_NAME` characters; empty becomes null */
export function cleanDisplayName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const clean = name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_DISPLAY_NAME).trim();
  return clean || null;
}

type Row = Record<string, unknown>;
const toUser = (r: Row): UserRecord => ({
  id: r.id as string,
  username: r.username as string,
  createdAt: r.created_at as number,
  bannedAt: (r.banned_at as number | null) ?? null,
  isAdmin: !!r.is_admin,
  hasPassword: !!r.password_hash,
  avatarUrl: r.avatar_id ? `/api/avatars/${r.avatar_id as string}` : null,
  accent: normalizeAccent(r.accent),
  displayName: (r.display_name as string | null) ?? null,
  onlineMode: r.online_mode === 'online' || r.online_mode === 'offline' ? r.online_mode : null,
});
const toCredential = (r: Row): StoredCredential => ({
  id: r.id as string,
  userId: r.user_id as string,
  publicKey: new Uint8Array(r.public_key as Uint8Array),
  counter: r.counter as number,
  transports: JSON.parse(r.transports as string),
  name: r.name as string,
  createdAt: r.created_at as number,
  lastUsedAt: (r.last_used_at as number | null) ?? null,
});

/** Accounts: passkeys (one per device) and, optionally, a password for places where passkeys do not work (plain HTTP) */
export class UserStore {
  constructor(private readonly db: DatabaseSync) {}

  // ------------------------------------------------------------------ users

  getUser(id: string): UserRecord | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ? AND is_group = 0').get(id) as Row | undefined;
    return row ? toUser(row) : null;
  }

  findByUsername(username: string): UserRecord | null {
    const row = this.db.prepare('SELECT * FROM users WHERE username_lower = ? AND is_group = 0').get(username.trim().toLowerCase()) as Row | undefined;
    return row ? toUser(row) : null;
  }

  listUsers(): UserRecord[] {
    return (this.db.prepare('SELECT * FROM users WHERE is_group = 0 ORDER BY username_lower').all() as Row[]).map(toUser);
  }

  /** Oldest account in the database (used by standalone single-user mode) */
  firstUser(): UserRecord | null {
    const row = this.db.prepare('SELECT * FROM users WHERE is_group = 0 ORDER BY created_at ASC, rowid ASC LIMIT 1').get() as Row | undefined;
    return row ? toUser(row) : null;
  }

  countUsers(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_group = 0').get() as { n: number }).n);
  }

  checkNewUsername(username: unknown): string {
    const name = typeof username === 'string' ? username.trim() : '';
    if (!USERNAME_PATTERN.test(name)) throw new AccountError('Der Benutzername braucht 3–20 Zeichen (Buchstaben, Ziffern, _ . -).');
    if (this.findByUsername(name)) throw new AccountError('Dieser Benutzername ist schon vergeben.', 409);
    return name;
  }

  /** A free, valid username derived from an external name (e.g. a GitLab username) */
  availableUsername(base: string): string {
    let name = base.normalize('NFKD').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 20);
    if (name.length < 3) name = `${name}user`.slice(0, 20);
    if (!this.findByUsername(name)) return name;
    for (let i = 2; i < 10_000; i++) {
      const suffix = String(i);
      const candidate = `${name.slice(0, 20 - suffix.length)}${suffix}`;
      if (!this.findByUsername(candidate)) return candidate;
    }
    throw new AccountError('Kein freier Benutzername gefunden.', 409);
  }

  /** The very first account becomes admin: otherwise nobody could reach the admin area */
  createUser(username: string, now = Date.now()): UserRecord {
    const id = crypto.randomUUID();
    const admin = this.countUsers() === 0 ? 1 : 0;
    this.db
      .prepare('INSERT INTO users (id, username, username_lower, created_at, is_admin) VALUES (?, ?, ?, ?, ?)')
      .run(id, username, username.toLowerCase(), now, admin);
    return this.getUser(id)!;
  }

  /** Accounts with what the admin area shows about them */
  listForAdmin(): Omit<AdminUser, 'storage'>[] {
    const rows = this.db
      .prepare(
        `SELECT users.*,
           (SELECT COUNT(*) FROM credentials WHERE user_id = users.id) AS passkeys,
           (SELECT COUNT(*) FROM notes WHERE owner_id = users.id AND deleted = 0) AS note_count,
           (SELECT MAX(last_used_at) FROM sessions WHERE user_id = users.id) AS last_seen
         FROM users WHERE is_group = 0 ORDER BY username_lower`
      )
      .all() as Row[];
    return rows.map((r) => ({ ...toUser(r), passkeys: Number(r.passkeys), notes: Number(r.note_count), lastSeenAt: (r.last_seen as number | null) ?? null }));
  }

  /** Stores the account's display name (`null` or empty removes it); returns the stored value */
  setDisplayName(id: string, name: string | null): string | null {
    const clean = cleanDisplayName(name);
    this.db.prepare('UPDATE users SET display_name = ? WHERE id = ? AND is_group = 0').run(clean, id);
    return clean;
  }

  /** Stores the account's accent color (a preset name from `ACCENTS`) */
  setAccent(id: string, accent: Accent): boolean {
    return this.db.prepare('UPDATE users SET accent = ? WHERE id = ? AND is_group = 0').run(accent, id).changes > 0;
  }

  /** Stores the account's sync mode override (`null` = inherit server `KLADDE_MODE`) */
  setOnlineMode(id: string, mode: SpaceMode | null): boolean {
    return this.db.prepare('UPDATE users SET online_mode = ? WHERE id = ? AND is_group = 0').run(mode, id).changes > 0;
  }

  /** The last admin cannot lose the role, the admin area would be gone for good */
  setAdmin(id: string, admin: boolean): boolean {
    if (!admin && this.getUser(id)?.isAdmin) {
      const admins = Number((this.db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get() as { n: number }).n);
      if (admins <= 1) throw new AccountError('Das letzte Admin-Konto kann die Rolle nicht abgeben.', 409);
    }
    return this.db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(admin ? 1 : 0, id).changes > 0;
  }

  // ------------------------------------------------------------------ external logins (GitLab)

  externalLoginsOf(userId: string): ExternalLogin[] {
    return (this.db.prepare('SELECT provider, username, created_at FROM external_logins WHERE user_id = ? ORDER BY provider').all(userId) as Row[]).map((r) => ({
      provider: r.provider as string,
      username: r.username as string,
      createdAt: r.created_at as number,
    }));
  }

  /** The account an external identity is linked to */
  findByExternal(provider: string, subject: string): UserRecord | null {
    const row = this.db.prepare('SELECT user_id FROM external_logins WHERE provider = ? AND subject = ?').get(provider, subject) as { user_id: string } | undefined;
    return row ? this.getUser(row.user_id) : null;
  }

  /** Links an external identity; one per provider and account, and never to two accounts */
  linkExternal(userId: string, provider: string, subject: string, username: string, now = Date.now()): void {
    const owner = this.findByExternal(provider, subject);
    if (owner && owner.id !== userId) throw new AccountError('Dieses Konto ist schon mit einem anderen Kladde-Konto verknüpft.', 409);
    this.db.prepare('DELETE FROM external_logins WHERE user_id = ? AND provider = ?').run(userId, provider);
    this.db
      .prepare('INSERT INTO external_logins (provider, subject, user_id, username, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(provider, subject, userId, username, now);
  }

  /** Only while a passkey, a password or another external login is left */
  unlinkExternal(userId: string, provider: string): boolean {
    const others = this.externalLoginsOf(userId).filter((l) => l.provider !== provider).length;
    if (this.credentialsOf(userId).length === 0 && !this.getUser(userId)?.hasPassword && others === 0) {
      throw new AccountError('Ohne Passkey oder Passwort kann die Verknüpfung nicht entfernt werden.', 409);
    }
    return this.db.prepare('DELETE FROM external_logins WHERE user_id = ? AND provider = ?').run(userId, provider).changes > 0;
  }

  // ------------------------------------------------------------------ passwords

  async setPassword(userId: string, password: unknown): Promise<void> {
    this.setPasswordHash(userId, await hashPassword(checkPassword(password)));
  }

  setPasswordHash(userId: string, hash: string): void {
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
  }

  /** Only while a passkey or an external login is left: the account must keep a way in */
  removePassword(userId: string): void {
    if (this.credentialsOf(userId).length === 0 && this.externalLoginsOf(userId).length === 0) {
      throw new AccountError('Ohne Passkey kann das Passwort nicht entfernt werden.', 409);
    }
    this.db.prepare('UPDATE users SET password_hash = NULL WHERE id = ?').run(userId);
  }

  async verifyUserPassword(userId: string, password: unknown): Promise<boolean> {
    const row = this.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string | null } | undefined;
    if (!row?.password_hash || typeof password !== 'string' || password.length > 200) return false;
    return verifyPassword(password, row.password_hash);
  }

  /** The account for a username and password, null if either is wrong (same time for unknown names) */
  async checkLogin(username: unknown, password: unknown): Promise<UserRecord | null> {
    const name = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const pw = typeof password === 'string' && password.length <= 200 ? password : '';
    const row = name ? (this.db.prepare('SELECT id, password_hash FROM users WHERE username_lower = ? AND is_group = 0').get(name) as Row | undefined) : undefined;
    const stored = (row?.password_hash as string | null) ?? null;
    const ok = await verifyPassword(pw, stored ?? DUMMY_HASH);
    return ok && stored && row ? this.getUser(row.id as string) : null;
  }

  /** Admin reset: a new random password, every session of the account ends */
  async resetPassword(userId: string): Promise<string | null> {
    if (!this.getUser(userId)) return null;
    const password = randomPassword();
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(password), userId);
    this.deleteSessionsOf(userId);
    // A reset means the account may be taken over: connected AI assistants lose access too
    this.db.prepare('DELETE FROM mcp_tokens WHERE user_id = ?').run(userId);
    return password;
  }

  setBanned(id: string, banned: boolean): boolean {
    const ok = this.db.prepare('UPDATE users SET banned_at = ? WHERE id = ?').run(banned ? Date.now() : null, id).changes > 0;
    if (ok && banned) this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    return ok;
  }

  // ------------------------------------------------------------------ passkeys

  addCredential(cred: Omit<StoredCredential, 'lastUsedAt'>): void {
    this.db
      .prepare('INSERT INTO credentials (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(cred.id, cred.userId, cred.publicKey, cred.counter, JSON.stringify(cred.transports), cred.name.slice(0, 60), cred.createdAt);
  }

  getCredential(id: string): StoredCredential | null {
    const row = this.db.prepare('SELECT * FROM credentials WHERE id = ?').get(id) as Row | undefined;
    return row ? toCredential(row) : null;
  }

  credentialsOf(userId: string): StoredCredential[] {
    return (this.db.prepare('SELECT * FROM credentials WHERE user_id = ? ORDER BY created_at').all(userId) as Row[]).map(toCredential);
  }

  touchCredential(id: string, counter: number, now = Date.now()): void {
    this.db.prepare('UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?').run(counter, now, id);
  }

  renameCredential(userId: string, id: string, name: string): boolean {
    return this.db.prepare('UPDATE credentials SET name = ? WHERE id = ? AND user_id = ?').run(name.slice(0, 60), id, userId).changes > 0;
  }

  /** The last passkey cannot be removed without a password, the account would be locked for good */
  deleteCredential(userId: string, id: string): boolean {
    if (this.credentialsOf(userId).length <= 1 && !this.getUser(userId)?.hasPassword && this.externalLoginsOf(userId).length === 0) {
      throw new AccountError('Der letzte Passkey kann nicht gelöscht werden.', 409);
    }
    return this.db.prepare('DELETE FROM credentials WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  // ------------------------------------------------------------------ sessions

  createSession(userId: string, now = Date.now()): string {
    const token = randomToken();
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)').run(sha256(token), userId, now, now);
    return token;
  }

  /** The user of a session token, null if unknown, expired or banned; refreshes the token's last use */
  userForSession(token: string | undefined, now = Date.now()): UserRecord | null {
    if (!token) return null;
    const hash = sha256(token);
    const row = this.db.prepare('SELECT user_id, last_used_at FROM sessions WHERE token_hash = ?').get(hash) as
      | { user_id: string; last_used_at: number }
      | undefined;
    if (!row) return null;
    if (row.last_used_at < now - SESSION_MAX_AGE_MS) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
      return null;
    }
    const user = this.getUser(row.user_id);
    if (!user || user.bannedAt) return null;
    // Only write once an hour: every request reads the session
    if (row.last_used_at < now - 60 * 60 * 1000) this.db.prepare('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?').run(now, hash);
    return user;
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  /** Signs the account out everywhere, except the session `keepToken` if given */
  deleteSessionsOf(userId: string, keepToken?: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepToken ? sha256(keepToken) : '');
  }

  // ------------------------------------------------------------------ invites

  createInvite(note: string, now = Date.now()): InviteInfo {
    let code: string;
    do code = randomCode();
    while (this.db.prepare('SELECT 1 FROM invites WHERE code = ?').get(code));
    const cleanNote = note.trim().slice(0, 80);
    this.db.prepare('INSERT INTO invites (code, note, created_at) VALUES (?, ?, ?)').run(code, cleanNote, now);
    return { code: formatCode(code), note: cleanNote, createdAt: now, expiresAt: now + INVITE_MAX_AGE_MS, usedBy: null, usedAt: null };
  }

  listInvites(): InviteInfo[] {
    const rows = this.db
      .prepare(
        `SELECT invites.*, users.username AS used_by_name FROM invites LEFT JOIN users ON users.id = invites.used_by
         ORDER BY invites.created_at DESC`
      )
      .all() as Row[];
    return rows.map((r) => ({
      code: formatCode(r.code as string),
      note: r.note as string,
      createdAt: r.created_at as number,
      expiresAt: (r.created_at as number) + INVITE_MAX_AGE_MS,
      usedBy: (r.used_by_name as string | null) ?? null,
      usedAt: (r.used_at as number | null) ?? null,
    }));
  }

  /** Throws unless the code is unused and not expired */
  checkInvite(code: unknown, now = Date.now()): string {
    const clean = normalizeCode(code);
    const row = this.db.prepare('SELECT created_at, used_by FROM invites WHERE code = ?').get(clean) as
      | { created_at: number; used_by: string | null }
      | undefined;
    if (!row || row.used_by || row.created_at < now - INVITE_MAX_AGE_MS) {
      throw new AccountError('Der Einladungscode ist ungültig, schon benutzt oder abgelaufen.', 403);
    }
    return clean;
  }

  useInvite(code: string, userId: string, now = Date.now()): void {
    this.db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?').run(userId, now, normalizeCode(code));
  }

  deleteInvite(code: string): boolean {
    return this.db.prepare('DELETE FROM invites WHERE code = ?').run(normalizeCode(code)).changes > 0;
  }

  hasOpenInvite(now = Date.now()): boolean {
    return !!this.db.prepare('SELECT 1 FROM invites WHERE used_by IS NULL AND created_at >= ?').get(now - INVITE_MAX_AGE_MS);
  }

  // ------------------------------------------------------------------ new devices

  /** One-time code a signed-in user shows on a new device to add a passkey there */
  createDeviceLink(userId: string, now = Date.now()): { code: string; expiresAt: number } {
    this.db.prepare('DELETE FROM device_links WHERE user_id = ? OR created_at < ?').run(userId, now - DEVICE_LINK_MAX_AGE_MS);
    const code = randomCode();
    this.db.prepare('INSERT INTO device_links (code, user_id, created_at) VALUES (?, ?, ?)').run(code, userId, now);
    return { code: formatCode(code), expiresAt: now + DEVICE_LINK_MAX_AGE_MS };
  }

  userForDeviceLink(code: unknown, now = Date.now()): UserRecord {
    const row = this.db.prepare('SELECT user_id, created_at FROM device_links WHERE code = ?').get(normalizeCode(code)) as
      | { user_id: string; created_at: number }
      | undefined;
    const user = row && row.created_at >= now - DEVICE_LINK_MAX_AGE_MS ? this.getUser(row.user_id) : null;
    if (!user || user.bannedAt) throw new AccountError('Der Gerätecode ist ungültig oder abgelaufen.', 403);
    return user;
  }

  useDeviceLink(code: string): void {
    this.db.prepare('DELETE FROM device_links WHERE code = ?').run(normalizeCode(code));
  }
}
