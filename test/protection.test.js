import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Vault } from '../lib/vault.js';
import { sampleEntry, startTestApp } from './helpers.js';

const secret = 'violet harbor cactus ledger';
const nextSecret = 'marble orbit kettle fathom';

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-kdf-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'journal.db');
}

function readConfig(path) {
  const database = new DatabaseSync(path);
  const row = database.prepare("SELECT value FROM metadata WHERE key = 'encryption'").get();
  database.close();
  return JSON.parse(row.value);
}

function writeConfig(path, config) {
  const database = new DatabaseSync(path);
  database.prepare("UPDATE metadata SET value = ? WHERE key = 'encryption'").run(JSON.stringify(config));
  database.close();
}

function storedRows(path) {
  const database = new DatabaseSync(path);
  const rows = database.prepare('SELECT id, ciphertext FROM entries ORDER BY id').all();
  database.close();
  return rows.map((row) => Buffer.from(row.ciphertext).toString('base64'));
}

function fileContains(path, text) {
  return [path, `${path}-wal`].filter(existsSync).some((file) => readFileSync(file).includes(text));
}

// Rewrites the key record exactly as version 1.0 stored it.
function makeVersionOne(path) {
  const vault = new Vault(path);
  vault.initialize(secret);
  const entries = [vault.createEntry(sampleEntry), vault.createEntry({ ...sampleEntry, text: 'Second.' })];
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const wrappingKey = scryptSync(secret, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
  cipher.setAAD(Buffer.from('secret-sauce-key-v1'));
  const wrapped = Buffer.concat([cipher.update(vault.key), cipher.final()]);
  vault.close();
  const config = {
    version: 1, kdf: 'scrypt', N: 32_768, r: 8, p: 1,
    salt: salt.toString('base64'), nonce: nonce.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), wrappedKey: wrapped.toString('base64'),
  };
  writeConfig(path, config);
  return { config, entries };
}

const ids = (entries) => entries.map((entry) => entry.id).sort();

test('new journals use key format 2 with the stronger scrypt setting', (t) => {
  const path = workspace(t);
  const vault = new Vault(path);
  vault.initialize(secret);
  vault.close();
  const { version, kdf, N, r, p } = readConfig(path);
  assert.deepEqual({ version, kdf, N, r, p }, { version: 2, kdf: 'scrypt', N: 131_072, r: 8, p: 1 });
});

test('a version 1 journal opens, upgrades and leaves no old key record behind', (t) => {
  const path = workspace(t);
  const { config, entries } = makeVersionOne(path);

  const wrong = new Vault(path);
  assert.throws(() => wrong.unlock('not the passphrase'), { status: 401 });
  wrong.close();
  assert.deepEqual(readConfig(path), config, 'a failed attempt must not change the journal');

  const vault = new Vault(path);
  vault.unlock(secret);
  assert.deepEqual(ids(vault.listEntries()), ids(entries));
  vault.close();
  const upgraded = readConfig(path);
  assert.equal(upgraded.version, 2);
  assert.equal(upgraded.N, 131_072);
  for (const old of [config.wrappedKey, config.salt]) {
    assert.equal(fileContains(path, old), false, 'old key material remains in the file');
  }

  const again = new Vault(path);
  again.unlock(secret);
  assert.equal(again.listEntries().length, 2);
  again.close();
});

test('an upgrade that cannot be written still unlocks and keeps the journal intact', (t) => {
  const path = workspace(t);
  const { config } = makeVersionOne(path);
  const vault = new Vault(path);
  vault.writeKeyRecord = () => { throw new Error('disk full'); };
  vault.unlock(secret);
  assert.equal(vault.listEntries().length, 2);
  vault.close();
  assert.deepEqual(readConfig(path), config);
});

test('unusable key records are reported without counting a failed attempt', async (t) => {
  const app = await startTestApp(t);
  const journal = await app.createJournal({
    name: 'Crafted', passphrase: secret, maxFailures: 3, failureAction: 'delete',
  });
  const path = app.journalPath(journal.id);
  await app.request('/api/lock', { method: 'POST' });
  const good = readConfig(path);
  const crafted = [
    { version: 3 }, { N: 2 ** 24 }, { N: 100_000 }, { N: 1024 }, { r: 64 }, { p: 999 },
    { kdf: 'md5' }, { salt: 5 },
  ];
  for (const change of crafted) {
    writeConfig(path, { ...good, ...change });
    const response = await app.request(`/api/journals/${journal.id}/unlock`, {
      method: 'POST', body: { passphrase: secret },
    });
    assert.equal(response.status, 422, JSON.stringify(change));
  }
  assert.equal(app.manager.get(journal.id).failures, 0);
  writeConfig(path, good);
  const response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase: secret },
  });
  assert.equal(response.status, 200);
});

test('changing the passphrase replaces the data key and re-encrypts every entry', (t) => {
  const path = workspace(t);
  const vault = new Vault(path);
  vault.initialize(secret);
  vault.createEntry(sampleEntry);
  vault.createEntry({ ...sampleEntry, text: 'Second.' });
  const before = vault.listEntries();
  const oldKey = Buffer.from(vault.key);
  const oldConfig = readConfig(path);
  const oldRows = storedRows(path);

  vault.changePassphrase(secret, nextSecret);
  assert.equal(vault.key.equals(oldKey), false);
  assert.deepEqual(vault.listEntries(), before);
  vault.createEntry({ ...sampleEntry, text: 'After the change.' });
  vault.close();

  const newRows = storedRows(path);
  assert.equal(newRows.some((row) => oldRows.includes(row)), false);
  assert.equal(fileContains(path, oldConfig.wrappedKey), false);
  const stale = new Vault(path);
  stale.key = oldKey;
  assert.throws(() => stale.listEntries());
  stale.close();
});

test('an interrupted passphrase change leaves the old passphrase and entries working', (t) => {
  const path = workspace(t);
  const vault = new Vault(path);
  vault.initialize(secret);
  vault.createEntry(sampleEntry);
  vault.createEntry({ ...sampleEntry, text: 'Second.' });
  const before = vault.listEntries();
  vault.writeKeyRecord = () => { throw new Error('power cut'); };
  assert.throws(() => vault.changePassphrase(secret, nextSecret), /power cut/);
  assert.deepEqual(vault.listEntries(), before);
  vault.close();
  const reopened = new Vault(path);
  reopened.unlock(secret);
  assert.deepEqual(reopened.listEntries(), before);
  reopened.close();
});
