import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { passphrase, sampleEntry, startTestApp } from './helpers.js';

const workPassphrase = 'a different work journal passphrase';

test('multiple journals isolate entries and invalidate the previous session on switch', async (t) => {
  const app = await startTestApp(t);
  const personal = await app.createJournal({ name: 'Personal', passphrase });
  const personalEntry = await app.request('/api/entries', {
    method: 'POST', body: { ...sampleEntry, text: 'Personal secret.' },
  });
  const personalCookie = app.sessionCookie;

  const work = await app.createJournal({ name: 'Work', passphrase: workPassphrase });
  assert.notEqual(app.sessionCookie, personalCookie);
  await app.request('/api/entries', {
    method: 'POST', body: { ...sampleEntry, text: 'Work note.' },
  });

  let response = await app.request('/api/entries', {
    useCookie: personalCookie, updateCookie: false,
  });
  assert.equal(response.status, 401, 'old journal session must not authorize the new active journal');
  response = await app.request('/api/entries');
  assert.deepEqual(response.body.entries.map((entry) => entry.text), ['Work note.']);

  response = await app.request('/api/lock', { method: 'POST' });
  assert.equal(response.status, 200);
  response = await app.request(`/api/journals/${personal.id}/unlock`, {
    method: 'POST', body: { passphrase },
  });
  assert.equal(response.status, 200);
  response = await app.request('/api/entries');
  assert.deepEqual(
    response.body.entries.map((entry) => entry.text),
    [personalEntry.body.entry.text],
  );

  response = await app.request(`/api/journals/${work.id}`, {
    method: 'PATCH', body: { name: 'Hijacked' },
  });
  assert.equal(response.status, 404, 'active session cannot modify another journal');
  response = await app.request(`/api/journals/${work.id}`, {
    method: 'DELETE', body: { passphrase: workPassphrase, confirmationName: 'Work' },
  });
  assert.equal(response.status, 404, 'active session cannot delete another journal');
});

test('temporary lockout uses the configured threshold and can be changed in settings', async (t) => {
  let now = 1_000_000;
  const app = await startTestApp(t, { manager: { now: () => now } });
  const journal = await app.createJournal({
    name: 'Lockout', passphrase, maxFailures: 3, failureAction: 'lockout',
  });
  await app.request('/api/lock', { method: 'POST' });

  let response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase: 'wrong one' },
  });
  assert.equal(response.status, 401);
  assert.equal(response.body.remainingAttempts, 2);
  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase: 'wrong two' },
  });
  assert.equal(response.status, 401);
  assert.equal(response.body.remainingAttempts, 1);
  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase: 'wrong three' },
  });
  assert.equal(response.status, 429);
  assert.equal(response.body.retryAfterSeconds, 30);
  assert.equal(response.headers.get('retry-after'), '30');

  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase },
  });
  assert.equal(response.status, 429, 'correct passphrase must wait through lockout');

  now += 30_000;
  response = await app.request(`/api/journals/${journal.id}/unlock`, {
    method: 'POST', body: { passphrase },
  });
  assert.equal(response.status, 200);

  response = await app.request(`/api/journals/${journal.id}`, {
    method: 'PATCH',
    body: {
      name: 'Renamed', maxFailures: 5, failureAction: 'lockout', autoLockMinutes: 2,
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.journal.name, 'Renamed');
  assert.equal(response.body.journal.autoLockMinutes, 2);
  assert.deepEqual(response.body.journal.policy, { maxFailures: 5, action: 'lockout' });
  response = await app.request('/api/session');
  assert.equal(response.body.journal.name, 'Renamed');
  assert.equal(response.body.journal.autoLockMinutes, 2);
});

test('self-destruct deletes only the targeted journal and ignores other journals', async (t) => {
  const app = await startTestApp(t);
  const doomed = await app.createJournal({
    name: 'Doomed', passphrase, maxFailures: 3, failureAction: 'delete',
  });
  const doomedPath = app.journalPath(doomed.id);
  const other = await app.createJournal({ name: 'Other', passphrase: workPassphrase });
  await app.request('/api/lock', { method: 'POST' });

  for (const wrong of ['wrong one', 'wrong two']) {
    const response = await app.request(`/api/journals/${doomed.id}/unlock`, {
      method: 'POST', body: { passphrase: wrong },
    });
    assert.equal(response.status, 401);
  }
  let response = await app.request(`/api/journals/${doomed.id}/unlock`, {
    method: 'POST', body: { passphrase: 'wrong three' },
  });
  assert.equal(response.status, 410);
  assert.equal(existsSync(doomedPath), false);
  assert.equal(existsSync(app.journalPath(other.id)), true);

  response = await app.request('/api/journals');
  assert.deepEqual(response.body.journals.map((journal) => journal.name), ['Other']);
  response = await app.request(`/api/journals/${other.id}/unlock`, {
    method: 'POST', body: { passphrase: workPassphrase },
  });
  assert.equal(response.status, 200);
});

