import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { passphrase, sampleEntry, startTestApp } from './helpers.js';

const date = '2026-11-20';

test('event times and custom order are encrypted, validated and persisted per day', async (t) => {
  const app = await startTestApp(t);
  const journal = await app.createJournal({ name: 'Ordering' });

  const first = await app.request('/api/entries', {
    method: 'POST', body: { ...sampleEntry, date, time: '09:15', text: 'First event.' },
  });
  const second = await app.request('/api/entries', {
    method: 'POST', body: { ...sampleEntry, date, time: '10:30', text: 'Second event.' },
  });
  const third = await app.request('/api/entries', {
    method: 'POST', body: { ...sampleEntry, date, time: '', text: 'Third event.' },
  });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(third.status, 201);
  assert.equal(first.body.entry.time, '09:15');
  assert.equal(third.body.entry.time, '');

  let response = await app.request('/api/entries');
  assert.deepEqual(
    response.body.entries.map((entry) => entry.text),
    ['Third event.', 'Second event.', 'First event.'],
    'new entries should start at the top of their day',
  );

  const ids = [first.body.entry.id, second.body.entry.id, third.body.entry.id];
  response = await app.request('/api/entries/order', {
    method: 'PUT', body: { date, ids },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.entries.map((entry) => entry.id), ids);

  response = await app.request('/api/entries');
  const dayEntries = response.body.entries.filter((entry) => entry.date === date);
  assert.deepEqual(dayEntries.map((entry) => entry.id), ids);
  assert.deepEqual(dayEntries.map((entry) => entry.position), [0, 1, 2]);

  for (const body of [
    { date, ids: [ids[0]] },
    { date, ids: [ids[0], ids[0], ids[1]] },
    { date, ids: [...ids, '00000000-0000-4000-8000-000000000000'] },
    { date: 'not-a-date', ids },
  ]) {
    response = await app.request('/api/entries/order', { method: 'PUT', body });
    assert.equal(response.status, 400);
  }

  response = await app.request('/api/entries', {
    method: 'POST', body: { ...sampleEntry, date, time: '24:00', text: 'Bad time.' },
  });
  assert.equal(response.status, 400);

  const databasePath = app.journalPath(journal.id);
  const checkpoint = new DatabaseSync(databasePath);
  checkpoint.exec('PRAGMA wal_checkpoint(FULL)');
  checkpoint.close();
  const databaseBytes = readFileSync(databasePath).toString('utf8');
  for (const value of ['09:15', '10:30', 'First event.', 'Third event.']) {
    assert.equal(databaseBytes.includes(value), false, `database exposed ${value}`);
  }

  await app.request('/api/lock', { method: 'POST' });
  await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase },
  });
  response = await app.request('/api/entries');
  assert.deepEqual(
    response.body.entries.filter((entry) => entry.date === date).map((entry) => entry.id),
    ids,
    'custom order must survive lock and unlock',
  );
});
