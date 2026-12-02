import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { Vault, VaultError } from './vault.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REGISTRY_VERSION = 1;
const MAX_JOURNALS = 100;
const DEFAULT_POLICY = Object.freeze({ maxFailures: 10, action: 'lockout' });
const DEFAULT_AUTO_LOCK_MINUTES = 15;
const LOCKOUT_BASE_MS = 30_000;
const LOCKOUT_MAX_MS = 60 * 60 * 1000;

function normalizeName(value) {
  if (typeof value !== 'string') throw new VaultError('Journal name is required.');
  const name = value.normalize('NFC').trim();
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new VaultError('Journal name must contain 1–60 printable characters.');
  }
  return name;
}

function normalizePolicy(input = {}) {
  const maxFailures = Number(input.maxFailures ?? DEFAULT_POLICY.maxFailures);
  const action = input.action ?? DEFAULT_POLICY.action;
  if (!Number.isInteger(maxFailures) || maxFailures < 3 || maxFailures > 100) {
    throw new VaultError('Wrong-attempt limit must be an integer from 3 to 100.');
  }
  if (!['lockout', 'delete'].includes(action)) {
    throw new VaultError('Failure action must be lockout or delete.');
  }
  return { maxFailures, action };
}

function normalizeAutoLockMinutes(value) {
  const minutes = Number(value ?? DEFAULT_AUTO_LOCK_MINUTES);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new VaultError('Auto-lock must be an integer number of minutes from 1 to 1440.');
  }
  return minutes;
}

function safeDbFile(file) {
  if (typeof file !== 'string' || basename(file) !== file) return false;
  return file === 'journal.db' || /^[0-9a-f-]{36}\.db$/.test(file);
}

function safeFile(id, file) {
  return safeDbFile(file) && (file === `${id}.db` || file === 'journal.db');
}

function publicRecord(record, { includePolicy = false } = {}) {
  const result = {
    id: record.id,
    name: record.name,
    initialized: true,
    lockedUntil: record.lockedUntil,
  };
  if (includePolicy) {
    result.policy = { ...record.policy };
    result.autoLockMinutes = record.autoLockMinutes;
    result.failures = record.failures;
    result.lockoutLevel = record.lockoutLevel;
  }
  return result;
}

function copyRecord(record) {
  return {
    ...record,
    policy: { ...record.policy },
  };
}

export class JournalManager {
  constructor(dataDirectory, {
    legacyDbPath = join(dataDirectory, 'journal.db'),
    now = () => Date.now(),
    acquireLock = true,
  } = {}) {
    this.dataDirectory = dataDirectory;
    this.legacyDbPath = legacyDbPath;
    this.registryPath = join(dataDirectory, 'journals.json');
    this.lockPath = join(dataDirectory, '.lock');
    this.now = now;
    this.records = [];
    this.lockHeld = false;
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    if (acquireLock) this.acquireLock();
    try {
      this.loadRegistry();
    } catch (error) {
      this.releaseLock();
      throw error;
    }
  }

  acquireLock() {
    if (existsSync(this.lockPath)) {
      let existing;
      try {
        existing = JSON.parse(readFileSync(this.lockPath, 'utf8'));
      } catch {
        existing = null;
      }
      if (existing?.pid) {
        try {
          process.kill(existing.pid, 0);
          throw new VaultError(`Another Secret Sauce process is using ${this.dataDirectory}.`, 409);
        } catch (error) {
          if (error instanceof VaultError) throw error;
          if (error.code !== 'ESRCH') {
            throw new VaultError(`Cannot verify the existing Secret Sauce lock: ${error.message}`, 409);
          }
        }
      }
      try {
        unlinkSync(this.lockPath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    const fd = openSync(this.lockPath, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date(this.now()).toISOString() }));
    } finally {
      closeSync(fd);
    }
    this.lockHeld = true;
  }

