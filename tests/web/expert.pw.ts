import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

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

test('WU-23 Expert switch is a persistent per-project preference that never changes the document', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.getByText('Saved in browser only')).toBeVisible();
  const before = await storedRow(page);
  const toggle = page.getByRole('switch', { name: 'Expert mode' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('region', { name: 'Expert inspector' })).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('region', { name: 'Expert inspector' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Playground panels' })).toBeVisible();
  // Beginner controls remain: Expert reveals capabilities, it does not replace or convert.
  await expect(page.getByRole('button', { name: 'Apply stroke width' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Expert mode' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await expect(page.getByRole('region', { name: 'Expert inspector' })).toHaveCount(0);
  expect(await storedRow(page)).toBe(before);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await expect(page.getByLabel('Width', { exact: true })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  // Dock tabs follow the WAI-ARIA tabs pattern.
  await page.getByRole('tab', { name: 'Paths' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Font' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Font' })).toHaveAttribute('aria-selected', 'true');
});

test('WU-23 numeric inspector edits exact geometry, transform and stroke as journalled, undoable commands', async ({ page }) => {
  await newIcon(page);
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  const rect = page.locator('svg rect[data-node-id]');
  const width = page.getByLabel('Width', { exact: true });
  await width.fill('6+4.5');
  await width.press('Enter');
  await expect(rect).toHaveAttribute('width', '10.5');
  await expect(width).toHaveValue('10.5');
  await width.press('ArrowUp');
  await expect(rect).toHaveAttribute('width', '11');
  await width.press('Shift+ArrowDown');
  await expect(rect).toHaveAttribute('width', '6');
  await expect(width).toBeFocused();
  const translateX = page.getByLabel('Translate X');
  await translateX.fill('1.25');
  await translateX.press('Enter');
  await expect(rect).toHaveAttribute('transform', 'matrix(1 0 0 1 1.25 0)');
  const rotation = page.getByLabel('Rotation (degrees)');
  await rotation.fill('90');
  await rotation.press('Enter');
  await expect(rect).toHaveAttribute('transform', 'matrix(0 1 -1 0 1.25 0)');
  await page.getByLabel('Stroke join').selectOption('bevel');
  await expect(rect).toHaveAttribute('stroke-linejoin', 'bevel');
  const strokeWidth = page.getByLabel('Stroke width', { exact: true }).last();
  await strokeWidth.fill('abc');
  await strokeWidth.press('Enter');
  await expect(page.getByRole('alert')).toContainText('enter a number');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).toHaveAttribute('stroke-linejoin', 'round');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).toHaveAttribute('transform', 'matrix(1 0 0 1 1.25 0)');
  await page.reload();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('width', '6');
});
