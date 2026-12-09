/**
 * App theme (ADR-029). The preference is System (default), Light or Dark. System pins nothing: `<html>` carries no `data-theme`
 * and styles.css follows `prefers-color-scheme` through `color-scheme: light dark`, live. Light and Dark are stored per browser
 * (localStorage `iconforge:theme`, best effort) and pinned with `data-theme` on `<html>`, which styles.css turns into
 * `color-scheme: light | dark`. Choosing System removes the stored value.
 */
export type Theme = 'light' | 'dark';
export type ThemePreference = 'system' | Theme;
export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark'];
const KEY = 'iconforge:theme';

/** A stored value as a preference; anything unknown (or nothing) is System. */
export function parseThemePreference(value: string | null | undefined): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function storedThemePreference(): ThemePreference {
  try { return parseThemePreference(localStorage.getItem(KEY)); } catch { return 'system'; }
}

/** Pins the theme on `<html>` (or releases it for System) and stores the choice. Storage is best effort: without it the choice lasts for this page. */
export function setThemePreference(preference: ThemePreference): void {
  const root = document.documentElement;
  if (preference === 'system') delete root.dataset['theme'];
  else root.dataset['theme'] = preference;
  try {
    if (preference === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, preference);
  } catch { /* private window or blocked storage */ }
}

/** Called before the app bootstraps so a stored choice is in place at first paint. */
export function applyStoredTheme(): void {
  const stored = storedThemePreference();
  if (stored !== 'system') document.documentElement.dataset['theme'] = stored;
}