  releaseLock() {
    if (!this.lockHeld) return;
    try {
      const existing = JSON.parse(readFileSync(this.lockPath, 'utf8'));
      if (existing.pid === process.pid) unlinkSync(this.lockPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally {
      this.lockHeld = false;
    }
  }

  loadRegistry() {
    if (existsSync(this.registryPath)) {
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(this.registryPath, 'utf8'));
      } catch {
        throw new VaultError('The journal registry is unreadable. It was not modified.', 500);
      }
      if (parsed?.version !== REGISTRY_VERSION || !Array.isArray(parsed.journals)) {
        throw new VaultError('The journal registry has an unsupported format. It was not modified.', 500);
      }
      const seenIds = new Set();
      const seenNames = new Set();
      this.records = parsed.journals.map((record) => {
        if (!UUID_RE.test(record?.id) || seenIds.has(record.id)) {
          throw new VaultError('The journal registry contains an invalid journal ID.', 500);
        }
        seenIds.add(record.id);
        const name = normalizeName(record.name);
        if (seenNames.has(name.toLowerCase())) {
          throw new VaultError('The journal registry contains duplicate names.', 500);
        }
        seenNames.add(name.toLowerCase());
        if (!safeFile(record.id, record.file)) {
          throw new VaultError('The journal registry contains an unsafe file path.', 500);
        }
        const policy = normalizePolicy(record.policy);
        const autoLockMinutes = normalizeAutoLockMinutes(record.autoLockMinutes);
        if (!Number.isInteger(record.failures) || record.failures < 0) {
          throw new VaultError('The journal registry contains invalid failure state.', 500);
        }
        if (record.lockedUntil !== null && !Number.isFinite(record.lockedUntil)) {
          throw new VaultError('The journal registry contains an invalid lockout state.', 500);
        }
        if (!Number.isInteger(record.lockoutLevel) || record.lockoutLevel < 0) {
          throw new VaultError('The journal registry contains invalid lockout state.', 500);
        }
        return {
          id: record.id,
          name,
          file: record.file,
          createdAt: record.createdAt,
          policy,
          autoLockMinutes,
          failures: record.failures,
          lockedUntil: record.lockedUntil,
          lockoutLevel: record.lockoutLevel,
        };
      });
      return;
    }

    if (existsSync(this.legacyDbPath)) {
      this.records = [{
        id: randomUUID(),
        name: 'My Journal',
        file: 'journal.db',
        createdAt: new Date(this.now()).toISOString(),
        policy: { ...DEFAULT_POLICY },
        autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
        failures: 0,
        lockedUntil: null,
        lockoutLevel: 0,
      }];
    } else {
      this.records = [];
    }
    this.saveRegistry();
  }

