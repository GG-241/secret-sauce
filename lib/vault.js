import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
  scryptSync,
} from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { VaultError } from './errors.js';
import { contentOf, mergedHistory, newRevision, versionOf } from './revisions.js';
import { fingerprintOf } from './secretkey.js';

export { VaultError };

const KEY_AADS = new Map([
  [1, Buffer.from('secret-sauce-key-v1')],
  [2, Buffer.from('secret-sauce-key-v2')],
]);
const ENTRY_AAD_PREFIX = 'secret-sauce-entry-v1:';
// Deletion markers are bound separately, so one can never pass for an entry.
const DELETION_AAD_PREFIX = 'secret-sauce-deletion-v1:';
const SEALED_TABLES = [['entries', ENTRY_AAD_PREFIX], ['deletions', DELETION_AAD_PREFIX]];
const KEY_VERSION = 2;
const KDF = Object.freeze({ N: 131_072, r: 8, p: 1 });
// A key record is read from a file that may come from someone else's backup, so its
// cost settings are bounded: at most 256 MB of memory per attempt.
const MIN_N = 2 ** 15;
const MAX_N = 2 ** 18;
const MAX_P = 3;

function deriveKey(passphrase, salt, { N, r, p }) {
  return scryptSync(passphrase, salt, 32, { N, r, p, maxmem: 128 * r * (N + p + 2) + 1024 * 1024 });
}

// With a secret key, the wrapping key needs both the passphrase and that key.
function deriveWrappingKey(passphrase, record, secretKey) {
  const salt = Buffer.from(record.salt, 'base64');
  const stretched = deriveKey(passphrase, salt, record);
  if (!record.secretKey) return stretched;
  const material = Buffer.concat([stretched, secretKey]);
  try {
    return Buffer.from(hkdfSync('sha256', material, salt, 'secret-sauce-kek-with-secret-key-v1', 32));
  } finally {
    material.fill(0);
    stretched.fill(0);
  }
}

function createKeyRecord(dataKey, passphrase, secretKey = null) {
  const record = {
    version: KEY_VERSION,
    kdf: 'scrypt',
    ...KDF,
    salt: randomBytes(16).toString('base64'),
    ...(secretKey ? { secretKey: { fingerprint: fingerprintOf(secretKey) } } : {}),
  };
  const wrappingKey = deriveWrappingKey(passphrase, record, secretKey);
  try {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
    cipher.setAAD(KEY_AADS.get(KEY_VERSION));
    const wrapped = Buffer.concat([cipher.update(dataKey), cipher.final()]);
    return {
      ...record,
      nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      wrappedKey: wrapped.toString('base64'),
    };
  } finally {
    wrappingKey.fill(0);
  }
}

// Problems with the record itself use status 422, so they are never counted as a
// wrong passphrase.
function parseKeyRecord(value) {
  const damaged = () => new VaultError('This journal’s key record is damaged. It was not changed.', 422);
  let record;
  try {
    record = JSON.parse(value);
  } catch {
    throw damaged();
  }
  if (!KEY_AADS.has(record?.version)) {
    throw new VaultError('This journal was saved by a newer or unknown version of Secret Sauce. It was not changed.', 422);
  }
  const { kdf, N, r, p } = record;
  const usable = kdf === 'scrypt'
    && Number.isInteger(N) && N >= MIN_N && N <= MAX_N && (N & (N - 1)) === 0
    && r === KDF.r
    && Number.isInteger(p) && p >= 1 && p <= MAX_P
    && ['salt', 'nonce', 'tag', 'wrappedKey'].every(
      (field) => typeof record[field] === 'string' && record[field],
    )
    && (record.secretKey === undefined
      || (record.version >= 2 && /^[0-9a-f]{32}$/.test(record.secretKey?.fingerprint)));
  if (!usable) throw damaged();
  return record;
}

function unwrapKey(record, passphrase, secretKey) {
  const wrappingKey = deriveWrappingKey(passphrase, record, secretKey);
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      wrappingKey,
      Buffer.from(record.nonce, 'base64'),
    );
    decipher.setAAD(KEY_AADS.get(record.version));
    decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(record.wrappedKey, 'base64')),
      decipher.final(),
    ]);
  } finally {
    wrappingKey.fill(0);
  }
}

