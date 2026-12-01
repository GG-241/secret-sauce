import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JournalManager } from '../lib/journals.js';
import { Vault } from '../lib/vault.js';
import { passphrase, sampleEntry } from './helpers.js';

function temporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-journals-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('journal manager creates, isolates, renames and removes separate encrypted databases', (t) => {
  const directory = temporaryDirectory(t);
  const manager = new JournalManager(directory);
  t.after(() => manager.close());
  assert.deepEqual(manager.list(), []);

  const first = manager.create(' Personal ', passphrase, { maxFailures: 4, action: 'lockout' });
  const second = manager.create('Work', `${passphrase} work`, { maxFailures: 6, action: 'delete' });
  first.vault.createEntry(sampleEntry);
  first.vault.close();
  second.vault.close();

  assert.deepEqual(manager.list().map((journal) => journal.name), ['Personal', 'Work']);
  assert.equal(first.journal.autoLockMinutes, 15);
  assert.equal(existsSync(join(directory, `${first.journal.id}.db`)), true);
  assert.equal(existsSync(join(directory, `${second.journal.id}.db`)), true);
  assert.throws(() => manager.create('personal', passphrase), /already exists/);
  assert.throws(() => manager.create('Invalid', passphrase, { maxFailures: 2 }), /3 to 100/);
  assert.throws(() => manager.create('Invalid', passphrase, { action: 'erase' }), /lockout or delete/);

  const updated = manager.update(first.journal.id, {
    name: 'Private',
    policy: { maxFailures: 8, action: 'delete' },
    autoLockMinutes: 5,
  });
  assert.equal(updated.name, 'Private');
  assert.deepEqual(updated.policy, { maxFailures: 8, action: 'delete' });
  assert.equal(updated.autoLockMinutes, 5);

  const opened = manager.open(first.journal.id);
  opened.unlock(passphrase);
  assert.equal(opened.listEntries().length, 1);
  opened.close();

  manager.remove(first.journal.id);
  assert.deepEqual(manager.list().map((journal) => journal.name), ['Work']);
  assert.equal(existsSync(join(directory, `${first.journal.id}.db`)), false);
  assert.equal(existsSync(join(directory, `${second.journal.id}.db`)), true);

  const work = manager.attemptUnlock(second.journal.id, `${passphrase} work`);
  assert.equal(work.status, 'unlocked');
  work.vault.close();
});

test('an existing journal.db is adopted without losing entries or its passphrase', (t) => {
  const directory = temporaryDirectory(t);
  const legacyPath = join(directory, 'journal.db');
  const legacy = new Vault(legacyPath);
  legacy.initialize(passphrase);
  const entry = legacy.createEntry(sampleEntry);
  legacy.close();

  const manager = new JournalManager(directory);
  t.after(() => manager.close());
  const journals = manager.list();
  assert.equal(journals.length, 1);
  assert.equal(journals[0].name, 'My Journal');
  assert.equal(journals[0].file, undefined, 'public list must not expose file paths');

  const unlocked = manager.attemptUnlock(journals[0].id, passphrase);
  assert.equal(unlocked.status, 'unlocked');
  assert.deepEqual(unlocked.vault.listEntries(), [entry]);
  unlocked.vault.close();
});

