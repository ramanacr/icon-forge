import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/** ADR-029 R4: the home screen, project list, starter picker, Set overview, notices and banners and the export dialog fields on star-ng controls. */
const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

async function axeViolations(page: Page) {
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const results = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return results.violations.map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target.join(' ')) }));
  });
}

/** Every visible label of the control has a decorative icon next to it (Beginner primary actions: icon plus label). */
async function expectIconAndLabel(button: import('@playwright/test').Locator, name: string | RegExp): Promise<void> {
  await expect(button).toBeVisible();
  await expect(button).toHaveAccessibleName(name);
  await expect(button.locator('.if-icon[aria-hidden="true"]')).toHaveCount(1);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test('home screen: star fields, icon plus label actions, file pickers are star buttons over the real inputs, axe clean', async ({ page }) => {
      await page.addInitScript({ path: axePath });
      await page.goto(baseUrl);
      await expect(page.getByRole('heading', { name: 'What do you want to make?' })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Icon grid size' })).toHaveValue('24');
      await expect(page.getByRole('combobox', { name: 'Starting style' })).toHaveValue('outline');
      await expect(page.getByRole('spinbutton', { name: 'Starting stroke weight' })).toHaveValue('1.75');
      await expect(page.getByRole('spinbutton', { name: 'Starting roundness' })).toHaveValue('2');
      await expectIconAndLabel(page.getByRole('button', { name: 'Pick & modify', exact: true }), 'Pick & modify');
      await expectIconAndLabel(page.getByRole('button', { name: 'Build from shapes', exact: true }), 'Build from shapes');
      await expectIconAndLabel(page.getByRole('button', { name: 'Describe', exact: true }), 'Describe');
      await expectIconAndLabel(page.getByRole('button', { name: 'Open a saved .iconproj' }), 'Open a saved .iconproj');
      for (const label of ['Open project file', 'Import existing set']) {
        const input = page.getByLabel(label);
        await expect(input).toHaveAttribute('type', 'file');
        const picker = page.locator('label.star-btn', { has: input });
        await expect(picker).toBeVisible();
        await expect(picker.locator('.if-icon[aria-hidden="true"]')).toHaveCount(1);
      }
      expect(await axeViolations(page)).toEqual([]);
    });

    test('project list: recent projects are star buttons with an icon, and Back to editor returns', async ({ page }) => {
      await page.goto(baseUrl);
      await page.getByRole('button', { name: 'Create project' }).click();
      await page.getByRole('button', { name: 'Add icon' }).click();
      await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Projects' }).click();
      const recent = page.locator('.recent-projects').getByRole('button', { name: /Untitled project · 1 icon$/ });
      await expectIconAndLabel(recent, /Untitled project · 1 icon$/);
      await page.getByRole('button', { name: 'Back to editor' }).click();
      await expect(page.getByRole('heading', { name: 'What do you want to make?' })).toHaveCount(0);
    });

    test('Set overview: a card is a star button, the selection a star checkbox with a visible tick, and the grid stays keyboard scrollable', async ({ page }) => {
      await page.addInitScript({ path: axePath });
      await page.goto(baseUrl);
      await page.getByRole('button', { name: 'Create project' }).click();
      await page.getByRole('button', { name: 'Add icon' }).click();
      await page.getByRole('button', { name: 'Add icon' }).click();
      await page.getByRole('button', { name: 'Set overview' }).click();
      const overview = page.getByRole('region', { name: 'Set overview' });
      const box = overview.getByRole('checkbox', { name: 'Select icon-1' });
      await expect(box).not.toBeChecked();
      await box.check();
      await expect(box).toBeChecked();
      await expect(overview.getByRole('button', { name: /Make consistent \(1 selected\)/ })).toBeVisible();
      // The library draws its tick with a web font that is not installed; the CSS tick must be there once checked.
      const tick = await box.evaluate(input => getComputedStyle(input.nextElementSibling!, '::after').width);
      expect(Number.parseFloat(tick)).toBeGreaterThan(0);
      // Checked or not, the input stays the hit target (the tick must not paint above it), so a click on it toggles it both ways.
      await box.uncheck();
      await expect(box).not.toBeChecked();
      await box.check();
      await expect(overview.locator('star-button.overview-card').first()).toBeVisible();
      await overview.getByRole('group', { name: 'Icon grid' }).focus();
      await page.keyboard.press('End');
      expect(await axeViolations(page)).toEqual([]);
    });

    test('export dialog fields: star fields and checkboxes, the padding clamps to 0 to 40, sizes change the plan', async ({ page }) => {
      await page.addInitScript({ path: axePath });
      await page.goto(baseUrl);
      await page.getByRole('button', { name: 'Create project' }).click();
      await page.getByRole('button', { name: 'Pick starter' }).click();
      await page.locator('.starter-list').getByRole('button', { name: 'Home', exact: true }).click();
      await page.getByRole('button', { name: 'Export…' }).click();
      const dialog = page.getByRole('dialog', { name: 'Export' });
      await dialog.getByRole('radio', { name: /PNG images/ }).check();
      await dialog.getByText('Advanced settings').click();
      const files = dialog.getByRole('list', { name: 'Files in this export' });
      await expect(files).toContainText('home-256.png');
      await dialog.getByRole('checkbox', { name: '256' }).uncheck();
      await expect(files).not.toContainText('home-256.png');
      await dialog.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
      const padding = dialog.getByRole('spinbutton', { name: /Padding/ });
      await padding.fill('99');
      await padding.blur();
      await expect(padding).toHaveValue('40');
      await dialog.getByRole('radio', { name: /SVG sprite/ }).check();
      await dialog.getByText('Advanced settings').click();
      await expect(dialog.getByRole('textbox', { name: 'Symbol ID prefix' })).toHaveValue('if-');
      await expect(dialog.getByRole('combobox', { name: 'Coordinate precision' })).toHaveValue('3');
      expect(await axeViolations(page)).toEqual([]);
    });

    test('notices: the error is an alert message with an icon, axe clean', async ({ page }) => {
      await page.addInitScript({ path: axePath });
      await page.goto(baseUrl);
      await expect(page.getByLabel('Open project file')).toBeEnabled();
      await page.getByLabel('Open project file').setInputFiles({ name: 'broken.iconproj', mimeType: 'application/zip', buffer: Buffer.from('not a zip') });
      const alert = page.getByRole('alert');
      await expect(alert).toBeVisible();
      await expect(alert).toHaveClass(/star-message--error/);
      await expect(alert.locator('.if-icon[aria-hidden="true"]')).toHaveCount(1);
      expect(await axeViolations(page)).toEqual([]);
    });

    test('banners: the recovered-changes banner is a star message with star buttons, axe clean', async ({ page }) => {
      await page.addInitScript({ path: axePath });
      await page.addInitScript(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key: string, value: string) {
          if (key.startsWith('iconforge:session:') && value.startsWith('clean')) return;
          set.call(this, key, value);
        };
      });
      await page.goto(baseUrl);
      await page.getByRole('button', { name: 'Create project' }).click();
      await page.getByRole('button', { name: 'Add icon' }).click();
      await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
      await page.reload();
      const banner = page.getByRole('region', { name: 'Recovered changes' });
      await expect(banner).toContainText(/Recovered \d+ changes/);
      await expect(banner.locator('star-message')).toBeVisible();
      await banner.getByRole('button', { name: 'Inspect changes' }).click();
      await expect(banner.getByRole('button', { name: 'Hide changes' })).toHaveAttribute('aria-expanded', 'true');
      await expect(banner.getByRole('list', { name: 'Recovered changes list' })).toBeVisible();
      expect(await axeViolations(page)).toEqual([]);
      await banner.getByRole('button', { name: 'Dismiss' }).click();
      await expect(banner).toHaveCount(0);
    });
  });
}
