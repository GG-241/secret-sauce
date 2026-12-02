import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assessPassphrase } from '../public/strength.js';
import { suggestPassphrase } from '../lib/suggest.js';
import { startTestApp } from './helpers.js';

const words = new Set(
  readFileSync(join(import.meta.dirname, '..', 'lib', 'eff_large_wordlist.txt'), 'utf8')
    .trim().split('\n').map((line) => line.split('\t')[1]),
);

test('easily guessed passphrases are reported with a reason', () => {
  const weak = [
    'aaaaaaaaaaaa', 'abababababab', 'abc123abc123', '123456789012', 'abcdefghijklmn',
    'qwertyuiopas', 'password1234', 'Password123!', 'iloveyou2026', 'letmeinletmein',
    'qwerty123456', 'correct horse battery staple', '            ', '000000000000',
  ];
  for (const passphrase of weak) {
    const result = assessPassphrase(passphrase);
    assert.equal(result.weak, true, passphrase);
    assert.ok(result.reasons.length >= 1 && result.reasons.every((reason) => typeof reason === 'string'));
  }
});

test('long unrelated words and mixed passphrases are not reported', () => {
  const strong = [
    'violet harbor cactus ledger', 'my dog barks at 7 purple buses', 'T7#qm!vL2p@xR9',
    'πορτοκαλί σύννεφο ποδήλατο', 'the password to my garden shed is rusty hinge',
  ];
  for (const passphrase of strong) {
    assert.deepEqual(assessPassphrase(passphrase), { weak: false, reasons: [] }, passphrase);
  }
});

test('suggested passphrases are six listed words, differ each time and are never weak', () => {
  assert.equal(words.size, 7776);
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) {
    const phrase = suggestPassphrase();
    const parts = phrase.split(' ');
    assert.equal(parts.length, 6);
    assert.ok(parts.every((part) => words.has(part)), phrase);
    assert.ok(phrase.length >= 12);
    assert.equal(assessPassphrase(phrase).weak, false, phrase);
    seen.add(phrase);
  }
  assert.equal(seen.size, 500);
});

test('the suggestion endpoint returns a new passphrase without a session', async (t) => {
  const app = await startTestApp(t);
  const first = await app.request('/api/passphrase-suggestion', { useCookie: '' });
  const second = await app.request('/api/passphrase-suggestion', { useCookie: '' });
  assert.equal(first.status, 200);
  assert.equal(first.body.passphrase.split(' ').length, 6);
  assert.notEqual(first.body.passphrase, second.body.passphrase);
  assert.equal(first.headers.get('cache-control'), 'no-store');
});
