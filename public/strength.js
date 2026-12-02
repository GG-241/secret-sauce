// Spots passphrases an attacker would try early. It only advises: a passphrase that
// passes these checks is not proven strong.
const COMMON = [
  'correcthorsebatterystaple', 'secretsauce', 'passphrase', 'password', 'passw0rd',
  'iloveyou', 'letmein', 'welcome', 'qwerty', 'admin', 'monkey', 'dragon', 'sunshine',
  'football', 'baseball', 'princess', 'changeme', 'trustno1',
];
const SEQUENCES = [
  'abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm',
].flatMap((sequence) => [sequence, [...sequence].reverse().join('')]);
const RUN = 4;

function sequenceShare(text) {
  const covered = new Set();
  for (let start = 0; start + RUN <= text.length; start += 1) {
    const part = text.slice(start, start + RUN);
    if (SEQUENCES.some((sequence) => sequence.includes(part))) {
      for (let index = start; index < start + RUN; index += 1) covered.add(index);
    }
  }
  return text.length ? covered.size / text.length : 0;
}

function builtFromCommon(text) {
  const compact = text.replace(/[^a-z0-9]/g, '');
  const rest = COMMON.reduce((value, word) => value.replaceAll(word, ''), compact);
  return rest !== compact && rest.replace(/[0-9]/g, '').length < 6;
}

export function assessPassphrase(passphrase) {
  const text = passphrase.normalize('NFC').toLowerCase();
  const reasons = [];
  if (new Set(text).size < 6) reasons.push('It uses very few different characters.');
  if (/^(.{1,6})\1+.{0,3}$/su.test(text)) reasons.push('It repeats the same short pattern.');
  if (sequenceShare(text) >= 0.6) reasons.push('It is mostly a keyboard or counting sequence.');
  if (builtFromCommon(text)) reasons.push('It is built from a very common password or phrase.');
  return { weak: reasons.length > 0, reasons };
}
