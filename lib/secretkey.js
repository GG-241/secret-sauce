// The optional secret key: 128 random bits kept apart from the journal, written for
// people as seven groups of four characters with a built-in typing check.
import { createHash, randomBytes } from 'node:crypto';
import { VaultError } from './errors.js';

// Crockford base32: no I, L, O or U, so characters are hard to confuse.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const PREFIX = 'SS1';
const KEY_BYTES = 16;
const DATA_CHARS = 26;
const CODE_CHARS = 28;

function digest(label, key) {
  return createHash('sha256').update(label).update(key).digest();
}

function encode(value, length) {
  let rest = value;
  let text = '';
  for (let i = 0; i < length; i += 1) {
    text = ALPHABET[Number(rest & 31n)] + text;
    rest >>= 5n;
  }
  return text;
}

function checkCharacters(key) {
  const bits = digest('secret-sauce-secret-key-check-v1', key).readUInt16BE(0) >> 6;
  return encode(BigInt(bits), CODE_CHARS - DATA_CHARS);
}

export function generateSecretKey() {
  return randomBytes(KEY_BYTES);
}

export function fingerprintOf(key) {
  return digest('secret-sauce-secret-key-fingerprint-v1', key).toString('hex').slice(0, 32);
}

export function formatSecretKey(key) {
  const data = BigInt(`0x${key.toString('hex')}`) << 2n;
  const code = encode(data, DATA_CHARS) + checkCharacters(key);
  return [PREFIX, ...code.match(/.{4}/g)].join('-');
}

// Accepts spaces, dashes, lower case and the usual look-alike letters.
export function normalizeTypedKey(value) {
  return String(value ?? '').toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1');
}

export function parseSecretKey(value) {
  const typo = () => new VaultError('That secret key has a typing mistake. Check it against your recovery kit.', 400, 'secret-key-typo');
  if (typeof value !== 'string' || value.length > 100) throw typo();
  let code = normalizeTypedKey(value);
  if (code.length === PREFIX.length + CODE_CHARS && code.startsWith(PREFIX)) code = code.slice(PREFIX.length);
  if (code.length !== CODE_CHARS || [...code].some((letter) => !ALPHABET.includes(letter))) throw typo();
  const data = [...code.slice(0, DATA_CHARS)].reduce(
    (total, letter) => (total << 5n) | BigInt(ALPHABET.indexOf(letter)), 0n,
  );
  if (data & 3n) throw typo();
  const key = Buffer.from((data >> 2n).toString(16).padStart(KEY_BYTES * 2, '0'), 'hex');
  if (checkCharacters(key) !== code.slice(DATA_CHARS)) throw typo();
  return key;
}
