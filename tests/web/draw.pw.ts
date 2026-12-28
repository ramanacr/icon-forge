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

    // The D4 tools, each with its own options, and a selection with the stroke controls.
    await stroke(page, roughCircle(9, 12, 5));
    for (const name of ['Curvature pen', 'Smooth brush', 'Select', 'Shape builder']) {
      await button(page, name).click();
      await expect(options(page)).toBeVisible();
      if (name === 'Select') { await button(page, 'Next shape').click(); await expect(options(page).getByLabel('Stroke width')).toBeVisible(); }
      await expect.poll(() => button(page, name).evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
      expect(await axe(), name).toEqual([]);
      const tiny = await page.locator('.draw-screen').evaluate(screen => [...screen.querySelectorAll('button, select')]
        .map(element => ({ name: element.textContent?.trim() || element.getAttribute('aria-label') || element.tagName, box: element.getBoundingClientRect() }))
        .filter(item => item.box.width > 0 && (item.box.width < 43.5 || item.box.height < 43.5)).map(item => `${item.name} ${item.box.width}x${item.box.height}`));
      expect(tiny, name).toEqual([]);
    }
  });
}

// ------------------------------------------------------------------------------------------------- D4: smooth drawing tools

const options = (page: Page) => page.locator('[data-draw-smooth]');
const pathData = (page: Page): Promise<string[]> => page.locator('.draw-content path[data-node-id]').evaluateAll(items => items.map(item => item.getAttribute('d')!));

async function chooseTool(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await expect(options(page)).toBeVisible();
}

async function clickAt(page: Page, x: number, y: number): Promise<void> {
  const at = await toPage(page);
  await page.mouse.click(...at(x, y));
}

test('curvature pen: clicked points become one curve through them; Enter, double-click or the first point finish it, Esc cancels', async ({ page }) => {
  await openDraw(page);
  await chooseTool(page, 'c');
  await expect(button(page, 'Curvature pen')).toHaveAttribute('aria-pressed', 'true');
  for (const [x, y] of [[4, 12], [8, 6], [16, 6], [20, 12]] as const) await clickAt(page, x, y);
  await expect(page.locator('.draw-point')).toHaveCount(4);
  await expect(page.locator('.draw-curve')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect.poll(() => shapes(page)).toEqual(['path']);
  await expect(announcement(page)).toContainText('Curve added.');
  await expect(page.locator('.draw-point')).toHaveCount(0);
  const [curve] = await pathData(page);
  expect(curve!.match(/C/g)).toHaveLength(3);
  expect(curve).toMatch(/^M4 12C.* 8 6C.* 16 6C.* 20 12$/);
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual([]);

  // Alt-click is a corner: both sides of it are straight.
  await chooseTool(page, 'c');
  await clickAt(page, 4, 18);
  await page.keyboard.down('Alt'); await clickAt(page, 12, 6); await page.keyboard.up('Alt');
  await clickAt(page, 20, 18);
  await button(page, 'Finish').click();
  await expect.poll(async () => (await pathData(page))[0]).toBe('M4 18L12 6L20 18');

  // Clicking the first point closes; a double-click finishes an open one.
  for (const [x, y] of [[6, 4], [10, 4], [10, 8], [6, 4]] as const) await clickAt(page, x, y);
  await expect.poll(() => shapes(page)).toEqual(['path', 'path']);
  expect((await pathData(page))[1]).toMatch(/Z$/);
  await clickAt(page, 14, 20);
  const at = await toPage(page);
  await page.mouse.dblclick(...at(20, 22));
  await expect.poll(() => shapes(page)).toEqual(['path', 'path', 'path']);

  // Esc cancels, Backspace removes the last point, and a curve in progress is kept when the tool changes.
  await clickAt(page, 2, 2); await clickAt(page, 4, 4);
  await page.keyboard.press('Escape');
  await expect(page.locator('.draw-point')).toHaveCount(0);
  await clickAt(page, 2, 20); await clickAt(page, 4, 22); await clickAt(page, 8, 22);
  await page.keyboard.press('Backspace');
  await expect(page.locator('.draw-point')).toHaveCount(2);
  await page.keyboard.press('b');
  await expect.poll(() => shapes(page)).toHaveLength(4);
  await expect(options(page)).toHaveCount(0);
});

test('symmetry mirrors pen strokes and curves; each drawing with its mirror images is one undo step', async ({ page }) => {
  await openDraw(page);
  await page.getByLabel('Symmetry').selectOption('vertical');
  await expect(page.locator('.draw-axis')).toHaveCount(1);
  await stroke(page, roughLine(3, 5, 9, 17));
  await expect.poll(() => shapes(page)).toEqual(['line', 'line']);
  await expect(announcement(page)).toContainText('Mirrored: 2 shapes.');
  const ends = () => page.locator('.draw-content line').evaluateAll(items => items.map(item => [Number(item.getAttribute('x1')), Number(item.getAttribute('x2'))]));
  const [left, right] = await ends();
  expect(right).toEqual([24 - left![0]!, 24 - left![1]!]);
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual([]);

  // Undo snap swaps both halves for the freehand strokes.
  await stroke(page, roughCircle(6, 8, 3));
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'ellipse']);
  await button(page, 'Undo snap').click();
  await expect.poll(() => shapes(page)).toEqual(['path', 'path']);
  await button(page, 'Undo').click();
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual([]);

  // Y cycles to top and bottom, then both; a shape across the centre is not doubled.
  await page.keyboard.press('y');
  await expect(page.getByLabel('Symmetry')).toHaveValue('horizontal');
  await page.keyboard.press('y');
  await expect(page.locator('.draw-axis')).toHaveCount(2);
  await stroke(page, roughCircle(12, 12, 6));
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
  await chooseTool(page, 'c');
  await clickAt(page, 3, 3); await clickAt(page, 6, 5); await clickAt(page, 9, 3);
  await page.keyboard.press('Enter');
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'path', 'path', 'path', 'path']);
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse']);
  await page.getByLabel('Symmetry').selectOption('none');
});

