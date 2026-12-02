// Saving an entry from the keyboard. The choice is kept on this device in a cookie
// (like the theme), because the app listens on a new port at every start.
export const QUICK_SAVE_MODES = ['modifier', 'enter', 'off'];
export const DEFAULT_MODE = 'modifier';
const COOKIE = 'secret_sauce_quick_save';

export function readMode(cookie) {
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]*)`).exec(cookie ?? '');
  return match && QUICK_SAVE_MODES.includes(match[1]) ? match[1] : null;
}

export function cookieFor(mode) {
  return `${COOKIE}=${mode}; Path=/; Max-Age=31536000; SameSite=Strict`;
}

export function describeShortcut(mode, mac) {
  const modifier = mac ? '⌘ + Enter' : 'Ctrl + Enter';
  if (mode === 'enter') {
    return { label: 'Enter', hint: 'Press Enter to save. Shift + Enter adds a new line.' };
  }
  if (mode === 'off') {
    return { label: 'Off', hint: 'Use the Save entry button.' };
  }
  return { label: modifier, hint: `Press ${modifier} to save. Enter adds a new line.` };
}

// What to do with a key press in the entry form:
//   'save'   save the entry
//   'block'  do nothing (stops a one-line field from saving the entry by itself)
//   'native' leave it to the browser
export function decideKey(event, tagName, mode) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return 'native';
  if (tagName !== 'TEXTAREA' && tagName !== 'INPUT') return 'native';
  if (event.altKey) return 'native';
  const oneLine = tagName === 'INPUT';
  if (event.metaKey || event.ctrlKey) return mode === 'off' ? 'block' : 'save';
  if (event.shiftKey) return oneLine ? 'block' : 'native';
  if (mode === 'enter') return 'save';
  return oneLine ? 'block' : 'native';
}
