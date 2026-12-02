import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODE, QUICK_SAVE_MODES, cookieFor, describeShortcut, decideKey, readMode,
} from '../public/quicksave.js';

const key = (overrides = {}) => ({
  key: 'Enter', shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, isComposing: false, keyCode: 13, ...overrides,
});

// [situation, event, element, mode -> what happens]
const cases = [
  ['plain Enter in the text', {}, 'TEXTAREA', 'modifier', 'native'],
  ['plain Enter in a one-line field', {}, 'INPUT', 'modifier', 'block'],
  ['Cmd+Enter in the text', { metaKey: true }, 'TEXTAREA', 'modifier', 'save'],
  ['Ctrl+Enter in the text', { ctrlKey: true }, 'TEXTAREA', 'modifier', 'save'],
  ['Cmd+Enter in a one-line field', { metaKey: true }, 'INPUT', 'modifier', 'save'],
  ['Shift+Enter in the text', { shiftKey: true }, 'TEXTAREA', 'modifier', 'native'],
  ['plain Enter in the text, Enter mode', {}, 'TEXTAREA', 'enter', 'save'],
  ['plain Enter in a one-line field, Enter mode', {}, 'INPUT', 'enter', 'save'],
  ['Shift+Enter in the text, Enter mode', { shiftKey: true }, 'TEXTAREA', 'enter', 'native'],
  ['Shift+Enter in a one-line field, Enter mode', { shiftKey: true }, 'INPUT', 'enter', 'block'],
  ['Cmd+Enter, Enter mode', { metaKey: true }, 'TEXTAREA', 'enter', 'save'],
  ['plain Enter in the text, Off', {}, 'TEXTAREA', 'off', 'native'],
  ['plain Enter in a one-line field, Off', {}, 'INPUT', 'off', 'block'],
  ['Cmd+Enter in the text, Off', { metaKey: true }, 'TEXTAREA', 'off', 'block'],
  ['Cmd+Enter in a one-line field, Off', { metaKey: true }, 'INPUT', 'off', 'block'],
  ['Alt+Enter', { altKey: true }, 'TEXTAREA', 'enter', 'native'],
  ['Enter while composing text (IME)', { isComposing: true }, 'TEXTAREA', 'enter', 'native'],
  ['Enter that confirms a composition (keyCode 229)', { keyCode: 229 }, 'TEXTAREA', 'enter', 'native'],
  ['a letter key', { key: 'a' }, 'TEXTAREA', 'enter', 'native'],
  ['Enter on a button', {}, 'BUTTON', 'enter', 'native'],
  ['Enter on a menu', {}, 'SELECT', 'enter', 'native'],
];

for (const [name, event, element, mode, expected] of cases) {
  test(`quick save: ${name} (${mode}) -> ${expected}`, () => {
    assert.equal(decideKey(key(event), element, mode), expected);
  });
}

test('the preference is read from its cookie and defaults safely', () => {
  assert.deepEqual(QUICK_SAVE_MODES, ['modifier', 'enter', 'off']);
  assert.equal(DEFAULT_MODE, 'modifier');
  for (const mode of QUICK_SAVE_MODES) {
    assert.equal(readMode(`theme=dark; ${cookieFor(mode).split(';', 1)[0]}; other=1`), mode);
  }
  for (const bad of ['', 'secret_sauce_quick_save=sometimes', 'secret_sauce_quick_save=', 'x=1', undefined]) {
    assert.equal(readMode(bad), null);
  }
  assert.equal(cookieFor('enter'), 'secret_sauce_quick_save=enter; Path=/; Max-Age=31536000; SameSite=Strict');
});

test('shortcuts are described for the keyboard in use', () => {
  assert.match(describeShortcut('modifier', true).hint, /⌘ \+ Enter to save.*Enter adds a new line/);
  assert.match(describeShortcut('modifier', false).hint, /Ctrl \+ Enter to save/);
  assert.equal(describeShortcut('modifier', true).label, '⌘ + Enter');
  assert.equal(describeShortcut('modifier', false).label, 'Ctrl + Enter');
  assert.match(describeShortcut('enter', true).hint, /Enter to save.*Shift \+ Enter adds a new line/);
  assert.match(describeShortcut('off', false).hint, /Save entry button/);
});
