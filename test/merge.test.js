import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyChoices, planMerge } from '../lib/merge.js';
import { Vault } from '../lib/vault.js';
import { sampleEntry } from './helpers.js';

const secret = 'violet harbor cactus ledger';
const day = sampleEntry.date;

// One journal copied to a second computer, after some shared entries exist.
function twins(t, texts = ['alpha', 'beta']) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-merge-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const herePath = join(directory, 'here.db');
  const therePath = join(directory, 'there.db');
  const seed = new Vault(herePath);
  seed.initialize(secret);
  const shared = texts.map((text) => seed.createEntry({ ...sampleEntry, text }));
  seed.close();
  cpSync(herePath, therePath);
  const here = new Vault(herePath);
  const there = new Vault(therePath);
  here.unlock(secret);
  there.unlock(secret);
  t.after(() => { here.close(); there.close(); });
  return { here, there, shared, herePath };
}

const edit = (vault, entry, text) => vault.updateEntry(entry.id, { ...sampleEntry, text });
const texts = (vault) => vault.listEntries().map((entry) => entry.text).sort();
const plan = (here, there) => planMerge(here.snapshot(), there.snapshot());
function merge(here, there, choices = {}) {
  here.applyMerge(applyChoices(plan(here, there), choices, here.snapshot()));
}

test('identical copies have nothing to merge', (t) => {
  const { here, there } = twins(t);
  const result = plan(here, there);
  for (const kind of ['add', 'update', 'remove', 'kept', 'conflicts']) assert.equal(result[kind].length, 0, kind);
});

test('entries written on either computer all survive', (t) => {
  const { here, there } = twins(t);
  here.createEntry({ ...sampleEntry, text: 'only here' });
  there.createEntry({ ...sampleEntry, text: 'only there' });
  assert.deepEqual(plan(here, there).add.map((entry) => entry.text), ['only there']);
  merge(here, there);
  assert.deepEqual(texts(here), ['alpha', 'beta', 'only here', 'only there']);
});

test('the later revision wins whichever side it is on', (t) => {
  const { here, there, shared: [alpha, beta] } = twins(t);
  edit(there, alpha, 'alpha edited there');
  edit(there, alpha, 'alpha edited twice there');
  edit(here, beta, 'beta edited here');
  const result = plan(here, there);
  assert.deepEqual(result.update.map((entry) => entry.text), ['alpha edited twice there']);
  assert.equal(result.conflicts.length, 0);
  merge(here, there);
  assert.deepEqual(texts(here), ['alpha edited twice there', 'beta edited here']);
});

test('edits on both sides are a clash that must be answered', (t) => {
  const { here, there, shared: [alpha] } = twins(t);
  edit(here, alpha, 'alpha here');
  edit(there, alpha, 'alpha there');
  const result = plan(here, there);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].local.text, 'alpha here');
  assert.equal(result.conflicts[0].incoming.text, 'alpha there');
  assert.throws(() => applyChoices(result, {}, here.snapshot()), /every clash/);
  assert.throws(() => applyChoices(result, { [alpha.id]: 'both' }, here.snapshot()), /every clash/);
});

for (const [choice, expected] of [
  ['local', 'alpha here'],
  ['incoming', 'alpha there'],
  [{ combined: { ...sampleEntry, text: 'alpha here and there' } }, 'alpha here and there'],
]) {
  test(`a clash answered "${typeof choice === 'string' ? choice : 'combined'}" stays answered`, (t) => {
    const { here, there, shared: [alpha] } = twins(t);
    edit(here, alpha, 'alpha here');
    edit(there, alpha, 'alpha there');
    merge(here, there, { [alpha.id]: choice });
    assert.deepEqual(texts(here), [expected, 'beta'].sort());
    assert.equal(plan(here, there).conflicts.length, 0, 'the same backup does not ask again');
    merge(there, here);
    assert.deepEqual(texts(there), texts(here), 'the other computer takes the answer');
  });
}

