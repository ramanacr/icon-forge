import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { devices, expect, test, type Browser, type Download, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { startStaticServer } from '../helpers/static-server.js';

// ADR-037 ("Phone export and single-icon edits"): export from a phone, sharing with its download fallback, empty icons left out of
// exports, and deleting and renaming one icon with Undo. Runs against the production build with the production CSP and Trusted Types
// policy; every page is checked for violations and errors.
const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });
test.use({ actionTimeout: 20_000, viewport: { width: 1280, height: 800 } });

const errors = new WeakMap<Page, string[]>();
async function watch(page: Page): Promise<void> {
  const problems: string[] = [];
  errors.set(page, problems);
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`); });
  await page.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { __violations: string[] }).__violations = violations;
    document.addEventListener('securitypolicyviolation', event => { violations.push(`${event.violatedDirective} ${event.blockedURI}`); });
  });
  await page.addInitScript({ path: axePath });
}
async function expectClean(page: Page): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)).toEqual([]);
  expect(errors.get(page)).toEqual([]);
}
const axe = (page: Page): Promise<{ id: string; targets: string[] }[]> => page.evaluate(async tags => {
  const api = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
  await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => undefined)));
  return (await api.run(document, { runOnly: { type: 'tag', values: tags } })).violations
    .map(item => ({ id: item.id, targets: item.nodes.map(node => node.target.join(' ')) }));
}, TAGS);

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const surface = (page: Page) => page.locator('.draw-surface');
const tileNames = (page: Page): Promise<string[]> => page.locator('.draw-tile-name').allTextContents();
const tile = (page: Page, name: string) => page.locator('.draw-tile').and(page.getByRole('button', { name: new RegExp(`^${name}, \\d+ of \\d+`) }));
const menu = (page: Page, name: string) => page.getByRole('dialog', { name: `Options for ${name}`, exact: true });
const exportDialog = (page: Page) => page.getByRole('dialog', { name: 'Export', exact: true });
const toast = (page: Page) => page.locator('.undo-toast');
const zipNames = async (download: Download): Promise<string[]> => Object.keys(unzipSync(await readFile((await download.path())!))).sort();

/** A new set holding the App basics kit, open in Draw. A phone starts from Draw new icon: it cannot create a project otherwise. */
async function openKit(page: Page, onPhone = false): Promise<void> {
  await page.goto(baseUrl);
  if (!onPhone) await button(page, 'Create project').click();
  await button(page, 'Draw new icon').click();
  await expect(surface(page)).toBeVisible();
  await button(page, 'Start from a kit').click();
  await page.getByRole('dialog', { name: 'Start from a kit' }).getByRole('button', { name: /^App basics/ }).click();
  await expect(page.locator('.draw-tile')).toHaveCount(12);
  await expect(page.getByRole('heading', { name: 'Draw home', exact: true })).toBeVisible();
}

/** A straight mouse or pen stroke across the canvas. */
async function line(page: Page): Promise<void> {
  const box = (await surface(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator('.draw-content [data-node-id]')).toHaveCount(1);
}

test('export leaves empty icons out with a note, and includes them on request', async ({ page }) => {
  await watch(page);
  await openKit(page);
  await line(page);
  await button(page, 'Export…').click();
  const dialog = exportDialog(page);
  await expect(dialog.locator('.export-empty p')).toHaveText('11 empty icons skipped');
  const files = dialog.getByRole('list', { name: 'Files in this export' });
  await expect(files).toContainText('home.svg');
  await expect(files).not.toContainText('search.svg');
  expect(await axe(page)).toEqual([]);
  let download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  expect(await zipNames(await download)).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'home.svg', 'manifest.json']);

  await button(page, 'Export…').click();
  const include = dialog.getByRole('checkbox', { name: 'Include empty icons' });
  await include.check();
  await expect(dialog.locator('.export-empty p')).toHaveText('11 empty icons included');
  await expect(files).toContainText('search.svg');
  await expect(include).toBeFocused();
  download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  expect(await zipNames(await download)).toHaveLength(15);
  // The project file is always the whole project, so it says nothing about empty icons.
  await button(page, 'Export…').click();
  await dialog.getByRole('radio', { name: /Project file/ }).check();
  await expect(files).toContainText('.iconproj');
  await expect(dialog.locator('.export-empty')).toHaveCount(0);
  await expectClean(page);
});

test('Draw: a tile is renamed from its menu and deleted with the keyboard; the toast undoes the delete', async ({ page }) => {
  await watch(page);
  await openKit(page);
  await button(page, 'Options for search').click();
  const options = menu(page, 'search');
  await expect(options.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(await axe(page)).toEqual([]);
  const name = options.getByRole('textbox', { name: 'New name' });
  await name.fill('Home');
  await name.press('Enter');
  await expect(options.getByRole('alert')).toHaveText('Another icon is already named home');
  await name.fill('Magnifier glass');
  await options.getByRole('button', { name: 'Rename' }).click();
  await expect(options).toBeHidden();
  await expect(tile(page, 'magnifier-glass')).toHaveAccessibleName('magnifier-glass, 2 of 12');
  await expect(button(page, 'Options for magnifier-glass')).toBeFocused();
  await button(page, 'Undo').click();
  await expect(tile(page, 'search')).toBeVisible();

  // F2 opens the name field; Escape leaves everything as it was.
  await tile(page, 'home').focus();
  await page.keyboard.press('F2');
  await expect(menu(page, 'home').getByRole('textbox', { name: 'New name' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page, 'home')).toBeHidden();
  await expect(tile(page, 'home')).toBeFocused();

  // Delete removes the focused tile, moves to its neighbour and offers Undo.
  await page.keyboard.press('Delete');
  await expect(page.locator('.draw-tile')).toHaveCount(11);
  await expect(toast(page)).toContainText('home deleted.');
  await expect(page.getByRole('heading', { name: 'Draw search', exact: true })).toBeVisible();
  await expect(tile(page, 'search')).toBeFocused();
  expect(await axe(page)).toEqual([]);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => tileNames(page)).toContain('home');
  await expect(page.getByRole('heading', { name: 'Draw home', exact: true })).toBeVisible();
  await expect(toast(page).getByRole('button')).toHaveCount(0);

  // The context menu reaches the same options; the toast goes away with the next edit.
  await tile(page, 'bell').click({ button: 'right' });
  await menu(page, 'bell').getByRole('button', { name: 'Delete icon' }).click();
  await expect(toast(page)).toContainText('bell deleted.');
  await button(page, 'Mark done').click();
  await expect(toast(page).getByRole('button')).toHaveCount(0);
  await expect.poll(() => tileNames(page)).not.toContain('bell');

  // Kept across a reload.
  await button(page, 'Done').click();
  await page.reload();
  await expect(button(page, 'home')).toBeVisible();
  await expect(button(page, 'bell')).toHaveCount(0);
  await expectClean(page);
});

test('Set overview: an icon is renamed and deleted from its menu or with the keyboard, with Undo', async ({ page }) => {
  await watch(page);
  await openKit(page);
  await button(page, 'Done').click();
  await button(page, 'Set overview').click();
  const card = (name: string) => button(page, `Open ${name}`);
  await page.getByRole('checkbox', { name: 'Select bell' }).check();
  await button(page, 'Options for bell').click();
  const name = menu(page, 'bell').getByRole('textbox', { name: 'New name' });
  await name.fill('alarm');
  await name.press('Enter');
  await expect(card('alarm')).toBeVisible();
  await expect(card('bell')).toHaveCount(0);

  await card('alarm').focus();
  await page.keyboard.press('Delete');
  await expect(card('alarm')).toHaveCount(0);
  await expect(page.locator('.overview-count')).toContainText('11 icons');
  await expect(toast(page)).toContainText('alarm deleted.');
  await expect(page.getByRole('button', { name: /^Make consistent$/ })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(card('alarm')).toBeVisible();
  await expect(toast(page).getByRole('button')).toHaveCount(0);

  await button(page, 'Options for home').click();
  await menu(page, 'home').getByRole('button', { name: 'Delete icon' }).click();
  await expect(card('home')).toHaveCount(0);
  await toast(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(toast(page).getByRole('button')).toHaveCount(0);
  await expectClean(page);
});

// ------------------------------------------------------------------------------------------------------------------------- phones

interface ShareStub { __shared: { name: string; size: number }[]; __shareError: string | null }

/** A phone page. `share` installs a Web Share stub; without it the browser offers no file sharing. */
async function phone(browser: Browser, browserName: string, scheme: 'light' | 'dark', share: boolean): Promise<Page> {
  const { defaultBrowserType, ...device } = devices[browserName === 'webkit' ? 'iPhone 13' : 'Pixel 7'];
  void defaultBrowserType;
  const context = await browser.newContext({ ...device, viewport: { width: 390, height: 844 }, colorScheme: scheme, serviceWorkers: 'block',
    acceptDownloads: true });
  const page = await context.newPage();
  await watch(page);
  await page.addInitScript(offer => {
    const state = window as unknown as ShareStub;
    state.__shared = [];
    state.__shareError = null;
    // Headless browsers cannot drive a native save dialog; phones download.
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: offer ? () => true : undefined });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: { files: File[] }) => {
      if (state.__shareError) throw new DOMException('refused', state.__shareError);
      state.__shared.push(...data.files.map(file => ({ name: file.name, size: file.size })));
    } });
  }, share);
  return page;
}

const noScroll = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.locator('dialog[open]').evaluateAll(items => items.flatMap(dialog => [dialog, ...dialog.querySelectorAll('*')])
    .filter(element => element.getBoundingClientRect().right > 390.5).map(element => element.className.toString()))).toEqual([]);
};
const smallTargets = (page: Page): Promise<string[]> => page.locator('button:visible, select:visible, summary:visible, label.export-card:visible')
  .evaluateAll(items => items.map(item => ({ name: item.getAttribute('aria-label') ?? item.textContent!.trim(), box: item.getBoundingClientRect() }))
    .filter(({ box }) => box.width < 43.99 || box.height < 43.99).map(({ name, box }) => `${name} ${box.width}x${box.height}`));
const shared = (page: Page) => page.evaluate(() => (window as unknown as ShareStub).__shared);

for (const scheme of ['light', 'dark'] as const) {
  test(`phone: export and project download from Draw and from the preview screen (${scheme} theme)`, async ({ browser, browserName }) => {
    test.skip(browserName === 'firefox', 'Playwright cannot emulate a phone in Firefox');
    const page = await phone(browser, browserName, scheme, false);
    await openKit(page, true);
    await line(page);

    await button(page, 'Export…').tap();
    const dialog = exportDialog(page);
    await expect(dialog.locator('.export-empty p')).toHaveText('11 empty icons skipped');
    await expect(dialog.locator('.export-empty p')).toBeInViewport();
    const box = (await page.locator('dialog.export-dialog').boundingBox())!;
    expect([box.x, box.y, box.width, box.height].map(Math.round)).toEqual([0, 0, 390, 844]);
    await expect(dialog.getByRole('button', { name: 'Download' })).toBeInViewport();
    await expect(dialog.getByRole('button', { name: 'Share…' })).toHaveCount(0);
    await noScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await dialog.getByRole('radio', { name: /PNG images/ }).check();
    await dialog.getByText('Advanced settings').tap();
    await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('.png');
    await noScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await dialog.getByRole('radio', { name: /SVG files/ }).check();
    let download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download' }).tap();
    expect(await zipNames(await download)).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'home.svg', 'manifest.json']);
    await expect(dialog).toHaveCount(0);
    await expect(surface(page)).toBeVisible();

    // The preview screen: export and the project file, and nothing else to edit with.
    await button(page, 'Done').tap();
    await expect(page.getByText('Mobile preview only')).toBeVisible();
    await expect(button(page, 'Add rectangle')).toBeDisabled();
    await expect(button(page, 'Add icon')).toBeDisabled();
    await noScroll(page);
    await button(page, 'Export…').tap();
    await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('home.svg');
    await button(page, 'Close').tap();
    download = page.waitForEvent('download');
    await button(page, 'Save project file').tap();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.iconproj$/);
    expect(await zipNames(file)).toContain('project.json');
    await expect(page.locator('.status')).toHaveText(/Saved/);

    // The Set overview stays preview only: no delete or rename there.
    await button(page, 'Set overview').tap();
    await expect(button(page, 'Open home')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Options for/ })).toHaveCount(0);
    await expectClean(page);
    await page.context().close();
  });

  test(`phone: Share hands the file to the share sheet, and a refusal downloads it (${scheme} theme)`, async ({ browser, browserName }) => {
    test.skip(browserName === 'firefox', 'Playwright cannot emulate a phone in Firefox');
    const page = await phone(browser, browserName, scheme, true);
    await openKit(page, true);
    await line(page);
    const dialog = exportDialog(page);
    const share = dialog.getByRole('button', { name: 'Share…' });

    await button(page, 'Export…').tap();
    await expect(share).toBeVisible();
    await noScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await share.tap();
    await expect(dialog).toHaveCount(0);
    expect((await shared(page)).map(item => item.name)).toEqual(['Untitled project-svg.zip']);

    // The project file is shared too.
    await button(page, 'Export…').tap();
    await dialog.getByRole('radio', { name: /Project file/ }).check();
    await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('.iconproj');
    await share.tap();
    await expect(dialog).toHaveCount(0);
    const files = await shared(page);
    expect(files.at(-1)!.name).toMatch(/\.iconproj$/);
    expect(files.at(-1)!.size).toBeGreaterThan(200);

    // A cancelled sheet leaves the dialog; a browser that refuses the file type gets the download instead.
    await button(page, 'Export…').tap();
    await dialog.getByRole('radio', { name: /SVG files/ }).check();
    await expect(share).toBeEnabled();
    await page.evaluate(() => { (window as unknown as ShareStub).__shareError = 'AbortError'; });
    await share.tap();
    await expect(share).toBeEnabled();
    await expect(dialog).toBeVisible();
    await page.evaluate(() => { (window as unknown as ShareStub).__shareError = 'NotAllowedError'; });
    const download = page.waitForEvent('download');
    await share.tap();
    expect(await zipNames(await download)).toContain('home.svg');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('This browser could not share the file, so it was downloaded.')).toBeVisible();
    expect(await shared(page)).toHaveLength(2);
    await expectClean(page);
    await page.context().close();
  });

  test(`phone: a tile is renamed and deleted by touch, and Undo brings it back (${scheme} theme)`, async ({ browser, browserName }) => {
    test.skip(browserName === 'firefox', 'Playwright cannot emulate a phone in Firefox');
    const page = await phone(browser, browserName, scheme, false);
    await openKit(page, true);
    await button(page, 'Options for home').tap();
    const options = menu(page, 'home');
    await expect(options).toBeVisible();
    await noScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await options.getByRole('textbox', { name: 'New name' }).fill('house');
    await options.getByRole('button', { name: 'Rename' }).tap();
    await expect(page.getByRole('heading', { name: 'Draw house', exact: true })).toBeVisible();
    await button(page, 'Options for house').tap();
    await menu(page, 'house').getByRole('button', { name: 'Delete icon' }).tap();
    await expect(page.locator('.draw-tile')).toHaveCount(11);
    await expect(toast(page)).toContainText('house deleted.');
    await noScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await toast(page).getByRole('button', { name: 'Undo' }).tap();
    await expect(page.locator('.draw-tile')).toHaveCount(12);
    await expect(page.getByRole('heading', { name: 'Draw house', exact: true })).toBeVisible();
    await expectClean(page);
    await page.context().close();
  });
}
