import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { devices, expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';
import { logoShape, renderLogo } from '../helpers/png.js';

// ADR-037 (D2): the Draw screen. Runs on Chromium, Firefox and WebKit against the production build served with the production CSP and
// Trusted Types policy; every test ends by asserting that no violation or page error was reported.
const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const picture = renderLogo(128, logoShape(128));
let server: Server;
let baseUrl: string;

test.beforeAll(async () => { ({ server, baseUrl } = await startStaticServer(root)); });
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });
test.use({ actionTimeout: 20_000, viewport: { width: 1280, height: 800 } });

let problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems = [];
  await page.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { __violations: string[] }).__violations = violations;
    document.addEventListener('securitypolicyviolation', event => { violations.push(`${event.violatedDirective} ${event.blockedURI}`); });
  });
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`); });
});
test.afterEach(async ({ page }) => {
  // A test with a context of its own checks its own page: the fixture page then never loaded.
  expect(await page.evaluate(() => (window as unknown as { __violations?: string[] }).__violations ?? [])).toEqual([]);
  expect(problems).toEqual([]);
});

const surface = (page: Page) => page.locator('.draw-surface');
const shapes = (page: Page): Promise<string[]> => page.locator('.draw-content [data-node-id]').evaluateAll(items => items.map(item => item.tagName));
const announcement = (page: Page) => page.locator('[data-draw-announcement]');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openDraw(page: Page): Promise<void> {
  await page.goto(baseUrl);
  await button(page, 'Create project').click();
  await button(page, 'Draw new icon').click();
  await expect(surface(page)).toBeVisible();
  await expect(page.locator('.draw-content svg')).toHaveCount(1);
}

/** Grid coordinates (24-unit canvas) to page pixels. */
async function toPage(page: Page): Promise<(x: number, y: number) => [number, number]> {
  const box = (await surface(page).boundingBox())!;
  return (x, y) => [box.x + x / 24 * box.width, box.y + y / 24 * box.height];
}

async function stroke(page: Page, points: [number, number][]): Promise<void> {
  const at = await toPage(page);
  await page.mouse.move(...at(...points[0]!));
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(...at(...point));
  await page.mouse.up();
}

/** A hand-like circle: a little wobble in the radius, ending where it began. */
const roughCircle = (cx: number, cy: number, r: number): [number, number][] => Array.from({ length: 49 }, (_, i) => {
  const a = i / 48 * 2 * Math.PI; const radius = r + 0.12 * Math.sin(a * 5);
  return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)];
});
const roughLine = (x1: number, y1: number, x2: number, y2: number): [number, number][] =>
  Array.from({ length: 21 }, (_, i) => [x1 + (x2 - x1) * i / 20, y1 + (y2 - y1) * i / 20 + 0.08 * Math.sin(i)]);

/** Synthetic pointer events of one kind on the canvas, as a touch screen or stylus would send them. */
async function pointer(page: Page, events: { type: 'pointerdown' | 'pointermove' | 'pointerup'; pointerType: 'touch' | 'pen'; id: number; x: number; y: number; primary?: boolean }[]): Promise<void> {
  const at = await toPage(page);
  const list = events.map(event => { const [clientX, clientY] = at(event.x, event.y); return { ...event, clientX, clientY }; });
  await surface(page).evaluate((element, items) => {
    for (const item of items) {
      element.dispatchEvent(new PointerEvent(item.type, { bubbles: true, cancelable: true, pointerId: item.id, pointerType: item.pointerType,
        clientX: item.clientX, clientY: item.clientY, button: item.type === 'pointermove' ? -1 : 0, isPrimary: item.primary ?? true }));
    }
  }, list);
}

test('draw a rough circle and a line: clean nodes, one undo step each, Undo snap restores the freehand path', async ({ page }) => {
  await openDraw(page);
  await expect(button(page, 'Pen')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Draw icon-1' })).toBeVisible();
  await stroke(page, roughCircle(12, 11, 7));
  await expect(announcement(page)).toContainText('Circle recognised and added.');
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
  await stroke(page, roughLine(4, 21, 20, 21));
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'line']);
  await expect(announcement(page)).toContainText('Straight line added.');
  // The stroke is in the set style.
  await expect(page.locator('.draw-content line')).toHaveAttribute('stroke-width', '1.75');

  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
  await button(page, 'Redo').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'line']);
  await page.keyboard.press('Control+z');
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
  await page.keyboard.press('Control+Shift+Z');
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'line']);

  // Undo snap belongs to the last recognised shape.
  await stroke(page, roughCircle(12, 8, 4));
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'line', 'ellipse']);
  await button(page, 'Undo snap').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'line', 'path']);
  await expect(announcement(page)).toContainText('your freehand stroke is back');
  await expect(button(page, 'Undo snap')).toHaveCount(0);
  // One step: a single undo brings the circle back.
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'line', 'ellipse']);

  // Done returns to the editor, which has the layers; the journal survives a reload.
  await button(page, 'Done').click();
  await expect(page.locator('.layer')).toHaveCount(3);
  await expect(button(page, 'Draw new icon')).toBeFocused();
  await page.reload();
  await expect(page.locator('.layer')).toHaveCount(3);
  await button(page, 'Draw').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'line', 'ellipse']);
});

test('strokes drawn quickly while earlier ones are still saving are all kept, in order', async ({ page }) => {
  await openDraw(page);
  await stroke(page, roughLine(3, 5, 21, 5));
  await stroke(page, roughLine(3, 9, 21, 9));
  await stroke(page, roughCircle(12, 16, 5));
  await expect.poll(() => shapes(page)).toEqual(['line', 'line', 'ellipse']);
  await expect(page.locator('.draw-preview path[d]')).toHaveCount(0);
});

test('the eraser removes what it touches in one undoable step; Clear all asks first', async ({ page }) => {
  await openDraw(page);
  await stroke(page, roughLine(3, 6, 21, 6));
  await stroke(page, roughLine(3, 12, 21, 12));
  await stroke(page, roughCircle(12, 18, 3));
  await expect.poll(() => shapes(page)).toEqual(['line', 'line', 'ellipse']);
  await page.keyboard.press('e');
  await expect(button(page, 'Eraser')).toHaveAttribute('aria-pressed', 'true');
  // A tap removes one stroke.
  const at = await toPage(page);
  await page.mouse.click(...at(12, 6));
  await expect.poll(() => shapes(page)).toEqual(['line', 'ellipse']);
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['line', 'line', 'ellipse']);
  // A drag across two lines removes both at once.
  await stroke(page, [[6, 3], [6, 9], [6, 14]]);
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
  await expect(announcement(page)).toContainText('Removed 2 shapes.');
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['line', 'line', 'ellipse']);
  await page.keyboard.press('b');
  await expect(button(page, 'Pen')).toHaveAttribute('aria-pressed', 'true');

  await button(page, 'Clear all').click();
  await expect(page.getByText('Remove all 3 shapes?')).toBeVisible();
  // Focus moves to the safe choice and comes back.
  await expect(button(page, 'Keep')).toBeFocused();
  await button(page, 'Keep').click();
  await expect(button(page, 'Clear all')).toBeFocused();
  await expect.poll(() => shapes(page)).toHaveLength(3);
  await button(page, 'Clear all').click();
  await button(page, 'Remove all').click();
  await expect.poll(() => shapes(page)).toEqual([]);
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toHaveLength(3);
});

test('guides are labelled, toggle with the checkbox or G, and the choice is remembered', async ({ page }) => {
  await openDraw(page);
  const guides = page.locator('.draw-guides');
  await expect(guides.locator('text')).toHaveText(['safe area', 'centre', 'circle', 'square', 'portrait', 'landscape']);
  await expect(guides.locator('[data-guide="keyline-circle"]')).toHaveCount(1);
  const toggle = page.getByRole('checkbox', { name: 'Show guides' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(guides).toHaveCount(0);
  await page.reload();
  await button(page, 'Draw').click();
  await expect(surface(page)).toBeVisible();
  await expect(guides).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Show guides' })).not.toBeChecked();
  await page.keyboard.press('g');
  await expect(guides).toHaveCount(1);
});

test('pen settings: an assist switched off and another width apply to the next stroke, with a note', async ({ page }) => {
  await openDraw(page);
  await page.getByRole('checkbox', { name: 'Recognise shapes' }).click();
  await stroke(page, roughCircle(12, 12, 6));
  await expect.poll(() => shapes(page)).toEqual(['path']);
  const width = page.getByRole('spinbutton', { name: 'Pen width' }).or(page.getByRole('textbox', { name: 'Pen width' }));
  await width.fill('3');
  await width.press('Enter');
  await width.blur();
  await expect(page.getByText('New strokes differ from the set style: stroke width 3 (set: 1.75).')).toBeVisible();
  await stroke(page, roughLine(3, 3, 21, 3));
  await expect(page.locator('.draw-content line')).toHaveAttribute('stroke-width', '3');
  await button(page, 'Use the set style').click();
  await expect(page.locator('.draw-differs')).toHaveCount(0);
});

test('a background picture shows at 30% under the strokes, can be adjusted, is never exported and is kept in this browser', async ({ page }) => {
  await openDraw(page);
  const image = page.locator('.draw-picture');
  const input = page.locator('.draw-panel input[type=file]');
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'image/png', buffer: Buffer.from('not a picture') });
  await expect(page.getByRole('alert')).toContainText('PNG, JPEG or WebP');
  await input.setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: picture });
  await expect(image).toHaveAttribute('opacity', '0.3');
  await expect(image).toHaveAttribute('href', /^blob:/);
  await expect(page.getByText('photo.png')).toBeVisible();
  const opacity = page.getByRole('slider', { name: /Picture opacity/ });
  await opacity.focus();
  await opacity.press('ArrowRight');
  await opacity.press('ArrowRight');
  await expect(image).toHaveAttribute('opacity', '0.4');

  // Size, position by dragging and by keyboard, and Fit to canvas.
  const size = page.getByRole('slider', { name: /Picture size/ });
  await size.focus();
  await size.press('ArrowLeft');
  await expect(image).toHaveAttribute('width', '22.8');
  await button(page, 'Move picture').click();
  await stroke(page, [[12, 12], [14, 12], [16, 13]]);
  await expect.poll(async () => Number(await image.getAttribute('x'))).toBeCloseTo(4.6, 0);
  await expect.poll(() => shapes(page)).toEqual([]);
  await button(page, 'Move picture').press('ArrowLeft');
  await expect.poll(async () => Number(await image.getAttribute('x'))).toBeCloseTo(4.1, 0);
  await button(page, 'Fit to canvas').click();
  await expect(image).toHaveAttribute('x', '0');
  await expect(image).toHaveAttribute('width', '24');
  await button(page, 'Move picture').click();
  await stroke(page, roughCircle(12, 12, 7));
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);

  // Hide and show.
  await page.getByRole('checkbox', { name: 'Show picture' }).click();
  await expect(image).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Show picture' }).click();
  await expect(image).toHaveCount(1);

  // Not in the SVG export nor in the project file.
  await button(page, 'Done').click();
  const svgDownload = page.waitForEvent('download');
  await button(page, 'Export SVG').click();
  const svg = await readFile((await (await svgDownload).path())!, 'utf8');
  expect(svg).toContain('<ellipse');
  expect(svg).not.toMatch(/<image|data:|blob:|photo/);
  const projectDownload = page.waitForEvent('download');
  await button(page, 'Download project').click();
  const archive = await readFile((await (await projectDownload).path())!);
  expect(archive.length).toBeLessThan(picture.length + 4000);
  expect(archive.toString('latin1')).not.toContain('photo');

  // Kept for this icon across a reload, with its settings, until removed.
  await page.reload();
  await button(page, 'Draw').click();
  await expect(image).toHaveAttribute('opacity', '0.4');
  await button(page, 'Remove picture').click();
  await expect(image).toHaveCount(0);
  await page.reload();
  await button(page, 'Draw').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
  await expect(button(page, 'Remove picture')).toHaveCount(0);
  await expect(image).toHaveCount(0);
});

test('"Trace it automatically instead" opens Trace image with the same picture', async ({ page }) => {
  await openDraw(page);
  await page.locator('.draw-panel input[type=file]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: picture });
  await button(page, 'Trace it automatically instead').click();
  const dialog = page.getByRole('dialog', { name: 'Trace image' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#trace-file-name')).toHaveText('logo.png');
  await expect(dialog.locator('.trace-result path').first()).toBeAttached();
  // Draw's shortcuts stay quiet behind the dialog.
  await page.keyboard.press('e');
  await expect(page.locator('.draw-surface')).toHaveAttribute('data-tool', 'pen');
  await dialog.getByRole('button', { name: 'Add icon' }).click();
  await expect(dialog).toHaveCount(0);
  // The traced icon is a new one, and Draw now shows it.
  await expect(page.getByRole('heading', { name: 'Draw logo' })).toBeVisible();
  await expect.poll(async () => (await shapes(page)).length).toBeGreaterThan(0);
});

test('touch draws; a touch resting on the screen while a pen draws is ignored', async ({ page }) => {
  await openDraw(page);
  const touch = (type: 'pointerdown' | 'pointermove' | 'pointerup', x: number, y: number, id = 11) => ({ type, pointerType: 'touch' as const, id, x, y });
  const pen = (type: 'pointerdown' | 'pointermove' | 'pointerup', x: number, y: number) => ({ type, pointerType: 'pen' as const, id: 21, x, y });
  const run = Array.from({ length: 12 }, (_, i) => 5 + i);
  await pointer(page, [touch('pointerdown', 4, 8), ...run.map(x => touch('pointermove', x, 8)), touch('pointerup', 18, 8)]);
  await expect.poll(() => shapes(page)).toEqual(['line']);
  // The palm lands first, the pen takes over; a second palm touch during the pen stroke is ignored too.
  await pointer(page, [touch('pointerdown', 20, 20, 12), touch('pointermove', 21, 21, 12),
    pen('pointerdown', 4, 14), pen('pointermove', 8, 14), touch('pointerdown', 18, 21, 13), touch('pointermove', 22, 18, 13),
    pen('pointermove', 14, 14), pen('pointerup', 18, 14), touch('pointerup', 22, 18, 13), touch('pointerup', 21, 21, 12)]);
  await expect.poll(() => shapes(page)).toEqual(['line', 'line']);
  // Just after the pen lifts, a touch is still the hand.
  await pointer(page, [touch('pointerdown', 4, 18, 14), touch('pointermove', 12, 18, 14), touch('pointerup', 18, 18, 14)]);
  await page.waitForTimeout(900);
  await expect.poll(() => shapes(page)).toEqual(['line', 'line']);
  await pointer(page, [touch('pointerdown', 4, 18, 15), touch('pointermove', 12, 18, 15), touch('pointerup', 18, 18, 15)]);
  await expect.poll(() => shapes(page)).toEqual(['line', 'line', 'line']);
  expect(await surface(page).evaluate(element => getComputedStyle(element).touchAction)).toBe('none');
});

test('the palette opens Draw, and a narrow window stacks the canvas over the settings', async ({ page }) => {
  await page.goto(baseUrl);
  await button(page, 'Create project').click();
  await button(page, 'Add icon').click();
  await expect(button(page, 'Draw')).toBeEnabled();
  await page.keyboard.press('Control+k');
  const search = page.getByRole('combobox', { name: 'Search commands' });
  await search.fill('draw icon');
  await search.press('Enter');
  await expect(surface(page)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  const canvas = (await surface(page).boundingBox())!;
  expect(canvas.width).toBeGreaterThan(330);
  expect(canvas.width).toBeLessThanOrEqual(390);
  expect(Math.abs(canvas.width - canvas.height)).toBeLessThan(1);
  // The panel is a sheet on a narrow screen.
  await expect(page.locator('.draw-panel')).toBeHidden();
  await button(page, 'Pen settings').click();
  await expect(button(page, 'Close settings')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.draw-panel')).toBeHidden();
  await expect(button(page, 'Pen settings')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await stroke(page, roughCircle(12, 12, 7));
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
});

const tiles = (page: Page) => page.getByRole('toolbar', { name: 'Icons in this set' }).locator('button.draw-tile');
const tile = (page: Page, name: string) => tiles(page).and(page.getByRole('button', { name: new RegExp(`^${name}, \\d+ of \\d+`) }));
const heading = (page: Page, name: string) => page.getByRole('heading', { name: `Draw ${name}`, exact: true });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Start from a kit' });
const APP_BASICS = ['home', 'search', 'settings', 'user', 'bell', 'plus', 'close', 'menu', 'check', 'trash', 'edit', 'share'];
const tileNames = (page: Page): Promise<string[]> => page.locator('.draw-tile-name').allTextContents();

async function startKit(page: Page, kit: string): Promise<void> {
  await button(page, 'Start from a kit').click();
  await picker(page).getByRole('button', { name: new RegExp(`^${kit}`) }).click();
  await expect(picker(page)).toBeHidden();
}

test('a starter kit adds named empty tiles in one undo step; previous, next, shortcuts and arrow keys move between them', async ({ page }) => {
  await openDraw(page);
  await expect(tiles(page)).toHaveCount(1);
  await expect(button(page, 'Next icon')).toBeDisabled();
  await button(page, 'Start from a kit').click();
  await expect(picker(page)).toBeVisible();
  // Escape closes the picker and gives the focus back; Draw's own shortcuts stay quiet behind it.
  await page.keyboard.press('e');
  await expect(surface(page)).toHaveAttribute('data-tool', 'pen');
  await page.keyboard.press('Escape');
  await expect(picker(page)).toBeHidden();
  await expect(button(page, 'Start from a kit')).toBeFocused();

  // The untouched icon-1 gives way to the kit, and its first tile is opened.
  await startKit(page, 'App basics');
  await expect(heading(page, 'home')).toBeVisible();
  await expect.poll(() => tileNames(page)).toEqual(APP_BASICS);
  await expect(announcement(page)).toContainText('12 icons added from App basics. The empty icon-1 was replaced.');
  await expect(tile(page, 'home')).toHaveAttribute('aria-current', 'true');

  // One undo takes the whole kit back and stays on the screen; redo brings it back.
  await button(page, 'Undo').click();
  await expect(heading(page, 'icon-1')).toBeVisible();
  await expect.poll(() => tileNames(page)).toEqual(['icon-1']);
  await page.keyboard.press('Control+Shift+Z');
  await expect.poll(() => tileNames(page)).toEqual(APP_BASICS);

  // The same kit again adds nothing.
  await startKit(page, 'App basics');
  await expect(announcement(page)).toContainText('already has every icon');
  await expect(tiles(page)).toHaveCount(12);

  await tile(page, 'home').click();
  await button(page, 'Next icon').click();
  await expect(heading(page, 'search')).toBeVisible();
  await expect(announcement(page)).toHaveText('search, 2 of 12.');
  await button(page, 'Previous icon').click();
  await button(page, 'Previous icon').click();
  await expect(heading(page, 'share')).toBeVisible();
  // The strip scrolls to the current tile.
  await expect(tile(page, 'share')).toBeInViewport();
  await page.keyboard.press(']');
  await expect(heading(page, 'home')).toBeVisible();
  await page.keyboard.press('[');
  await expect(heading(page, 'share')).toBeVisible();

  // A toolbar: one tab stop, arrows move the focus, Enter opens.
  await expect(page.locator('.draw-tile[tabindex="0"]')).toHaveCount(1);
  await tile(page, 'share').focus();
  await page.keyboard.press('Home');
  await expect(tile(page, 'home')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(tile(page, 'settings')).toBeFocused();
  await expect(heading(page, 'share')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(heading(page, 'settings')).toBeVisible();
});

test('tiles and the preview follow each stroke; done marks are undoable, kept and shown in the Set overview; Export opens from Draw', async ({ page }) => {
  await openDraw(page);
  await startKit(page, 'App basics');
  const thumbnail = tile(page, 'home').locator('img');
  const large = page.locator('[data-surface="light"] .draw-sizes img[width="48"]');
  await expect(large).toHaveAttribute('src', /^data:image\/svg\+xml,/);
  const blank = await thumbnail.getAttribute('src');
  const blankPreview = await large.getAttribute('src');
  await stroke(page, roughCircle(12, 12, 7));
  await expect(thumbnail).not.toHaveAttribute('src', blank!);
  await expect(large).not.toHaveAttribute('src', blankPreview!);
  expect(decodeURIComponent((await large.getAttribute('src'))!)).toContain('<ellipse');
  for (const surfaceName of ['light', 'dark']) {
    for (const size of [16, 20, 24, 32, 48]) {
      const image = page.getByRole('img', { name: `home at ${size} px, ${surfaceName}`, exact: true });
      expect((await image.boundingBox())!.width).toBeCloseTo(size, 0);
    }
    await expect(page.getByRole('img', { name: `home in a toolbar, a list row and a tab bar, ${surfaceName}` })).toBeVisible();
  }
  // The neighbours in the set stand beside it in the sample toolbar.
  await expect(page.locator('[data-surface="light"] .draw-mock-tabs > span')).toHaveText(['share', 'home', 'search']);

  const done = button(page, 'Mark done');
  await expect(done).toHaveAttribute('aria-pressed', 'false');
  await done.click();
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await expect(tile(page, 'home')).toHaveAccessibleName('home, 1 of 12, done');
  await expect(page.locator('.draw-tile-done')).toHaveCount(1);
  await expect(page.getByText('1 of 12 done')).toBeVisible();
  await button(page, 'Undo').click();
  await expect(done).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.draw-tile-done')).toHaveCount(0);
  await button(page, 'Redo').click();
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press(']');
  await expect(done).toHaveAttribute('aria-pressed', 'false');

  // The editor's own Export dialog, over the Draw screen.
  await button(page, 'Export…').click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press(']');
  await expect(heading(page, 'search')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button(page, 'Export…')).toBeFocused();

  // Kept across a reload, and shown in the Set overview.
  await button(page, 'Done').click();
  await page.reload();
  await button(page, 'Set overview').click();
  await expect(page.getByRole('button', { name: 'Open home, done' })).toBeVisible();
  await expect(page.locator('.overview-count')).toContainText('12 icons');
  await expect(page.locator('.overview-count')).toContainText('1 done');
  await button(page, 'Return to editor').click();
  await button(page, 'Draw').click();
  await expect(tiles(page).first()).toHaveAccessibleName('home, 1 of 12, done');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`axe finds no WCAG 2.2 AA violation on the Draw screen, and its controls are 44 px (${scheme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript({ path: axePath });
    const axe = () => page.evaluate(async tags => {
      const api = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
      return (await api.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target.join(' ')) }));
    }, TAGS);
    await openDraw(page);
    expect(await axe(), 'empty Draw screen').toEqual([]);
    await stroke(page, roughCircle(12, 12, 7));
    await expect(button(page, 'Undo snap')).toBeVisible();
    await page.locator('.draw-panel input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: picture });
    await expect(page.locator('.draw-picture')).toHaveCount(1);
    expect(await axe(), 'with a shape, Undo snap and a picture').toEqual([]);
    await button(page, 'Clear all').click();
    expect(await axe(), 'Clear all confirmation').toEqual([]);
    await button(page, 'Keep').click();
    await button(page, 'Start from a kit').click();
    expect(await axe(), 'kit picker').toEqual([]);
    await picker(page).getByRole('button', { name: /^Commerce/ }).click();
    await expect(tiles(page)).toHaveCount(13);
    await button(page, 'Mark done').click();
    await expect(page.locator('.draw-tile-done')).toHaveCount(1);
    // The button fades to its pressed colours: audit the colours it ends with, not a frame on the way.
    await expect.poll(() => button(page, 'Mark done').evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await axe(), 'tiles with a done mark and the preview').toEqual([]);
    const small = await page.locator('.draw-screen').evaluate(screen => [...screen.querySelectorAll('button, select, label.file-pick, star-checkbox, input[type=range]')]
      .map(element => ({ name: element.textContent?.trim() || element.getAttribute('aria-label') || element.tagName, box: element.getBoundingClientRect() }))
      .filter(item => item.box.width > 0 && (item.box.width < 43.5 || item.box.height < 43.5)).map(item => `${item.name} ${item.box.width}x${item.box.height}`));
    expect(small).toEqual([]);
    await expect(page.getByText('Drawing needs a mouse, trackpad, finger or pen.')).toBeVisible();
  });
}

