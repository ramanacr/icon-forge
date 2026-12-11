import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/** ADR-029 theme: System (default) follows prefers-color-scheme live; Light and Dark are stored per browser and survive a reload; System removes the stored choice. */
const root = resolve('dist/web/browser');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

const pageColor = (page: import('@playwright/test').Page): Promise<string> => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
const LIGHT = 'rgb(245, 247, 251)';
const DARK = 'rgb(14, 19, 32)';

/**
 * Changes the emulated OS scheme and returns once the page itself reports it. `emulateMedia` reaches Firefox's content process
 * over a different channel than `evaluate`, so nothing orders the two: wait for the page to observe the change, then assert.
 */
async function setOsScheme(page: import('@playwright/test').Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.waitForFunction(value => matchMedia(`(prefers-color-scheme: ${value})`).matches, scheme);
}

/** Reloads and returns once the app has booted. `load` only means the scripts ran; the controls under test render afterwards. */
async function reload(page: import('@playwright/test').Page): Promise<void> {
  await page.reload();
  await expect(page.getByRole('group', { name: 'Theme' })).toBeVisible();
}

const choice = (page: import('@playwright/test').Page, name: 'System theme' | 'Light theme' | 'Dark theme') => page.getByRole('group', { name: 'Theme' }).getByRole('button', { name });
const stored = (page: import('@playwright/test').Page): Promise<string | null> => page.evaluate(() => localStorage.getItem('iconforge:theme'));

test.describe('follows the system', () => {
  test.use({ colorScheme: 'dark' });
  test('System is the default: a dark OS shows the dark theme, pins nothing and follows the OS live', async ({ page }) => {
    await page.goto(baseUrl);
    expect(await pageColor(page)).toBe(DARK);
    await expect(choice(page, 'System theme')).toHaveAttribute('aria-pressed', 'true');
    await expect(choice(page, 'Light theme')).toHaveAttribute('aria-pressed', 'false');
    await expect(choice(page, 'Dark theme')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBeUndefined();
    expect(await stored(page)).toBeNull();
    await setOsScheme(page, 'light');
    expect(await pageColor(page)).toBe(LIGHT);
  });
});

test.describe('explicit choice', () => {
  test.use({ colorScheme: 'light' });
  test('Light and Dark pin the theme, persist per browser and win over the OS; System releases it again', async ({ page }) => {
    await page.goto(baseUrl);
    expect(await pageColor(page)).toBe(LIGHT);
    await choice(page, 'Dark theme').click();
    await expect(choice(page, 'Dark theme')).toHaveAttribute('aria-pressed', 'true');
    await expect(choice(page, 'System theme')).toHaveAttribute('aria-pressed', 'false');
    expect(await pageColor(page)).toBe(DARK);
    expect(await stored(page)).toBe('dark');
    await reload(page);
    expect(await pageColor(page)).toBe(DARK);
    await expect(choice(page, 'Dark theme')).toHaveAttribute('aria-pressed', 'true');
    await setOsScheme(page, 'light');
    expect(await pageColor(page)).toBe(DARK);
    await choice(page, 'Light theme').click();
    expect(await pageColor(page)).toBe(LIGHT);
    expect(await stored(page)).toBe('light');
    await setOsScheme(page, 'dark');
    expect(await pageColor(page)).toBe(LIGHT);
    await reload(page);
    expect(await pageColor(page)).toBe(LIGHT);
    await expect(choice(page, 'Light theme')).toHaveAttribute('aria-pressed', 'true');
    // Back to System: the stored choice is removed, nothing is pinned, and the page follows the OS (dark here) again, also after a reload.
    await choice(page, 'System theme').click();
    await expect(choice(page, 'System theme')).toHaveAttribute('aria-pressed', 'true');
    expect(await stored(page)).toBeNull();
    expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBeUndefined();
    expect(await pageColor(page)).toBe(DARK);
    await setOsScheme(page, 'light');
    expect(await pageColor(page)).toBe(LIGHT);
    await reload(page);
    await expect(choice(page, 'System theme')).toHaveAttribute('aria-pressed', 'true');
    expect(await pageColor(page)).toBe(LIGHT);
  });

  test('the top bar does not move when the status text changes', async ({ page }) => {
    // A status that changes length (start-up, "Saving…") used to re-wrap the top bar and move the theme buttons, so a click
    // that landed during the change missed them.
    await page.goto(baseUrl);
    await expect(page.getByRole('button', { name: 'Create project' })).toBeEnabled();
    const boxes = () => page.evaluate(() => [...document.querySelectorAll('.topbar .theme-group, .topbar star-button')]
      .map(element => { const box = element.getBoundingClientRect(); return [box.x, box.y, box.width, box.height].map(Math.round).join(','); }));
    const before = await boxes();
    for (const text of ['', 'Loading project…', 'Opened as a copy, not saved to a file yet, and a much longer status than any real one']) {
      await page.evaluate(value => { document.querySelector('.topbar .status')!.textContent = value; }, text);
      expect(await boxes(), `status "${text}"`).toEqual(before);
    }
  });

  test('the theme buttons are icon-only with an aria-label equal to the tooltip text and no title', async ({ page }) => {
    await page.goto(baseUrl);
    for (const name of ['System theme', 'Light theme', 'Dark theme'] as const) await expect(choice(page, name)).not.toHaveAttribute('title', /.+/);
    await page.getByRole('button', { name: 'Create project' }).focus();
    // Tab through the (partly disabled) top bar until the first theme button, as a keyboard user does.
    for (let step = 0; step < 15 && (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) !== 'System theme'; step++) await page.keyboard.press('Tab');
    for (const name of ['System theme', 'Light theme', 'Dark theme'] as const) {
      if (name !== 'System theme') await page.keyboard.press('Tab');
      await expect(choice(page, name)).toBeFocused();
      await expect(page.getByRole('tooltip')).toHaveText(name);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toBeHidden();
    }
  });

  test('layer rows keep their names, icons and states in the dark theme', async ({ page }) => {
    await page.goto(baseUrl);
    await choice(page, 'Dark theme').click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('button', { name: 'Add icon' }).click();
    await page.getByRole('button', { name: 'Add ellipse' }).click();
    await expect(page.getByRole('button', { name: 'Ellipse layer' })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: 'Ellipse layer' }).click();
    await expect(page.getByRole('button', { name: 'Ellipse layer' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Hide Ellipse' }).click();
    await expect(page.getByRole('button', { name: 'Show Ellipse' })).toBeVisible();
    await page.getByRole('button', { name: 'Lock Ellipse' }).click();
    await expect(page.getByRole('button', { name: 'Unlock Ellipse' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show Ellipse' })).toBeDisabled();
  });
});
