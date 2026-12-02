import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEncryptedBackup, extractVerifiedBackup } from '../electron/backup.js';
import { JournalManager } from '../lib/journals.js';
import { createJournalServer } from '../lib/server.js';
import { sampleEntry, startTestApp } from './helpers.js';

const secret = 'violet harbor cactus ledger';
const otherSecret = 'marble orbit kettle fathom';

const temporary = (t, label) => {
  const directory = mkdtempSync(join(tmpdir(), `secret-sauce-${label}-`));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const write = (app, text) => app.request('/api/entries', { method: 'POST', body: { ...sampleEntry, text } });
const read = async (app) => (await app.request('/api/entries')).body.entries;
const lock = (app) => app.request('/api/lock', { method: 'POST' });
const open = (app, id, passphrase = secret) => app.request(`/api/journals/${id}/unlock`, { method: 'POST', body: { passphrase } });

function snapshotFiles(directory) {
  return readdirSync(directory).filter((name) => name.endsWith('.db') || name === 'journals.json').sort()
    .map((name) => `${name}:${createHash('sha256').update(readFileSync(join(directory, name))).digest('hex')}`);
}

// Computer A makes a journal with two entries; computer B receives a copy of it.
async function twoComputers(t, { maxFailures } = {}) {
  const a = await startTestApp(t);
  const journal = await a.createJournal({ name: 'Shared', passphrase: secret, maxFailures });
  const alpha = (await write(a, 'alpha')).body.entry;
  const beta = (await write(a, 'beta')).body.entry;
  await lock(a);
  const b = await startTestApp(t);
  await b.stop();
  cpSync(a.directory, b.directory, { recursive: true });
  rmSync(join(b.directory, '.lock'), { force: true });
  const manager = new JournalManager(b.directory);
  const server = createJournalServer(manager, { keyStore: b.keyStore });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); manager.close(); });
  let cookie = '';
  const request = async (path, { method = 'GET', body, useCookie } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: useCookie ?? cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';', 1)[0];
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  return { a, b: { request, manager, server, directory: b.directory }, journal, alpha, beta };
}

// Export from one computer and start an import on the other, as the Mac app does.
async function bring(t, from, into) {
  const out = temporary(t, 'archive');
  const { archivePath } = await createEncryptedBackup({ dataDirectory: from.directory, archivePath: join(out, 'b.tar.gz') });
  const staged = await extractVerifiedBackup({ archivePath, parentDirectory: temporary(t, 'staging') });
  const safety = temporary(t, 'safety');
  const token = into.server.beginImport({
    stagedDirectory: staged.dataPath, cleanup: staged.cleanup, safetyDirectory: safety,
  });
  const cookie = `import_session=${token}`;
  const call = (path, body, method = body === undefined ? 'GET' : 'POST') => into.request(path, { method, body, useCookie: cookie });
  return { call, safety, staged };
}

