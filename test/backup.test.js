import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = join(import.meta.dirname, '..');

function stage(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-backup-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const script of ['backup.sh', 'restore.sh']) {
    const destination = join(directory, script);
    copyFileSync(join(root, script), destination);
    chmodSync(destination, 0o755);
  }
  const data = join(directory, 'data');
  const backups = join(directory, 'backups');
  mkdirSync(data);
  writeFileSync(join(data, 'journals.json'), '{"version":1,"journals":[]}\n');
  writeFileSync(join(data, 'journal-one.db'), 'encrypted database bytes\n');
  writeFileSync(join(data, 'journal-one.db-wal'), 'encrypted wal\n');
  writeFileSync(join(data, '.lock'), JSON.stringify({ pid: 999_999, startedAt: 'stale' }));
  return { directory, data, backups };
}

function run(directory, script, args, input) {
  return execFileSync(join(directory, script), args, {
    cwd: directory,
    encoding: 'utf8',
    input,
    env: { ...process.env, JOURNAL_DATA_DIR: join(directory, 'data') },
  });
}

test('backup creates a checksummed archive excluding the process lock', (t) => {
  const { directory, backups } = stage(t);
  const output = run(directory, 'backup.sh', [backups]);
  assert.match(output, /Backup created/);
  const archives = readdirSync(backups).filter((name) => name.endsWith('.tar.gz'));
  assert.equal(archives.length, 1);
  const archive = join(backups, archives[0]);
  assert.equal(existsSync(`${archive}.sha256`), true);
  const listing = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' });
  assert.doesNotMatch(listing, /\.lock/);
  assert.match(listing, /journals\.json/);
  assert.match(listing, /journal-one\.db/);
});

test('restore verifies checksum, restores files and preserves replaced data', (t) => {
  const { directory, data, backups } = stage(t);
  run(directory, 'backup.sh', [backups]);
  const archive = join(
    backups,
    readdirSync(backups).find((name) => name.endsWith('.tar.gz')),
  );
  writeFileSync(join(data, 'journals.json'), '{"version":1,"journals":[{"changed":true}]}\n');

  const output = run(directory, 'restore.sh', [archive, '--yes']);
  assert.match(output, /Restore complete/);
  assert.equal(
    readFileSync(join(data, 'journals.json'), 'utf8'),
    '{"version":1,"journals":[]}\n',
  );
  assert.equal(existsSync(join(data, '.lock')), false);
  const preserved = readdirSync(backups).filter((name) => name.startsWith('pre-restore-'));
  assert.equal(preserved.length, 1);
  assert.match(
    readFileSync(join(backups, preserved[0], 'journals.json'), 'utf8'),
    /changed/,
  );
});

test('backup and restore refuse to run while the app lock is live', (t) => {
  const { directory, data, backups } = stage(t);
  writeFileSync(join(data, '.lock'), JSON.stringify({ pid: process.pid }));
  assert.throws(
    () => run(directory, 'backup.sh', [backups]),
    (error) => /still running/.test(error.stderr),
  );
  assert.throws(
    () => run(directory, 'restore.sh', ['--yes']),
    (error) => /still running/.test(error.stderr),
  );
});

test('restore refuses a tampered archive and leaves data unchanged', (t) => {
  const { directory, data, backups } = stage(t);
  run(directory, 'backup.sh', [backups]);
  const archive = join(
    backups,
    readdirSync(backups).find((name) => name.endsWith('.tar.gz')),
  );
  appendFileSync(archive, 'tampered');
  const before = readFileSync(join(data, 'journals.json'), 'utf8');
  assert.throws(
    () => run(directory, 'restore.sh', [archive, '--yes']),
    (error) => /checksum verification failed/.test(error.stderr),
  );
  assert.equal(readFileSync(join(data, 'journals.json'), 'utf8'), before);
});
