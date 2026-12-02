import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORD_COUNT = 6; // about 77 bits with a 7,776-word list
let words;

function loadWords() {
  return readFileSync(join(import.meta.dirname, 'eff_large_wordlist.txt'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('\t')[1]);
}

export function suggestPassphrase() {
  words ??= loadWords();
  return Array.from({ length: WORD_COUNT }, () => words[randomInt(words.length)]).join(' ');
}