// Phones (ADR-037): preview only everywhere else, but the Draw screen works with a finger. Firefox has no mobile emulation.
for (const scheme of ['light', 'dark'] as const) {
  test(`a phone draws with a finger: a node is added, two fingers add nothing (${scheme} theme)`, async ({ browser, browserName }) => {
    test.skip(browserName === 'firefox', 'Playwright cannot emulate a phone in Firefox');
    const { defaultBrowserType, ...phone } = devices[browserName === 'webkit' ? 'iPhone 13' : 'Pixel 7'];
    void defaultBrowserType;
    const context = await browser.newContext({ ...phone, viewport: { width: 390, height: 844 }, colorScheme: scheme, serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.addInitScript(() => {
      const violations: string[] = [];
      (window as unknown as { __violations: string[] }).__violations = violations;
      document.addEventListener('securitypolicyviolation', event => { violations.push(event.violatedDirective); });
    });
    await page.addInitScript({ path: axePath });
    const noScroll = async (): Promise<void> => { expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390); };
    const smallButtons = async (): Promise<string[]> => page.locator('button:visible').evaluateAll(items => items
      .map(item => ({ name: item.getAttribute('aria-label') ?? item.textContent!.trim(), box: item.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 43.99 || box.height < 43.99).map(({ name }) => name));
    const axe = () => page.evaluate(async tags => {
      const api = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{ violations: { id: string }[] }> } }).axe;
      return (await api.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(item => item.id);
    }, TAGS);

    await page.goto(baseUrl);
    await expect(page.getByText('Mobile preview only')).toBeVisible();
    await button(page, 'Draw new icon').tap();
    await expect(surface(page)).toBeVisible();
    await expect(page.locator('.draw-content svg')).toHaveCount(1);
    expect((await surface(page).boundingBox())!.width).toBeGreaterThan(330);
    await expect(surface(page)).toHaveCSS('touch-action', 'none');
    await noScroll();

    const circle = roughCircle(12, 12, 7);
    await pointer(page, circle.map(([x, y], i) => ({ type: i === 0 ? 'pointerdown' : i === circle.length - 1 ? 'pointerup' : 'pointermove',
      pointerType: 'touch', id: 10, x, y })));
    await expect.poll(() => shapes(page)).toEqual(['ellipse']);

    // A second finger drops the stroke.
    await pointer(page, [{ type: 'pointerdown', pointerType: 'touch', id: 20, x: 4, y: 3 }, { type: 'pointermove', pointerType: 'touch', id: 20, x: 12, y: 3 },
      { type: 'pointerdown', pointerType: 'touch', id: 21, x: 18, y: 18, primary: false }, { type: 'pointermove', pointerType: 'touch', id: 20, x: 20, y: 3 },
      { type: 'pointerup', pointerType: 'touch', id: 21, x: 18, y: 18, primary: false }, { type: 'pointerup', pointerType: 'touch', id: 20, x: 20, y: 3 }]);
    // A real touch tap goes through the browser's own pointer events and adds a dot.
    const at = await toPage(page);
    await page.touchscreen.tap(...at(12, 12));
    await expect.poll(() => shapes(page)).toHaveLength(2);
    await noScroll();
    expect(await smallButtons()).toEqual([]);
    expect(await axe()).toEqual([]);

    await button(page, 'Pen settings').tap();
    await expect(page.getByRole('heading', { name: 'Pen', exact: true })).toBeVisible();
    await noScroll();
    expect(await smallButtons()).toEqual([]);
    expect(await axe()).toEqual([]);
    await button(page, 'Close settings').tap();

    // A starter kit: the strip scrolls sideways, the page does not, and Previous and Next are in reach.
    await expect(button(page, 'Export…')).toBeVisible();
    await button(page, 'Start from a kit').tap();
    await noScroll();
    expect(await smallButtons()).toEqual([]);
    expect(await axe()).toEqual([]);
    await picker(page).getByRole('button', { name: /^Media/ }).tap();
    await expect(tiles(page)).toHaveCount(13);
    await expect(heading(page, 'play')).toBeVisible();
    const strip = page.locator('.draw-strip');
    expect(await strip.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(100);
    await noScroll();
    await button(page, 'Next icon').tap();
    await expect(heading(page, 'pause')).toBeVisible();
    await button(page, 'Mark done').tap();
    await expect(tile(page, 'pause')).toHaveAccessibleName('pause, 3 of 13, done');
    await button(page, 'Previous icon').tap();
    await button(page, 'Previous icon').tap();
    await expect(heading(page, 'icon-1')).toBeVisible();
    await expect(tile(page, 'icon-1')).toBeInViewport();
    for (const name of ['Previous icon', 'Next icon', 'Mark done']) await expect(button(page, name)).toBeInViewport();
    expect(await smallButtons()).toEqual([]);
    expect(await axe()).toEqual([]);
    await noScroll();

    // Back in the editor the phone is preview only again, and the drawing is there.
    await button(page, 'Done').tap();
    await expect(page.locator('.layer')).toHaveCount(2);
    await expect(button(page, 'Add rectangle')).toBeDisabled();
    await expect(button(page, 'Add icon')).toBeDisabled();
    await expect(button(page, 'Draw')).toBeEnabled();
    await noScroll();
    await button(page, 'Draw').tap();
    await expect.poll(() => shapes(page)).toHaveLength(2);
    await button(page, 'Done').tap();
    await button(page, 'Commands').tap();
    await page.getByRole('combobox', { name: 'Search commands' }).fill('draw a new');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Draw icon-2' })).toBeVisible();

    expect(await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)).toEqual([]);
    expect(errors).toEqual([]);
    await context.close();
  });
}
