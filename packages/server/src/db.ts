import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';

/** One schema step; `up` runs inside a transaction, `version` is stored in PRAGMA user_version afterwards */
export interface Migration {
  version: number;
  description: string;
  up(db: DatabaseSync): void;
}

/** Numbered schema steps, oldest first. Never change a step that was released: add a new one instead. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: 'Accounts, passkeys, invites, notes, shares, files',
    up(db) {
      db.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL,
          username_lower TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          banned_at INTEGER
        );
        CREATE TABLE credentials (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          public_key BLOB NOT NULL,
          counter INTEGER NOT NULL,
          transports TEXT NOT NULL,
          name TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
        CREATE INDEX credentials_user ON credentials(user_id);
        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER NOT NULL
        );
        CREATE TABLE invites (
          code TEXT PRIMARY KEY,
          note TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          used_by TEXT,
          used_at INTEGER
        );
        CREATE TABLE device_links (
          code TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
        INSERT INTO counters (name, value) VALUES ('seq', 0);
        CREATE TABLE notes (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          deleted INTEGER NOT NULL DEFAULT 0,
          payload BLOB NOT NULL
        );
        CREATE INDEX notes_owner_seq ON notes(owner_id, seq);
        CREATE TABLE shares (
          note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          can_write INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          PRIMARY KEY (note_id, user_id)
        );
        CREATE INDEX shares_user ON shares(user_id);
        CREATE TABLE share_revocations (
          note_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          seq INTEGER NOT NULL
        );
        CREATE INDEX share_revocations_user ON share_revocations(user_id, seq);
        CREATE TABLE public_links (
          token TEXT PRIMARY KEY,
          note_id TEXT NOT NULL UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE files (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          mime TEXT NOT NULL,
          size INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          event TEXT NOT NULL,
          user_id TEXT,
          username TEXT,
          ip TEXT,
          detail TEXT
        );
      `);
    },
  },
  {
    version: 2,
    description: 'Optional passwords and admin accounts',
    up(db) {
      db.exec(`
        ALTER TABLE users ADD COLUMN password_hash TEXT;
        ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
        UPDATE users SET is_admin = 1 WHERE id = (SELECT id FROM users ORDER BY created_at, username_lower LIMIT 1);
      `);
    },
  },
  {
    version: 3,
    description: 'MCP access: OAuth clients and access tokens',
    up(db) {
      db.exec(`
        CREATE TABLE oauth_clients (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          redirect_uris TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE mcp_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          can_write INTEGER NOT NULL,
          access_hash TEXT NOT NULL UNIQUE,
          access_expires_at INTEGER,
          refresh_hash TEXT UNIQUE,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
        CREATE INDEX mcp_tokens_user ON mcp_tokens(user_id);
      `);
    },
  },
  {
    version: 4,
    description: 'Folder shares (the folder path is encrypted)',
    up(db) {
      db.exec(`
        CREATE TABLE folder_shares (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          can_write INTEGER NOT NULL,
          payload BLOB NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX folder_shares_owner ON folder_shares(owner_id);
        ALTER TABLE shares ADD COLUMN folder_share_id TEXT REFERENCES folder_shares(id) ON DELETE CASCADE;
      `);
    },
  },
  {
    version: 5,
    description: 'Folder share permissions: create and delete notes in the shared folder',
    up(db) {
      db.exec(`
        ALTER TABLE folder_shares ADD COLUMN can_create INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE folder_shares ADD COLUMN can_delete INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 6,
    description: 'Note version history (path and content are encrypted)',
    up(db) {
      db.exec(`
        CREATE TABLE note_versions (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          saved_at INTEGER NOT NULL,
          payload BLOB NOT NULL
        );
        CREATE INDEX note_versions_note ON note_versions(note_id, saved_at);
      `);
    },
  },
  {
    version: 7,
    description: 'Git sync target per user (url, email, token and commit message are encrypted)',
    up(db) {
      db.exec(`
        CREATE TABLE git_sync (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          enabled INTEGER NOT NULL DEFAULT 1,
          payload BLOB NOT NULL,
          last_run_at INTEGER,
          last_status TEXT,
          last_error TEXT
        );
      `);
    },
  },
  {
    version: 8,
    description: 'user profile pictures (avatar id & mime)',
    up: (db) => {
      db.exec('ALTER TABLE users ADD COLUMN avatar_id TEXT; ALTER TABLE users ADD COLUMN avatar_mime TEXT;');
    },
  },
  {
    version: 9,
    description: 'External sign-in identities (GitLab OAuth) linked to accounts',
    up: (db) => {
      db.exec(`
        CREATE TABLE external_logins (
          provider TEXT NOT NULL,
          subject TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          username TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (provider, subject)
        );
        CREATE UNIQUE INDEX external_logins_user ON external_logins(user_id, provider);
      `);
    },
  },
  {
    version: 10,
    description: 'Import tokens for the import CLI (only SHA-256 hashes of the secrets)',
    up: (db) => {
      db.exec(`
        CREATE TABLE import_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
        CREATE INDEX import_tokens_user ON import_tokens(user_id);
      `);
    },
  },
  {
    version: 11,
    description: 'Git sync removed: drop its table (encrypted repository URLs and access tokens)',
    up: (db) => {
      db.exec('DROP TABLE IF EXISTS git_sync;');
    },
  },
  {
    version: 12,
    description: 'Trash: deleted notes keep their path and content (encrypted) until restored or purged',
    up: (db) => {
      db.exec(`
        CREATE TABLE trash (
          note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          deleted_at INTEGER NOT NULL,
          deleted_by TEXT,
          batch TEXT,
          payload BLOB NOT NULL
        );
        CREATE INDEX trash_owner ON trash(owner_id, deleted_at);
      `);
    },
  },
  {
    version: 13,
    description: 'Calendar feeds (ICS) for due tasks: hashed secrets, filter options encrypted',
    up: (db) => {
      db.exec(`
        CREATE TABLE calendar_feeds (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          options BLOB NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
        CREATE INDEX calendar_feeds_user ON calendar_feeds(user_id);
      `);
    },
  },
  {
    version: 14,
    description: 'Web Push reminders: VAPID keys, push subscriptions per device (encrypted), sent log',
    up: (db) => {
      db.exec(`
        CREATE TABLE push_keys (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          public_key TEXT NOT NULL,
          private_key BLOB NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE push_subscriptions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          endpoint_hash TEXT NOT NULL UNIQUE,
          target BLOB NOT NULL,
          name TEXT NOT NULL,
          settings TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_sent_at INTEGER
        );
        CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);
        CREATE TABLE push_sent (
          subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          sent_at INTEGER NOT NULL,
          PRIMARY KEY (subscription_id, key)
        );
      `);
    },
  },
  {
    version: 15,
    description: 'Apple Shortcuts tokens (only SHA-256 hashes of the secrets)',
    up: (db) => {
      db.exec(`
        CREATE TABLE shortcut_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
        CREATE INDEX shortcut_tokens_user ON shortcut_tokens(user_id);
      `);
    },
  },
  {
    version: 16,
    description: 'Text of PDF and image attachments for the full-text search (encrypted, #37)',
    up: (db) => {
      db.exec(`
        CREATE TABLE attachment_text (
          file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
          status TEXT NOT NULL,
          pages BLOB,
          ocr INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 17,
    description: 'One-way sync to Confluence: connection per user, syncs and page mapping (encrypted, #48)',
    up: (db) => {
      db.exec(`
        CREATE TABLE confluence_accounts (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          data BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE confluence_syncs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          note_id TEXT,
          data BLOB NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX confluence_syncs_user ON confluence_syncs(user_id);
        CREATE TABLE confluence_pages (
          note_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          sync_id TEXT NOT NULL REFERENCES confluence_syncs(id) ON DELETE CASCADE,
          page_id TEXT,
          data BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX confluence_pages_sync ON confluence_pages(sync_id);
      `);
    },
  },
  {
    version: 18,
    description: 'Release versioning of notes: opt-in per note, immutable SemVer releases (encrypted, #53)',
    up: (db) => {
      db.exec(`
        CREATE TABLE note_versioning (
          note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
          enabled INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE note_releases (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          major INTEGER NOT NULL,
          minor INTEGER NOT NULL,
          patch INTEGER NOT NULL,
          released_at INTEGER NOT NULL,
          payload BLOB NOT NULL,
          UNIQUE (note_id, major, minor, patch)
        );
        CREATE INDEX note_releases_note ON note_releases(note_id);
        CREATE TRIGGER note_releases_immutable BEFORE UPDATE ON note_releases
        BEGIN
          SELECT RAISE(ABORT, 'released versions are immutable');
        END;
      `);
    },
  },
  {
    version: 19,
    description: 'Groups: a group is an account-like owner of notes and attachments, members have a role (#58)',
    up: (db) => {
      db.exec(`
        ALTER TABLE users ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE group_members (
          group_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'reader')),
          seq INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (group_id, user_id)
        );
        CREATE INDEX group_members_user ON group_members(user_id);
      `);
    },
  },
  {
    version: 20,
    description: 'Server settings set in the admin area, e.g. the backup schedule (#65)',
    up: (db) => {
      db.exec(`
        CREATE TABLE server_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 21,
    description: 'Storage quotas per account and group, set in the admin area (#91)',
    up: (db) => {
      db.exec(`
        CREATE TABLE storage_quotas (
          owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          quota_bytes INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 22,
    description: 'Activity of groups and shared notes, and when each user last opened a note (#70)',
    up: (db) => {
      db.exec(`
        CREATE TABLE activity (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          note_id TEXT,
          actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          kind TEXT NOT NULL,
          at INTEGER NOT NULL,
          hour INTEGER NOT NULL,
          count INTEGER NOT NULL,
          payload BLOB NOT NULL
        );
        CREATE INDEX activity_owner ON activity(owner_id, at);
        CREATE INDEX activity_note ON activity(note_id, actor_id, hour);
        CREATE INDEX activity_at ON activity(at);
        CREATE TABLE activity_seen (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          note_id TEXT NOT NULL,
          seen_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, note_id)
        );
      `);
    },
  },
  {
    version: 23,
    description: 'Notifications: mentions in notes and comments (#69, #68)',
    up: (db) => {
      db.exec(`
        CREATE TABLE notifications (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          note_id TEXT NOT NULL,
          actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          at INTEGER NOT NULL,
          read_at INTEGER,
          payload BLOB NOT NULL
        );
        CREATE INDEX notifications_user ON notifications(user_id, at);
      `);
    },
  },
  {
    version: 24,
    description: 'Comment threads anchored to passages of notes (#68)',
    up: (db) => {
      db.exec(`
        CREATE TABLE comment_threads (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          resolved_at INTEGER,
          payload BLOB NOT NULL
        );
        CREATE INDEX comment_threads_note ON comment_threads(note_id);
      `);
    },
  },
  {
    version: 25,
    description: 'Tickets: ticket number counters per owner and project key, features groups switch on for all members',
    up: (db) => {
      db.exec(`
        CREATE TABLE ticket_counters (
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          key_mac TEXT NOT NULL,
          value INTEGER NOT NULL,
          PRIMARY KEY (owner_id, key_mac)
        );
        ALTER TABLE users ADD COLUMN group_features TEXT;
      `);
    },
  },
  {
    version: 26,
    description: 'Accent color per account (Werkbank design)',
    up: (db) => {
      // Guarded, so a database that already has the column (an early build of the design) migrates too
      const cols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      if (!cols.some((c) => c.name === 'accent')) db.exec('ALTER TABLE users ADD COLUMN accent TEXT');
    },
  },
  {
    version: 27,
    description: 'Ticket workflows: webhooks of GitLab/GitHub that run the automations of a project',
    up: (db) => {
      db.exec(`
        CREATE TABLE ticket_hooks (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_at INTEGER,
          payload BLOB NOT NULL
        );
        CREATE INDEX ticket_hooks_note ON ticket_hooks(note_id);
      `);
    },
  },
  {
    version: 28,
    description: 'Synced remote notes: the kept copy of their document and when it is read again',
    up: (db) => {
      db.exec(`
        CREATE TABLE remote_snapshots (
          note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
          next_at INTEGER NOT NULL,
          payload BLOB
        );
        CREATE INDEX remote_snapshots_due ON remote_snapshots(next_at);
      `);
    },
  },
  {
    version: 29,
    description: 'Optional display name per account (set by the user or taken from GitLab)',
    up: (db) => {
      db.exec('ALTER TABLE users ADD COLUMN display_name TEXT');
    },
  },
  {
    version: 30,
    description: 'Development cockpit: personal GitLab/Jira connections and the dashboards whose widgets notify',
    up: (db) => {
      db.exec(`
        CREATE TABLE cockpit_connections (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          data BLOB NOT NULL,
          PRIMARY KEY (user_id, provider)
        );
        CREATE TABLE cockpit_watches (
          note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          next_at INTEGER NOT NULL,
          payload BLOB NOT NULL
        );
        CREATE INDEX cockpit_watches_due ON cockpit_watches(next_at);
      `);
    },
  },
  {
    version: 31,
    description: 'Plugins: the schema steps each build-time plugin has applied, with a checksum per step',
    up: (db) => {
      db.exec(`
        CREATE TABLE plugin_migrations (
          plugin_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          description TEXT NOT NULL,
          checksum TEXT NOT NULL,
          applied_at INTEGER NOT NULL,
          PRIMARY KEY (plugin_id, version)
        );
      `);
    },
  },
  {
    version: 32,
    description: 'Central webhooks of GitLab/GitHub for the event bus, and the delivery ids they already took',
    up: (db) => {
      db.exec(`
        CREATE TABLE event_sources (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_at INTEGER,
          payload BLOB NOT NULL
        );
        CREATE INDEX event_sources_owner ON event_sources(owner_id);
        CREATE TABLE event_deliveries (
          source_id TEXT NOT NULL REFERENCES event_sources(id) ON DELETE CASCADE,
          delivery TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (source_id, delivery)
        );
        CREATE INDEX event_deliveries_at ON event_deliveries(at);
      `);
    },
  },
  {
    version: 33,
    description: 'Folder websites: an own folder published read-only under a slug (looked up by its keyed hash, folder and slug encrypted)',
    up: (db) => {
      db.exec(`
        CREATE TABLE public_sites (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          slug_mac TEXT NOT NULL UNIQUE,
          payload BLOB NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX public_sites_owner ON public_sites(owner_id);
      `);
    },
  },
  {
    version: 34,
    description: 'Process actions: which notifications and notes of stage scripts were carried out (the outcome encrypted)',
    up: (db) => {
      db.exec(`
        CREATE TABLE process_actions (
          note_id TEXT NOT NULL,
          action_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          payload BLOB NOT NULL,
          PRIMARY KEY (note_id, action_id)
        );
        CREATE INDEX process_actions_at ON process_actions(at);
      `);
    },
  },
  {
    version: 35,
    description: 'Access rules: who may use a protected area (a plugin) besides the admins',
    up: (db) => {
      db.exec(`
        CREATE TABLE access_rules (
          resource TEXT PRIMARY KEY,
          grants TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          updated_by TEXT
        );
      `);
    },
  },
  {
    version: 36,
    description: 'Cached encrypted catalog metadata per note for light pulls in online mode',
    up: (db) => {
      db.exec('ALTER TABLE notes ADD COLUMN meta BLOB');
    },
  },
  {
    version: 37,
    description: 'Per-space online mode override (null = KLADDE_MODE default, online, or offline)',
    up: (db) => {
      db.exec('ALTER TABLE users ADD COLUMN online_mode TEXT');
    },
  },
  {
    version: 38,
    description: 'Encrypted group quick links and their revision',
    up: (db) => {
      db.exec('ALTER TABLE users ADD COLUMN group_quick_links BLOB; ALTER TABLE users ADD COLUMN group_quick_links_version INTEGER NOT NULL DEFAULT 0');
    },
  },
];

/** The schema version this build migrates to */
export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function migrate(db: DatabaseSync, migrations: Migration[] = MIGRATIONS): number[] {
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  const applied: number[] = [];
  for (const step of migrations) {
    if (step.version <= current) continue;
    db.exec('BEGIN');
    try {
      step.up(db);
      db.exec(`PRAGMA user_version = ${step.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Database migration ${step.version} (${step.description}) failed: ${(err as Error).message}`, { cause: err });
    }
    applied.push(step.version);
  }
  return applied;
}

