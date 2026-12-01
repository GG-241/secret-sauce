import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

test('start.sh launches on an operating-system-assigned available port', { timeout: 10_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-startup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const child = spawn(join(root, 'start.sh'), {
    cwd: root,
    env: { ...process.env, PORT: '', JOURNAL_DATA_DIR: directory, OPEN_BROWSER: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  });

  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Startup timed out: ${stdout} ${stderr}`)), 5_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = /Secret Sauce is ready at http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Launcher exited early (${code}): ${stderr}`));
    });
  });

  assert.ok(Number.isInteger(port) && port > 0 && port <= 65_535);
  const response = await fetch(`http://127.0.0.1:${port}/api/journals`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { journals: [] });

  child.kill('SIGTERM');
  const [exitCode] = await once(child, 'exit');
  assert.equal(exitCode, 0, stderr);
  assert.match(stdout, /Locking and closing Secret Sauce/);
});
