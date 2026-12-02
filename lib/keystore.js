// Remembers secret keys on this computer, outside the journal data so that backups
// never contain them. Keys are filed by fingerprint, so replacing a journal's key
// keeps the earlier one available for earlier backups.
import { randomBytes } from 'node:crypto';
import {
  chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fingerprintOf } from './secretkey.js';

const FINGERPRINT = /^[0-9a-f]{32}$/;

export class FileKeyStore {
  // `seal` and `unseal` let the Mac app protect the files with the Keychain.
  constructor(directory, { seal = (key) => key, unseal = (stored) => stored } = {}) {
    this.directory = directory;
    this.seal = seal;
    this.unseal = unseal;
  }

  path(fingerprint) {
    return FINGERPRINT.test(fingerprint) ? join(this.directory, `${fingerprint}.key`) : null;
  }

  get(fingerprint) {
    const path = this.path(fingerprint);
    if (!path) return null;
    try {
      const key = Buffer.from(this.unseal(readFileSync(path)));
      return fingerprintOf(key) === fingerprint ? key : null;
    } catch {
      return null;
    }
  }

  // Returns false when the key could not be remembered; it can still be typed.
  set(fingerprint, key) {
    const path = this.path(fingerprint);
    if (!path) return false;
    const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      const sealed = this.seal(key);
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      chmodSync(this.directory, 0o700);
      writeFileSync(temporary, sealed, { mode: 0o600 });
      renameSync(temporary, path);
      return true;
    } catch {
      rmSync(temporary, { force: true });
      return false;
    }
  }

  forget(fingerprint) {
    const path = this.path(fingerprint);
    if (path) rmSync(path, { force: true });
  }
}
