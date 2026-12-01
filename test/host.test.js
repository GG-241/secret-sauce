import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { passphrase, startTestApp } from './helpers.js';

function call(port, host, path, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      host: '127.0.0.1', port, method, path,
      headers: { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json' },
    }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    outgoing.on('error', reject);
    outgoing.end(body ? JSON.stringify(body) : undefined);
  });
}

test('requests naming any other host or port are refused before routing', async (t) => {
  const app = await startTestApp(t);
  const port = Number(new URL(app.base).port);
  const refused = [
    `foreign.example:${port}`,
    `127.0.0.1.foreign.example:${port}`,
    `localhost:${port + 1}`,
    '127.0.0.1',
  ];
  for (const host of refused) {
    for (const path of ['/', '/app.js', '/api/journals', '/api/bootstrap']) {
      assert.equal(await call(port, host, path), 421, `${host} ${path}`);
    }
    assert.equal(await call(port, host, '/api/journals', {
      method: 'POST', body: { name: 'Probe', passphrase },
    }), 421, host);
  }
  assert.deepEqual(app.manager.list(), []);
});

test('both loopback names on the served port are accepted', async (t) => {
  const app = await startTestApp(t);
  const port = Number(new URL(app.base).port);
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LocalHost:${port}`]) {
    assert.equal(await call(port, host, '/'), 200, host);
    assert.equal(await call(port, host, '/api/journals'), 200, host);
  }
});
