import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JournalManager } from '../lib/journals.js';
import { createJournalServer } from '../lib/server.js';
import { FileKeyStore } from '../lib/keystore.js';

export async function startTestApp(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-sauce-'));
  const keyDirectory = mkdtempSync(join(tmpdir(), 'secret-sauce-keys-'));
  const keyStore = new FileKeyStore(keyDirectory);
  const manager = new JournalManager(directory, options.manager);
  const server = createJournalServer(manager, {
    keyStore,
    idleTimeoutMs: options.idleTimeoutMs,
    minuteMs: options.minuteMs,
  });
  let cookie = '';
  let currentJournalId = null;
  let stopped = false;

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function stop() {
    if (stopped) return;
    stopped = true;
    await new Promise((resolve) => server.close(resolve));
    manager.close();
  }

  t.after(async () => {
    await stop();
    rmSync(directory, { recursive: true, force: true });
    rmSync(keyDirectory, { recursive: true, force: true });
  });

  async function request(path, {
    method = 'GET', body, useCookie, updateCookie = true,
  } = {}) {
    const headers = {};
    const requestCookie = useCookie === undefined ? cookie : useCookie;
    if (requestCookie) headers.Cookie = requestCookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${base}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie && updateCookie) {
      const pair = setCookie.split(';', 1)[0];
      cookie = pair.endsWith('=') ? '' : pair;
    }
    const responseBody = response.status === 204 ? null : await response.json();
    if (responseBody?.journal?.id) currentJournalId = responseBody.journal.id;
    return { status: response.status, body: responseBody, headers: response.headers };
  }

  async function createJournal({
    name = 'My Journal',
    passphrase: journalPassphrase = passphrase,
    autoLockMinutes,
    maxFailures,
    failureAction,
  } = {}) {
    const response = await request('/api/journals', {
      method: 'POST',
      body: {
        name, passphrase: journalPassphrase, autoLockMinutes, maxFailures, failureAction,
      },
    });
    if (response.status !== 201) {
      throw new Error(`Could not create journal: ${response.body?.error || response.status}`);
    }
    return response.body.journal;
  }

  function journalPath(id = currentJournalId) {
    const record = manager.records.find((journal) => journal.id === id);
    if (!record) throw new Error('Unknown journal.');
    return join(directory, record.file);
  }

  return {
    base,
    createJournal,
    directory,
    journalPath,
    keyDirectory,
    keyStore,
    manager,
    request,
    server,
    stop,
    get sessionCookie() { return cookie; },
  };
}

export const passphrase = 'correct horse battery staple';
export const sampleEntry = {
  date: '2026-11-25',
  time: '14:30',
  text: 'A quiet, completely private reflection.',
  emotions: ['Calm', 'Grateful'],
  location: 'The little corner café',
};
