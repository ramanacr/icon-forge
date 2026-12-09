import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/** ADR-029 shared tooltip: icon-only controls get hover, keyboard focus and touch (long-press) access, Escape dismisses it (WCAG 1.4.13), and the text is the aria-label. */
const root = resolve('dist/web/browser');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

async function withLayer(page: Page): Promise<void> {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Hide Rectangle' })).toBeVisible();
  // The click on the toolbar's (icon-only, tooltip-bearing) Add rectangle button leaves the mouse resting on it, which would open its own tooltip.
  await page.mouse.move(2, 2);
}

test.describe('pointer and keyboard', () => {
  test('hover shows the tooltip, leaving hides it, the pointer can move onto it, Escape dismisses it', async ({ page }) => {
    await withLayer(page);
    const hide = page.getByRole('button', { name: 'Hide Rectangle' });
    await expect(hide).not.toHaveAttribute('title', /.+/);
    await hide.hover();
    const tip = page.getByRole('tooltip');
    await expect(tip).toHaveText('Hide Rectangle');
    await page.mouse.move(700, 500, { steps: 8 });
    await expect(tip).toBeHidden();
    await hide.hover();
    await expect(tip).toBeVisible();
    // Hoverable: the pointer crosses the gap onto the tooltip and it stays (longer than the grace period).
    const tipBox = (await tip.boundingBox())!;
    const buttonBox = (await hide.boundingBox())!;
    await page.mouse.move(buttonBox.x + buttonBox.width / 2, buttonBox.y - 2, { steps: 4 });
    await page.mouse.move(tipBox.x + tipBox.width / 2, tipBox.y + tipBox.height / 2, { steps: 6 });
    await page.waitForTimeout(500);
    await expect(tip).toBeVisible();
    // Dismissible without moving the pointer.
    await page.keyboard.press('Escape');
    await expect(tip).toBeHidden();
    await page.waitForTimeout(500);
    await expect(tip).toBeHidden();
    // The pointer going away keeps it hidden.
    await page.mouse.move(700, 500, { steps: 8 });
    await expect(tip).toBeHidden();
  });

  test('after Escape, leaving and coming back shows the tooltip again, and leaving hides it', async ({ page, browserName }) => {
    // Playwright's Firefox re-dispatches a synthetic mouse move at a stale pointer position when the top-layer tooltip opens, which reads as the pointer
    // leaving the button; a real pointer does not do that. Hover, hoverable, Escape and leave are covered above on all three engines.
    test.skip(browserName === 'firefox', 'synthetic pointer position after a top-layer popover opens (Playwright Firefox)');
    await withLayer(page);
    const hide = page.getByRole('button', { name: 'Hide Rectangle' });
    const tip = page.getByRole('tooltip');
    await hide.hover();
    await expect(tip).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip).toBeHidden();
    await page.mouse.move(700, 500);
    await hide.hover();
    await expect(tip).toBeVisible();
    await page.mouse.move(700, 500);
    await expect(tip).toBeHidden();
  });

  test('keyboard focus shows it at once, Escape hides it and keeps the focus, blur hides it', async ({ page }) => {
    await withLayer(page);
    const hide = page.getByRole('button', { name: 'Hide Rectangle' });
    await page.getByRole('button', { name: 'Rectangle layer' }).focus();
    await page.keyboard.press('Tab');
    await expect(hide).toBeFocused();
    const tip = page.getByRole('tooltip');
    await expect(tip).toHaveText('Hide Rectangle');
    await page.keyboard.press('Escape');
    await expect(tip).toBeHidden();
    await expect(hide).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Lock Rectangle' })).toBeFocused();
    await expect(tip).toHaveText('Lock Rectangle');
    await page.keyboard.press('Tab');
    await expect(tip).toBeHidden();
  });

  test('a toggle that changes its label updates the open tooltip, and the name always equals the tooltip', async ({ page }) => {
    await withLayer(page);
    const hide = page.getByRole('button', { name: 'Hide Rectangle' });
    await hide.hover();
    await expect(page.getByRole('tooltip')).toHaveText('Hide Rectangle');
    await hide.click();
    await expect(page.getByRole('button', { name: 'Show Rectangle' })).toBeVisible();
    await expect(page.getByRole('tooltip')).toHaveText('Show Rectangle');
  });
});

test.describe('touch', () => {
  test.use({ hasTouch: true });

  const touch = (page: Page, name: string, type: 'pointerdown' | 'pointerup', target: 'button' | 'body' = 'button') => page.evaluate(([label, kind, where]) => {
    const element = where === 'body' ? document.querySelector('h2')! : document.querySelector(`button[aria-label="${label}"]`)!;
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new PointerEvent(kind!, { pointerType: 'touch', pointerId: 7, isPrimary: true, bubbles: true, cancelable: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }));
  }, [name, type, target] as const);

  test('a long press shows the tooltip without activating the button; a touch elsewhere dismisses it', async ({ page }) => {
    await withLayer(page);
    await touch(page, 'Hide Rectangle', 'pointerdown');
    await expect(page.getByRole('tooltip')).toHaveText('Hide Rectangle');
    await touch(page, 'Hide Rectangle', 'pointerup');
    // The click that follows the release is swallowed: the layer is still visible.
    await page.getByRole('button', { name: 'Hide Rectangle' }).evaluate(button => (button as HTMLElement).click());
    await expect(page.getByRole('button', { name: 'Hide Rectangle' })).toBeVisible();
    await expect(page.getByRole('tooltip')).toBeVisible();
    await touch(page, '', 'pointerdown', 'body');
    await expect(page.getByRole('tooltip')).toBeHidden();
  });

  test('a normal tap still activates the button and shows no tooltip', async ({ page }) => {
    await withLayer(page);
    await page.getByRole('button', { name: 'Hide Rectangle' }).tap();
    await expect(page.getByRole('button', { name: 'Show Rectangle' })).toBeVisible();
    await page.waitForTimeout(700);
    await expect(page.getByRole('tooltip')).toBeHidden();
  });

  test('Escape dismisses a touch tooltip', async ({ page }) => {
    await withLayer(page);
    await touch(page, 'Lock Rectangle', 'pointerdown');
    await expect(page.getByRole('tooltip')).toHaveText('Lock Rectangle');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toBeHidden();
  });
});
