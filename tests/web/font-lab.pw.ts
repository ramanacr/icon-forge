import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';

const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const target = resolve(root, `.${url.pathname === '/' ? '/index.html' : url.pathname}`);
    if (!target.startsWith(`${root}/`)) { response.writeHead(404).end(); return; }
    try {
      const content = await readFile(target);
      const type = extname(target) === '.wasm' ? 'application/wasm' : extname(target) === '.js' ? 'text/javascript' : extname(target) === '.css' ? 'text/css' : 'text/html';
      response.writeHead(200, { 'content-type': type,
        'content-security-policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types angular angular#bundler iconforge-preview default" });
      response.end(content);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
});

async function storedRow(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
    const get = db.transaction('projects', 'readonly').objectStore('projects').get(id);
    const row = await new Promise<unknown>((done, fail) => { get.onsuccess = () => done(get.result); get.onerror = () => fail(get.error); });
    db.close();
    return JSON.stringify(row);
  });
}

async function axeViolations(page: Page) {
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{
      violations: { id: string; nodes: { target: string[] }[] }[] }>; } }).axe;
    const results = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return results.violations.map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target.join(' ')) }));
  });
}

async function newIcon(page: Page): Promise<void> {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
}


async function expectClean(page: Page): Promise<void> {
  expect(await axeViolations(page)).toEqual([]);
}


async function openFontLab(page: Page) {
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('tab', { name: 'Font', exact: true }).click();
  const lab = page.locator('[data-font-lab]');
  await expect(lab).toBeVisible();
  return lab;
}

test('WU-32 Font Lab: mapping table, persisted codepoints, FontFace preview, verification harness and font export', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands' }).fill('add ell');
  await page.getByRole('combobox', { name: 'Search commands' }).press('Enter');
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-2', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands' }).fill('add ell');
  await page.getByRole('combobox', { name: 'Search commands' }).press('Enter');
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);

  const lab = await openFontLab(page);
  await expect(lab.locator('[data-row="icon-1"]')).toContainText('Auto U+E000');
  await expect(lab.locator('[data-row="icon-2"]')).toContainText('Auto U+E001');
  await expectClean(page);

  // Conflicts are flagged before any compile.
  await lab.getByLabel('Codepoint for icon-1').fill('E005');
  await lab.getByRole('button', { name: 'Save glyph mapping for icon-1' }).click();
  await expect(lab.locator('[data-row="icon-1"]')).toContainText('Saved U+E005');
  await lab.getByLabel('Codepoint for icon-2').fill('E005');
  await lab.getByRole('button', { name: 'Save glyph mapping for icon-2' }).click();
  await expect(lab.locator('[data-row="icon-2"]')).toContainText('Conflict');
  await expect(lab.locator('[data-code="font.codepoint.duplicate"]')).toContainText('already used by icon-1');
  await expectClean(page);
  await lab.getByLabel('Codepoint for icon-2').fill('');
  await lab.getByRole('button', { name: 'Save glyph mapping for icon-2' }).click();
  await expect(lab.locator('[data-code="font.codepoint.duplicate"]')).toHaveCount(0);

  // Profile editing.
  await lab.getByLabel('Family name').fill('Lab Icons');
  await lab.locator('[data-format="ttf"]').check();
  await lab.getByRole('button', { name: 'Save font settings' }).click();
  await expect(lab.getByLabel('Family name')).toHaveValue('Lab Icons');

  // Persist auto-assigned codepoints through the journal, survive reload, undo.
  await lab.getByRole('button', { name: /Assign codepoints \(1\)/ }).click();
  await expect(lab.locator('[data-row="icon-2"]')).toContainText('Saved U+E000');
  const stored = await storedRow(page);
  expect(stored).toContain('"codepoint":57344');
  await page.reload();
  await page.getByRole('tab', { name: 'Font', exact: true }).click();
  const again = page.locator('[data-font-lab]');
  await expect(again.locator('[data-row="icon-2"]')).toContainText('Saved U+E000');

  // FontFace preview from the compiled font and the verification harness (raster IoU >= 0.98 at 48 px).
  await again.getByRole('button', { name: 'Build preview font' }).click();
  await expect(again.locator('[data-glyph="icon-1"]')).toBeVisible({ timeout: 30_000 });
  await expect(again.locator('[data-font-status]')).toContainText('Built 2 glyphs');
  const loaded = await page.evaluate(() => [...document.fonts].filter(face => face.family.includes('IconForgePreview') && face.status === 'loaded').length);
  expect(loaded).toBe(1);
  await again.getByRole('button', { name: 'Run verification' }).click();
  await expect(again.locator('[data-font-status]')).toContainText('Verification passed', { timeout: 30_000 });
  const ious = await again.locator('[data-verify-table] [data-iou]').allTextContents();
  expect(ious).toHaveLength(2);
  for (const value of ious) expect(Number(value)).toBeGreaterThanOrEqual(0.98);
  await expect(again.locator('[data-test-output]')).toContainText('icon-1');
  await expectClean(page);

  // Export dialog: Font is enabled, flags are shown, download carries the persisted codepoints.
  await page.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: /Icon font/ }).check();
  await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('fonts/icons.woff2');
  await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('fonts/icons.ttf');
  await expectClean(page);
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const files = unzipSync(new Uint8Array(await readFile(await (await download).path())));
  expect(Object.keys(files)).toEqual(expect.arrayContaining(['fonts/icons.otf', 'icons.css', 'manifest.json']));
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  expect(manifest.glyphs.map((glyph: { codepoint: number }) => glyph.codepoint)).toEqual([0xe005, 0xe000]);
});

test('WU-32 auto-assigns and persists codepoints on first font export', async ({ page }) => {
  await newIcon(page);
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands' }).fill('add ell');
  await page.getByRole('combobox', { name: 'Search commands' }).press('Enter');
  await page.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: /Icon font/ }).check();
  await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('icons.css');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  await download;
  await expect.poll(() => storedRow(page)).toContain('"codepoint":57344');
  expect(await storedRow(page)).toContain('"target":"font"');
});
