// Applies the saved appearance before the page paints. The choice lives in a cookie
// rather than localStorage because the app listens on a new port at every start, and
// cookies are shared across ports. It holds no journal data.
(() => {
  const NAME = 'secret_sauce_theme';
  const CHOICES = ['system', 'light', 'dark'];

  function saved() {
    const match = document.cookie.match(/(?:^|;\s*)secret_sauce_theme=([^;]*)/);
    return match && CHOICES.includes(match[1]) ? match[1] : null;
  }

  function apply(choice) {
    if (choice === 'light' || choice === 'dark') document.documentElement.dataset.theme = choice;
    else delete document.documentElement.dataset.theme;
  }

  function save(choice) {
    document.cookie = `${NAME}=${choice}; Path=/; Max-Age=31536000; SameSite=Strict`;
  }

  const stored = saved();
  let current = stored ?? 'system';
  apply(current);
  // Writing it again on each visit renews the expiry date.
  if (stored) save(stored);

  document.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('theme-select');
    select.value = current;
    select.addEventListener('change', () => {
      current = CHOICES.includes(select.value) ? select.value : 'system';
      apply(current);
      save(current);
    });
  });
})();
