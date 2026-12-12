import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';
import { unzipSync } from 'fflate';

const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  ({ server, baseUrl } = await startStaticServer(root));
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

test('WU-28 command palette runs commands through the same layer, explains unavailable ones and returns focus', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const search = palette.getByRole('combobox', { name: 'Search commands' });
  await expect(search).toBeFocused();
  await expectClean(page);
  await search.fill('add ell');
  await expect(palette.getByRole('option', { name: /Add ellipse/ })).toHaveAttribute('aria-selected', 'true');
  await search.press('Enter');
  await expect(palette).toBeHidden();
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);
  await expect(page.getByText('Saved in browser only')).toBeVisible();

  const commands = page.getByRole('button', { name: 'Commands' });
  await commands.click();
  await search.fill('union');
  const union = palette.getByRole('option', { name: /Boolean union/ });
  await expect(union).toHaveAttribute('aria-disabled', 'true');
  await expect(union).toContainText('Unavailable: Switch on Expert mode first.');
  await search.press('Enter');
  await expect(palette.getByRole('status')).toContainText('Boolean union is unavailable: Switch on Expert mode first.');
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);
  await search.fill('zzzz');
  await expect(palette.getByRole('status')).toHaveText('0 commands');
  await search.press('Escape');
  await expect(palette).toBeHidden();
  await expect(commands).toBeFocused();

  // Shortcuts come from the same registry and are ignored while typing in a text field.
  await page.keyboard.press('Control+z');
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);
  await page.keyboard.press('Alt+Shift+e');
  await expect(page.getByRole('switch', { name: 'Expert mode' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Control+k');
  await search.fill('validation dock');
  await search.press('Enter');
  await expect(page.getByRole('tab', { name: 'Validation' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Validation' })).toBeFocused();
  await page.keyboard.press('Control+k');
  await search.fill('add path');
  await expect(palette.getByRole('option', { name: /Add path/ })).not.toHaveAttribute('aria-disabled', 'true');
});

test('WU-28 validation dock lists live diagnostics, selects the layer and applies rule.applyFix', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('tab', { name: 'Validation' }).click();
  const dock = page.getByRole('region', { name: 'Validation diagnostics' });
  await expect(dock.getByRole('status')).toContainText('No current rule warnings');
  await page.getByRole('button', { name: 'Line layer' }).click();
  const width = page.locator('input[data-field="strokeWidth"]');
  await width.fill('2.5');
  await width.press('Enter');
  const line = page.locator('svg line[data-node-id]');
  await expect(line).toHaveAttribute('stroke-width', '2.5');
  await expect(dock.getByRole('status')).toContainText('0 errors, 1 warning, 0 info');
  const row = dock.locator('[data-code="rule.stroke-width-mismatch"]');
  await expect(row).toContainText('Warning');
  await expect(row).toContainText('Stroke width 2.5 differs from set width 1.75');
  await expectClean(page);
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await expect(page.getByRole('button', { name: 'Rectangle layer' })).toHaveAttribute('aria-pressed', 'true');
  await dock.getByRole('button', { name: 'Select layer for rule.stroke-width-mismatch' }).click();
  await expect(page.getByRole('button', { name: 'Line layer' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Line layer' })).toBeFocused();
  await dock.getByRole('button', { name: 'Fix rule.stroke-width-mismatch' }).click();
  await expect(line).toHaveAttribute('stroke-width', '1.75');
  await expect(dock.getByRole('status')).toContainText('No current rule warnings');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(line).toHaveAttribute('stroke-width', '2.5');
  await expect(row).toBeVisible();
});

test('WU-29 components: create, parameterize, instantiate, edit arguments, with canvas and export parity', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('tab', { name: 'Components' }).click();
  const panel = page.getByRole('region', { name: 'Components' });
  await panel.getByLabel('New component name').fill('Badge Shape');
  await panel.getByRole('button', { name: 'Create from selection' }).click();
  await expect(panel.getByRole('button', { name: /badge-shape \(0 instances\)/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Insert instance' })).toBeEnabled();

  // A parameter is always created with its binding; a bad value is explained and nothing is journalled.
  const form = panel.getByRole('group', { name: 'Add parameter' });
  await form.getByLabel('Parameter name').fill('weight');
  await form.getByLabel('Default', { exact: true }).first().fill('abc');
  await form.getByRole('button', { name: 'Add parameter' }).click();
  await expect(panel.getByRole('status')).toContainText('weight: enter a number');
  await form.getByLabel('Default', { exact: true }).first().fill('3');
  await form.getByLabel('Minimum').fill('1');
  await form.getByLabel('Maximum').fill('4');
  await form.getByRole('button', { name: 'Add parameter' }).click();
  await expect(panel.getByRole('status')).toContainText('Parameter added and bound.');
  await expect(panel.getByText('weight → Rectangle 1 · Stroke width')).toBeVisible();
  await expectClean(page);

  await panel.getByRole('button', { name: 'Insert instance' }).click();
  await expect(panel.getByRole('status')).toContainText('Instance inserted');
  const inner = page.locator('svg g[data-node-id] rect');
  await expect(inner).toHaveAttribute('stroke-width', '3');
  const instance = panel.getByRole('group', { name: 'Selected instance of badge-shape' });
  await expect(instance).toBeVisible();
  await instance.getByLabel('weight').fill('9');
  await instance.getByRole('button', { name: 'Apply arguments' }).click();
  await expect(panel.getByRole('status')).toContainText('at most 4');
  await instance.getByLabel('weight').fill('1.5');
  await instance.getByRole('button', { name: 'Apply arguments' }).click();
  await expect(inner).toHaveAttribute('stroke-width', '1.5');
  await expect(panel.getByRole('button', { name: /badge-shape \(1 instance\)/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Remove component' })).toBeDisabled();
  // Removing the only binding of a parameter is refused; so is a limit change that breaks an instance.
  await panel.getByRole('button', { name: /Remove binding of weight/ }).click();
  await expect(panel.getByRole('status')).toContainText('A parameter needs at least one binding');
  await expectClean(page);

  // Export parity: the exported SVG expands the instance with the same argument the canvas shows.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const exported = await readFile((await (await download).path())!, 'utf8');
  expect(exported).toContain('stroke-width="1.5"');
  expect((exported.match(/<rect /g) ?? []).length).toBe(2);

  // Everything is journalled: it survives a reload, and undo walks the arguments back.
  await page.reload();
  await expect(page.locator('svg g[data-node-id] rect')).toHaveAttribute('stroke-width', '1.5');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg g[data-node-id] rect')).toHaveAttribute('stroke-width', '3');
});

test('WU-29 variants: add, edit geometry as overrides, reset, export parity and undo', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  const rect = page.locator('svg rect[data-node-id]');
  const baseWidth = (await rect.getAttribute('width'))!;
  await page.getByRole('tab', { name: 'Variants' }).click();
  const panel = page.getByRole('region', { name: 'Variants' });
  const add = panel.getByRole('group', { name: 'Add variant' });
  await add.getByLabel('Name').fill('Bold Wide');
  await add.getByLabel('Style').selectOption('outline');
  await add.getByLabel('Size', { exact: true }).fill('24');
  await add.getByRole('button', { name: 'Add variant' }).click();
  await expect(panel.getByText('bold-wide · outline · 24px')).toBeVisible();
  await expect(page.getByText('Editing variant bold-wide: edits change only this variant.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeDisabled();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  const width = page.getByLabel('Width', { exact: true });
  await width.fill('13');
  await width.press('Enter');
  await expect(rect).toHaveAttribute('width', '13');
  await expect(panel.getByText('Rectangle 1: edited')).toBeVisible();
  await expectClean(page);

  const done = panel.getByRole('button', { name: 'Stop editing bold-wide' });
  await done.click();
  await expect(rect).toHaveAttribute('width', baseWidth);
  await expect(page.getByText('Editing variant')).toHaveCount(0);

  // The variant is exported with its own geometry; the base icon is untouched.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download sprite' }).click();
  const sprite = new TextDecoder().decode(unzipSync(await readFile((await (await download).path())!))['sprite.svg']);
  expect(sprite).toMatch(new RegExp(`<symbol id="if-icon-1" [^>]*>.*?width="${baseWidth}"`));
  expect(sprite).toMatch(/<symbol id="if-icon-1-bold-wide" [^>]*>.*?width="13"/);

  await page.reload();
  await page.getByRole('tab', { name: 'Variants' }).click();
  await panel.getByRole('button', { name: 'Edit geometry of bold-wide' }).click();
  await expect(rect).toHaveAttribute('width', '13');
  await panel.getByRole('button', { name: 'Reset Rectangle 1 to base' }).click();
  await expect(rect).toHaveAttribute('width', baseWidth);
  await panel.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).toHaveAttribute('width', '13');
  await panel.getByRole('button', { name: 'Stop editing bold-wide' }).click();
  await panel.getByRole('button', { name: 'Remove variant bold-wide' }).click();
  await expect(panel.getByText('This icon has no variants.')).toBeVisible();
  await expect(rect).toHaveAttribute('width', baseWidth);
});

test('dialogs return focus to the control that opened them even when the click never focused it (WebKit)', async ({ page }) => {
  await newIcon(page);
  const commands = page.getByRole('button', { name: 'Commands' });
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  // A synthetic click opens the palette without focusing the button first, like a click in Safari does (which also
  // leaves nothing focused, since a click outside any focusable control blurs the previous focus).
  const unfocus = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await unfocus();
  await commands.dispatchEvent('click');
  await expect(palette).toBeVisible();
  expect(await page.evaluate(() => document.activeElement === document.querySelector('button[aria-haspopup="dialog"]'))).toBe(false);
  await palette.getByRole('combobox', { name: 'Search commands' }).press('Escape');
  await expect(palette).toBeHidden();
  await expect(commands).toBeFocused();

  // Choosing a command closes the palette and focus still lands on the opener.
  await unfocus();
  await commands.dispatchEvent('click');
  const search = palette.getByRole('combobox', { name: 'Search commands' });
  await search.fill('add ell');
  await search.press('Enter');
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);
  await expect(commands).toBeFocused();

  // The export dialog does the same, through Escape and through its Close button.
  const exportButton = page.getByRole('button', { name: 'Export…' });
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await unfocus();
  await exportButton.dispatchEvent('click');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(exportButton).toBeFocused();
  await unfocus();
  await exportButton.dispatchEvent('click');
  // The plan fills the dialog in after it opens and moves the footer: a click on Close before then can land on a stale position.
  await expect(dialog.getByRole('button', { name: 'Download' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(exportButton).toBeFocused();

  // A command that opens the export dialog hands focus back to the Commands button that ran it.
  await unfocus();
  await commands.dispatchEvent('click');
  await search.fill('export icons');
  await search.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(commands).toBeFocused();
});