test('a newer and an older copy merge, with clashes decided by the person', async (t) => {
  const { a, b, journal, alpha, beta } = await twoComputers(t);
  await open(a, journal.id);
  await a.request(`/api/entries/${alpha.id}`, { method: 'PUT', body: { ...sampleEntry, text: 'alpha from A' } });
  await a.request(`/api/entries/${beta.id}`, { method: 'DELETE' });
  await write(a, 'new on A');
  await lock(a);
  await open(b, journal.id);
  await b.request(`/api/entries/${alpha.id}`, { method: 'PUT', body: { ...sampleEntry, text: 'alpha from B' } });
  await write(b, 'new on B');

  const { call, safety, staged } = await bring(t, a, b);
  assert.equal((await b.request('/api/entries')).status, 401, 'starting an import locks the open journal');
  const before = snapshotFiles(b.directory);
  let response = await call('/api/import');
  assert.equal(response.body.active, true);
  assert.deepEqual(response.body.journals.map((j) => [j.name, j.status, j.compared]), [['Shared', 'matching', false]]);
  assert.equal((await call('/api/import/apply', { choices: {} })).status, 409, 'compare first');

  response = await call('/api/import/compare', { journalId: journal.id, passphrase: secret });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const { preview } = response.body.journals[0];
  assert.deepEqual(preview.add.map((e) => e.text), ['new on A']);
  assert.deepEqual(preview.remove.map((e) => e.text), ['beta']);
  assert.deepEqual(preview.conflicts.map((c) => [c.local.text, c.incoming.text]), [['alpha from B', 'alpha from A']]);
  assert.equal((await call('/api/import/apply', { choices: {} })).status, 400, 'clashes need answers');
  assert.deepEqual(snapshotFiles(b.directory), before, 'nothing written before the answers');

  response = await call('/api/import/apply', {
    choices: { [journal.id]: { [alpha.id]: { combined: { ...sampleEntry, text: 'alpha from both' } } } },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.merged, [{ name: 'Shared', added: 1, updated: 0, removed: 1, kept: 0, resolved: 1 }]);
  assert.equal(existsSync(staged.dataPath), false, 'the unpacked copy is removed');
  assert.deepEqual(snapshotFiles(join(safety, readdirSync(safety)[0])), before, 'safety copy holds the old state');
  assert.equal((await b.request('/api/import')).body.active, false);

  await open(b, journal.id);
  const merged = (await b.request('/api/entries')).body.entries.map((e) => e.text).sort();
  assert.deepEqual(merged, ['alpha from both', 'new on A', 'new on B']);

  // Importing the same backup again has nothing left to do.
  const again = await bring(t, a, b);
  response = await again.call('/api/import/compare', { journalId: journal.id, passphrase: secret });
  const next = response.body.journals[0].preview;
  assert.equal(next.add.length + next.update.length + next.remove.length + next.conflicts.length, 0);
});

test('an older backup cannot take newer entries away', async (t) => {
  const { a, b, journal } = await twoComputers(t);
  await open(b, journal.id);
  await write(b, 'written after the backup');
  const { call } = await bring(t, a, b);
  await call('/api/import/compare', { journalId: journal.id, passphrase: secret });
  assert.equal((await call('/api/import/apply', { choices: {} })).status, 200);
  await open(b, journal.id);
  assert.equal((await b.request('/api/entries')).body.entries.length, 3);
});

test('copies with different passphrases merge when both are given', async (t) => {
  const { a, b, journal } = await twoComputers(t);
  await open(a, journal.id);
  await a.request('/api/change-passphrase', { method: 'POST', body: { currentPassphrase: secret, newPassphrase: otherSecret } });
  await write(a, 'after the change');
  await lock(a);
  const { call } = await bring(t, a, b);
  let response = await call('/api/import/compare', { journalId: journal.id, passphrase: secret });
  assert.equal(response.status, 422);
  assert.equal(response.body.code, 'backup-passphrase');
  response = await call('/api/import/compare', { journalId: journal.id, passphrase: secret, backupPassphrase: otherSecret });
  assert.equal(response.status, 200);
  assert.equal((await call('/api/import/apply', { choices: {} })).status, 200);
  assert.equal((await open(b, journal.id, secret)).status, 200, 'this computer keeps its own passphrase');
  assert.equal((await b.request('/api/entries')).body.entries.length, 3);
});

test('wrong passphrases for the journal on this computer count; backup ones do not', async (t) => {
  const { a, b, journal } = await twoComputers(t, { maxFailures: 3 });
  const { call } = await bring(t, a, b);
  for (let i = 0; i < 4; i += 1) {
    const response = await call('/api/import/compare', { journalId: journal.id, passphrase: secret, backupPassphrase: 'wrong backup phrase' });
    assert.equal(response.status, 422);
  }
  assert.equal(b.manager.get(journal.id).failures, 0);
  for (const status of [401, 401, 429]) {
    const response = await call('/api/import/compare', { journalId: journal.id, passphrase: 'not the passphrase' });
    assert.equal(response.status, status);
  }
});

test('journals only in the backup are added, others stay untouched', async (t) => {
  const { a, b, journal } = await twoComputers(t);
  const fresh = await a.createJournal({ name: 'Travel', passphrase: otherSecret });
  await write(a, 'on the road');
  await lock(a);
  await b.request('/api/journals', { method: 'POST', body: { name: 'travel', passphrase: secret } });
  await b.request('/api/lock', { method: 'POST' });

  const { call } = await bring(t, a, b);
  const overview = (await call('/api/import')).body;
  assert.deepEqual(overview.untouched, ['travel']);
  assert.equal((await call('/api/import/leave', { journalId: journal.id })).status, 200);
  const response = await call('/api/import/apply', { choices: {} });
  assert.deepEqual(response.body.added, ['Travel (imported)']);
  assert.deepEqual(response.body.merged, []);
  assert.deepEqual(b.manager.list().map((j) => j.name).sort(), ['Shared', 'Travel (imported)', 'travel']);
  assert.equal((await open(b, fresh.id, otherSecret)).status, 200);
  assert.deepEqual((await b.request('/api/entries')).body.entries.map((e) => e.text), ['on the road']);
});

test('a new computer receives every journal without a passphrase', async (t) => {
  const { a, journal } = await twoComputers(t);
  const empty = await startTestApp(t);
  const out = await bring(t, a, { server: empty.server, request: (path, options) => empty.request(path, options) });
  const response = await out.call('/api/import/apply', { choices: {} });
  assert.deepEqual(response.body.added, ['Shared']);
  assert.equal((await open(empty, journal.id)).status, 200);
  assert.equal((await read(empty)).length, 2);
});

test('cancelling changes nothing and import requests need the app’s token', async (t) => {
  const { a, b, journal } = await twoComputers(t);
  const { call, staged } = await bring(t, a, b);
  const before = snapshotFiles(b.directory);
  await call('/api/import/compare', { journalId: journal.id, passphrase: secret });
  assert.deepEqual((await b.request('/api/import', { useCookie: '' })).body, { active: false });
  for (const path of ['compare', 'leave', 'apply', 'cancel']) {
    const response = await b.request(`/api/import/${path}`, { method: 'POST', body: {}, useCookie: 'import_session=guess' });
    assert.equal(response.status, 401, path);
  }
  for (const [path, body] of [
    ['/api/journals', { name: 'During', passphrase: secret }],
    [`/api/journals/${journal.id}/unlock`, { passphrase: secret }],
    ['/api/reset', { confirmation: 'DELETE ALL JOURNALS' }],
  ]) assert.equal((await b.request(path, { method: 'POST', body })).status, 409, path);
  assert.equal((await call('/api/import/cancel', {})).status, 200);
  assert.equal(existsSync(staged.dataPath), false);
  assert.deepEqual(snapshotFiles(b.directory), before);
  assert.equal((await open(b, journal.id)).status, 200);
});

test('a tampered or damaged backup is refused before anything starts', async (t) => {
  const { a } = await twoComputers(t);
  const out = temporary(t, 'bad');
  const { archivePath } = await createEncryptedBackup({ dataDirectory: a.directory, archivePath: join(out, 'b.tar.gz') });
  rmSync(`${archivePath}.sha256`);
  const parent = temporary(t, 'staging-bad');
  await assert.rejects(extractVerifiedBackup({ archivePath, parentDirectory: parent }), /checksum file is missing/);
  assert.deepEqual(readdirSync(parent), []);
});
