import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { followSavedTheme, windowBackground, WINDOW_BACKGROUNDS } from '../electron/theme.js';

const root = join(import.meta.dirname, '..');
const themeScript = readFileSync(join(root, 'public', 'theme.js'), 'utf8');
const styles = readFileSync(join(root, 'public', 'styles.css'), 'utf8');

function runThemeScript(initialCookie = '') {
  const jar = new Map(initialCookie.split('; ').filter(Boolean).map((pair) => pair.split('=')));
  const writes = [];
  const listeners = {};
  const select = {
    value: '',
    addEventListener: (type, handler) => { listeners[type] = handler; },
  };
  const document = {
    documentElement: { dataset: {} },
    get cookie() { return [...jar].map((pair) => pair.join('=')).join('; '); },
    set cookie(value) {
      writes.push(value);
      const [name, saved] = value.split(';', 1)[0].split('=');
      jar.set(name, saved);
    },
    addEventListener: (type, handler) => { listeners[type] = handler; },
    getElementById: () => select,
  };
  runInNewContext(themeScript, { document });
  listeners.DOMContentLoaded();
  return {
    document,
    select,
    writes,
    choose(value) { select.value = value; listeners.change(); },
  };
}

test('theme follows the device until a choice is saved', () => {
  const page = runThemeScript();
  assert.equal(page.select.value, 'system');
  assert.equal(page.document.documentElement.dataset.theme, undefined);
  assert.equal(page.writes.length, 0);
});

test('theme choice applies at once, is saved, and can return to system', () => {
  const page = runThemeScript('journal_other=1');
  page.choose('dark');
  assert.equal(page.document.documentElement.dataset.theme, 'dark');
  assert.equal(page.writes.at(-1), 'secret_sauce_theme=dark; Path=/; Max-Age=31536000; SameSite=Strict');
  page.choose('system');
  assert.equal(page.document.documentElement.dataset.theme, undefined);
  assert.match(page.writes.at(-1), /^secret_sauce_theme=system;/);
});

test('saved theme is restored and an unknown value is ignored', () => {
  const restored = runThemeScript('secret_sauce_theme=light');
  assert.equal(restored.select.value, 'light');
  assert.equal(restored.document.documentElement.dataset.theme, 'light');
  const invalid = runThemeScript('secret_sauce_theme=neon');
  assert.equal(invalid.select.value, 'system');
  assert.equal(invalid.document.documentElement.dataset.theme, undefined);
});

const tokens = Object.fromEntries(
  [...styles.matchAll(/--([a-z-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g)]
    .map(([, name, light, dark]) => [name, { light, dark }]),
);

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const textPairs = [
  ['ink', 'paper'], ['ink', 'card'], ['ink', 'field'], ['ink', 'topbar'],
  ['muted', 'paper'], ['muted', 'card'], ['muted', 'topbar'],
  ['on-accent', 'accent'], ['on-accent', 'accent-hover'],
  ['accent-text', 'paper'], ['accent-text', 'card'], ['accent-text', 'accent-soft'],
  ['green-text', 'paper'], ['green-text', 'card'], ['green-text', 'green-soft'],
  ['danger', 'paper'], ['danger', 'card'], ['danger', 'danger-soft'],
  ['toast-ink', 'toast-bg'],
];

for (const mode of ['light', 'dark']) {
  test(`${mode} theme text colours meet WCAG AA contrast`, () => {
    for (const [text, background] of textPairs) {
      const ratio = contrast(tokens[text][mode], tokens[background][mode]);
      assert.ok(ratio >= 4.5, `${text} on ${background} is ${ratio.toFixed(2)}:1`);
    }
  });
}

test('styles take every colour from the theme tokens', () => {
  const rules = styles.slice(styles.indexOf(':root[data-theme="light"]'));
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b(?![\w-])|rgba?\(/);
  for (const [, name] of rules.matchAll(/var\(--([a-z-]+)\)/g)) {
    assert.match(styles, new RegExp(`--${name}: light-dark\\(`), `--${name} is not defined`);
  }
});

test('desktop window follows the saved theme cookie', async () => {
  let listener;
  let flushed = 0;
  const cookies = {
    on: (_type, handler) => { listener = handler; },
    get: async () => [{ name: 'secret_sauce_theme', value: 'dark' }],
    flushStore: async () => { flushed += 1; },
  };
  const nativeTheme = { themeSource: 'system', shouldUseDarkColors: true };
  await followSavedTheme({ cookies, nativeTheme });
  assert.equal(nativeTheme.themeSource, 'dark');
  assert.equal(windowBackground(nativeTheme), WINDOW_BACKGROUNDS.dark);

  listener({}, { name: 'secret_sauce_theme', value: 'dark' }, 'overwrite', true);
  assert.equal(nativeTheme.themeSource, 'dark');
  listener({}, { name: 'journal_session', value: 'light' }, 'explicit', false);
  assert.equal(nativeTheme.themeSource, 'dark');
  listener({}, { name: 'secret_sauce_theme', value: 'light' }, 'explicit', false);
  assert.equal(nativeTheme.themeSource, 'light');
  listener({}, { name: 'secret_sauce_theme', value: 'system' }, 'explicit', false);
  assert.equal(nativeTheme.themeSource, 'system');
  assert.equal(flushed, 2);

  for (const [mode, colour] of Object.entries(WINDOW_BACKGROUNDS)) {
    assert.equal(colour, tokens.paper[mode]);
  }
});
