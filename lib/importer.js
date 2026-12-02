// One import of a backup that has already been verified and unpacked. Decrypted
// entries are held in memory only until the import is applied or cancelled.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { VaultError } from './errors.js';
import { JournalManager, MAX_JOURNALS } from './journals.js';
import { applyChoices, planMerge } from './merge.js';
import { fingerprintOf, parseSecretKey } from './secretkey.js';

const shown = ({ id, date, time, text, emotions, location, updatedAt }) => (
  { id, date, time: time ?? '', text, emotions, location, updatedAt }
);

function preview(plan) {
  return {
    add: plan.add.map(shown),
    update: plan.update.map(shown),
    remove: plan.remove.map(shown),
    kept: plan.kept.map(shown),
    conflicts: plan.conflicts.map(({ id, local, incoming }) => (
      { id, local: shown(local), incoming: shown(incoming) }
    )),
  };
}

export class ImportSession {
  constructor({
    manager, stagedDirectory, safetyDirectory, keyStore = null, cleanup = () => {},
  }) {
    this.manager = manager;
    this.safetyDirectory = safetyDirectory;
    this.keyStore = keyStore;
    this.cleanup = cleanup;
    this.compared = new Map();
    this.left = new Set();
    this.closed = false;
    try {
      if (!existsSync(join(stagedDirectory, 'journals.json'))) {
        throw new VaultError('The backup has no journal list.');
      }
      this.source = new JournalManager(stagedDirectory);
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  local(id) {
    return this.manager.records.find((record) => record.id === id);
  }

  needsKey(manager, id) {
    const fingerprint = manager.secretKeyFingerprint(id);
    return Boolean(fingerprint && !this.keyStore?.get(fingerprint));
  }

  overview() {
    const journals = this.source.records.map((record) => {
      const local = this.local(record.id);
      if (!local) return { id: record.id, name: record.name, status: 'new' };
      const result = this.compared.get(record.id);
      return {
        id: record.id,
        name: local.name,
        backupName: record.name,
        status: 'matching',
        needsSecretKey: this.needsKey(this.manager, record.id),
        backupNeedsSecretKey: this.needsKey(this.source, record.id),
        left: this.left.has(record.id),
        compared: Boolean(result),
        preview: result ? preview(result.plan) : null,
      };
    });
    const inBackup = new Set(this.source.records.map((record) => record.id));
    const untouched = this.manager.records.filter((r) => !inBackup.has(r.id)).map((r) => r.name);
    return { journals, untouched };
  }

  matching(id) {
    if (!this.local(id) || !this.source.records.some((record) => record.id === id)) {
      throw new VaultError('That journal is not in both places.', 404);
    }
  }

  release(id) {
    this.compared.get(id)?.vault.close();
    this.compared.delete(id);
  }

  // Opens both copies and works out the differences. A wrong passphrase for the
  // journal on this computer counts as usual; one for the backup copy does not.
  compare(id, { passphrase, secretKey, backupPassphrase, backupSecretKey } = {}) {
    this.matching(id);
    this.release(id);
    this.left.delete(id);
    const typed = secretKey ? parseSecretKey(secretKey) : null;
    const typedBackup = backupSecretKey ? parseSecretKey(backupSecretKey) : null;
    const stored = (manager) => {
      const fingerprint = manager.secretKeyFingerprint(id);
      return fingerprint ? this.keyStore?.get(fingerprint) ?? null : null;
    };
    const localKey = typed ?? stored(this.manager);
    const result = this.manager.attemptUnlock(id, passphrase, { secretKey: localKey });
    if (result.status !== 'unlocked') return result;

    const { vault } = result;
    let copy;
    try {
      const fingerprint = this.source.secretKeyFingerprint(id);
      const backupKey = typedBackup ?? stored(this.source)
        ?? (localKey && fingerprintOf(localKey) === fingerprint ? localKey : null);
      copy = this.source.open(id);
      try {
        copy.unlock(backupPassphrase || passphrase, { secretKey: backupKey });
      } catch (error) {
        if (error.status === 401) {
          throw new VaultError('The backup copy has a different passphrase. Enter the one that copy was saved with.', 422, 'backup-passphrase');
        }
        if (error.code?.startsWith('secret-key-')) {
          throw new VaultError('The backup copy needs its own secret key.', 422, 'backup-secret-key');
        }
        throw error;
      }
      this.compared.set(id, { vault, plan: planMerge(vault.snapshot(), copy.snapshot()) });
      if (typed) this.keyStore?.set(fingerprintOf(typed), typed);
      if (typedBackup && copy.secretKey) this.keyStore?.set(fingerprintOf(typedBackup), typedBackup);
    } catch (error) {
      vault.close();
      throw error;
    } finally {
      copy?.close();
    }
    return { status: 'compared' };
  }

  leave(id) {
    this.matching(id);
    this.release(id);
    this.left.add(id);
  }

  safetyCopy() {
    mkdirSync(this.safetyDirectory, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = join(this.safetyDirectory, `pre-import-${stamp}`);
    cpSync(this.manager.dataDirectory, target, {
      recursive: true,
      errorOnExist: true,
      filter: (path) => basename(path) !== '.lock',
    });
    return target;
  }

  // Checks everything first, so that nothing is written unless all of it can be.
  apply(choices = {}) {
    const added = this.source.records.filter((record) => !this.local(record.id));
    const pending = this.source.records.filter(
      (record) => this.local(record.id) && !this.compared.has(record.id) && !this.left.has(record.id),
    );
    if (pending.length) {
      throw new VaultError('Compare each journal that is in both places, or leave it as it is.', 409);
    }
    const merges = [...this.compared].map(([id, { vault, plan }]) => ({
      id, vault, plan, changes: applyChoices(plan, choices[id]),
    }));
    if (this.manager.records.length + added.length > MAX_JOURNALS) {
      throw new VaultError(`A device can hold at most ${MAX_JOURNALS} journals.`, 409);
    }
    for (const record of added) this.source.verify(record.id);

    const safetyPath = this.safetyCopy();
    const merged = merges.map(({ id, vault, plan, changes }) => {
      vault.applyMerge(changes);
      return {
        name: this.local(id).name,
        added: plan.add.length,
        updated: plan.update.length,
        removed: plan.remove.length,
        kept: plan.kept.length,
        resolved: plan.conflicts.length,
      };
    });
    const names = added.map((record) => this.manager.adopt(record, this.source.journalPath(record)).name);
    this.close();
    return { merged, added: names, safetyPath };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const id of [...this.compared.keys()]) this.release(id);
    this.source.close();
    this.cleanup();
  }
}
