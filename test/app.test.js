import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Vault } from '../lib/vault.js';
import { passphrase, sampleEntry, startTestApp } from './helpers.js';

test('journal creation, encrypted CRUD, locking, wrong passphrase and unlock work end to end', async (t) => {
  const app = await startTestApp(t);
  let response = await app.request('/api/bootstrap');
  assert.deepEqual(response.body, { journal: null });
  response = await app.request('/api/journals');
  assert.deepEqual(response.body, { journals: [] });

  response = await app.request('/api/journals', {
    method: 'POST', body: { name: 'Journal', passphrase: 'too short' },
  });
  assert.equal(response.status, 400);

  response = await app.request('/api/journals', {
    method: 'POST', body: { name: 'Journal', passphrase },
  });
  assert.equal(response.status, 201);
  const journal = response.body.journal;
  assert.equal(journal.name, 'Journal');
  assert.deepEqual(journal.policy, { maxFailures: 10, action: 'lockout' });
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  response = await app.request('/api/bootstrap');
  assert.equal(response.body.journal.id, journal.id);

  response = await app.request('/api/entries', { method: 'POST', body: sampleEntry });
  assert.equal(response.status, 201);
  const created = response.body.entry;
  assert.match(created.id, /^[0-9a-f-]{36}$/);

  response = await app.request('/api/entries');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.entries[0], created);

  const databasePath = app.journalPath(journal.id);
  const inspection = new DatabaseSync(databasePath, { readOnly: true });
  const rows = inspection.prepare('SELECT id, nonce, tag, ciphertext FROM entries').all();
  inspection.close();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nonce.length, 12);
  assert.equal(rows[0].tag.length, 16);
  const checkpoint = new DatabaseSync(databasePath);
  checkpoint.exec('PRAGMA wal_checkpoint(FULL)');
  checkpoint.close();
  const databaseBytes = readFileSync(databasePath).toString('utf8');
  for (const sensitive of [sampleEntry.date, sampleEntry.time, sampleEntry.text, sampleEntry.location, ...sampleEntry.emotions]) {
    assert.equal(databaseBytes.includes(sensitive), false, `database exposed ${sensitive}`);
  }

  const changes = {
    date: '2026-11-24', text: 'Edited private words.', emotions: ['Hopeful'], location: 'Home',
  };
  response = await app.request(`/api/entries/${created.id}`, { method: 'PUT', body: changes });
  assert.equal(response.status, 200);
  assert.equal(response.body.entry.createdAt, created.createdAt);
  assert.equal(response.body.entry.text, changes.text);
  assert.equal(response.body.entry.date, changes.date);

  response = await app.request('/api/lock', { method: 'POST' });
  assert.equal(response.status, 200);
  response = await app.request('/api/entries');
  assert.equal(response.status, 401);

  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase: 'definitely incorrect' },
  });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'Incorrect passphrase.');
  assert.equal(response.body.remainingAttempts, 9);

  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase },
  });
  assert.equal(response.status, 200);
  response = await app.request('/api/entries');
  assert.equal(response.body.entries.length, 1);
  assert.equal(response.body.entries[0].text, changes.text);

  response = await app.request(`/api/entries/${created.id}`, { method: 'DELETE' });
  assert.equal(response.status, 204);
  response = await app.request('/api/entries');
  assert.deepEqual(response.body.entries, []);
});

test('encrypted entries persist after closing and reopening the vault', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-persistence-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'journal.db');

  const first = new Vault(databasePath);
  first.initialize(passphrase);
  const created = first.createEntry(sampleEntry);
  first.close();
  assert.equal(first.unlocked, false);

  const second = new Vault(databasePath);
  t.after(() => second.close());
  assert.equal(second.initialized, true);
  assert.equal(second.unlocked, false);
  assert.throws(() => second.unlock('incorrect passphrase'), /Incorrect passphrase/);
  second.unlock(passphrase);
  assert.deepEqual(second.listEntries(), [created]);
});

test('authentication and entry validation reject invalid operations', async (t) => {
  const app = await startTestApp(t);
  let response = await app.request('/api/entries');
  assert.equal(response.status, 401);
  await app.createJournal({ name: 'Validation' });

  for (const invalid of [
    { ...sampleEntry, date: '2026-02-30' },
    { ...sampleEntry, text: '   ' },
    { ...sampleEntry, emotions: Array.from({ length: 13 }, (_, i) => `Emotion ${i}`) },
    { ...sampleEntry, location: 'x'.repeat(201) },
  ]) {
    response = await app.request('/api/entries', { method: 'POST', body: invalid });
    assert.equal(response.status, 400);
  }

  response = await app.request('/api/entries/00000000-0000-4000-8000-000000000000', { method: 'DELETE' });
  assert.equal(response.status, 404);
  response = await app.request('/api/entries', {
    method: 'POST', body: { date: '2026-01-01' },
  });
  assert.equal(response.status, 400);
});

test('an idle journal locks and rejects subsequent entry requests', async (t) => {
  const app = await startTestApp(t, { idleTimeoutMs: 30 });
  await app.createJournal({ name: 'Idle' });
  await wait(80);
  const session = await app.request('/api/session');
  assert.equal(session.status, 401);
  const entries = await app.request('/api/entries');
  assert.equal(entries.status, 401);
});

test('per-journal auto-lock uses its setting and activity resets the timer', async (t) => {
  const app = await startTestApp(t, { minuteMs: 100 });
  const journal = await app.createJournal({ name: 'Auto-lock', autoLockMinutes: 10 });
  assert.equal(journal.autoLockMinutes, 10);

  let response = await app.request(`/api/journals/${journal.id}`, {
    method: 'PATCH', body: { autoLockMinutes: 1 },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.journal.autoLockMinutes, 1);

  await wait(60);
  response = await app.request('/api/activity', { method: 'POST' });
  assert.equal(response.status, 200);
  await wait(60);
  response = await app.request('/api/session');
  assert.equal(response.status, 200, 'activity should reset the idle deadline');

  await wait(120);
  response = await app.request('/api/session');
  assert.equal(response.status, 401);
  response = await app.request('/api/entries');
  assert.equal(response.status, 401);
});