function seal(id, plaintext, key, prefix = ENTRY_AAD_PREFIX) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(`${prefix}${id}`));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, tag: cipher.getAuthTag(), ciphertext };
}

function open(row, key, prefix = ENTRY_AAD_PREFIX) {
  const decipher = createDecipheriv('aes-256-gcm', key, row.nonce);
  decipher.setAAD(Buffer.from(`${prefix}${row.id}`));
  decipher.setAuthTag(row.tag);
  return Buffer.concat([decipher.update(row.ciphertext), decipher.final()]);
}

function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
}

export function validateEntry(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new VaultError('Entry must be an object.');
  }
  if (typeof input.date !== 'string' || !validDate(input.date)) {
    throw new VaultError('A valid entry date is required.');
  }
  if (typeof input.text !== 'string' || !input.text.trim()) {
    throw new VaultError('Entry text is required.');
  }
  if (input.text.length > 100_000) {
    throw new VaultError('Entry text must be at most 100,000 characters.');
  }
  if (!Array.isArray(input.emotions) || input.emotions.length > 12) {
    throw new VaultError('Emotions must be an array with at most 12 items.');
  }
  const emotions = [...new Set(input.emotions.map((emotion) => {
    if (typeof emotion !== 'string' || !emotion.trim() || emotion.length > 40) {
      throw new VaultError('Each emotion must contain 1–40 characters.');
    }
    return emotion.trim();
  }))];
  if (typeof input.location !== 'string' || input.location.length > 200) {
    throw new VaultError('Location must be a string of at most 200 characters.');
  }
  const time = input.time ?? '';
  if (typeof time !== 'string' || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw new VaultError('Time must be blank or a valid HH:MM value.');
  }
  return {
    date: input.date,
    time,
    text: input.text.trim(),
    emotions,
    location: input.location.trim(),
  };
}

function compareEntries(a, b) {
  const byDate = b.date.localeCompare(a.date);
  if (byDate) return byDate;
  const aOrdered = Number.isInteger(a.position);
  const bOrdered = Number.isInteger(b.position);
  if (aOrdered && bOrdered && a.position !== b.position) return a.position - b.position;
  if (aOrdered !== bOrdered) return aOrdered ? -1 : 1;
  return b.createdAt.localeCompare(a.createdAt);
}

