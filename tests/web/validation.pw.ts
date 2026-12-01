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

async function axeViolations(page: Page) {
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{
      violations: { id: string; nodes: { target: string[] }[] }[] }>; } }).axe;
    const results = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return results.violations.map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target.join(' ')) }));
  });
}

async function importSvg(page: Page, name: string, markup: string): Promise<void> {
  await expect(page.getByLabel('Import SVG')).toBeEnabled();
  await page.getByLabel('Import SVG').setInputFiles({ name, mimeType: 'image/svg+xml', buffer: Buffer.from(markup) });
  await expect(page.getByRole('button', { name: name.replace(/\.svg$/, ''), exact: true })).toBeVisible();
}

const OFF_GRID = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2.3 2 L8.4 8" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';

test('grid-alignment Fix snaps the anchors as one undo step', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await importSvg(page, 'slanted.svg', OFF_GRID);
  const fix = page.getByRole('button', { name: 'Fix rule.grid-alignment' });
  await expect(page.getByText('2 points are off the 0.5-unit grid, first at (2.3, 2)')).toBeVisible();
  await expect(fix).toBeEnabled();
  expect(await axeViolations(page)).toEqual([]);
  const d = () => page.locator('svg path[data-node-id]').getAttribute('d');
  const before = await d();
  await fix.click();
  await expect(page.getByText(/points? (is|are) off the 0.5-unit grid/)).toHaveCount(0);
  await expect(fix).toHaveCount(0);
  const snapped = await d();
  expect(snapped).not.toBe(before);
  expect(snapped).toBe('M2.5 2L8.5 8');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('2 points are off the 0.5-unit grid, first at (2.3, 2)')).toBeVisible();
  expect(await d()).toBe(before);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(fix).toHaveCount(0);
  expect(await d()).toBe(snapped);
});

test('a finding with no Fix button says why, and a locked layer keeps its points', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await importSvg(page, 'open.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2 L8 8" fill="currentColor"/></svg>');
  const reasons = page.locator('.rule-diagnostics [data-fix-reason]');
  await expect(page.getByText('An open path has a fill')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fix rule.open-path-fill' })).toHaveCount(0);
  await expect(reasons).toHaveText(['No automatic fix for this one; make the change by hand.']);
  expect(await axeViolations(page)).toEqual([]);

  await importSvg(page, 'slanted.svg', OFF_GRID);
  await page.getByRole('button', { name: /^Lock / }).first().click();
  await expect(page.getByRole('button', { name: 'Fix rule.grid-alignment' })).toHaveCount(0);
  await expect(reasons).toHaveText(['The layer is locked; unlock it to snap its points.']);
  expect(await axeViolations(page)).toEqual([]);
});

test('an imported 500 x 500 icon is fitted to the 24 x 24 canvas with a diagnostic, and a mismatched canvas is called out', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await importSvg(page, 'huge.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><rect x="100" y="100" width="300" height="300" fill="currentColor"/></svg>');
  await expect(page.getByText('Scaled from 500 × 500 to the 24 × 24 canvas (×0.048) and centred; stroke widths scaled with it')).toBeVisible();
  const canvas = page.locator('svg:has(rect[data-node-id])').first();
  await expect(canvas).toHaveAttribute('viewBox', '0 0 24 24');
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('width', '14.4');
  await expect(page.locator('[data-canvas-mismatch]')).toHaveCount(0);
  // The fit is part of the import command: one undo removes the whole icon.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'huge', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('width', '14.4');
  await page.reload();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('width', '14.4');

  // An icon whose canvas differs from the set grid (here through the SVG source) says so.
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('tab', { name: 'SVG' }).click();
  const source = page.getByRole('textbox', { name: 'SVG source' });
  await source.fill((await source.inputValue()).replace('viewBox="0 0 24 24"', 'viewBox="0 0 48 48"'));
  await page.getByRole('button', { name: 'Apply to icon' }).click();
  const note = page.locator('[data-canvas-mismatch]');
  await expect(note).toContainText('Canvas mismatch: this icon is 48 × 48 but the set grid is 24 × 24');
  expect(await axeViolations(page)).toEqual([]);
});
