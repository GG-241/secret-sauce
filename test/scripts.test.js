import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = join(import.meta.dirname, '..');

function stageScripts(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-scripts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const script of ['install.sh', 'start.sh', 'uninstall.sh']) {
    const destination = join(directory, script);
    copyFileSync(join(root, script), destination);
    chmodSync(destination, 0o755);
  }
  mkdirSync(join(directory, 'data'), { recursive: true });
  writeFileSync(join(directory, 'data', 'kept-journal.txt'), 'journal data\n');
  return directory;
}

function run(directory, script, args = []) {
  return execFileSync(join(directory, script), args, {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, JOURNAL_DATA_DIR: join(directory, 'data') },
  });
}

test('installer detects system Node, records state, and uninstall preserves journal data', (t) => {
  const directory = stageScripts(t);
  const ready = run(directory, 'install.sh', ['--check']);
  assert.match(ready, /Dependencies are ready/);
  assert.equal(existsSync(join(directory, '.install-state')), false, '--check must not write state');

  const installed = run(directory, 'install.sh');
  assert.match(installed, /Using compatible system Node|Project Node is already installed/);
  assert.equal(existsSync(join(directory, '.install-state')), true);
  assert.match(readFileSync(join(directory, '.install-state'), 'utf8'), /^mode=system$/m);
  assert.equal(existsSync(join(directory, '.runtime')), false);

  const removed = run(directory, 'uninstall.sh', ['--yes']);
  assert.match(removed, /system Node\.js was left untouched/);
  assert.equal(existsSync(join(directory, '.install-state')), false);
  assert.equal(existsSync(join(directory, '.runtime')), false);
  assert.equal(readFileSync(join(directory, 'data', 'kept-journal.txt'), 'utf8'), 'journal data\n');
});

test('uninstall removes a project-local runtime but preserves data unless purged', (t) => {
  const directory = stageScripts(t);
  mkdirSync(join(directory, '.runtime', 'node', 'bin'), { recursive: true });
  writeFileSync(join(directory, '.runtime', 'node', 'bin', 'node'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(directory, '.install-state'), 'mode=local\nnode_version=test\n');

  const removed = run(directory, 'uninstall.sh', ['--yes']);
  assert.match(removed, /Removed project-local Node\.js runtime/);
  assert.equal(existsSync(join(directory, '.runtime')), false);
  assert.equal(existsSync(join(directory, '.install-state')), false);
  assert.equal(existsSync(join(directory, 'data', 'kept-journal.txt')), true);
});

test('uninstall --purge-data preserves data unless DELETE is typed', (t) => {
  const directory = stageScripts(t);
  const output = execFileSync(join(directory, 'uninstall.sh'), ['--purge-data'], {
    cwd: directory,
    encoding: 'utf8',
    input: 'no\n',
    env: { ...process.env, JOURNAL_DATA_DIR: join(directory, 'data') },
  });
  assert.match(output, /Journal data was preserved/);
  assert.equal(existsSync(join(directory, 'data', 'kept-journal.txt')), true);
});

test('uninstall --purge-data deletes journals only after DELETE is typed', (t) => {
  const directory = stageScripts(t);
  const output = execFileSync(join(directory, 'uninstall.sh'), ['--purge-data', '--yes'], {
    cwd: directory,
    encoding: 'utf8',
    input: 'DELETE\n',
    env: { ...process.env, JOURNAL_DATA_DIR: join(directory, 'data') },
  });
  assert.match(output, /Deleted journal data directory/);
  assert.equal(existsSync(join(directory, 'data')), false);
});
