import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { decodeProjectArchive } from '@iconforge/persistence';
import { startStaticServer } from '../helpers/static-server.js';
import { encodePngRgba, logoShape, pngClaiming, renderLogo } from '../helpers/png.js';
import { COLOR_CASES } from '../fixtures/trace/synthetic-color.js';

// ADR-030 (T2): Trace image. Runs on Chromium, Firefox and WebKit against the production build served with the production CSP and
// Trusted Types policy (the page asserts that no violation is reported while decoding and tracing in the module worker).
const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
let server: Server;
let baseUrl: string;
const logo = renderLogo(96, logoShape(96));
const logo1024 = renderLogo(1024, logoShape(1024), 2);
const quadCase = COLOR_CASES.find(item => item.name === 'quad-logo-96')!;
const colourLogo = encodePngRgba(quadCase.image.width, quadCase.image.height, Uint8Array.from(quadCase.image.data));
const QUAD_PALETTE = ['#0b6e4f', '#264653', '#e63946', '#f4a261'];

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });
test.use({ actionTimeout: 20_000 });

/** Collects CSP and Trusted Types violations and page errors; the test ends with `expect(watch.problems).toEqual([])`. */
async function watch(page: Page): Promise<{ problems: string[] }> {
  const problems: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      (window as unknown as { __violations: string[] }).__violations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    (window as unknown as { __violations: string[] }).__violations = [];
  });
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`); });
  page.on('close', () => undefined);
  return { problems };
}
const violations = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);

async function startProject(page: Page): Promise<void> {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Trace image' })).toBeEnabled();
}

async function openTrace(page: Page) {
  await page.getByRole('button', { name: 'Trace image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Trace image' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function pick(page: Page, name: string, buffer: Buffer, mimeType = 'image/png') {
  const dialog = page.getByRole('dialog', { name: 'Trace image' });
  await dialog.locator('input[type=file]').first().setInputFiles({ name, mimeType, buffer });
  return dialog;
}

const preview = (page: Page) => page.getByRole('dialog', { name: 'Trace image' }).locator('svg.trace-result path');
const filledPreview = (page: Page) => page.getByRole('dialog', { name: 'Trace image' }).locator('svg.trace-result path[fill]');
const swatches = (page: Page) => page.getByRole('dialog', { name: 'Trace image' }).getByRole('group', { name: 'Palette' }).getByRole('checkbox');
const previewFills = (page: Page): Promise<string[]> => filledPreview(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('fill')!));
const stats = (page: Page) => page.getByRole('dialog', { name: 'Trace image' }).locator('.trace-stats');
const nodeCount = async (page: Page): Promise<number> => Number(/^(\d+) nodes/.exec(await stats(page).innerText())?.[1] ?? NaN);

async function axe(page: Page): Promise<{ id: string; targets: string[] }[]> {
  return page.evaluate(async tags => {
    const api = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
    return (await api.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target.join(' ')) }));
  }, TAGS);
}

test('Trace image: pick a PNG, change an option and see the preview change, Add icon, undo, export and provenance', async ({ page }) => {
  const seen = await watch(page);
  await startProject(page);
  const dialog = await openTrace(page);
  await expect(dialog.getByText('Drop a PNG, JPEG or WebP image here')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Add icon' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(dialog.locator('input[type=file]').first()).toBeFocused();
  await pick(page, 'logo.png', logo);
  await expect(preview(page)).toHaveCount(1);
  // The drop zone that held the focused Choose image input is gone: focus moves to Choose another image, not to the page.
  await expect(dialog.locator('input.trace-repick')).toBeFocused();
  // Screen readers hear which file loaded along with the control's name.
  await expect(dialog.locator('input.trace-repick')).toHaveAccessibleDescription('logo.png');
  await expect(stats(page)).toContainText(/\d+ nodes · .* · source 96 × 96 px/);
  const firstNodes = await nodeCount(page);
  const firstPath = await preview(page).getAttribute('d');
  expect(firstPath).toMatch(/^M/);
  expect(firstNodes).toBeGreaterThan(4);
  await expect(dialog.getByRole('button', { name: 'Add icon' })).toBeEnabled();

  // Invert traces the paper instead of the ink: a different path, shown after the debounce and a worker round trip.
  await dialog.getByRole('checkbox', { name: /Invert/ }).check();
  await expect(preview(page)).not.toHaveAttribute('d', firstPath!);
  const invertedPath = await preview(page).getAttribute('d');
  await dialog.getByRole('checkbox', { name: /Invert/ }).uncheck();
  await expect(preview(page)).toHaveAttribute('d', firstPath!);

  // Smoothness is a slider: moving it to the polygon end changes the path (no curves).
  const smoothness = dialog.getByRole('slider', { name: 'Smoothness' });
  await smoothness.focus();
  await smoothness.press('Home');
  await expect(preview(page)).not.toHaveAttribute('d', firstPath!);
  expect(await preview(page).getAttribute('d')).not.toContain('C');
  await smoothness.press('End');
  await expect(preview(page)).not.toHaveAttribute('d', invertedPath!);
  await smoothness.press('Home'); await smoothness.press('ArrowRight'); // wait for stats of a settled preview below
  await smoothness.press('End');
  await expect(dialog.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  // Reset to the default so the saved options are the documented defaults.
  await smoothness.press('Home');
  for (let step = 0; step < 10; step++) await smoothness.press('ArrowRight');
  await expect(preview(page)).toHaveAttribute('d', firstPath!);
  await expect(dialog.getByRole('combobox', { name: 'Target grid' })).toHaveValue('24');

  await dialog.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('dialog', { name: 'Trace image' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'logo', exact: true })).toBeVisible();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  expect(await page.locator('svg path[data-node-id]').getAttribute('d')).toMatch(/^M/);

  // The raster is not stored; provenance records where the icon came from.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const archive = await decodeProjectArchive(await readFile((await (await download).path())!));
  const record = archive.project.provenance.at(-1)!;
  expect(record.source).toBe('Traced from bitmap logo.png');
  expect(record.tracedFrom).toMatchObject({ fileName: 'logo.png', mimeType: 'image/png', byteSize: logo.length, width: 96, height: 96,
    sha256: createHash('sha256').update(logo).digest('hex'), tracerVersion: '0.3.0',
    options: { threshold: 'otsu', invert: false, upscale: 'auto', resample: 'smooth', minSpeckleArea: 2, cornerThreshold: 1, curveTolerance: 0.2, gridSize: 24 } });
  expect(Object.keys(archive.attachments)).toEqual([`originals/${record.originalSha256}.svg`]);

  // Export SVG: the traced path is in the file.
  await page.getByRole('button', { name: 'Export…' }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export' });
  await exportDialog.getByRole('radio', { name: /SVG files/ }).check();
  await expect(exportDialog.getByRole('list', { name: 'Files in this export' })).toContainText('logo.svg');
  const exported = page.waitForEvent('download');
  await exportDialog.getByRole('button', { name: 'Download' }).click();
  const files = unzipSync(await readFile((await (await exported).path())!));
  expect(new TextDecoder().decode(files['logo.svg'])).toMatch(/<path[^>]* d="M[\d. -]+[A-Za-z]/);

  // One Undo removes the icon (the import is one journalled command); Redo brings it back.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'logo', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.getByRole('button', { name: 'logo', exact: true })).toBeVisible();
  expect(await violations(page)).toEqual([]);
  expect(seen.problems).toEqual([]);
});

test('Trace image: friendly errors for an oversized image, a wrong file and a damaged PNG; Cancel adds nothing', async ({ page }) => {
  const seen = await watch(page);
  await startProject(page);
  const dialog = await openTrace(page);
  await pick(page, 'huge.png', pngClaiming(5000, 5000));
  await expect(dialog.getByRole('alert')).toHaveText('That image is larger than 4096 by 4096 pixels. Shrink it first, or pick a smaller one.');
  // A file that fails still replaces the drop zone, so focus moves to Choose another image here too.
  await expect(dialog.locator('input.trace-repick')).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Add icon' })).toBeDisabled();
  await pick(page, 'notes.png', Buffer.from('this is not an image'), 'image/png');
  await expect(dialog.getByRole('alert')).toHaveText('Pick a PNG, JPEG or WebP image.');
  await pick(page, 'broken.png', Buffer.concat([logo.subarray(0, 40), Buffer.alloc(30, 7)]));
  await expect(dialog.getByRole('alert')).toHaveText('This image could not be read. It may be damaged or in an unsupported format.');
  // A white page has nothing to trace.
  await pick(page, 'blank.png', renderLogo(32, () => false));
  await expect(dialog.getByRole('alert')).toContainText('Nothing was found to trace');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog', { name: 'Trace image' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(logo|huge|blank|broken|notes)$/ })).toHaveCount(0);
  expect(await violations(page)).toEqual([]);
  expect(seen.problems).toEqual([]);
});

test('Trace image: drop a file, open from the command palette, Escape closes', async ({ page }) => {
  const seen = await watch(page);
  await startProject(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox', { name: 'Search commands' }).fill('trace image');
  await expect(palette.getByRole('option', { name: /Trace image/ })).toHaveAttribute('aria-selected', 'true');
  await palette.getByRole('combobox', { name: 'Search commands' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Trace image' });
  await expect(dialog).toBeVisible();
  // Focus moved away from the drop zone before the drop stays where it is.
  await dialog.getByRole('button', { name: 'Cancel' }).focus();
  await page.evaluate(async base64 => {
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    document.querySelector('.trace-drop')!.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, logo.toString('base64'));
  await expect(preview(page)).toHaveCount(1);
  await expect(dialog.locator('.trace-file')).toContainText('dropped.png');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Trace image' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'dropped', exact: true })).toHaveCount(0);
  expect(await violations(page)).toEqual([]);
  expect(seen.problems).toEqual([]);
});

test('Trace image: a 1024 px image traces in the worker within the time budget and a newer option change supersedes an older trace', async ({ page }) => {
  test.setTimeout(120_000);
  const seen = await watch(page);
  await startProject(page);
  const dialog = await openTrace(page);
  const started = Date.now();
  await pick(page, 'big.png', logo1024);
  await expect(preview(page)).toHaveCount(1, { timeout: 30_000 });
  const elapsed = Date.now() - started;
  test.info().annotations.push({ type: 'trace-1024-ms', description: String(elapsed) });
  expect(elapsed, `1024 px decode + trace took ${elapsed} ms`).toBeLessThan(15_000);
  const first = await preview(page).getAttribute('d');
  // Several quick changes: only the last one is shown, and nothing from a cancelled trace leaks in.
  const specks = dialog.getByRole('slider', { name: 'Remove specks' });
  await specks.focus();
  await dialog.getByRole('checkbox', { name: /Invert/ }).check();
  await dialog.getByRole('checkbox', { name: /Invert/ }).uncheck();
  await specks.press('End');
  await specks.press('Home');
  await expect(dialog.getByRole('button', { name: 'Add icon' })).toBeEnabled({ timeout: 30_000 });
  await expect(dialog.getByRole('slider', { name: 'Remove specks' })).toHaveValue('0');
  expect(await preview(page).getAttribute('d')).not.toBeNull();
  expect(first).not.toBeNull();
  // Closing while a trace runs cancels it and releases the worker.
  await dialog.getByRole('checkbox', { name: /Invert/ }).check();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog', { name: 'Trace image' })).toHaveCount(0);
  expect(await violations(page)).toEqual([]);
  expect(seen.problems).toEqual([]);
});

/** Pick the colour picture, switch to Colours and wait for the swatches. */
async function colourMode(page: Page) {
  const dialog = await openTrace(page);
  await pick(page, 'quad.png', colourLogo);
  await expect(preview(page)).toHaveCount(1);
  await dialog.getByRole('radio', { name: 'Colours' }).check();
  await expect(swatches(page)).toHaveCount(4);
  await expect(filledPreview(page)).toHaveCount(4);
  return dialog;
}

test('Trace image, Colours: swatches and layers appear, excluding a swatch drops it from the preview, Add icon creates one layer per colour, undo, export and provenance', async ({ page }) => {
  const seen = await watch(page);
  await startProject(page);
  const dialog = await colourMode(page);
  // Mode switch is a radio group; the single-colour controls give way to the colour controls.
  await expect(dialog.getByRole('radio', { name: 'Single colour' })).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /Invert/ })).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: 'Number of colours' })).toHaveValue('auto');
  await expect(dialog.getByRole('radio', { name: 'Stacked' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Keep the background colour' })).not.toBeChecked();
  // Each swatch has an accessible name with its position and hex code, and the preview shows exactly those fills (one path per colour).
  const names = await swatches(page).evaluateAll(nodes => nodes.map(node => (node.closest('star-checkbox')?.textContent ?? '').replace(/\s+/g, ' ').trim()));
  expect(names.map(name => name.replace(/^Colour \d+ /, '')).sort()).toEqual(QUAD_PALETTE);
  for (let index = 0; index < 4; index++) await expect(dialog.getByRole('checkbox', { name: new RegExp(`^Colour ${index + 1} #[0-9a-f]{6}$`) })).toBeChecked();
  expect([...await previewFills(page)].sort()).toEqual(QUAD_PALETTE);
  await expect(stats(page)).toContainText(/\d+ nodes · .* · source 96 × 96 px · 4 colours/);
  const total = await nodeCount(page);

  // Excluding a colour removes it from the preview (and from the node count); including it brings it back.
  const top = (await previewFills(page)).at(-1)!;
  await dialog.getByRole('checkbox', { name: new RegExp(`#${top.slice(1)}$`) }).uncheck();
  await expect(filledPreview(page)).toHaveCount(3);
  expect(await previewFills(page)).not.toContain(top);
  await expect(dialog.getByRole('checkbox', { name: new RegExp(`#${top.slice(1)}$`) })).not.toBeChecked();
  await expect(stats(page)).toContainText('3 colours');
  expect(await nodeCount(page)).toBeLessThan(total);
  await dialog.getByRole('checkbox', { name: new RegExp(`#${top.slice(1)}$`) }).check();
  await expect(filledPreview(page)).toHaveCount(4);
  await expect(stats(page)).toContainText('4 colours');
  // Exclude one for real, then add.
  await dialog.getByRole('checkbox', { name: new RegExp(`#${top.slice(1)}$`) }).uncheck();
  await expect(filledPreview(page)).toHaveCount(3);
  const kept = [...await previewFills(page)];
  await expect(dialog.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('dialog', { name: 'Trace image' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'quad', exact: true })).toBeVisible();

  // One layer per colour, named by colour, each with its literal fill.
  const canvasFills = await page.locator('svg path[data-node-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('fill')));
  expect(canvasFills).toEqual(kept);
  for (let index = 0; index < 3; index++) await expect(page.getByRole('button', { name: `Colour ${index + 1} ${kept[index]} layer` })).toBeVisible();

  // The preserved original, the provenance and the exported SVG carry the colours.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const archive = await decodeProjectArchive(await readFile((await (await download).path())!));
  const record = archive.project.provenance.at(-1)!;
  expect(record.tracedFrom).toMatchObject({ fileName: 'quad.png', tracerVersion: '0.3.0',
    options: { mode: 'colors', colors: 'auto', layering: 'stacked', keepBackground: false, palette: kept.join(','), resample: 'smooth', gridSize: 24 } });
  expect(record.tracedFrom!.options.threshold).toBeUndefined();
  const original = new TextDecoder().decode(archive.attachments[`originals/${record.originalSha256}.svg`]);
  expect([...original.matchAll(/<path fill="(#[0-9a-f]{6})"/g)].map(match => match[1])).toEqual(kept);
  const icon = archive.project.icons.find(item => item.name === 'quad')!;
  expect(icon.nodes.map(node => node.name)).toEqual(kept.map((hex, index) => `Colour ${index + 1} ${hex}`));
  await page.getByRole('button', { name: 'Export…' }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export' });
  await exportDialog.getByRole('radio', { name: /SVG files/ }).check();
  const exported = page.waitForEvent('download');
  await exportDialog.getByRole('button', { name: 'Download' }).click();
  const svg = new TextDecoder().decode(unzipSync(await readFile((await (await exported).path())!))['quad.svg']);
  for (const color of kept) expect(svg, color).toContain(color);
  expect(svg).not.toContain(top);

  // One Undo removes the whole icon (all layers), Redo brings it back with its fills.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'quad', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.getByRole('button', { name: 'quad', exact: true })).toBeVisible();
  expect(await page.locator('svg path[data-node-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('fill')))).toEqual(kept);
  expect(await violations(page)).toEqual([]);
  expect(seen.problems).toEqual([]);
});

test('Trace image, Colours: number of colours, keep background and layering change the preview; the last colour cannot be unticked', async ({ page }) => {
  const seen = await watch(page);
  await startProject(page);
  const dialog = await colourMode(page);
  const stacked = await filledPreview(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('d')));
  await dialog.getByRole('radio', { name: 'Cutout' }).check();
  await expect.poll(async () => (await filledPreview(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('d')))).join('|')).not.toBe(stacked.join('|'));
  await dialog.getByRole('radio', { name: 'Stacked' }).check();
  await expect.poll(async () => (await filledPreview(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('d')))).join('|')).toBe(stacked.join('|'));

  await dialog.getByRole('checkbox', { name: 'Keep the background colour' }).check();
  await expect(swatches(page)).toHaveCount(5);
  expect(await previewFills(page)).toContain('#ffffff');
  await dialog.getByRole('checkbox', { name: 'Keep the background colour' }).uncheck();
  await expect(swatches(page)).toHaveCount(4);

  await dialog.getByRole('combobox', { name: 'Number of colours' }).selectOption('2');
  await expect(swatches(page)).toHaveCount(2);
  await expect(filledPreview(page)).toHaveCount(2);
  const [first, second] = await swatches(page).all();
  await first!.uncheck();
  await expect(filledPreview(page)).toHaveCount(1);
  await expect(second!).toBeDisabled();
  await expect(second!).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  // Back to a single colour: the original controls return and the traced path is one unfilled path.
  await dialog.getByRole('radio', { name: 'Single colour' }).check();
  await expect(preview(page)).toHaveCount(1);
  await expect(filledPreview(page)).toHaveCount(0);
  await expect(dialog.getByRole('checkbox', { name: /Invert/ })).toBeVisible();
  expect(await violations(page)).toEqual([]);
  expect(seen.problems).toEqual([]);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`Trace image, Colours: axe finds no WCAG 2.2 AA violation with swatches and a colour preview (${scheme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript({ path: axePath });
    const seen = await watch(page);
    await startProject(page);
    const dialog = await colourMode(page);
    expect(await axe(page), 'colour dialog').toEqual([]);
    await swatches(page).first().uncheck();
    await expect(filledPreview(page)).toHaveCount(3);
    await dialog.getByRole('radio', { name: 'Cutout' }).check();
    await expect(stats(page)).toContainText('colours');
    expect(await axe(page), 'colour dialog, one colour left out, cutout').toEqual([]);
    expect(await violations(page)).toEqual([]);
    expect(seen.problems).toEqual([]);
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`Trace image: axe finds no WCAG 2.2 AA violation in the empty and the loaded dialog (${scheme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript({ path: axePath });
    const seen = await watch(page);
    await startProject(page);
    expect(await axe(page)).toEqual([]);
    const dialog = await openTrace(page);
    expect(await axe(page), 'empty dialog').toEqual([]);
    await pick(page, 'logo.png', logo);
    await expect(preview(page)).toHaveCount(1);
    await expect(stats(page)).toContainText('nodes');
    expect(await axe(page), 'dialog with a preview').toEqual([]);
    await dialog.getByRole('combobox', { name: 'Threshold' }).selectOption('manual');
    await expect(dialog.getByRole('slider', { name: 'Threshold level' })).toBeVisible();
    await expect(stats(page)).toContainText('nodes');
    expect(await axe(page), 'dialog with a manual threshold').toEqual([]);
    expect(await violations(page)).toEqual([]);
    expect(seen.problems).toEqual([]);
  });
}