test('manual deletion requires the exact name and passphrase and leaves other journals intact', async (t) => {
  const app = await startTestApp(t);
  const first = await app.createJournal({ name: 'Delete Me', passphrase });
  const firstPath = app.journalPath(first.id);
  await app.createJournal({ name: 'Keep Me', passphrase: workPassphrase });
  await app.request('/api/lock', { method: 'POST' });
  let response = await app.request(`/api/journals/${first.id}/unlock`, {
    method: 'POST', body: { passphrase },
  });
  assert.equal(response.status, 200);

  response = await app.request(`/api/journals/${first.id}`, {
    method: 'DELETE', body: { passphrase, confirmationName: 'delete me' },
  });
  assert.equal(response.status, 400);
  response = await app.request(`/api/journals/${first.id}`, {
    method: 'DELETE', body: { passphrase: 'wrong passphrase', confirmationName: 'Delete Me' },
  });
  assert.equal(response.status, 403);
  assert.equal(existsSync(firstPath), true);

  const oldSession = app.sessionCookie;
  response = await app.request(`/api/journals/${first.id}`, {
    method: 'DELETE', body: { passphrase, confirmationName: 'Delete Me' },
  });
  assert.equal(response.status, 204);
  assert.equal(existsSync(firstPath), false);
  response = await app.request('/api/entries', { useCookie: oldSession, updateCookie: false });
  assert.equal(response.status, 401);
  response = await app.request('/api/journals');
  assert.deepEqual(response.body.journals.map((journal) => journal.name), ['Keep Me']);
  const other = app.manager.list()[0];
  response = await app.request(`/api/journals/${other.id}/unlock`, {
    method: 'POST', body: { passphrase: workPassphrase },
  });
  assert.equal(response.status, 200);
});

// A client without the session cookie stands for another browser or profile on this device.
const asStranger = { useCookie: '', updateCookie: false };

function tryUnlock(app, id, attempt) {
  return app.request(`/api/journals/${id}/unlock`, {
    method: 'POST', body: { passphrase: attempt }, ...asStranger,
  });
}

test('failed unlock attempts that do not hit a limit leave the open journal open', async (t) => {
  const app = await startTestApp(t);
  const other = await app.createJournal({
    name: 'Other', passphrase: workPassphrase, maxFailures: 3,
  });
  const doomed = await app.createJournal({
    name: 'Doomed', passphrase: workPassphrase, maxFailures: 3, failureAction: 'delete',
  });
  const open = await app.createJournal({ name: 'Open', passphrase, maxFailures: 5 });
  await app.request('/api/entries', { method: 'POST', body: sampleEntry });

  async function assertStillOpen(situation) {
    const response = await app.request('/api/entries');
    assert.equal(response.status, 200, `open journal was locked by ${situation}`);
    assert.equal(response.body.entries.length, 1);
  }

  assert.equal((await tryUnlock(app, open.id, 'wrong')).status, 401);
  await assertStillOpen('a wrong passphrase for itself');
  assert.equal((await tryUnlock(app, other.id, 'wrong')).status, 401);
  await assertStillOpen('a wrong passphrase for another journal');
  assert.equal((await tryUnlock(app, '00000000-0000-4000-8000-000000000000', 'wrong')).status, 404);
  await assertStillOpen('an unknown journal id');

  await tryUnlock(app, other.id, 'wrong');
  assert.equal((await tryUnlock(app, other.id, 'wrong')).status, 429);
  assert.equal((await tryUnlock(app, other.id, workPassphrase)).status, 429);
  await assertStillOpen('the lockout of another journal');

  await tryUnlock(app, doomed.id, 'wrong');
  await tryUnlock(app, doomed.id, 'wrong');
  assert.equal((await tryUnlock(app, doomed.id, 'wrong')).status, 410);
  await assertStillOpen('the self-destruct of another journal');
});

test('reaching the lockout limit on the open journal locks it', async (t) => {
  const app = await startTestApp(t);
  const open = await app.createJournal({ name: 'Open', passphrase, maxFailures: 3 });
  assert.equal((await tryUnlock(app, open.id, 'wrong one')).status, 401);
  assert.equal((await tryUnlock(app, open.id, 'wrong two')).status, 401);
  assert.equal((await app.request('/api/entries')).status, 200);
  assert.equal((await tryUnlock(app, open.id, 'wrong three')).status, 429);
  assert.equal((await app.request('/api/entries')).status, 401);
  assert.equal(app.server.hasActiveJournal(), false);
});

test('self-destruct of the open journal closes it before deleting its files', async (t) => {
  const app = await startTestApp(t);
  const open = await app.createJournal({
    name: 'Open', passphrase, maxFailures: 3, failureAction: 'delete',
  });
  await app.request('/api/entries', { method: 'POST', body: sampleEntry });
  const path = app.journalPath(open.id);

  let activeAtRemoval;
  const removeFiles = app.manager.removeFiles.bind(app.manager);
  app.manager.removeFiles = (file) => {
    activeAtRemoval = app.server.hasActiveJournal();
    removeFiles(file);
  };

  await tryUnlock(app, open.id, 'wrong one');
  await tryUnlock(app, open.id, 'wrong two');
  assert.equal((await app.request('/api/entries')).status, 200);
  assert.equal((await tryUnlock(app, open.id, 'wrong three')).status, 410);
  assert.equal(activeAtRemoval, false, 'the database was still open while being deleted');
  assert.equal((await app.request('/api/entries')).status, 401);
  for (const file of [path, `${path}-wal`, `${path}-shm`]) assert.equal(existsSync(file), false);
});