  saveRegistry() {
    const temporary = join(
      this.dataDirectory,
      `.journals.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
    );
    try {
      writeFileSync(temporary, `${JSON.stringify({ version: REGISTRY_VERSION, journals: this.records }, null, 2)}\n`, {
        mode: 0o600,
      });
      renameSync(temporary, this.registryPath);
    } catch (error) {
      try {
        if (existsSync(temporary)) unlinkSync(temporary);
      } catch {
        // Preserve the original write error.
      }
      throw error;
    }
  }

  get(id) {
    const record = this.records.find((entry) => entry.id === id);
    if (!record) throw new VaultError('Journal not found.', 404);
    return copyRecord(record);
  }

  list() {
    return this.records.map((record) => publicRecord(record));
  }

  journalPath(record) {
    if (!safeFile(record.id, record.file)) {
      throw new VaultError('Unsafe journal file path.', 500);
    }
    return join(this.dataDirectory, record.file);
  }

  create(name, passphrase, policyInput, autoLockMinutesInput, { secretKey } = {}) {
    if (this.records.length >= MAX_JOURNALS) {
      throw new VaultError(`A device can hold at most ${MAX_JOURNALS} journals.`, 409);
    }
    const normalizedName = normalizeName(name);
    if (this.records.some((record) => record.name.toLowerCase() === normalizedName.toLowerCase())) {
      throw new VaultError('A journal with that name already exists.', 409);
    }
    const policy = normalizePolicy(policyInput);
    const autoLockMinutes = normalizeAutoLockMinutes(autoLockMinutesInput);
    const id = randomUUID();
    const file = `${id}.db`;
    const path = join(this.dataDirectory, file);
    const vault = new Vault(path);
    try {
      vault.initialize(passphrase, { secretKey });
      const record = {
        id,
        name: normalizedName,
        file,
        createdAt: new Date(this.now()).toISOString(),
        policy,
        autoLockMinutes,
        failures: 0,
        lockedUntil: null,
        lockoutLevel: 0,
      };
      this.records.push(record);
      this.saveRegistry();
      return { journal: publicRecord(record, { includePolicy: true }), vault };
    } catch (error) {
      vault.close();
      this.records = this.records.filter((record) => record.id !== id);
      try {
        this.removeFiles(file);
      } catch {
        // Preserve the originating error.
      }
      throw error;
    }
  }

  open(id) {
    const record = this.records.find((entry) => entry.id === id);
    if (!record) throw new VaultError('Journal not found.', 404);
    const path = this.journalPath(record);
    if (!existsSync(path)) throw new VaultError('The journal database is missing.', 404);
    return new Vault(path);
  }

  // Throws unless the journal opens as a database with a readable key record.
  verify(id) {
    const vault = this.open(id);
    try {
      if (!vault.initialized) throw new VaultError('A journal in the backup is empty or damaged.', 422);
      vault.readKeyRecord();
    } finally {
      vault.close();
    }
  }

  // Takes a journal from another data folder, keeping its identity and settings.
  adopt(source, sourcePath) {
    if (this.records.length >= MAX_JOURNALS) {
      throw new VaultError(`A device can hold at most ${MAX_JOURNALS} journals.`, 409);
    }
    if (this.records.some((record) => record.id === source.id)) {
      throw new VaultError('That journal is already here.', 409);
    }
    const taken = new Set(this.records.map((record) => record.name.toLowerCase()));
    let name = source.name;
    for (let count = 1; taken.has(name.toLowerCase()); count += 1) {
      const suffix = count === 1 ? ' (imported)' : ` (imported ${count})`;
      name = `${source.name.slice(0, 60 - suffix.length)}${suffix}`;
    }
    // Fold any write-ahead log into the file before copying it.
    const vault = new Vault(sourcePath);
    vault.database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    vault.close();
    const file = `${source.id}.db`;
    const target = join(this.dataDirectory, file);
    this.removeFiles(file);
    copyFileSync(sourcePath, target, constants.COPYFILE_EXCL);
    chmodSync(target, 0o600);
    const record = {
      id: source.id,
      name,
      file,
      createdAt: source.createdAt,
      policy: { ...source.policy },
      autoLockMinutes: source.autoLockMinutes,
      failures: 0,
      lockedUntil: null,
      lockoutLevel: 0,
    };
    this.records.push(record);
    this.saveRegistry();
    return publicRecord(record);
  }

  secretKeyFingerprint(id) {
    const vault = this.open(id);
    try {
      return vault.secretKeyFingerprint();
    } finally {
      vault.close();
    }
  }

  attemptUnlock(id, passphrase, { beforeRemove, secretKey } = {}) {
    const record = this.records.find((entry) => entry.id === id);
    if (!record) throw new VaultError('Journal not found.', 404);
    const now = this.now();
    if (record.lockedUntil && record.lockedUntil > now) {
      return {
        status: 'locked',
        retryAfterSeconds: Math.max(1, Math.ceil((record.lockedUntil - now) / 1000)),
      };
    }

    const vault = this.open(id);
    try {
      vault.unlock(passphrase, { secretKey });
    } catch (error) {
      vault.close();
      if (!(error instanceof VaultError) || error.status !== 401) throw error;
      return this.failedAttempt(record, now, beforeRemove);
    }
    record.failures = 0;
    record.lockedUntil = null;
    record.lockoutLevel = 0;
    this.saveRegistry();
    return { status: 'unlocked', journal: publicRecord(record, { includePolicy: true }), vault };
  }

  failedAttempt(record, now, beforeRemove) {
    record.failures += 1;
    if (record.policy.action === 'delete' && record.failures >= record.policy.maxFailures) {
      beforeRemove?.();
      this.remove(record.id);
      return { status: 'deleted' };
    }
    if (record.failures >= record.policy.maxFailures) {
      record.lockoutLevel += 1;
      const delay = Math.min(
        LOCKOUT_BASE_MS * (2 ** (record.lockoutLevel - 1)),
        LOCKOUT_MAX_MS,
      );
      record.lockedUntil = now + delay;
      this.saveRegistry();
      return {
        status: 'locked',
        retryAfterSeconds: Math.ceil(delay / 1000),
        remainingAttempts: 0,
      };
    }
    this.saveRegistry();
    return {
      status: 'invalid',
      remainingAttempts: record.policy.maxFailures - record.failures,
    };
  }

  update(id, { name, policy: policyInput, autoLockMinutes: autoLockInput } = {}) {
    const record = this.records.find((entry) => entry.id === id);
    if (!record) throw new VaultError('Journal not found.', 404);
    let nextName = record.name;
    let nextPolicy = record.policy;
    let nextAutoLock = record.autoLockMinutes;
    if (name !== undefined) {
      nextName = normalizeName(name);
      if (this.records.some(
        (entry) => entry.id !== id && entry.name.toLowerCase() === nextName.toLowerCase(),
      )) {
        throw new VaultError('A journal with that name already exists.', 409);
      }
    }
    if (policyInput !== undefined) nextPolicy = normalizePolicy(policyInput);
    if (autoLockInput !== undefined) nextAutoLock = normalizeAutoLockMinutes(autoLockInput);
    record.name = nextName;
    record.policy = nextPolicy;
    record.autoLockMinutes = nextAutoLock;
    record.failures = 0;
    record.lockedUntil = null;
    record.lockoutLevel = 0;
    this.saveRegistry();
    return publicRecord(record, { includePolicy: true });
  }

  remove(id) {
    const record = this.records.find((entry) => entry.id === id);
    if (!record) throw new VaultError('Journal not found.', 404);
    this.removeFiles(record.file);
    this.records = this.records.filter((entry) => entry.id !== id);
    this.saveRegistry();
  }

  // Erases every journal database in the data folder, including ones the registry no
  // longer lists. The registry is emptied only after all files are gone, so a failed
  // reset can be run again.
  reset() {
    const files = new Set(
      readdirSync(this.dataDirectory)
        .map((name) => name.replace(/-(wal|shm)$/, ''))
        .filter(safeDbFile),
    );
    for (const file of files) this.removeFiles(file);
    const deleted = this.records.length;
    this.records = [];
    this.saveRegistry();
    return deleted;
  }

  removeFiles(file) {
    if (!safeDbFile(file)) {
      throw new VaultError('Unsafe journal file path.', 500);
    }
    const path = join(this.dataDirectory, basename(file));
    for (const candidate of [path, `${path}-wal`, `${path}-shm`]) {
      try {
        unlinkSync(candidate);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }

  close() {
    this.releaseLock();
  }
}

export {
  MAX_JOURNALS, normalizePolicy, normalizeName, normalizeAutoLockMinutes,
  DEFAULT_POLICY, DEFAULT_AUTO_LOCK_MINUTES, LOCKOUT_BASE_MS,
};
