import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  scryptSync,
} from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const KEY_AAD = Buffer.from('secret-sauce-key-v1');
const ENTRY_AAD_PREFIX = 'secret-sauce-entry-v1:';
const KDF = { N: 32_768, r: 8, p: 1 };

export class VaultError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function deriveKey(passphrase, salt) {
  return scryptSync(passphrase, salt, 32, { ...KDF, maxmem: 64 * 1024 * 1024 });
}

function wrapKey(dataKey, passphrase, salt) {
  const wrappingKey = deriveKey(passphrase, salt);
  try {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
    cipher.setAAD(KEY_AAD);
    const ciphertext = Buffer.concat([cipher.update(dataKey), cipher.final()]);
    return {
      nonce,
      tag: cipher.getAuthTag(),
      ciphertext,
    };
  } finally {
    wrappingKey.fill(0);
  }
}

function unwrapKey(config, passphrase) {
  const wrappingKey = deriveKey(passphrase, Buffer.from(config.salt, 'base64'));
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      wrappingKey,
      Buffer.from(config.nonce, 'base64'),
    );
    decipher.setAAD(KEY_AAD);
    decipher.setAuthTag(Buffer.from(config.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(config.wrappedKey, 'base64')),
      decipher.final(),
    ]);
  } finally {
    wrappingKey.fill(0);
  }
}

function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
}

function validateEntry(input) {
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
    this.database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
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
    `);
    this.key = null;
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

  initialize(passphrase) {
    if (this.initialized) throw new VaultError('The journal is already initialized.', 409);
    if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 1024) {
      throw new VaultError('Passphrase must contain 12–1024 characters.');
    }
    const dataKey = randomBytes(32);
    try {
      const salt = randomBytes(16);
      const wrapped = wrapKey(dataKey, passphrase, salt);
      const config = {
        version: 1,
        kdf: 'scrypt',
        ...KDF,
        salt: salt.toString('base64'),
        nonce: wrapped.nonce.toString('base64'),
        tag: wrapped.tag.toString('base64'),
        wrappedKey: wrapped.ciphertext.toString('base64'),
      };
      this.database.prepare(
        "INSERT INTO metadata (key, value) VALUES ('encryption', ?)",
      ).run(JSON.stringify(config));
      this.key = Buffer.from(dataKey);
    } finally {
      dataKey.fill(0);
    }
    return this.status();
  }

  unlock(passphrase) {
    if (!this.initialized) throw new VaultError('Create your journal first.');
    if (typeof passphrase !== 'string' || passphrase.length > 1024) {
      throw new VaultError('Incorrect passphrase.', 401);
    }
    const row = this.database.prepare(
      "SELECT value FROM metadata WHERE key = 'encryption'",
    ).get();
    let dataKey;
    try {
      dataKey = unwrapKey(JSON.parse(row.value), passphrase);
    } catch {
      throw new VaultError('Incorrect passphrase.', 401);
    }
    this.lock();
    this.key = dataKey;
    return this.status();
  }

  verifyPassphrase(passphrase) {
    this.requireKey();
    if (typeof passphrase !== 'string' || passphrase.length > 1024) return false;
    const row = this.database.prepare(
      "SELECT value FROM metadata WHERE key = 'encryption'",
    ).get();
    let verifiedKey;
    try {
      verifiedKey = unwrapKey(JSON.parse(row.value), passphrase);
      return true;
    } catch {
      return false;
    } finally {
      if (verifiedKey) verifiedKey.fill(0);
    }
  }

  changePassphrase(currentPassphrase, newPassphrase) {
    const dataKey = this.requireKey();
    if (typeof newPassphrase !== 'string' || newPassphrase.length < 12 || newPassphrase.length > 1024) {
      throw new VaultError('New passphrase must contain 12–1024 characters.');
    }
    if (currentPassphrase === newPassphrase) {
      throw new VaultError('Choose a different new passphrase.');
    }
    const row = this.database.prepare(
      "SELECT value FROM metadata WHERE key = 'encryption'",
    ).get();
    let verifiedKey;
    try {
      verifiedKey = unwrapKey(JSON.parse(row.value), currentPassphrase);
    } catch {
      throw new VaultError('Current passphrase is incorrect.', 403);
    } finally {
      if (verifiedKey) verifiedKey.fill(0);
    }

    const salt = randomBytes(16);
    const wrapped = wrapKey(dataKey, newPassphrase, salt);
    const config = {
      version: 1,
      kdf: 'scrypt',
      ...KDF,
      salt: salt.toString('base64'),
      nonce: wrapped.nonce.toString('base64'),
      tag: wrapped.tag.toString('base64'),
      wrappedKey: wrapped.ciphertext.toString('base64'),
    };
    this.database.prepare(
      "UPDATE metadata SET value = ? WHERE key = 'encryption'",
    ).run(JSON.stringify(config));
    return this.status();
  }

  lock() {
    if (this.key) this.key.fill(0);
    this.key = null;
  }

  requireKey() {
    if (!this.key) throw new VaultError('The journal is locked.', 401);
    return this.key;
  }

  encrypt(entry) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.requireKey(), nonce);
    cipher.setAAD(Buffer.from(`${ENTRY_AAD_PREFIX}${entry.id}`));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(entry), 'utf8'),
      cipher.final(),
    ]);
    return { nonce, tag: cipher.getAuthTag(), ciphertext };
  }

  decrypt(row) {
    const decipher = createDecipheriv('aes-256-gcm', this.requireKey(), row.nonce);
    decipher.setAAD(Buffer.from(`${ENTRY_AAD_PREFIX}${row.id}`));
    decipher.setAuthTag(row.tag);
    const plaintext = Buffer.concat([decipher.update(row.ciphertext), decipher.final()]);
    const entry = JSON.parse(plaintext.toString('utf8'));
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

  deleteEntry(id) {
    this.requireKey();
    const result = this.database.prepare('DELETE FROM entries WHERE id = ?').run(id);
    if (!result.changes) throw new VaultError('Entry not found.', 404);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.lock();
    this.database.close();
  }
}
