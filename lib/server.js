import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { VaultError } from './vault.js';

const defaultPublicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/theme.js', ['theme.js', 'text/javascript; charset=utf-8']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
]);

function cookies(request) {
  return Object.fromEntries((request.headers.cookie || '').split(';').flatMap((part) => {
    const index = part.indexOf('=');
    if (index < 0) return [];
    try {
      return [[part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())]];
    } catch {
      return [];
    }
  }));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new VaultError('Request body is too large.', 413);
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new VaultError('Request body must be valid JSON.');
  }
}

function sameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

// Refusing other host names stops DNS rebinding: a web page that points its own
// domain at 127.0.0.1 would otherwise pass the same-origin check.
function loopbackHost(request) {
  const port = request.socket.localPort;
  const host = (request.headers.host || '').toLowerCase();
  return ['127.0.0.1', 'localhost'].some(
    (name) => host === `${name}:${port}` || (port === 80 && host === name),
  );
}

const RESET_CONFIRMATION = 'DELETE ALL JOURNALS';

export function createJournalServer(
  manager,
  { idleTimeoutMs = null, minuteMs = 60_000 } = {},
) {
  const sessions = new Map();
  let active = null;
  let idleTimer;

  function timeoutFor(journal) {
    return idleTimeoutMs ?? Math.max(1, journal.autoLockMinutes) * minuteMs;
  }

  function clearIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }

  function lockActive() {
    clearIdleTimer();
    sessions.clear();
    if (active?.vault) {
      try {
        active.vault.close();
      } catch {
        // The session is already being invalidated; retain the original failure.
      }
    }
    active = null;
  }

  function armIdleTimer() {
    clearIdleTimer();
    if (!active) return;
    idleTimer = setTimeout(lockActive, active.idleTimeoutMs);
    idleTimer.unref();
  }

  function createSession(journalId, timeoutMs) {
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, { journalId, expiresAt: Date.now() + timeoutMs });
    armIdleTimer();
    return token;
  }

  function activate(journal, vault) {
    lockActive();
    active = { journal, vault, idleTimeoutMs: timeoutFor(journal) };
    return createSession(journal.id, active.idleTimeoutMs);
  }

  function sessionToken(request) {
    const token = cookies(request).journal_session;
    const session = token && sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      if (active?.journal.id === session.journalId) lockActive();
      return null;
    }
    if (!active || active.journal.id !== session.journalId) {
      sessions.delete(token);
      return null;
    }
    session.expiresAt = Date.now() + active.idleTimeoutMs;
    armIdleTimer();
    return token;
  }

  function send(response, status, body, extraHeaders = {}) {
    const headers = {
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      ...extraHeaders,
    };
    if (body === undefined) {
      response.writeHead(status, headers);
      response.end();
      return;
    }
    const json = JSON.stringify(body);
    response.writeHead(status, {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(json),
    });
    response.end(json);
  }

  function sessionCookie(token) {
    return `journal_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`;
  }

  const expiredCookie = 'journal_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const path = url.pathname;
      const method = request.method;

      if (!loopbackHost(request)) {
        send(response, 421, { error: 'This server only answers requests addressed to 127.0.0.1 or localhost.' });
        return;
      }

      if (path.startsWith('/api/') && !['GET', 'HEAD'].includes(method) && !sameOrigin(request)) {
        send(response, 403, { error: 'Cross-origin requests are not allowed.' });
        return;
      }

      if (path === '/api/bootstrap' && method === 'GET') {
        const hasSession = Boolean(sessionToken(request));
        send(response, 200, { journal: hasSession && active ? active.journal : null });
        return;
      }
      if (path === '/api/journals' && method === 'GET') {
        send(response, 200, { journals: manager.list() });
        return;
      }
      if (path === '/api/journals' && method === 'POST') {
        const body = await readJson(request);
        const { journal, vault } = manager.create(body.name, body.passphrase, {
          maxFailures: body.maxFailures,
          action: body.failureAction,
        }, body.autoLockMinutes);
        const token = activate(journal, vault);
        send(response, 201, { journal }, { 'Set-Cookie': sessionCookie(token) });
        return;
      }

      // Needs no session on purpose: it is the way out when a passphrase is forgotten.
      if (path === '/api/reset' && method === 'POST') {
        const body = await readJson(request);
        if (body.confirmation !== RESET_CONFIRMATION) {
          throw new VaultError(`Type ${RESET_CONFIRMATION} to confirm the reset.`);
        }
        lockActive();
        const deleted = manager.reset();
        send(response, 200, { reset: true, deleted }, { 'Set-Cookie': expiredCookie });
        return;
      }

      const unlockMatch = /^\/api\/journals\/([0-9a-f-]{36})\/unlock$/.exec(path);
      if (unlockMatch && method === 'POST') {
        const body = await readJson(request);
        const targetId = unlockMatch[1];
        // A failed attempt must not close the open journal, unless it is the one
        // being attempted and the attempt locks it out or destroys it.
        const lockIfTargetIsOpen = () => {
          if (active?.journal.id === targetId) lockActive();
        };
        const result = manager.attemptUnlock(targetId, body.passphrase, {
          beforeRemove: lockIfTargetIsOpen,
        });
        if (result.status === 'unlocked') {
          const token = activate(result.journal, result.vault);
          send(response, 200, { journal: result.journal }, { 'Set-Cookie': sessionCookie(token) });
          return;
        }
        if (result.status === 'locked') {
          lockIfTargetIsOpen();
          send(response, 429, {
            error: 'Too many incorrect passphrases. Try again after the lockout.',
            retryAfterSeconds: result.retryAfterSeconds,
            remainingAttempts: 0,
          }, { 'Retry-After': String(result.retryAfterSeconds) });
          return;
        }
        if (result.status === 'deleted') {
          send(response, 410, {
            error: 'This journal was permanently deleted after too many incorrect passphrases.',
          });
          return;
        }
        send(response, 401, {
          error: 'Incorrect passphrase.',
          remainingAttempts: result.remainingAttempts,
        });
        return;
      }

      if (path === '/api/lock' && method === 'POST') {
        if (sessionToken(request)) lockActive();
        send(response, 200, { locked: true }, { 'Set-Cookie': expiredCookie });
        return;
      }

      if (path.startsWith('/api/')) {
        const token = sessionToken(request);
        if (!token || !active) {
          send(response, 401, { error: 'The journal is locked.' });
          return;
        }
        const vault = active.vault;

        if (path === '/api/session' && method === 'GET') {
          send(response, 200, { journal: active.journal });
          return;
        }
        if (path === '/api/activity' && method === 'POST') {
          send(response, 200, { active: true });
          return;
        }

        if (path === '/api/change-passphrase' && method === 'POST') {
          const body = await readJson(request);
          vault.changePassphrase(body.currentPassphrase, body.newPassphrase);
          sessions.clear();
          const nextToken = createSession(active.journal.id, active.idleTimeoutMs);
          send(response, 200, { journal: active.journal }, {
            'Set-Cookie': sessionCookie(nextToken),
          });
          return;
        }

        const journalMatch = /^\/api\/journals\/([0-9a-f-]{36})$/.exec(path);
        if (journalMatch && journalMatch[1] !== active.journal.id) {
          send(response, 404, { error: 'Journal not found.' });
          return;
        }
        if (journalMatch && method === 'PATCH') {
          const body = await readJson(request);
          const changes = {};
          if (body.name !== undefined) changes.name = body.name;
          if (body.maxFailures !== undefined || body.failureAction !== undefined) {
            changes.policy = {
              maxFailures: body.maxFailures,
              action: body.failureAction,
            };
          }
          if (body.autoLockMinutes !== undefined) {
            changes.autoLockMinutes = body.autoLockMinutes;
          }
          if (!Object.keys(changes).length) {
            send(response, 400, { error: 'No journal settings were provided.' });
            return;
          }
          active.journal = manager.update(active.journal.id, changes);
          active.idleTimeoutMs = timeoutFor(active.journal);
          const session = sessions.get(token);
          if (session) session.expiresAt = Date.now() + active.idleTimeoutMs;
          armIdleTimer();
          send(response, 200, { journal: active.journal });
          return;
        }
        if (journalMatch && method === 'DELETE') {
          const body = await readJson(request);
          if (body.confirmationName !== active.journal.name) {
            send(response, 400, { error: 'Type the exact journal name to confirm deletion.' });
            return;
          }
          if (!vault.verifyPassphrase(body.passphrase)) {
            send(response, 403, { error: 'Passphrase is incorrect.' });
            return;
          }
          const journalId = active.journal.id;
          lockActive();
          manager.remove(journalId);
          send(response, 204, undefined, { 'Set-Cookie': expiredCookie });
          return;
        }

        if (path === '/api/entries' && method === 'GET') {
          send(response, 200, { entries: vault.listEntries() });
          return;
        }
        if (path === '/api/entries' && method === 'POST') {
          send(response, 201, { entry: vault.createEntry(await readJson(request)) });
          return;
        }
        if (path === '/api/entries/order' && method === 'PUT') {
          const body = await readJson(request);
          send(response, 200, { entries: vault.reorderEntries(body.date, body.ids) });
          return;
        }
        const entryMatch = /^\/api\/entries\/([0-9a-f-]{36})$/.exec(path);
        if (entryMatch && method === 'PUT') {
          send(response, 200, { entry: vault.updateEntry(entryMatch[1], await readJson(request)) });
          return;
        }
        if (entryMatch && method === 'DELETE') {
          vault.deleteEntry(entryMatch[1]);
          send(response, 204);
          return;
        }
        send(response, 404, { error: 'Not found.' });
        return;
      }

      const staticFile = staticFiles.get(path);
      if (staticFile && method === 'GET') {
        const [filename, contentType] = staticFile;
        const content = await readFile(join(defaultPublicDir, filename));
        response.writeHead(200, {
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Content-Type': contentType,
          'Content-Length': content.length,
        });
        response.end(content);
        return;
      }
      send(response, 404, { error: 'Not found.' });
    } catch (error) {
      if (error instanceof VaultError) {
        send(response, error.status, { error: error.message });
      } else {
        console.error('Request failed:', error.message);
        send(response, 500, { error: 'The request could not be completed.' });
      }
    }
  });

  server.on('close', lockActive);
  server.lockActiveJournal = lockActive;
  server.hasActiveJournal = () => Boolean(active);
  return server;
}