test('smooth brush: a drag over a freehand line relaxes it there, as one undo step', async ({ page }) => {
  await openDraw(page);
  await page.getByRole('checkbox', { name: 'Straighten lines' }).click();
  await page.getByRole('checkbox', { name: 'Recognise shapes' }).click();
  await page.getByLabel('Smoothing').selectOption('0');
  await stroke(page, Array.from({ length: 33 }, (_, i): [number, number] => [4 + i / 2, i % 4 === 2 ? 10.5 : i % 4 === 0 ? 13.5 : 12]));
  await expect.poll(() => shapes(page)).toEqual(['path']);
  const [before] = await pathData(page);
  await chooseTool(page, 's');
  await page.getByLabel('Brush size').selectOption('2');
  await stroke(page, [[6, 12], [10, 12], [14, 12], [18, 12]]);
  await expect(announcement(page)).toContainText('Smoothed.');
  await expect.poll(async () => (await pathData(page))[0]).not.toBe(before);
  // The ends stay where they were.
  const [after] = await pathData(page);
  expect(after!.split(/[CL]/)[0]).toBe(before!.split(/[CL]/)[0]);
  await button(page, 'Undo').click();
  await expect.poll(async () => (await pathData(page))[0]).toBe(before);
  await stroke(page, [[2, 22], [4, 22]]);
  await expect(announcement(page)).toContainText('Nothing to smooth there.');
});

test('select: change a stroke’s width and ends, match the set again, outline it and delete it, each one undo step', async ({ page }) => {
  await openDraw(page);
  await stroke(page, roughLine(4, 12, 20, 12));
  await expect.poll(() => shapes(page)).toEqual(['line']);
  const line = page.locator('.draw-content line');
  await chooseTool(page, 'v');
  await clickAt(page, 12, 12);
  await expect(options(page)).toContainText('1 selected');
  await expect(line).toHaveAttribute('data-selected', '');
  await options(page).getByLabel('Stroke width').selectOption('3.5');
  await expect(line).toHaveAttribute('stroke-width', '3.5');
  await options(page).getByLabel('Stroke ends').selectOption('square');
  await expect(line).toHaveAttribute('stroke-linecap', 'square');
  await button(page, 'Match set style').click();
  await expect(line).toHaveAttribute('stroke-width', '1.75');
  await expect(line).toHaveAttribute('stroke-linecap', 'round');
  await button(page, 'Undo').click();
  await expect(line).toHaveAttribute('stroke-width', '3.5');

  await button(page, 'Outline stroke').click();
  await expect.poll(() => shapes(page)).toEqual(['path']);
  const outline = page.locator('.draw-content path[data-node-id]');
  await expect(outline).not.toHaveAttribute('fill', 'none');
  expect(await outline.getAttribute('stroke') ?? 'none').toBe('none');
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['line']);

  await button(page, 'Next shape').click();
  await page.keyboard.press('Delete');
  await expect.poll(() => shapes(page)).toEqual([]);
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['line']);
});

