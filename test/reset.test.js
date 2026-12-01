import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JournalManager } from '../lib/journals.js';
import { passphrase, sampleEntry, startTestApp } from './helpers.js';

const PHRASE = 'DELETE ALL JOURNALS';

function reset(app, confirmation, options = {}) {
  return app.request('/api/reset', { method: 'POST', body: { confirmation }, ...options });
}

async function twoJournals(t) {
  const app = await startTestApp(t);
  const first = await app.createJournal({ name: 'First', passphrase });
  const firstPath = app.journalPath(first.id);
  const second = await app.createJournal({ name: 'Second', passphrase });
  await app.request('/api/entries', { method: 'POST', body: sampleEntry });
  return { app, paths: [firstPath, app.journalPath(second.id)] };
}

test('reset does nothing without the exact confirmation phrase', async (t) => {
  const { app, paths } = await twoJournals(t);
  for (const confirmation of [undefined, '', 'delete all journals', `${PHRASE} `, true]) {
    assert.equal((await reset(app, confirmation)).status, 400, String(confirmation));
  }
  for (const path of paths) assert.equal(existsSync(path), true);
  assert.equal((await app.request('/api/entries')).status, 200);
});

test('reset refuses a cross-origin request', async (t) => {
  const { app, paths } = await twoJournals(t);
  const response = await fetch(`${app.base}/api/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://foreign.example' },
    body: JSON.stringify({ confirmation: PHRASE }),
  });
  assert.equal(response.status, 403);
  for (const path of paths) assert.equal(existsSync(path), true);
});

test('reset erases every journal file, ends the session and allows a fresh start', async (t) => {
  const { app, paths } = await twoJournals(t);
  const leftovers = [
    'journal.db',
    '11111111-1111-4111-8111-111111111111.db',
    '22222222-2222-4222-8222-222222222222.db-wal',
  ].map((name) => join(app.directory, name));
  const unrelated = ['notes.txt', 'other.db'].map((name) => join(app.directory, name));
  for (const path of [...leftovers, ...unrelated]) writeFileSync(path, 'x');
  const oldCookie = app.sessionCookie;

  const response = await reset(app, PHRASE);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { reset: true, deleted: 2 });
  assert.match(response.headers.get('set-cookie'), /journal_session=;.*Max-Age=0/);
  for (const path of [...paths, ...leftovers]) {
    for (const file of [path, `${path}-wal`, `${path}-shm`]) {
      assert.equal(existsSync(file), false, `${file} survived the reset`);
    }
  }
  for (const path of unrelated) assert.equal(existsSync(path), true, `${path} was removed`);
  assert.equal(app.server.hasActiveJournal(), false);
  assert.equal((await app.request('/api/entries', { useCookie: oldCookie })).status, 401);
  assert.deepEqual((await app.request('/api/journals')).body.journals, []);

  await app.createJournal({ name: 'First', passphrase });
  assert.deepEqual((await app.request('/api/entries')).body.entries, []);

  assert.equal((await reset(app, PHRASE, { useCookie: '' })).status, 200);
  await app.stop();
  const reopened = new JournalManager(app.directory);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.list(), []);
});

test('a reset that cannot delete a file keeps the journal list so it can be retried', async (t) => {
  const { app, paths } = await twoJournals(t);
  const removeFiles = app.manager.removeFiles.bind(app.manager);
  let calls = 0;
  app.manager.removeFiles = (file) => {
    calls += 1;
    if (calls === 2) throw new Error('disk refused');
    removeFiles(file);
  };
  assert.equal((await reset(app, PHRASE)).status, 500);
  assert.equal(app.manager.list().length, 2);
  app.manager.removeFiles = removeFiles;
  assert.equal((await reset(app, PHRASE)).status, 200);
  for (const path of paths) assert.equal(existsSync(path), false);
});
