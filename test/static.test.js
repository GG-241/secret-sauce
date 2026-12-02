import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startTestApp } from './helpers.js';

const publicFiles = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
  ['/icon.svg', 'icon.svg', 'image/svg+xml'],
  ['/theme.js', 'theme.js', 'text/javascript; charset=utf-8'],
  ['/strength.js', 'strength.js', 'text/javascript; charset=utf-8'],
  ['/import.js', 'import.js', 'text/javascript; charset=utf-8'],
  ['/quicksave.js', 'quicksave.js', 'text/javascript; charset=utf-8'],
];

for (const [route, filename, contentType] of publicFiles) {
  test(`GET ${route} returns the complete ${filename} asset once`, async (t) => {
    const { base } = await startTestApp(t);
    const response = await fetch(`${base}${route}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), contentType);
    assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
    const expected = await readFile(join(import.meta.dirname, '..', 'public', filename), 'utf8');
    if (route === '/') {
      assert.match(expected, /<link rel="icon" type="image\/svg\+xml" href="\/icon\.svg">/);
      assert.match(expected, /<img class="brand-mark" src="\/icon\.svg"/);
      assert.match(expected, /<script src="\/theme\.js"><\/script>\s*<link rel="stylesheet"/);
      assert.match(expected, /id="theme-select"/);
      assert.match(expected, /id="auto-lock-countdown"/);
      assert.match(expected, /class="backup-help"/);
      for (const id of [
        'welcome-view', 'welcome-title-1', 'welcome-title-2', 'welcome-title-3',
        'welcome-skip', 'welcome-next', 'welcome-back', 'welcome-create', 'welcome-import',
        'reset-app-button', 'reset-dialog', 'reset-understand', 'reset-continue',
        'reset-confirmation', 'reset-submit', 'reset-export',
        'new-secret-key', 'auth-secret-key', 'secret-key-dialog', 'secret-key-save',
        'secret-key-confirm', 'secret-key-off-dialog', 'secret-key-forget',
        'import-view', 'import-apply', 'import-cancel', 'import-replace',
        'quick-save-select', 'quick-save-hint', 'quick-save-description',
        'settings-done', 'journal-settings-sections',
        'secret-key-info-create', 'secret-key-info-settings',
      ]) assert.match(expected, new RegExp(`id="${id}"`), id);
      assert.match(expected, /id="settings-lock-now"/);
      assert.match(expected, />Lock now<\/button>/);
      assert.match(expected, /id="desktop-transfer"/);
      assert.match(expected, /id="export-backup-button"/);
      assert.match(expected, /id="import-backup-button"/);
    }
    assert.equal(await response.text(), expected);
  });
}
