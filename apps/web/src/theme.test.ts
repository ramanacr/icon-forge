import { describe, expect, it } from 'vitest';
import { THEME_PREFERENCES, parseThemePreference } from './theme.js';

describe('theme preference', () => {
  it('offers System, Light and Dark, System first', () => {
    expect(THEME_PREFERENCES).toEqual(['system', 'light', 'dark']);
  });
  it('reads a stored light or dark value and treats anything else as System', () => {
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference('system')).toBe('system');
    expect(parseThemePreference('sepia')).toBe('system');
    expect(parseThemePreference('')).toBe('system');
    expect(parseThemePreference(null)).toBe('system');
    expect(parseThemePreference(undefined)).toBe('system');
  });
});
