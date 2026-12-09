import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/** ADR-029 R2: the inspector and Set style panel use star-ng fields; empty values keep their validation messages and the keyboard still works. */
const root = resolve('dist/web/browser');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

async function withShape(page: Page): Promise<void> {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
}

test('empty number fields keep their validation messages', async ({ page }) => {
  await withShape(page);
  const alert = page.getByRole('alert');
  await page.getByRole('spinbutton', { name: 'X position' }).fill('');
  await page.getByRole('button', { name: 'Apply position' }).click();
  await expect(alert).toContainText('Enter both position values');
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  await expect(alert).toContainText('Enter a stroke width');
  await page.getByRole('spinbutton', { name: 'Shape roundness' }).fill('');
  await page.getByRole('button', { name: 'Apply shape roundness' }).click();
  await expect(alert).toContainText('Enter shape roundness');
  await page.getByRole('spinbutton', { name: 'Set stroke width' }).fill('');
  await page.getByRole('button', { name: 'Apply set style' }).click();
  await expect(alert).toContainText('Enter stroke width and roundness');
  await page.getByRole('spinbutton', { name: 'Padding' }).fill('');
  await page.getByRole('button', { name: 'Apply padding' }).click();
  await expect(alert).toContainText('Enter a padding');
  await page.getByRole('spinbutton', { name: 'Scale percent' }).fill('');
  await page.getByRole('button', { name: 'Apply scale' }).click();
  await expect(alert).toContainText('Enter a scale percent');
  await page.getByRole('spinbutton', { name: 'Rotate degrees' }).fill('');
  await page.getByRole('button', { name: 'Apply rotation' }).click();
  await expect(alert).toContainText('Enter rotation degrees');
});

test('the keyboard steps and commits a number field, and every field is reachable by label', async ({ page }) => {
  await withShape(page);
  const width = page.getByRole('spinbutton', { name: 'Stroke width', exact: true });
  await expect(width).toBeEnabled();
  await width.focus();
  await expect(width).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(width).toHaveValue('1.751');
  await width.fill('2.5');
  await page.getByRole('button', { name: 'Apply stroke width' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.canvas svg rect[data-node-id]')).toHaveAttribute('stroke-width', '2.5');
  for (const label of ['Project name', 'Icon name', 'Accessible name']) await expect(page.getByRole('textbox', { name: label })).toBeVisible();
  for (const label of ['Visual language', 'Icon use', 'Align or distribute']) await expect(page.getByRole('combobox', { name: label })).toBeVisible();
  await expect(page.getByLabel('Fill color')).toBeVisible();
});

test('Expert fields keep expression entry, Escape restore and the select controls', async ({ page }) => {
  await withShape(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  const expert = page.getByRole('region', { name: 'Expert inspector' });
  const field = expert.locator('input[data-field]').first();
  const before = await field.inputValue();
  await field.fill('4+2');
  await field.press('Escape');
  await expect(field).toHaveValue(before);
  await field.fill('4+2');
  await field.press('Enter');
  await expect(field).toHaveValue('6');
  await expect(expert.getByLabel('Stroke join')).toBeVisible();
  await expect(expert.getByLabel('Fill', { exact: true })).toBeVisible();
});