test('shape builder: dragging across regions merges them, Alt-drag removes them, each one undo step', async ({ page }) => {
  await openDraw(page);
  await stroke(page, roughCircle(9, 12, 6));
  await stroke(page, roughCircle(15, 12, 6));
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'ellipse']);
  await chooseTool(page, 'm');
  await expect(options(page)).toHaveAttribute('data-regions', '3');
  await expect(page.locator('.draw-region')).toHaveCount(3);
  await stroke(page, [[5, 12], [9, 12], [12, 12], [15, 12], [19, 12]]);
  await expect.poll(() => shapes(page)).toEqual(['path']);
  await expect(announcement(page)).toContainText('Merged 3 regions.');
  // The merged shape keeps the set's stroke.
  await expect(page.locator('.draw-content path[data-node-id]')).toHaveAttribute('stroke-width', '1.75');
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'ellipse']);

  await expect(options(page)).toHaveAttribute('data-regions', '3');
  await page.keyboard.down('Alt');
  await stroke(page, [[12, 11], [12, 13]]);
  await page.keyboard.up('Alt');
  await expect.poll(() => shapes(page)).toEqual(['path', 'path']);
  await expect(announcement(page)).toContainText('Removed 1 region.');
  await button(page, 'Undo').click();
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'ellipse']);
  await expect(options(page)).toHaveAttribute('data-regions', '3');
  await button(page, 'Merge all').click();
  await expect.poll(() => shapes(page)).toEqual(['path']);
});

// The same tools with a finger (ADR-037): no keyboard, no Alt, 44 px targets and no sideways scrolling.
test('a phone uses the smooth drawing tools', async ({ browser, browserName }) => {
  test.skip(browserName === 'firefox', 'Playwright cannot emulate a phone in Firefox');
  const { defaultBrowserType, ...phone } = devices[browserName === 'webkit' ? 'iPhone 13' : 'Pixel 7'];
  void defaultBrowserType;
  const context = await browser.newContext({ ...phone, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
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
  const audit = async (name: string): Promise<void> => {
    // Pressed buttons animate: measure and audit what they end with, not a frame on the way.
    await expect.poll(() => page.evaluate(() => document.getAnimations().length), name).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(390);
    expect(await page.locator('.draw-screen button:visible, .draw-screen select:visible').evaluateAll(items => items
      .map(item => ({ name: item.getAttribute('aria-label') ?? item.textContent!.trim(), box: item.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 43.5 || box.height < 43.5).map(item => item.name)), name).toEqual([]);
    expect(await page.evaluate(async tags => {
      const api = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{ violations: { id: string }[] }> } }).axe;
      return (await api.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(item => item.id);
    }, TAGS), name).toEqual([]);
  };
  const tapAt = async (x: number, y: number): Promise<void> => { const at = await toPage(page); await page.touchscreen.tap(...at(x, y)); };
  const touchDrag = (points: [number, number][], id: number) => pointer(page, points.map(([x, y], i) => ({ pointerType: 'touch' as const, id, x, y,
    type: i === 0 ? 'pointerdown' as const : i === points.length - 1 ? 'pointerup' as const : 'pointermove' as const })));

  await page.goto(baseUrl);
  await button(page, 'Draw new icon').tap();
  await expect(surface(page)).toBeVisible();

  await button(page, 'Curvature pen').tap();
  await expect(options(page)).toBeVisible();
  await surface(page).scrollIntoViewIfNeeded();
  await tapAt(4, 18); await tapAt(10, 6);
  // A long press is a corner.
  await pointer(page, [{ type: 'pointerdown', pointerType: 'touch', id: 31, x: 16, y: 14 }]);
  await page.waitForTimeout(700);
  await pointer(page, [{ type: 'pointerup', pointerType: 'touch', id: 31, x: 16, y: 14 }]);
  await expect(announcement(page)).toContainText('Corner point 3 placed.');
  await tapAt(20, 18);
  await audit('curvature pen');
  await button(page, 'Finish').tap();
  await expect.poll(() => shapes(page)).toEqual(['path']);

  await button(page, 'Smooth brush').tap();
  await audit('smooth brush');
  await surface(page).scrollIntoViewIfNeeded();
  const before = await pathData(page);
  await touchDrag([[13, 11], [16, 14], [18, 16]], 32);
  await expect.poll(() => pathData(page)).not.toEqual(before);

  await button(page, 'Select').tap();
  await button(page, 'Next shape').tap();
  await options(page).getByLabel('Stroke ends').selectOption('butt');
  await expect(page.locator('.draw-content path[data-node-id]')).toHaveAttribute('stroke-linecap', 'butt');
  await audit('select');
  await button(page, 'Delete shapes').tap();
  await expect.poll(() => shapes(page)).toEqual([]);

  await button(page, 'Pen').tap();
  await page.getByLabel('Symmetry').selectOption('vertical');
  await surface(page).scrollIntoViewIfNeeded();
  await touchDrag(roughCircle(9, 12, 6), 33);
  await expect.poll(() => shapes(page)).toEqual(['ellipse', 'ellipse']);
  await button(page, 'Shape builder').tap();
  await expect(options(page)).toHaveAttribute('data-regions', '3');
  await audit('shape builder');
  await surface(page).scrollIntoViewIfNeeded();
  await touchDrag([[5, 12], [9, 12], [12, 12], [15, 12], [19, 12]], 34);
  await expect.poll(() => shapes(page)).toEqual(['path']);

  expect(await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)).toEqual([]);
  expect(errors).toEqual([]);
  await context.close();
});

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