test('failed attempts lock out with backoff and reset after a successful unlock', (t) => {
  const directory = temporaryDirectory(t);
  let now = 1_000_000;
  const manager = new JournalManager(directory, { now: () => now });
  t.after(() => manager.close());
  const { journal, vault } = manager.create('Locked', passphrase, {
    maxFailures: 3, action: 'lockout',
  });
  vault.close();

  let result = manager.attemptUnlock(journal.id, 'wrong one');
  assert.deepEqual(result, { status: 'invalid', remainingAttempts: 2 });
  result = manager.attemptUnlock(journal.id, 'wrong two');
  assert.deepEqual(result, { status: 'invalid', remainingAttempts: 1 });
  result = manager.attemptUnlock(journal.id, 'wrong three');
  assert.equal(result.status, 'locked');
  assert.equal(result.retryAfterSeconds, 30);

  result = manager.attemptUnlock(journal.id, passphrase);
  assert.equal(result.status, 'locked', 'correct passphrase must wait out lockout');
  now += 30_000;
  result = manager.attemptUnlock(journal.id, 'wrong after cooldown');
  assert.equal(result.status, 'locked');
  assert.equal(result.retryAfterSeconds, 60);

  now += 60_000;
  result = manager.attemptUnlock(journal.id, passphrase);
  assert.equal(result.status, 'unlocked');
  result.vault.close();
  const record = manager.records.find((item) => item.id === journal.id);
  assert.equal(record.failures, 0);
  assert.equal(record.lockoutLevel, 0);
  assert.equal(record.lockedUntil, null);
});

test('self-destruct deletes only the selected journal after its configured failures', (t) => {
  const directory = temporaryDirectory(t);
  const manager = new JournalManager(directory);
  t.after(() => manager.close());
  const doomed = manager.create('Doomed', passphrase, { maxFailures: 3, action: 'delete' });
  const safe = manager.create('Safe', `${passphrase} safe`);
  doomed.vault.close();
  safe.vault.close();

  assert.equal(manager.attemptUnlock(doomed.journal.id, 'wrong 1').status, 'invalid');
  assert.equal(manager.attemptUnlock(doomed.journal.id, 'wrong 2').status, 'invalid');
  assert.equal(manager.attemptUnlock(doomed.journal.id, 'wrong 3').status, 'deleted');
  assert.equal(existsSync(join(directory, `${doomed.journal.id}.db`)), false);
  assert.deepEqual(manager.list().map((journal) => journal.name), ['Safe']);
  const unlocked = manager.attemptUnlock(safe.journal.id, `${passphrase} safe`);
  assert.equal(unlocked.status, 'unlocked');
  unlocked.vault.close();
});

test('an older registry without an auto-lock field receives the 15-minute default', (t) => {
  const directory = temporaryDirectory(t);
  const id = '00000000-0000-4000-8000-000000000001';
  writeFileSync(join(directory, 'journals.json'), JSON.stringify({
    version: 1,
    journals: [{
      id,
      name: 'Legacy Registry',
      file: `${id}.db`,
      createdAt: '2026-01-01T00:00:00.000Z',
      policy: { maxFailures: 10, action: 'lockout' },
      failures: 0,
      lockedUntil: null,
      lockoutLevel: 0,
    }],
  }));
  const manager = new JournalManager(directory);
  t.after(() => manager.close());
  assert.equal(manager.get(id).autoLockMinutes, 15);
});

test('corrupt or unsafe registries fail closed and a live data lock prevents a second process', (t) => {
  const directory = temporaryDirectory(t);
  const registry = join(directory, 'journals.json');
  const malformed = '{"version":1,"journals":[';
  writeFileSync(registry, malformed);
  assert.throws(() => new JournalManager(directory), /registry is unreadable/);
  assert.equal(readFileSync(registry, 'utf8'), malformed);

  const unsafe = JSON.stringify({
    version: 1,
    journals: [{
      id: '00000000-0000-4000-8000-000000000000',
      name: 'Unsafe',
      file: '../outside.db',
      createdAt: new Date().toISOString(),
      policy: { maxFailures: 10, action: 'lockout' },
      failures: 0,
      lockedUntil: null,
      lockoutLevel: 0,
    }],
  });
  writeFileSync(registry, unsafe);
  assert.throws(() => new JournalManager(directory), /unsafe file path/);
  assert.equal(readFileSync(registry, 'utf8'), unsafe);
  rmSync(registry);

  const manager = new JournalManager(directory);
  assert.throws(() => new JournalManager(directory), /Another Secret Sauce process/);
  manager.close();
  const replacement = new JournalManager(directory);
  replacement.close();
});
