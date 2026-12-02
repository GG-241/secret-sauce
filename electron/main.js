import { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, safeStorage, session } from 'electron';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JournalManager } from '../lib/journals.js';
import { createJournalServer } from '../lib/server.js';
import { FileKeyStore } from '../lib/keystore.js';
import { keychainSealing } from './keys.js';
import { createEncryptedBackup, extractVerifiedBackup, importEncryptedBackup } from './backup.js';
import { followSavedTheme, windowBackground } from './theme.js';

const APP_NAME = 'Secret Sauce';
const electronDirectory = dirname(fileURLToPath(import.meta.url));
const appDataDirectory = join(app.getPath('appData'), APP_NAME);
const dataDirectory = join(appDataDirectory, 'data');
const preImportDirectory = join(appDataDirectory, 'backups');
mkdirSync(appDataDirectory, { recursive: true, mode: 0o700 });
app.setName(APP_NAME);
app.setPath('userData', appDataDirectory);

let manager;
let server;
let mainWindow;
let shutdownStarted = false;
let shutdownComplete = false;
let mainOrigin;
// The backup being reviewed, so that "Replace everything instead" can use it.
let reviewedArchive = null;

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '-').slice(0, 19);
}

function showMessage(options) {
  return mainWindow
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
}

function showSave(options) {
  return mainWindow
    ? dialog.showSaveDialog(mainWindow, options)
    : dialog.showSaveDialog(options);
}

function showOpen(options) {
  return mainWindow
    ? dialog.showOpenDialog(mainWindow, options)
    : dialog.showOpenDialog(options);
}

async function exportBackup() {
  const save = await showSave({
    title: 'Export encrypted journal backup',
    defaultPath: join(app.getPath('documents'), `Secret-Sauce-backup-${timestamp()}.tar.gz`),
    filters: [{ name: 'Encrypted backup', extensions: ['gz'] }],
  });
  if (save.canceled || !save.filePath) return { canceled: true };

  let locked = false;
  if (server?.hasActiveJournal?.()) {
    const confirmation = await showMessage({
      type: 'warning',
      buttons: ['Cancel', 'Lock and export'],
      defaultId: 0,
      cancelId: 0,
      message: 'Lock the open journal before exporting?',
      detail: 'The in-memory key is discarded first. The backup contains encrypted databases and plaintext journal names and policies.',
    });
    if (confirmation.response !== 1) return { canceled: true };
    server.lockActiveJournal();
    locked = true;
  }

  try {
    const result = await createEncryptedBackup({
      dataDirectory,
      archivePath: save.filePath,
    });
    if (locked) mainWindow?.webContents.reload();
    await showMessage({
      type: 'info',
      message: 'Encrypted backup created',
      detail: `${result.archivePath}\n\nKeep these two files together:\n${result.checksumPath}\n\nThey contain plaintext journal metadata. Store them privately.`,
    });
    return result;
  } catch (error) {
    await showMessage({
      type: 'error',
      message: 'Backup failed',
      detail: error.message,
    });
    return { error: error.message };
  }
}

async function chooseBackup(title) {
  const open = await showOpen({
    title,
    properties: ['openFile'],
    filters: [{ name: 'Encrypted backup', extensions: ['gz'] }],
  });
  return open.canceled ? null : open.filePaths[0] ?? null;
}

// Verifies and unpacks a backup, then lets the person review it before anything changes.
async function importBackup() {
  const archivePath = await chooseBackup('Import a journal backup');
  if (!archivePath || !server) return { canceled: true };
  try {
    const staged = await extractVerifiedBackup({ archivePath, parentDirectory: appDataDirectory });
    const token = server.beginImport({
      stagedDirectory: staged.dataPath,
      cleanup: staged.cleanup,
      safetyDirectory: preImportDirectory,
    });
    await session.defaultSession.cookies.set({
      url: mainOrigin, name: 'import_session', value: token, httpOnly: true, sameSite: 'strict',
    });
    reviewedArchive = archivePath;
    return { started: true };
  } catch (error) {
    await showMessage({ type: 'error', message: 'Import failed', detail: error.message });
    return { error: error.message };
  }
}

