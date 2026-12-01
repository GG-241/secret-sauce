// Keeps the native window (title bar, dialogs, first paint) in step with the theme
// chosen in the page, which is stored in a cookie by public/theme.js.
export const THEME_COOKIE = 'secret_sauce_theme';
export const WINDOW_BACKGROUNDS = Object.freeze({ light: '#faf4e6', dark: '#14231b' });

export async function followSavedTheme({ cookies, nativeTheme }) {
  const apply = (value) => {
    nativeTheme.themeSource = value === 'light' || value === 'dark' ? value : 'system';
  };
  cookies.on('changed', (_event, cookie, _cause, removed) => {
    if (cookie.name !== THEME_COOKIE || removed) return;
    apply(cookie.value);
    cookies.flushStore().catch(() => {});
  });
  const [saved] = await cookies.get({ name: THEME_COOKIE });
  apply(saved?.value);
}

export function windowBackground(nativeTheme) {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUNDS.dark : WINDOW_BACKGROUNDS.light;
}
