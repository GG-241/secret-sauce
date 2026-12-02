import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

function hashFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

function uniquePath(base) {
  let candidate = base;
  let counter = 1;
  while (existsSync(candidate)) {
    counter += 1;
    candidate = `${base}-${counter}`;
  }
  return candidate;
}

function validateArchive(archivePath) {
  const entries = execFileSync('tar', ['-tzf', archivePath], {
    encoding: 'utf8',
    env: { ...process.env, LANG: 'C' },
  }).split('\n').filter(Boolean);
  for (const entry of entries) {
    if (entry.startsWith('/') || entry.split('/').includes('..')) {
      throw new Error(`Unsafe path in backup: ${entry}`);
    }
    if (entry === './' || entry === './BACKUP-INFO.txt' || entry === './data'
      || entry.startsWith('./data/') || entry.startsWith('./._')) {
      continue;
    }
    throw new Error(`Unexpected path in backup: ${entry}`);
  }
  const types = execFileSync('tar', ['-tvzf', archivePath], {
    encoding: 'utf8',
    env: { ...process.env, LANG: 'C' },
  }).split('\n').filter(Boolean);
  if (types.some((line) => line.startsWith('l') || line.startsWith('h'))) {
    throw new Error('Backups containing symbolic or hard links are not supported.');
  }
}

export async function createEncryptedBackup({ dataDirectory, archivePath }) {
  if (!existsSync(join(dataDirectory, 'journals.json'))) {
    throw new Error('No journal registry was found to export.');
  }
  if (!archivePath.endsWith('.tar.gz')) archivePath = `${archivePath}.tar.gz`;
  mkdirSync(dirname(archivePath), { recursive: true });

  const staging = mkdtempSync(join(tmpdir(), 'secret-sauce-export-'));
  const checksumPath = `${archivePath}.sha256`;
  try {
    cpSync(dataDirectory, join(staging, 'data'), { recursive: true });
    rmSync(join(staging, 'data', '.lock'), { force: true });
    const databases = readdirSync(join(staging, 'data'))
      .filter((name) => name.endsWith('.db'));
    writeFileSync(join(staging, 'BACKUP-INFO.txt'), [
      'Secret Sauce backup',
      'format=1',
      `created_at=${new Date().toISOString()}`,
      `journal_database_count=${databases.length}`,
      '',
    ].join('\n'));
    execFileSync('tar', ['-czf', archivePath, '-C', staging, '.'], {
      env: { ...process.env, COPYFILE_DISABLE: '1', LANG: 'C' },
    });
    chmodSync(archivePath, 0o600);
    const hash = await hashFile(archivePath);
    writeFileSync(checksumPath, `${hash}  ${basename(archivePath)}\n`, { mode: 0o600 });
    chmodSync(checksumPath, 0o600);
    return { archivePath, checksumPath, hash, journalDatabaseCount: databases.length };
  } catch (error) {
    rmSync(archivePath, { force: true });
    rmSync(checksumPath, { force: true });
    throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// Verifies a backup's checksum and paths, then unpacks it into a new folder.
export async function extractVerifiedBackup({ archivePath, parentDirectory }) {
  if (!existsSync(archivePath)) throw new Error('Backup archive not found.');
  const checksumPath = `${archivePath}.sha256`;
  if (!existsSync(checksumPath)) {
    throw new Error('The matching .sha256 checksum file is missing.');
  }
  const expected = readFileSync(checksumPath, 'utf8').trim().split(/\s+/)[0];
  const actual = await hashFile(archivePath);
  if (!expected || expected !== actual) {
    throw new Error('Backup checksum verification failed. Nothing was imported.');
  }
  validateArchive(archivePath);

  mkdirSync(parentDirectory, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(parentDirectory, '.import-stage-'));
  const cleanup = () => rmSync(staging, { recursive: true, force: true });
  try {
    execFileSync('tar', ['-xzf', archivePath, '-C', staging], {
      env: { ...process.env, COPYFILE_DISABLE: '1', LANG: 'C' },
    });
    const dataPath = join(staging, 'data');
    if (!existsSync(dataPath) || !lstatSync(dataPath).isDirectory()) {
      throw new Error('The backup does not contain a data directory.');
    }
    rmSync(join(dataPath, '.lock'), { force: true });
    return { dataPath, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

// Replaces all app data with a backup, keeping the old data in a safety folder.
export async function importEncryptedBackup({ archivePath, dataDirectory, safetyDirectory }) {
  const staged = await extractVerifiedBackup({
    archivePath, parentDirectory: dirname(dataDirectory),
  });
  try {
    mkdirSync(safetyDirectory, { recursive: true, mode: 0o700 });
    let safetyPath = null;
    if (existsSync(dataDirectory)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      safetyPath = uniquePath(join(safetyDirectory, `pre-import-${stamp}`));
      renameSync(dataDirectory, safetyPath);
    }
    try {
      renameSync(staged.dataPath, dataDirectory);
      chmodSync(dataDirectory, 0o700);
    } catch (error) {
      if (safetyPath) renameSync(safetyPath, dataDirectory);
      throw error;
    }
    return { safetyPath };
  } finally {
    staged.cleanup();
  }
}