async function replaceFromBackup(selected) {
  const archivePath = selected ?? await chooseBackup('Replace all journals from a backup');
  if (!archivePath) return { canceled: true };

  const confirmation = await showMessage({
    type: 'warning',
    buttons: ['Cancel', 'Replace all journals'],
    defaultId: 0,
    cancelId: 0,
    message: 'Replace all journals in this app?',
    detail: 'Importing replaces every journal currently in Secret Sauce. The current app data will be preserved in a pre-import safety folder. The app will restart after importing.',
  });
  if (confirmation.response !== 1) return { canceled: true };

  server?.cancelImport?.();
  if (server?.hasActiveJournal?.()) server.lockActiveJournal();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server.closeIdleConnections();
    server = undefined;
  }
  manager?.close();
  manager = undefined;

  let result;
  try {
    result = await importEncryptedBackup({
      archivePath,
      dataDirectory,
      safetyDirectory: preImportDirectory,
    });
    await showMessage({
      type: 'info',
      message: 'Journal backup imported',
      detail: result.safetyPath
        ? `The app will restart.\n\nPrevious app data was preserved at:\n${result.safetyPath}`
        : 'The app will restart.',
    });
  } catch (error) {
    await showMessage({
      type: 'error',
      message: 'Import failed',
      detail: `${error.message}\n\nThe app will restart with its previous data.`,
    });
  }
  app.relaunch();
  app.exit(0);
  return result;
}

function runMenuAction(action) {
  action().catch((error) => {
    dialog.showErrorBox('Secret Sauce', error.message);
  });
}

function buildMenu() {
  const template = [
    {
      label: APP_NAME,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'Export Encrypted Backup…',
          click: () => runMenuAction(exportBackup),
        },
        {
          label: 'Import Backup…',
          click: () => runMenuAction(async () => {
            const result = await importBackup();
            if (result.started) mainWindow?.webContents.reload();
          }),
        },
        {
          label: 'Replace All Journals from Backup…',
          click: () => runMenuAction(() => replaceFromBackup()),
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function finishShutdown() {
  if (shutdownComplete) return;
  shutdownComplete = true;
  manager?.close();
  manager = undefined;
  app.quit();
}

function shutdown() {
  if (shutdownStarted) return;
  shutdownStarted = true;
  if (!server) {
    finishShutdown();
    return;
  }
  const timeout = setTimeout(finishShutdown, 3_000);
  timeout.unref();
  server.close(() => {
    clearTimeout(timeout);
    finishShutdown();
  });
  server.closeIdleConnections();
}

async function startServer() {
  const dataDirectory = join(appDataDirectory, 'data');
  // Unpacked backups left behind by a crash during an earlier import.
  for (const name of readdirSync(appDataDirectory)) {
    if (name.startsWith('.import-stage-')) {
      rmSync(join(appDataDirectory, name), { recursive: true, force: true });
    }
  }
  manager = new JournalManager(dataDirectory);
  // Outside the data folder, so exported backups never contain remembered keys.
  const keyStore = new FileKeyStore(join(appDataDirectory, 'keys'), keychainSealing(safeStorage));
  server = createJournalServer(manager, { keyStore });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function createWindow() {
  const origin = await startServer();
  mainOrigin = origin;
  await followSavedTheme({ cookies: session.defaultSession.cookies, nativeTheme });
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 880,
    minHeight: 620,
    backgroundColor: windowBackground(nativeTheme),
    show: false,
    title: APP_NAME,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      preload: join(electronDirectory, 'preload.cjs'),
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, target) => {
    try {
      if (new URL(target).origin !== origin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.webContents.once('did-finish-load', () => {
    console.log(`Secret Sauce desktop ready at ${origin}`);
  });
  await mainWindow.loadURL(origin);
}

const gotInstanceLock = app.requestSingleInstanceLock();
if (!gotInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, target) => {
      if (!target.startsWith('http://127.0.0.1:')) event.preventDefault();
    });
  });

  app.on('before-quit', (event) => {
    if (shutdownComplete) return;
    event.preventDefault();
    shutdown();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.whenReady()
    .then(() => {
      buildMenu();
      ipcMain.handle('journal:export-backup', exportBackup);
      ipcMain.handle('journal:import-backup', importBackup);
      ipcMain.handle('journal:replace-from-backup', () => replaceFromBackup(reviewedArchive));
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
        callback(false);
      });
      return createWindow();
    })
    .catch((error) => {
      dialog.showErrorBox(
        `${APP_NAME} could not start`,
        `The local journal service failed to start.\n\n${error.message}`,
      );
      shutdownStarted = true;
      finishShutdown();
    });
}
