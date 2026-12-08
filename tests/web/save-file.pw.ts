import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';
import { decodeProjectArchive } from '@iconforge/persistence';

const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => {
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
});

type Mode = 'ok' | 'refuse-security' | 'refuse-instant-abort' | 'cancel';
interface SaveState { pickerCalls: number; saves: number[][]; mode: Mode }

async function mockPicker(page: import('@playwright/test').Page, mode: Mode): Promise<void> {
  await page.addInitScript(initialMode => {
    const state: SaveState = { pickerCalls: 0, saves: [], mode: initialMode };
    (window as unknown as { __save: SaveState }).__save = state;
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async () => {
      state.pickerCalls++;
      if (state.mode === 'refuse-security') throw new DOMException('No activation', 'SecurityError');
      if (state.mode === 'refuse-instant-abort') throw new DOMException('Blocked', 'AbortError');
      if (state.mode === 'cancel') { await new Promise(r => setTimeout(r, 500)); throw new DOMException('Cancelled', 'AbortError'); }
      return { createWritable: async () => ({
        write: async (bytes: Uint8Array) => { state.saves.push(Array.from(bytes)); },
        close: async () => {},
      }) };
    } });
  }, mode);
}
const setMode = (page: import('@playwright/test').Page, mode: Mode) =>
  page.evaluate(m => { (window as unknown as { __save: SaveState }).__save.mode = m; }, mode);
const saveState = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { __save: SaveState }).__save);

const BLOCKED = 'Your browser blocked the save dialog. Click Save to file again.';

for (const mode of ['refuse-security', 'refuse-instant-abort'] as const) {
  test(`Save tells the user when the browser refuses the picker (${mode})`, async ({ page }) => {
    await mockPicker(page, mode);
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByRole('status').filter({ hasText: BLOCKED })).toBeVisible();
    await expect(page.locator('.status')).toHaveText('Saved in browser only');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await setMode(page, 'ok');
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.locator('.status')).toHaveText('Saved to file');
    await expect(page.getByText(BLOCKED)).toHaveCount(0);
  });
}

test('a real Cancel stays silent', async ({ page }) => {
  await mockPicker(page, 'cancel');
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByRole('button', { name: 'Save project' })).toBeEnabled();
  await expect(page.getByText(BLOCKED)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
});

test('Save as always opens the picker, from the button and the command palette', async ({ page }) => {
  await mockPicker(page, 'ok');
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('.status')).toHaveText('Saved to file');
  await page.getByRole('button', { name: 'Save project' }).click();
  expect((await saveState(page)).pickerCalls).toBe(1);
  await page.getByRole('button', { name: 'Save as…' }).click();
  await expect.poll(async () => (await saveState(page)).pickerCalls).toBe(2);
  await expect(page.locator('.status')).toHaveText('Saved to file');
  // Cancelling Save as keeps the earlier binding.
  await page.getByRole('button', { name: 'Add icon' }).click();
  await setMode(page, 'cancel');
  await page.getByRole('button', { name: 'Save as…' }).click();
  await expect.poll(async () => (await saveState(page)).pickerCalls).toBe(3);
  await expect(page.getByRole('button', { name: 'Save as…' })).toBeEnabled();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  await setMode(page, 'ok');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.status')).toHaveText('Saved to file');
  expect((await saveState(page)).pickerCalls).toBe(3);
  // Palette entry
  await page.getByRole('button', { name: 'Commands' }).click();
  await page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox', { name: 'Search commands' }).fill('Save as');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await saveState(page)).pickerCalls).toBe(4);
});

test('a file opened as a copy shows an unbound state and explains it, then binds on Save', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await mockPicker(page, 'ok');
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const bytes = await readFile((await (await download).path())!);
  expect((await decodeProjectArchive(bytes)).project.icons).toBeDefined();
  await page.getByLabel('Open project file').setInputFiles({ name: 'copy.iconproj', mimeType: 'application/zip', buffer: bytes });
  await expect(page.locator('.status')).toHaveText('Opened as a copy, not saved to a file yet');
  await expect(page.getByRole('status').filter({ hasText: 'already in this browser, so the file opened as a copy. Save to file will ask where to save.' })).toBeVisible();
  const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run(d: Document, o: unknown): Promise<{ violations: { id: string }[] }> } })
    .axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations.map(v => v.id));
  expect(violations).toEqual([]);
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('.status')).toHaveText('Saved to file');
  await expect(page.locator('.notice')).toHaveCount(0);
  expect((await saveState(page)).pickerCalls).toBe(1);
});
