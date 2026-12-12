import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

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
  await expect(page.getByRole('tab', { name: 'Components' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Components' })).toHaveAttribute('aria-selected', 'true');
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

test('WU-24 path nodes and handles drag as one transaction and edit by keyboard in the Paths dock', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Add path' }).click();
  const path = page.locator('svg path[data-node-id]');
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 4 12 12L20 20');
  await expect(page.locator('[data-path-point$=",anchor"]')).toHaveCount(3);
  await expect(page.locator('[data-path-point$=",in"], [data-path-point$=",out"]')).toHaveCount(2);
  const journalLength = async () => JSON.parse(await storedRow(page)).journal.length as number;
  const before = await journalLength();

  // Drag the end node: many preview frames, one journalled command.
  const end = page.locator('[data-path-point="0,2,anchor"]');
  const box = (await end.boundingBox())!;
  const svgBox = (await page.locator('.canvas svg').boundingBox())!;
  const unit = svgBox.width / 24;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) await page.mouse.move(box.x + box.width / 2 - step * unit / 4, box.y + box.height / 2);
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 4 12 12L18 20');
  expect(await journalLength()).toBe(before);
  await page.mouse.up();
  await expect(page.getByText('Saved in browser only')).toBeVisible();
  await expect.poll(journalLength).toBe(before + 1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 4 12 12L20 20');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 4 12 12L18 20');

  // Keyboard: choose, nudge, add, convert, delete and close.
  await page.getByRole('tab', { name: 'Paths' }).click();
  const node2 = page.getByRole('button', { name: /^Node 2 \(12, 12\)/ });
  await node2.click();
  await expect(node2).toHaveAttribute('aria-pressed', 'true');
  await node2.press('ArrowUp');
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 3.5 12 11.5L18 20');
  await page.getByRole('button', { name: /^Node 2 \(12, 11.5\)/ }).press('+');
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 3.5 12 11.5L15 15.75L18 20');
  await expect(page.getByRole('button', { name: /^Node 3 \(15, 15.75\)/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Segment after this node').selectOption('C');
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 3.5 12 11.5L15 15.75C16 17.167 17 18.583 18 20');
  await page.getByRole('radio', { name: 'Outgoing handle' }).check();
  await page.getByLabel('Outgoing handle X').fill('17');
  await page.getByLabel('Outgoing handle X').press('Enter');
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 3.5 12 11.5L15 15.75C17 17.167 17 18.583 18 20');
  await page.getByRole('button', { name: /^Node 3 / }).press('Delete');
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 3.5 12 11.5C12 11.5 17 18.583 18 20');
  await page.getByRole('button', { name: 'Close path' }).click();
  await expect(path).toHaveAttribute('d', /Z$/);
  await expect(page.getByRole('button', { name: 'Open path' })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(path).toHaveAttribute('d', 'M4 20C4 4 12 3.5 12 11.5C12 11.5 17 18.583 18 20');
  await page.reload();
  await expect(page.locator('svg path[data-node-id]')).toHaveAttribute('d', 'M4 20C4 4 12 3.5 12 11.5C12 11.5 17 18.583 18 20');
});

async function selectBoth(page: Page, first: string, second: string): Promise<void> {
  await page.getByRole('button', { name: first, exact: true }).click();
  await page.getByRole('button', { name: second, exact: true }).click({ modifiers: ['Shift'] });
}

test('WU-25 Boolean runs in the Paper.js worker as one undoable command and explains unsupported selections', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await expect(page.getByRole('button', { name: 'Union' })).toBeDisabled();
  await selectBoth(page, 'Rectangle 1 layer', 'Ellipse layer');
  await expect(page.getByRole('button', { name: 'Subtract' })).toBeEnabled();
  expect(await axeViolations(page)).toEqual([]);
  // A stroked operand is refused with the stable diagnostic before anything runs.
  await page.getByRole('button', { name: 'Rectangle 2 layer', exact: true }).click({ modifiers: ['Shift'] });
  await expect(page.getByRole('button', { name: 'Union' })).toBeDisabled();
  await expect(page.locator('#expert-op-reason')).toContainText('boolean.invalid-input');
  await page.getByRole('button', { name: 'Rectangle 2 layer', exact: true }).click({ modifiers: ['Shift'] });
  const layersBefore = await page.locator('svg [data-node-id]').count();
  await page.getByRole('button', { name: 'Subtract' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  await expect(page.locator('svg [data-node-id]')).toHaveCount(layersBefore - 1);
  const result = await page.locator('svg path[data-node-id]').getAttribute('d');
  expect(result).toMatch(/^M[\d. ]+[LC]/);
  await expect(page.getByRole('button', { name: 'Path layer' })).toBeVisible();
  await page.reload();
  await expect(page.locator('svg path[data-node-id]')).toHaveAttribute('d', result!);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(0);
  await expect(page.locator('svg [data-node-id]')).toHaveCount(layersBefore);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveAttribute('d', result!);
});

test('WU-26 Outline stroke expands strokes through the WASM engine as one undoable command', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await expect(page.getByRole('button', { name: 'Outline stroke' })).toBeDisabled();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await expect(page.getByRole('button', { name: 'Outline stroke' })).toBeEnabled();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Outline stroke' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveCount(0);
  const outlined = page.locator('svg path[data-node-id]');
  await expect(outlined).toHaveCount(1);
  await expect(outlined).not.toHaveAttribute('stroke');
  await expect(outlined).not.toHaveAttribute('fill', 'none');
  const d = await outlined.getAttribute('d');
  await page.reload();
  await expect(page.locator('svg path[data-node-id]')).toHaveAttribute('d', d!);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveCount(1);
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(0);
});

test('Weight and Roundness on a filled shape thicken it and round its corners as undoable commands', async ({ page }) => {
  test.setTimeout(60_000); // room for the slow thinning step below
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  const box = async () => page.locator('svg [data-node-id]').first().evaluate(node => {
    const { x, y, width, height } = (node as SVGGraphicsElement).getBBox();
    return [x, y, width, height].map(value => Math.round(value * 1000) / 1000);
  });
  const before = await box();
  const thicken = page.getByRole('spinbutton', { name: 'Thicken by (negative thins)', exact: true });
  await expect(thicken).toBeEnabled();
  expect(await axeViolations(page)).toEqual([]);
  await thicken.fill('1');
  await page.getByRole('button', { name: 'Apply thickness' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(0);
  expect(await box()).toEqual([before[0]! - 1, before[1]! - 1, before[2]! + 2, before[3]! + 2]);
  // The result is a closed filled path, so Roundness now rounds its corners.
  const radius = page.getByRole('spinbutton', { name: 'Round corners (radius)', exact: true });
  await expect(radius).toBeEnabled();
  const square = await page.locator('svg path[data-node-id]').getAttribute('d');
  await radius.fill('1');
  await page.getByRole('button', { name: 'Apply corner radius' }).click();
  await expect(page.locator('svg path[data-node-id]')).not.toHaveAttribute('d', square!);
  const rounded = await page.locator('svg path[data-node-id]').getAttribute('d');
  expect(rounded!.split('L').length).toBeGreaterThan(square!.split('L').length + 8);
  // Thinning away the whole shape changes nothing and says why.
  // The field keeps what was typed only once the previous command has settled, so commit it by leaving the field and
  // check it held (in Firefox the rounding's re-render could otherwise reset it to 0, which changes nothing silently).
  await expect(async () => {
    await thicken.fill('-30');
    await thicken.blur();
    await expect(thicken).toHaveValue('-30', { timeout: 500 });
  }).toPass();
  await page.getByRole('button', { name: 'Apply thickness' }).click();
  // Offsetting the rounded outline (many short segments) by 30 runs in the WASM worker and can take longer than the
  // default 5 s in Firefox on a busy CI runner; the CI page snapshot showed the message arriving after the wait ended.
  await expect(page.getByText(/reshape\.empty-result/)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('svg path[data-node-id]')).toHaveAttribute('d', rounded!);
  await page.reload();
  await expect(page.locator('svg path[data-node-id]')).toHaveAttribute('d', rounded!);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveAttribute('d', square!);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(1);
  expect(await box()).toEqual(before);
});

test('WU-27 live SVG editor validates in the importer worker and applies one undoable source.replaceIcon with ids preserved', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newIcon(page);
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('tab', { name: 'SVG' }).click();
  const source = page.getByRole('textbox', { name: 'SVG source' });
  await expect(source).toBeVisible();
  const text = await source.inputValue();
  expect(text.match(/data-if-id="/g)).toHaveLength(2);
  expect(text).not.toContain('<title');
  expect(await axeViolations(page)).toEqual([]);
  const rectId = await page.locator('svg rect[data-node-id]').getAttribute('data-node-id');
  const apply = page.getByRole('button', { name: 'Apply to icon' });
  await expect(apply).toBeDisabled();

  // Invalid edit: inline line/column diagnostic, nothing to apply, canvas untouched.
  const before = await page.locator('svg [data-node-id]').count();
  await source.fill(text.replace('<rect ', '<rect onclick="alert(1)" '));
  await expect(page.locator('#svg-source-status')).toContainText('The "onclick" event handler on <rect> is never imported. Remove it. (import.attribute-unsupported)');
  await expect(page.locator('#svg-source-status').getByRole('button', { name: /Line \d+, column \d+/ })).toBeVisible();
  await expect(source).toHaveAttribute('aria-invalid', 'true');
  await expect(apply).toBeDisabled();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(before);

  // Valid edit: the rectangle keeps its identity, a new circle gets one, one undo step reverts everything.
  const edited = text.replace(/width="[\d.]+"/, 'width="9.5"').replace('</svg>', '<circle cx="4" cy="4" r="2"/></svg>');
  await source.fill(edited);
  await expect(page.locator('#svg-source-status')).toContainText('valid');
  await apply.click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('width', '9.5');
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('data-node-id', rectId!);
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(2);
  await expect(page.getByRole('textbox', { name: 'SVG source' })).toHaveValue(/width="9.5"/);
  await page.reload();
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);
  await expect(page.locator('svg rect[data-node-id]')).not.toHaveAttribute('width', '9.5');
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('data-node-id', rectId!);
});
