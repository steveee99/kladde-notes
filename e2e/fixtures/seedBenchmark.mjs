import { noteMeta } from '@kladde/shared';
import { DataCipher } from '../../packages/server/dist/crypto.js';

// Seed the production read model with encrypted fixture data before measuring requests.
export function seedBenchmark(db, key, ownerId, notes) {
  const cipher = new DataCipher(Buffer.from(key, 'base64'));
  const insert = db.prepare(
    'INSERT INTO notes (id, owner_id, version, seq, created_at, updated_at, deleted, payload, meta) VALUES (?, ?, 1, ?, ?, ?, 0, ?, ?)'
  );
  db.exec('BEGIN IMMEDIATE');
  try {
    let seq = db.prepare("SELECT value FROM counters WHERE name = 'seq'").get().value;
    for (const { id, path, content, createdAt, updatedAt } of notes) {
      insert.run(
        id, ownerId, ++seq, createdAt, updatedAt,
        cipher.encryptJson({ path, content }, `note:${id}`),
        cipher.encryptJson({ path, meta: noteMeta(path, content, { updatedAt }) }, `note-meta:${id}`)
      );
    }
    db.prepare("UPDATE counters SET value = ? WHERE name = 'seq'").run(seq);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
