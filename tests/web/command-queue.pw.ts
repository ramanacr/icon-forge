import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/**
 * Editing commands are serialised, never dropped. While one command is still being persisted the editor is busy; a command that
 * arrives in that window (a keyboard shortcut, a palette command, a click that raced the disabled state under heavy CPU load) used to be
 * ignored by the busy guard in `App.run`. It now waits its turn and applies after the earlier ones, in the order it arrived.
 */
const root = resolve('dist/web/browser');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

/**
 * Makes every IndexedDB write transaction report "complete" late, which keeps `run` busy for a controlled time after the edit itself
 * (the storage commit is unaffected, so nothing is lost on reload). `window.__commitDelay` is 0 until a test turns it on.
 */
async function delayPersist(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __commitDelay: number }).__commitDelay = 0;
    const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!;
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
      configurable: true, enumerable: true,
      get() { return descriptor.get!.call(this); },
      set(handler: ((event: Event) => void) | null) {
        if (typeof handler !== 'function') { descriptor.set!.call(this, handler); return; }
        const transaction = this as IDBTransaction;
        descriptor.set!.call(this, function (this: IDBTransaction, event: Event) {
          const delay = (window as unknown as { __commitDelay: number }).__commitDelay;
          if (transaction.mode === 'readwrite' && delay > 0) setTimeout(() => handler.call(this, event), delay);
          else handler.call(this, event);
        });
      },
    });
  });
}

const setDelay = (page: Page, ms: number): Promise<void> => page.evaluate(value => { (window as unknown as { __commitDelay: number }).__commitDelay = value; }, ms);
const layerNames = (page: Page): Promise<string[]> => page.locator('.layer').evaluateAll(items => items.map(item => (item as HTMLElement).innerText.trim()));
const status = (page: Page) => page.locator('.status');

async function openEditor(page: Page): Promise<void> {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeEnabled();
}

async function addTwoShapes(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(status(page)).toHaveText('Saved in browser only');
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await expect.poll(() => layerNames(page)).toEqual(['Rectangle', 'Ellipse']);
  await expect(status(page)).toHaveText('Saved in browser only');
}

test('two shortcuts pressed while the first is still being saved both apply: undo, undo', async ({ page }) => {
  await delayPersist(page);
  await openEditor(page);
  await addTwoShapes(page);
  await setDelay(page, 700);
  await page.keyboard.press('Control+z');
  await expect(status(page)).toHaveText('Saving…'); // the busy window is open: the second press lands inside it
  await page.keyboard.press('Control+z');
  await setDelay(page, 0);
  await expect.poll(() => layerNames(page), { timeout: 15_000 }).toEqual([]);
  await expect(status(page)).toHaveText('Saved in browser only');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeEnabled();
  expect(await layerNames(page)).toEqual([]); // both undos were journalled, neither twice
});

test('queued commands keep their order: undo then redo ends with both shapes, never redo then undo', async ({ page }) => {
  await delayPersist(page);
  await openEditor(page);
  await addTwoShapes(page);
  await setDelay(page, 500);
  await page.keyboard.press('Control+z');
  await expect(status(page)).toHaveText('Saving…');
  await page.keyboard.press('Control+Shift+z'); // redo after undo restores the ellipse; run the other way round it would find nothing to redo
  await page.keyboard.press('Control+z'); // and this undo removes it again
  await page.keyboard.press('Control+Shift+z');
  await setDelay(page, 0);
  await expect.poll(() => layerNames(page), { timeout: 15_000 }).toEqual(['Rectangle', 'Ellipse']);
  await expect(status(page)).toHaveText('Saved in browser only');
  // The history is intact and nothing ran twice: undo, undo, redo, redo walks it exactly once.
  await page.keyboard.press('Control+z');
  await expect.poll(() => layerNames(page)).toEqual(['Rectangle']);
  await page.keyboard.press('Control+z');
  await expect.poll(() => layerNames(page)).toEqual([]);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => layerNames(page)).toEqual(['Rectangle']);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => layerNames(page)).toEqual(['Rectangle', 'Ellipse']);
});

test('a shortcut pressed while a clicked command is still being saved waits and then applies to its result', async ({ page }) => {
  await delayPersist(page);
  await openEditor(page);
  await setDelay(page, 600);
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(status(page)).toHaveText('Saving…');
  await page.keyboard.press('Control+z'); // arrives while the rectangle is still being saved: it waits, then undoes exactly that rectangle
  await setDelay(page, 0);
  await expect.poll(() => layerNames(page), { timeout: 15_000 }).toEqual([]);
  await expect(status(page)).toHaveText('Saved in browser only');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeEnabled();
  expect(await layerNames(page)).toEqual([]);
  await page.keyboard.press('Control+Shift+z'); // the undo was journalled once, so one redo brings the rectangle back
  await expect.poll(() => layerNames(page)).toEqual(['Rectangle']);
});

test('clicks on three tools in a row apply in order and persist while saving is slow', async ({ page }) => {
  await delayPersist(page);
  await openEditor(page);
  await setDelay(page, 500);
  // Playwright waits for each button to be enabled, and a disabled control never reaches the queue, so this guards the ordering and the
  // persisted result of ordinary clicks over a slow save; the shortcut tests above are the ones that put a command into the busy window.
  for (const name of ['Add ellipse', 'Add rectangle', 'Add line']) await page.getByRole('button', { name }).click();
  await setDelay(page, 0);
  await expect.poll(() => layerNames(page), { timeout: 15_000 }).toEqual(['Ellipse', 'Rectangle', 'Line']);
  await expect(status(page)).toHaveText('Saved in browser only');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeEnabled();
  expect(await layerNames(page)).toEqual(['Ellipse', 'Rectangle', 'Line']);
});
