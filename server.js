#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JournalManager } from './lib/journals.js';
import { createJournalServer } from './lib/server.js';
import { FileKeyStore } from './lib/keystore.js';

const root = dirname(fileURLToPath(import.meta.url));
const configuredDb = process.env.JOURNAL_DB_PATH ? resolve(process.env.JOURNAL_DB_PATH) : null;
const dataDirectory = process.env.JOURNAL_DATA_DIR
  ? resolve(process.env.JOURNAL_DATA_DIR)
  : configuredDb
    ? dirname(configuredDb)
    : join(root, 'data');
const legacyDbPath = configuredDb || join(dataDirectory, 'journal.db');
const port = Number(process.env.PORT || 0);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  console.error('PORT must be an integer between 0 and 65535.');
  process.exit(1);
}

const keyDirectory = resolve(process.env.JOURNAL_KEY_DIR || join(homedir(), '.secret-sauce', 'keys'));
const fromData = relative(dataDirectory, keyDirectory);
if (!isAbsolute(fromData) && !fromData.startsWith('..')) {
  console.error('JOURNAL_KEY_DIR must be outside the journal data folder, or backups would contain the keys.');
  process.exit(1);
}

let manager;
try {
  manager = new JournalManager(dataDirectory, { legacyDbPath });
} catch (error) {
  console.error(`Cannot open Secret Sauce data: ${error.message}`);
  process.exit(1);
}
const server = createJournalServer(manager, { keyStore: new FileKeyStore(keyDirectory) });
let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\nLocking and closing Secret Sauce…');
  server.close(() => manager.close());
  server.closeIdleConnections();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('error', (error) => {
  console.error(`Server error: ${error.message}`);
  manager.close();
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  console.log(`Secret Sauce is ready at ${url}`);
  console.log('The server is available only on this computer. Press Ctrl+C or run ./stop.sh to lock and close.');
  if (process.env.OPEN_BROWSER === '1') {
    const opener = process.platform === 'darwin'
      ? 'open'
      : process.platform === 'linux'
        ? 'xdg-open'
        : null;
    if (opener) {
      const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    }
  }
});