test('a combined entry is checked like any other entry', (t) => {
  const { here, there, shared: [alpha] } = twins(t);
  edit(here, alpha, 'alpha here');
  edit(there, alpha, 'alpha there');
  assert.throws(() => applyChoices(plan(here, there), { [alpha.id]: { combined: { ...sampleEntry, text: '' } } }, here.snapshot()), /text is required/);
});

test('a deletion carries over to an unchanged copy, in both directions', (t) => {
  const { here, there, shared: [alpha, beta] } = twins(t);
  there.deleteEntry(alpha.id);
  here.deleteEntry(beta.id);
  const result = plan(here, there);
  assert.deepEqual(result.remove.map((entry) => entry.text), ['alpha']);
  assert.equal(result.add.length, 0, 'an entry deleted here does not come back');
  merge(here, there);
  assert.deepEqual(texts(here), []);
  merge(there, here);
  assert.deepEqual(texts(there), []);
});

test('an entry edited after the other copy deleted it is kept and listed', (t) => {
  const { here, there, shared: [alpha, beta] } = twins(t);
  there.deleteEntry(alpha.id);
  edit(here, alpha, 'alpha still wanted');
  here.deleteEntry(beta.id);
  edit(there, beta, 'beta still wanted');
  const result = plan(here, there);
  assert.deepEqual(result.kept.map((entry) => entry.text).sort(), ['alpha still wanted', 'beta still wanted']);
  assert.equal(result.remove.length, 0);
  merge(here, there);
  assert.deepEqual(texts(here), ['alpha still wanted', 'beta still wanted']);
  merge(there, here);
  assert.deepEqual(texts(there), texts(here));
});

test('reordering is not an edit', (t) => {
  const { here, there, shared: [alpha, beta] } = twins(t);
  here.reorderEntries(day, [alpha.id, beta.id]);
  edit(there, alpha, 'alpha edited there');
  assert.equal(plan(here, there).conflicts.length, 0);
  merge(here, there);
  assert.deepEqual(here.listEntries().map((entry) => entry.text), ['alpha edited there', 'beta']);
});

test('entries saved before this version clash only when they differ', (t) => {
  const { here, there, shared: [alpha] } = twins(t);
  for (const vault of [here, there]) {
    for (const { rev, history, ...plain } of vault.snapshot().entries.values()) {
      const sealed = vault.encrypt(plain);
      vault.database.prepare('UPDATE entries SET nonce = ?, tag = ?, ciphertext = ? WHERE id = ?')
        .run(sealed.nonce, sealed.tag, sealed.ciphertext, plain.id);
    }
  }
  assert.equal(plan(here, there).conflicts.length, 0);
  edit(there, alpha, 'alpha edited after updating');
  const forward = plan(here, there);
  assert.equal(forward.conflicts.length, 0, 'an edit made after updating is recognised');
  assert.equal(forward.update.length, 1);
});

test('deletion markers are encrypted and follow a passphrase change', (t) => {
  const { here, shared: [alpha], herePath } = twins(t);
  here.deleteEntry(alpha.id);
  here.changePassphrase(secret, 'marble orbit kettle fathom');
  assert.equal(here.snapshot().deletions.size, 1);
  here.close();
  const file = readFileSync(herePath);
  assert.equal(file.includes('deletedAt'), false);
  const reopened = new Vault(herePath);
  reopened.unlock('marble orbit kettle fathom');
  assert.equal(reopened.snapshot().deletions.get(alpha.id).id, alpha.id);
  reopened.close();
});

test('a merge that fails part way changes nothing', (t) => {
  const { here, there, shared: [alpha] } = twins(t);
  there.createEntry({ ...sampleEntry, text: 'new there' });
  there.deleteEntry(alpha.id);
  const changes = applyChoices(plan(here, there), {}, here.snapshot());
  const before = texts(here);
  here.writeDeletion = () => { throw new Error('disk full'); };
  assert.throws(() => here.applyMerge(changes), /disk full/);
  assert.deepEqual(texts(here), before);
});
