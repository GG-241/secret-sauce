import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEncryptedBackup, importEncryptedBackup,
} from '../electron/backup.js';

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-mac-backup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const data = join(directory, 'source-data');
  mkdirSync(data);
  writeFileSync(join(data, 'journals.json'), '{"version":1,"journals":[]}\n');
  writeFileSync(join(data, 'one.db'), 'encrypted database\n');
  writeFileSync(join(data, 'one.db-wal'), 'encrypted wal\n');
  writeFileSync(join(data, '.lock'), JSON.stringify({ pid: 999_999 }));
  return {
    directory,
    data,
    target: join(directory, 'app-data'),
    safety: join(directory, 'safety'),
    archive: join(directory, 'exports', 'backup.tar.gz'),
  };
}

test('mac export creates an archive and sidecar without the process lock', async (t) => {
  const { data, archive } = workspace(t);
  const result = await createEncryptedBackup({ dataDirectory: data, archivePath: archive });
  assert.equal(result.archivePath, archive);
  assert.equal(existsSync(`${archive}.sha256`), true);
  assert.equal(result.journalDatabaseCount, 1);
  const { execFileSync } = await import('node:child_process');
  const listing = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' });
  assert.match(listing, /journals\.json/);
  assert.doesNotMatch(listing, /\.lock/);
});

test('mac import verifies and replaces app data while preserving the old data', async (t) => {
  const { data, target, safety, archive } = workspace(t);
  await createEncryptedBackup({ dataDirectory: data, archivePath: archive });
  mkdirSync(target);
  writeFileSync(join(target, 'old.db'), 'old database\n');
  writeFileSync(join(target, 'journals.json'), '{"version":1,"journals":[{"old":true}]}\n');

  const result = await importEncryptedBackup({
    archivePath: archive,
    dataDirectory: target,
    safetyDirectory: safety,
  });
  assert.equal(readFileSync(join(target, 'journals.json'), 'utf8'), '{"version":1,"journals":[]}\n');
  assert.equal(existsSync(join(target, '.lock')), false);
  assert.equal(readFileSync(join(target, 'one.db'), 'utf8'), 'encrypted database\n');
  assert.ok(result.safetyPath);
  assert.equal(readFileSync(join(result.safetyPath, 'old.db'), 'utf8'), 'old database\n');
  assert.equal(readdirSync(safety).length, 1);
});

test('mac import rejects a tampered or incomplete backup', async (t) => {
  const { data, target, safety, archive } = workspace(t);
  await createEncryptedBackup({ dataDirectory: data, archivePath: archive });
  mkdirSync(target);
  writeFileSync(join(target, 'journals.json'), '{"version":1,"journals":[{"keep":true}]}\n');
  const before = readFileSync(join(target, 'journals.json'), 'utf8');

  appendFileSync(archive, 'tampered');
  await assert.rejects(
    importEncryptedBackup({ archivePath: archive, dataDirectory: target, safetyDirectory: safety }),
    /checksum verification failed/,
  );
  assert.equal(readFileSync(join(target, 'journals.json'), 'utf8'), before);
  assert.equal(existsSync(safety), false);

  rmSync(`${archive}.sha256`);
  await assert.rejects(
    importEncryptedBackup({ archivePath: archive, dataDirectory: target, safetyDirectory: safety }),
    /checksum file is missing/,
  );
  assert.equal(readFileSync(join(target, 'journals.json'), 'utf8'), before);
});