function restrictFile(filePath: string) {
  for (const [file, mode] of [
    [path.dirname(filePath), 0o700],
    [filePath, 0o600],
    [`${filePath}-wal`, 0o600],
    [`${filePath}-shm`, 0o600],
  ] as const) {
    try {
      fs.chmodSync(file, mode);
    } catch {
      // Not there yet (WAL files appear with the first write) or not ours to change
    }
  }
}

/** Consistent copy of the whole database while the server keeps running (VACUUM INTO); older backups beyond `keep` are deleted */
export function backupDatabase(db: DatabaseSync, dir: string, keep = 7, now = new Date()): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const target = path.join(dir, `kladde-${stamp}.sqlite`);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  fs.chmodSync(target, 0o600);
  const backups = fs
    .readdirSync(dir)
    .filter((name) => /^kladde-[\d-]+\.sqlite$/.test(name))
    .sort();
  for (const old of backups.slice(0, Math.max(0, backups.length - keep))) fs.rmSync(path.join(dir, old));
  return target;
}

/** Opens the SQLite file (or ':memory:') shared by all stores and migrates it */
export function openDatabase(filePath: string, opts?: { backupDir?: string }): DatabaseSync {
  const existed = filePath !== ':memory:' && fs.existsSync(filePath);
  if (filePath !== ':memory:') fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 2000; PRAGMA foreign_keys = ON;');
  if (filePath !== ':memory:') restrictFile(filePath);
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  const latest = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
  if (existed && current > 0 && current < latest && opts?.backupDir) {
    try {
      backupDatabase(db, opts.backupDir);
    } catch (err) {
      console.error('Pre-migration backup failed:', err);
    }
  }
  const applied = migrate(db);
  if (applied.length > 0 && filePath !== ':memory:') console.log(`Datenbank auf Schema ${applied[applied.length - 1]} gebracht (${filePath})`);
  return db;
}

/** Runs `fn` in one transaction */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