export class Vault {
  constructor(databasePath) {
    if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    // secure_delete overwrites replaced key records instead of leaving them in free pages.
    this.database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY,
        nonce BLOB NOT NULL,
        tag BLOB NOT NULL,
        ciphertext BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deletions (
        id TEXT PRIMARY KEY,
        nonce BLOB NOT NULL,
        tag BLOB NOT NULL,
        ciphertext BLOB NOT NULL
      );
    `);
    this.key = null;
    this.secretKey = null;
    this.closed = false;
  }

  get initialized() {
    return Boolean(this.database.prepare(
      "SELECT value FROM metadata WHERE key = 'encryption'",
    ).get());
  }

  get unlocked() {
    return this.key !== null;
  }

  status() {
    return { initialized: this.initialized, unlocked: this.unlocked };
  }

  initialize(passphrase, { secretKey = null } = {}) {
    if (this.initialized) throw new VaultError('The journal is already initialized.', 409);
    if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 1024) {
      throw new VaultError('Passphrase must contain 12–1024 characters.');
    }
    const dataKey = randomBytes(32);
    try {
      this.database.prepare(
        "INSERT INTO metadata (key, value) VALUES ('encryption', ?)",
      ).run(JSON.stringify(createKeyRecord(dataKey, passphrase, secretKey)));
      this.key = Buffer.from(dataKey);
      this.secretKey = secretKey ? Buffer.from(secretKey) : null;
    } finally {
      dataKey.fill(0);
    }
    return this.status();
  }

  readKeyRecord() {
    const row = this.database.prepare(
      "SELECT value FROM metadata WHERE key = 'encryption'",
    ).get();
    return parseKeyRecord(row?.value);
  }

  writeKeyRecord(record) {
    this.database.prepare(
      "UPDATE metadata SET value = ? WHERE key = 'encryption'",
    ).run(JSON.stringify(record));
  }

  // Rewrites the database and empties the write-ahead log so that superseded key
  // records and ciphertext do not linger. Failing to do so does not undo a change.
  scrub() {
    try {
      this.database.exec('VACUUM');
      this.database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // Another connection is busy; the next key change tries again.
    }
  }

  // The fingerprint of the secret key this journal needs, or null.
  secretKeyFingerprint() {
    if (!this.initialized) return null;
    return this.readKeyRecord().secretKey?.fingerprint ?? null;
  }

  unlock(passphrase, { secretKey = null } = {}) {
    if (!this.initialized) throw new VaultError('Create your journal first.');
    if (typeof passphrase !== 'string' || passphrase.length > 1024) {
      throw new VaultError('Incorrect passphrase.', 401);
    }
    const record = this.readKeyRecord();
    if (record.secretKey) {
      // Neither case is a passphrase guess, so neither is counted as one.
      if (!secretKey) {
        throw new VaultError('This journal also needs its secret key.', 428, 'secret-key-required');
      }
      if (fingerprintOf(secretKey) !== record.secretKey.fingerprint) {
        throw new VaultError('That secret key belongs to another journal or is an older one.', 422, 'secret-key-wrong');
      }
    }
    let dataKey;
    try {
      dataKey = unwrapKey(record, passphrase, secretKey);
    } catch {
      throw new VaultError('Incorrect passphrase.', 401);
    }
    this.lock();
    this.key = dataKey;
    this.secretKey = record.secretKey ? Buffer.from(secretKey) : null;
    if (record.version < KEY_VERSION) {
      try {
        this.writeKeyRecord(createKeyRecord(dataKey, passphrase));
        this.scrub();
      } catch {
        // The journal stays in its old format and is upgraded at a later unlock.
      }
    }
    return this.status();
  }

  verifyPassphrase(passphrase) {
    this.requireKey();
    if (typeof passphrase !== 'string' || passphrase.length > 1024) return false;
    const record = this.readKeyRecord();
    let verifiedKey;
    try {
      verifiedKey = unwrapKey(record, passphrase, this.secretKey);
      return true;
    } catch {
      return false;
    } finally {
      if (verifiedKey) verifiedKey.fill(0);
    }
  }

  // Replaces the data key as well as the passphrase, so someone who breaks an old
  // copy of the journal cannot use that key to read entries saved afterwards.
  changePassphrase(currentPassphrase, newPassphrase) {
    this.requireKey();
    if (typeof newPassphrase !== 'string' || newPassphrase.length < 12 || newPassphrase.length > 1024) {
      throw new VaultError('New passphrase must contain 12–1024 characters.');
    }
    if (currentPassphrase === newPassphrase) {
      throw new VaultError('Choose a different new passphrase.');
    }
    if (!this.verifyPassphrase(currentPassphrase)) {
      throw new VaultError('Current passphrase is incorrect.', 403);
    }
    this.replaceDataKey((dataKey) => createKeyRecord(dataKey, newPassphrase, this.secretKey));
    return this.status();
  }

  // Turns the secret key on (or off, with null). The data key is replaced too.
  setSecretKey(passphrase, secretKey) {
    this.requireKey();
    if (!this.verifyPassphrase(passphrase)) {
      throw new VaultError('Passphrase is incorrect.', 403);
    }
    this.replaceDataKey((dataKey) => createKeyRecord(dataKey, passphrase, secretKey));
    this.secretKey?.fill(0);
    this.secretKey = secretKey ? Buffer.from(secretKey) : null;
  }

  replaceDataKey(recordFor) {
    const previousKey = this.requireKey();
    const nextKey = randomBytes(32);
    try {
      const record = recordFor(nextKey);
      this.database.exec('BEGIN IMMEDIATE');
      try {
        for (const [table, prefix] of SEALED_TABLES) {
          const rows = this.database.prepare(`SELECT id, nonce, tag, ciphertext FROM ${table}`).all();
          const update = this.database.prepare(
            `UPDATE ${table} SET nonce = ?, tag = ?, ciphertext = ? WHERE id = ?`,
          );
          for (const row of rows) {
            const plaintext = open(row, previousKey, prefix);
            const sealed = seal(row.id, plaintext, nextKey, prefix);
            plaintext.fill(0);
            update.run(sealed.nonce, sealed.tag, sealed.ciphertext, row.id);
          }
        }
        this.writeKeyRecord(record);
        this.database.exec('COMMIT');
      } catch (error) {
        this.database.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      nextKey.fill(0);
      throw error;
    }
    previousKey.fill(0);
    this.key = nextKey;
    this.scrub();
  }

  lock() {
    if (this.key) this.key.fill(0);
    this.key = null;
    if (this.secretKey) this.secretKey.fill(0);
    this.secretKey = null;
  }

  requireKey() {
    if (!this.key) throw new VaultError('The journal is locked.', 401);
    return this.key;
  }

  encrypt(entry) {
    return seal(entry.id, Buffer.from(JSON.stringify(entry), 'utf8'), this.requireKey());
  }

  decrypt(row) {
    const entry = JSON.parse(open(row, this.requireKey()).toString('utf8'));
    return {
      ...entry,
      time: typeof entry.time === 'string' ? entry.time : '',
      position: Number.isInteger(entry.position) ? entry.position : null,
    };
  }

  listEntries() {
    this.requireKey();
    const rows = this.database.prepare(
      'SELECT id, nonce, tag, ciphertext FROM entries',
    ).all();
    return rows.map((row) => this.decrypt(row)).sort(compareEntries);
  }

  nextTopPosition(date, excludingId) {
    const siblings = this.listEntries().filter(
      (entry) => entry.date === date && entry.id !== excludingId,
    );
    if (!siblings.length) return 0;
    const positions = siblings
      .map((entry) => entry.position)
      .filter((position) => Number.isInteger(position));
    return positions.length ? Math.min(...positions) - 1 : -1;
  }

  createEntry(input) {
    const values = validateEntry(input);
    const now = new Date().toISOString();
    const entry = {
      id: randomUUID(),
      ...values,
      position: this.nextTopPosition(values.date),
      createdAt: now,
      updatedAt: now,
      rev: newRevision(),
      history: [],
    };
    const encrypted = this.encrypt(entry);
    this.database.prepare(
      'INSERT INTO entries (id, nonce, tag, ciphertext) VALUES (?, ?, ?, ?)',
    ).run(entry.id, encrypted.nonce, encrypted.tag, encrypted.ciphertext);
    return entry;
  }

  updateEntry(id, input) {
    this.requireKey();
    const existing = this.database.prepare(
      'SELECT id, nonce, tag, ciphertext FROM entries WHERE id = ?',
    ).get(id);
    if (!existing) throw new VaultError('Entry not found.', 404);
    const previous = this.decrypt(existing);
    const values = validateEntry(input);
    const dateChanged = values.date !== previous.date;
    const entry = {
      ...values,
      id,
      position: dateChanged
        ? this.nextTopPosition(values.date, id)
        : previous.position,
      createdAt: previous.createdAt,
      updatedAt: new Date().toISOString(),
    };
    // Saving without changing anything keeps the same revision.
    if (contentOf(entry) === contentOf(previous) && previous.rev) {
      entry.rev = previous.rev;
      entry.history = previous.history ?? [];
    } else {
      entry.rev = newRevision();
      entry.history = mergedHistory(entry.rev, versionOf(previous), previous.history ?? []);
    }
    const encrypted = this.encrypt(entry);
    this.database.prepare(
      'UPDATE entries SET nonce = ?, tag = ?, ciphertext = ? WHERE id = ?',
    ).run(encrypted.nonce, encrypted.tag, encrypted.ciphertext, id);
    return entry;
  }

  reorderEntries(date, ids) {
    this.requireKey();
    if (typeof date !== 'string' || !validDate(date)) {
      throw new VaultError('A valid date is required.');
    }
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
      throw new VaultError('Entry IDs must be an array of strings.');
    }
    const rows = this.database.prepare(
      'SELECT id, nonce, tag, ciphertext FROM entries',
    ).all();
    const dayRows = rows.map((row) => this.decrypt(row))
      .filter((entry) => entry.date === date);
    const expected = new Set(dayRows.map((entry) => entry.id));
    if (new Set(ids).size !== ids.length
      || ids.length !== expected.size
      || ids.some((id) => !expected.has(id))) {
      throw new VaultError('The ordering must contain every entry for that day exactly once.');
    }

    const byId = new Map(dayRows.map((entry) => [entry.id, entry]));
    this.database.exec('BEGIN');
    try {
      const update = this.database.prepare(
        'UPDATE entries SET nonce = ?, tag = ?, ciphertext = ? WHERE id = ?',
      );
      ids.forEach((id, position) => {
        const encrypted = this.encrypt({ ...byId.get(id), position });
        update.run(encrypted.nonce, encrypted.tag, encrypted.ciphertext, id);
      });
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    return this.listEntries().filter((entry) => entry.date === date);
  }

  transaction(work) {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.database.exec('COMMIT');
      return result;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  writeDeletion(marker) {
    const sealed = seal(
      marker.id, Buffer.from(JSON.stringify(marker), 'utf8'), this.requireKey(), DELETION_AAD_PREFIX,
    );
    this.database.prepare(
      'INSERT OR REPLACE INTO deletions (id, nonce, tag, ciphertext) VALUES (?, ?, ?, ?)',
    ).run(marker.id, sealed.nonce, sealed.tag, sealed.ciphertext);
  }

  deleteEntry(id) {
    this.requireKey();
    const row = this.database.prepare(
      'SELECT id, nonce, tag, ciphertext FROM entries WHERE id = ?',
    ).get(id);
    if (!row) throw new VaultError('Entry not found.', 404);
    const entry = this.decrypt(row);
    this.transaction(() => {
      this.database.prepare('DELETE FROM entries WHERE id = ?').run(id);
      this.writeDeletion({
        id,
        deletedAt: new Date().toISOString(),
        rev: versionOf(entry),
        history: entry.history ?? [],
      });
    });
  }

  // Everything needed to compare this journal with another copy of it.
  snapshot() {
    const entries = new Map(this.listEntries().map((entry) => [entry.id, entry]));
    const deletions = new Map(
      this.database.prepare('SELECT id, nonce, tag, ciphertext FROM deletions').all()
        .map((row) => [row.id, JSON.parse(open(row, this.requireKey(), DELETION_AAD_PREFIX).toString('utf8'))]),
    );
    return { entries, deletions };
  }

  // Applies the result of merge.applyChoices, all of it or none of it.
  applyMerge({ upserts, removals, markers, clearMarkers }) {
    this.requireKey();
    this.transaction(() => {
      for (const id of removals) this.database.prepare('DELETE FROM entries WHERE id = ?').run(id);
      for (const marker of markers) this.writeDeletion(marker);
      for (const id of clearMarkers) this.database.prepare('DELETE FROM deletions WHERE id = ?').run(id);

      const current = new Map(this.listEntries().map((entry) => [entry.id, entry]));
      const top = new Map();
      for (const entry of current.values()) {
        top.set(entry.date, Math.min(top.get(entry.date) ?? 1, entry.position ?? 0));
      }
      const write = this.database.prepare(
        'INSERT OR REPLACE INTO entries (id, nonce, tag, ciphertext) VALUES (?, ?, ?, ?)',
      );
      // Newcomers go to the top of their day, keeping their order among themselves.
      for (const incoming of [...upserts].sort((a, b) => (b.position ?? 0) - (a.position ?? 0))) {
        const existing = current.get(incoming.id);
        let position = existing?.position;
        if (!existing || existing.date !== incoming.date) {
          position = (top.get(incoming.date) ?? 1) - 1;
          top.set(incoming.date, position);
        }
        const entry = { ...incoming, position };
        const sealed = this.encrypt(entry);
        write.run(entry.id, sealed.nonce, sealed.tag, sealed.ciphertext);
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.lock();
    this.database.close();
  }
}
