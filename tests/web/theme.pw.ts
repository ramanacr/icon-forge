import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/** ADR-029 theme: follows prefers-color-scheme until the topbar toggle stores an explicit choice, which survives a reload. */
const root = resolve('dist/web/browser');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

const pageColor = (page: import('@playwright/test').Page): Promise<string> => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
const LIGHT = 'rgb(245, 247, 251)';
const DARK = 'rgb(14, 19, 32)';

test.describe('follows the system', () => {
  test.use({ colorScheme: 'dark' });
  test('a dark OS shows the dark theme with the toggle unpressed state matching it', async ({ page }) => {
    await page.goto(baseUrl);
    expect(await pageColor(page)).toBe(DARK);
    await expect(page.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBeUndefined();
    await page.emulateMedia({ colorScheme: 'light' });
    expect(await pageColor(page)).toBe(LIGHT);
    await expect(page.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'false');
  });
});

test.describe('explicit choice', () => {
  test.use({ colorScheme: 'light' });
  test('the toggle pins the theme, persists it per browser and wins over the OS setting', async ({ page }) => {
    await page.goto(baseUrl);
    const toggle = page.getByRole('button', { name: 'Dark theme' });
    expect(await pageColor(page)).toBe(LIGHT);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(await pageColor(page)).toBe(DARK);
    await page.reload();
    expect(await pageColor(page)).toBe(DARK);
    await expect(page.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'true');
    await page.emulateMedia({ colorScheme: 'light' });
    expect(await pageColor(page)).toBe(DARK);
    await page.getByRole('button', { name: 'Dark theme' }).click();
    expect(await pageColor(page)).toBe(LIGHT);
    await page.reload();
    expect(await pageColor(page)).toBe(LIGHT);
  });

  test('layer rows keep their names, icons and states in the dark theme', async ({ page }) => {
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Dark theme' }).click();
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
