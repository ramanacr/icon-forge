/**
 * App theme (ADR-029). Without a stored choice the app follows `prefers-color-scheme` through `color-scheme: light dark` in
 * styles.css and `<html>` carries no attribute. The topbar toggle stores an explicit choice per browser (localStorage, best
 * effort) and pins it with `data-theme` on `<html>`, which styles.css turns into `color-scheme: light | dark`.
 */
export type Theme = 'light' | 'dark';
const KEY = 'iconforge:theme';

export function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch { return null; }
}

export function saveTheme(theme: Theme): void {
  try { localStorage.setItem(KEY, theme); } catch { /* private window or blocked storage: the choice lasts for this page only */ }
}

export function systemTheme(): Theme {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** The theme in effect: the explicit choice on `<html>`, else the operating system's. */
export function activeTheme(): Theme {
  const pinned = document.documentElement.dataset['theme'];
  return pinned === 'light' || pinned === 'dark' ? pinned : systemTheme();
}

export function pinTheme(theme: Theme): void {
  document.documentElement.dataset['theme'] = theme;
}

/** Called before the app bootstraps so a stored choice is in place at first paint. */
export function applyStoredTheme(): void {
  const stored = storedTheme();
  if (stored) pinTheme(stored);
}
