import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEncryptedBackup } from '../electron/backup.js';
import { JournalManager } from '../lib/journals.js';
import { FileKeyStore } from '../lib/keystore.js';
import { fingerprintOf, formatSecretKey, generateSecretKey, parseSecretKey } from '../lib/secretkey.js';
import { createJournalServer } from '../lib/server.js';
import { Vault } from '../lib/vault.js';
import { passphrase, sampleEntry, startTestApp } from './helpers.js';

const temporary = (t, label) => {
  const directory = mkdtempSync(join(tmpdir(), `secret-sauce-${label}-`));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

async function prepare(app) {
  const response = await app.request('/api/secret-key/prepare', { method: 'POST' });
  assert.equal(response.status, 200);
  return {
    code: response.body.code,
    fields: {
      secretKeyTicket: response.body.ticket,
      secretKeyConfirmation: response.body.code.slice(-4),
    },
  };
}

async function createProtected(app, options = {}) {
  const { code, fields } = await prepare(app);
  const response = await app.request('/api/journals', {
    method: 'POST', body: { name: 'Protected', passphrase, ...options, ...fields },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return { journal: response.body.journal, code };
}

function unlock(app, id, body) {
  return app.request(`/api/journals/${id}/unlock`, { method: 'POST', body });
}

test('a secret key code round-trips and forgives how it is typed', () => {
  for (let i = 0; i < 200; i += 1) {
    const key = generateSecretKey();
    const code = formatSecretKey(key);
    assert.match(code, /^SS1(-[0-9A-HJKMNP-TV-Z]{4}){7}$/);
    assert.deepEqual(parseSecretKey(code), key);
    assert.deepEqual(parseSecretKey(` ${code.toLowerCase().replaceAll('-', ' ')} `), key);
    assert.deepEqual(parseSecretKey(code.slice(4).replaceAll('0', 'o').replaceAll('1', 'l')), key);
  }
});

test('typing mistakes in a secret key are caught', () => {
  const code = formatSecretKey(Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'));
  let accepted = 0;
  let tried = 0;
  for (let index = 4; index < code.length; index += 1) {
    if (code[index] === '-') continue;
    for (const letter of '23456789ABCDEFGH') {
      if (code[index] === letter) continue;
      tried += 1;
      try {
        parseSecretKey(code.slice(0, index) + letter + code.slice(index + 1));
        accepted += 1;
      } catch (error) {
        assert.equal(error.code, 'secret-key-typo');
        assert.notEqual(error.status, 401);
      }
    }
  }
  assert.ok(accepted / tried < 0.01, `${accepted} of ${tried} mistakes accepted`);
  for (const bad of ['', 'hello', code.slice(0, -1), `${code}A`, null, 12]) {
    assert.throws(() => parseSecretKey(bad), { code: 'secret-key-typo' });
  }
});

test('a protected journal needs both the passphrase and its key', (t) => {
  const path = join(temporary(t, 'vault'), 'journal.db');
  const secretKey = generateSecretKey();
  const vault = new Vault(path);
  vault.initialize(passphrase, { secretKey });
  vault.createEntry(sampleEntry);
  vault.lock();
  assert.throws(() => vault.unlock(passphrase), { status: 428, code: 'secret-key-required' });
  assert.throws(() => vault.unlock(passphrase, { secretKey: generateSecretKey() }), { status: 422, code: 'secret-key-wrong' });
  assert.throws(() => vault.unlock('not the passphrase', { secretKey }), { status: 401 });
  vault.unlock(passphrase, { secretKey });
  assert.equal(vault.listEntries().length, 1);
  vault.changePassphrase(passphrase, 'another long and unrelated phrase');
  vault.lock();
  assert.throws(() => vault.unlock('another long and unrelated phrase'), { status: 428 });
  vault.unlock('another long and unrelated phrase', { secretKey });
  assert.equal(vault.listEntries().length, 1);
  vault.close();
  const record = readFileSync(path);
  assert.equal(record.includes(secretKey), false);
  assert.equal(record.includes(secretKey.toString('base64')), false);
  assert.equal(record.includes(formatSecretKey(secretKey)), false);
});

test('creating a protected journal requires the saved code to be confirmed', async (t) => {
  const app = await startTestApp(t);
  const { code, fields } = await prepare(app);
  for (const change of [{ secretKeyConfirmation: 'ZZZZ' }, { secretKeyConfirmation: undefined }, { secretKeyTicket: 'unknown' }]) {
    const response = await app.request('/api/journals', {
      method: 'POST', body: { name: 'No', passphrase, ...fields, ...change },
    });
    assert.equal(response.status, 400, JSON.stringify(change));
  }
  assert.deepEqual(app.manager.list(), []);
  const created = await app.request('/api/journals', {
    method: 'POST', body: { name: 'Yes', passphrase, ...fields, secretKeyConfirmation: ` ${code.slice(-4).toLowerCase()} ` },
  });
  assert.equal(created.status, 201);
  assert.deepEqual((await app.request('/api/secret-key')).body, { enabled: true, remembered: true });
  const reused = await app.request('/api/journals', {
    method: 'POST', body: { name: 'Again', passphrase, ...fields },
  });
  assert.equal(reused.status, 400, 'a ticket works once');
});

test('this computer remembers the key until told to forget it', async (t) => {
  const app = await startTestApp(t);
  const { journal, code } = await createProtected(app);
  await app.request('/api/lock', { method: 'POST' });
  assert.equal((await unlock(app, journal.id, { passphrase })).status, 200);

  assert.equal((await app.request('/api/secret-key/forget', { method: 'POST' })).status, 200);
  assert.deepEqual((await app.request('/api/secret-key')).body, { enabled: true, remembered: false });
  await app.request('/api/lock', { method: 'POST' });
  let response = await unlock(app, journal.id, { passphrase });
  assert.equal(response.status, 428);
  assert.equal(response.body.code, 'secret-key-required');
  assert.equal((await unlock(app, journal.id, { passphrase, secretKey: code })).status, 200);
  await app.request('/api/lock', { method: 'POST' });
  assert.equal((await unlock(app, journal.id, { passphrase })).status, 200, 'remembered again');
});

test('missing, mistyped or wrong keys never count as failed attempts', async (t) => {
  const app = await startTestApp(t);
  const { journal, code } = await createProtected(app, { maxFailures: 3, failureAction: 'delete' });
  await app.request('/api/lock', { method: 'POST' });
  app.keyStore.forget(fingerprintOf(parseSecretKey(code)));
  const other = formatSecretKey(generateSecretKey());
  for (let i = 0; i < 4; i += 1) {
    assert.equal((await unlock(app, journal.id, { passphrase })).status, 428);
    assert.equal((await unlock(app, journal.id, { passphrase, secretKey: other })).status, 422);
    assert.equal((await unlock(app, journal.id, { passphrase, secretKey: 'SS1-typo' })).status, 400);
  }
  assert.equal(app.manager.get(journal.id).failures, 0);
  const wrong = await unlock(app, journal.id, { passphrase: 'not the passphrase', secretKey: code });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.remainingAttempts, 2);
  assert.equal(app.keyStore.get(fingerprintOf(parseSecretKey(code))), null, 'a failed attempt stores nothing');
});

test('a secret key can be added to and removed from an existing journal', async (t) => {
  const app = await startTestApp(t);
  const journal = await app.createJournal({ name: 'Later' });
  await app.request('/api/entries', { method: 'POST', body: sampleEntry });
  assert.deepEqual((await app.request('/api/secret-key')).body, { enabled: false, remembered: false });

  const { fields } = await prepare(app);
  let response = await app.request('/api/secret-key/enable', {
    method: 'POST', body: { passphrase: 'not the passphrase', ...fields },
  });
  assert.equal(response.status, 403);
  const second = await prepare(app);
  response = await app.request('/api/secret-key/enable', {
    method: 'POST', body: { passphrase, ...second.fields },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { enabled: true, remembered: true });
  assert.equal((await app.request('/api/entries')).body.entries.length, 1);

  response = await app.request('/api/secret-key/disable', {
    method: 'POST', body: { passphrase: 'not the passphrase' },
  });
  assert.equal(response.status, 403);
  response = await app.request('/api/secret-key/disable', { method: 'POST', body: { passphrase } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { enabled: false, remembered: false });
  await app.request('/api/lock', { method: 'POST' });
  rmSync(app.keyDirectory, { recursive: true, force: true });
  assert.equal((await unlock(app, journal.id, { passphrase })).status, 200);
  assert.equal((await app.request('/api/entries')).body.entries.length, 1);
});

test('secret key settings need an unlocked journal', async (t) => {
  const app = await startTestApp(t);
  for (const [path, method] of [['/api/secret-key', 'GET'], ['/api/secret-key/enable', 'POST'], ['/api/secret-key/disable', 'POST'], ['/api/secret-key/forget', 'POST']]) {
    assert.equal((await app.request(path, { method })).status, 401, path);
  }
});

test('stored keys are private, stay out of backups and move only by hand', async (t) => {
  const app = await startTestApp(t);
  const { journal, code } = await createProtected(app);
  const key = parseSecretKey(code);
  const files = readdirSync(app.keyDirectory);
  assert.equal(files.length, 1);
  assert.equal(statSync(join(app.keyDirectory, files[0])).mode & 0o777, 0o600);
  assert.equal(statSync(app.keyDirectory).mode & 0o777, 0o700);
  await app.request('/api/lock', { method: 'POST' });

  const out = temporary(t, 'export');
  const { archivePath } = await createEncryptedBackup({
    dataDirectory: app.directory, archivePath: join(out, 'backup.tar.gz'),
  });
  const unpacked = temporary(t, 'unpacked');
  execFileSync('tar', ['-xzf', archivePath, '-C', unpacked]);
  const contents = readdirSync(unpacked, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => readFileSync(join(item.parentPath, item.name)));
  for (const secret of [key, Buffer.from(key.toString('base64')), Buffer.from(code)]) {
    assert.equal(contents.some((content) => content.includes(secret)), false);
  }

  // A new computer: the data arrives, the remembered key does not.
  const data = temporary(t, 'second-data');
  cpSync(join(unpacked, 'data'), data, { recursive: true });
  const manager = new JournalManager(data);
  const store = new FileKeyStore(temporary(t, 'second-keys'));
  const server = createJournalServer(manager, { keyStore: store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); manager.close(); });
  const send = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/journals/${journal.id}/unlock`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await send({ passphrase })).status, 428);
  assert.equal((await send({ passphrase, secretKey: code })).status, 200);
  assert.deepEqual(store.get(fingerprintOf(key)), key);
});

test('deleting or resetting journals keeps remembered keys for old backups', async (t) => {
  const app = await startTestApp(t);
  const first = await createProtected(app, { name: 'First' });
  await app.request(`/api/journals/${first.journal.id}`, {
    method: 'DELETE', body: { passphrase, confirmationName: 'First' },
  });
  await createProtected(app, { name: 'Second' });
  await app.request('/api/reset', { method: 'POST', body: { confirmation: 'DELETE ALL JOURNALS' } });
  assert.equal(readdirSync(app.keyDirectory).length, 2);
});

test('a key store can seal keys with the operating system and survives damage', (t) => {
  const directory = temporary(t, 'sealed');
  const flip = (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a));
  const store = new FileKeyStore(directory, { seal: flip, unseal: flip });
  const key = generateSecretKey();
  const fingerprint = fingerprintOf(key);
  assert.equal(store.set(fingerprint, key), true);
  assert.equal(readFileSync(join(directory, readdirSync(directory)[0])).includes(key), false);
  assert.deepEqual(store.get(fingerprint), key);
  const broken = new FileKeyStore(directory, { unseal: () => { throw new Error('keychain locked'); } });
  assert.equal(broken.get(fingerprint), null);
  const refused = new FileKeyStore(directory, { seal: () => { throw new Error('unavailable'); } });
  assert.equal(refused.set(fingerprintOf(generateSecretKey()), key), false);
  assert.equal(store.get('../../etc/passwd'), null);
});
