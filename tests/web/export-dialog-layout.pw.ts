import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/**
 * The export plan arrives after the dialog opens and changes its height. A vertically centred modal would then slide the target radios
 * (Firefox repro: ~5 % of `radio.check()` calls "did not change its state" because the click landed on the moved dialog), so the
 * radios must keep one position from the moment the dialog opens until the plan has rendered.
 */
const root = resolve('dist/web/browser');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

test('export target radios do not move while the plan loads, so a click on one always lands', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { __radioPositions: Set<string> }).__radioPositions = seen;
    const sample = (): void => {
      const radio = document.querySelector('dialog.export-dialog input[value="sprite"]');
      if (radio) { const { x, y } = radio.getBoundingClientRect(); seen.add(`${x},${y}`); }
      requestAnimationFrame(sample);
    };
    sample();
  });
  await page.getByRole('button', { name: 'Export…' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Download' })).toBeEnabled();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const positions = await page.evaluate(() => [...(window as unknown as { __radioPositions: Set<string> }).__radioPositions]);
  expect(positions).toHaveLength(1);
  await page.getByRole('dialog').getByRole('radio', { name: /sprite/i }).check();
  await expect(page.getByRole('dialog').getByRole('radio', { name: /sprite/i })).toBeChecked();
});
