import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Vault } from '../lib/vault.js';
import { passphrase, sampleEntry, startTestApp } from './helpers.js';

const newPassphrase = 'a new and completely different passphrase';

test('passphrase changes preserve entries, reject old credentials and rotate sessions', async (t) => {
  const app = await startTestApp(t);
  const journal = await app.createJournal({ name: 'Passphrase' });
  const databasePath = app.journalPath(journal.id);
  const created = await app.request('/api/entries', { method: 'POST', body: sampleEntry });
  const oldSession = app.sessionCookie;
  const inspection = new DatabaseSync(databasePath, { readOnly: true });
  const oldConfig = inspection.prepare(
    "SELECT value FROM metadata WHERE key = 'encryption'",
  ).get().value;
  inspection.close();

  let response = await app.request('/api/change-passphrase', {
    method: 'POST', body: { currentPassphrase: passphrase, newPassphrase: 'too short' },
  });
  assert.equal(response.status, 400);

  response = await app.request('/api/change-passphrase', {
    method: 'POST', body: { currentPassphrase: 'not the current passphrase', newPassphrase },
  });
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'Current passphrase is incorrect.');
  response = await app.request('/api/entries');
  assert.equal(response.status, 200, 'wrong current passphrase must not lock the journal');

  response = await app.request('/api/change-passphrase', {
    method: 'POST', body: { currentPassphrase: passphrase, newPassphrase: passphrase },
  });
  assert.equal(response.status, 400);

  response = await app.request('/api/change-passphrase', {
    method: 'POST', body: { currentPassphrase: passphrase, newPassphrase },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.journal.id, journal.id);
  assert.ok(app.sessionCookie && app.sessionCookie !== oldSession);

  const nextInspection = new DatabaseSync(databasePath, { readOnly: true });
  const newConfig = nextInspection.prepare(
    "SELECT value FROM metadata WHERE key = 'encryption'",
  ).get().value;
  nextInspection.close();
  assert.notEqual(newConfig, oldConfig);
  assert.notEqual(JSON.parse(newConfig).salt, JSON.parse(oldConfig).salt);
  assert.equal(newConfig.includes(newPassphrase), false);

  const oldSessionResponse = await fetch(`${app.base}/api/entries`, {
    headers: { Cookie: oldSession },
  });
  assert.equal(oldSessionResponse.status, 401);

  response = await app.request('/api/entries');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.entries, [created.body.entry]);

  await app.request('/api/lock', { method: 'POST' });
  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase },
  });
  assert.equal(response.status, 401);
  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase: newPassphrase },
  });
  assert.equal(response.status, 200);
  response = await app.request('/api/entries');
  assert.deepEqual(response.body.entries, [created.body.entry]);

  await app.stop();
  const reopened = new Vault(databasePath);
  t.after(() => reopened.close());
  reopened.unlock(newPassphrase);
  assert.deepEqual(reopened.listEntries(), [created.body.entry]);
  assert.throws(
    () => reopened.changePassphrase(passphrase, 'another valid new passphrase'),
    /incorrect/,
  );
});
