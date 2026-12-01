import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';

const execFileAsync = promisify(execFile);
const root = join(import.meta.dirname, '..');

function stage(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-stop-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = join(directory, 'stop.sh');
  copyFileSync(join(root, 'stop.sh'), script);
  chmodSync(script, 0o755);
  const data = join(directory, 'data');
  mkdirSync(data);
  return { directory, data, script };
}

function writeLock(data, pid) {
  writeFileSync(join(data, '.lock'), JSON.stringify({ pid, startedAt: new Date().toISOString() }));
}

test('stop.sh sends SIGTERM to a verified journal server and removes its lock', async (t) => {
  const { directory, data, script } = stage(t);
  const serverFile = join(directory, 'server.js');
  writeFileSync(serverFile, 'setInterval(() => {}, 1000);\n');
  const child = spawn(process.execPath, [serverFile], { stdio: 'ignore' });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  writeLock(data, child.pid);

  const { stdout } = await execFileAsync(script, [], {
    env: { ...process.env, JOURNAL_DATA_DIR: data },
  });
  assert.match(stdout, /Stopped|stopped/);
  assert.equal(existsSync(join(data, '.lock')), false);
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
});

test('stop.sh refuses to kill a process that is not Secret Sauce', async (t) => {
  const { directory, data, script } = stage(t);
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  writeLock(data, child.pid);

  await assert.rejects(
    execFileAsync(script, [], { env: { ...process.env, JOURNAL_DATA_DIR: data } }),
    (error) => /Refusing to stop/.test(error.stderr),
  );
  assert.equal(existsSync(join(data, '.lock')), true);
  assert.equal(child.exitCode, null);
});

test('stop.sh removes a stale lock when its process is already gone', async (t) => {
  const { data, script } = stage(t);
  writeLock(data, 999_999);
  const { stdout } = await execFileAsync(script, [], {
    env: { ...process.env, JOURNAL_DATA_DIR: data },
  });
  assert.match(stdout, /stale lock/);
  assert.equal(existsSync(join(data, '.lock')), false);
});
