import type { Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';
import { BUDGET, gate } from '../performance/budgets.js';
import { unzipSync } from 'fflate';
import { ProjectDispatcher } from '@iconforge/application';
import { canonicalJson, type ProjectV1 } from '@iconforge/project-model';
import { evaluateIconRules } from '@iconforge/rules';
import { compileProfile, compileSpriteProfile, compileSvgProfile } from '@iconforge/compiler-core';
import { decodePng } from '@iconforge/export-raster/png';
import { decodeIco } from '@iconforge/export-ico';
import { DEFAULT_ADVANCED, scopeForExport } from '../../apps/web/src/export-wizard.js';
import { nodeRasterizer } from '../fixtures/compiler/node-rasterizer.js';
import { decodeProjectArchive, encodeProjectArchive, type SavedProject } from '@iconforge/persistence';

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

test('M1 browser workflow creates, edits, undoes, exports, and reloads an icon', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  await page.locator('svg [data-node-id]').click();
  await page.getByRole('button', { name: 'Move right' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).not.toHaveAttribute('transform');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('icon-1.svg');
  const downloaded = await readFile(await download.path()!);
  expect(downloaded.toString('utf8')).toContain('matrix(1 0 0 1 1 0)');
  const saved = await page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction('projects', 'readonly');
    const get = transaction.objectStore('projects').get(id);
    const row = await new Promise<unknown>((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    db.close();
    return row;
  }) as SavedProject;
  const replayed = ProjectDispatcher.replay(saved.snapshot, saved.journal);
  const expected = compileSvgProfile(replayed.project!, 'web-svg').artifacts['icon-1.svg'];
  expect(downloaded.equals(Buffer.from(expected!))).toBe(true);
  await page.reload();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
  await expect(page.getByText('Saved in browser only')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Phase 2 browser imports an SVG file, retains its original, and rejects unsafe SVG', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const input = page.getByLabel('Import SVG');
  await expect(input).toBeEnabled();
  const original = Buffer.from('<svg viewBox="0 0 24 24"><path d="M1 1 L4 1 L4 4 Z"/></svg>');
  await input.setInputFiles({ name: 'triangle.svg', mimeType: 'image/svg+xml', buffer: original });
  await expect(page.getByRole('button', { name: 'triangle' })).toBeVisible();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'triangle' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const archive = await decodeProjectArchive(await readFile((await (await downloadPromise).path())!));
  expect(archive.project.icons[0]?.name).toBe('triangle');
  expect(Object.values(archive.attachments)).toHaveLength(1);
  expect(Buffer.from(Object.values(archive.attachments)[0]!)).toEqual(original);
  await page.reload();
  await expect(page.getByRole('button', { name: 'triangle' })).toBeVisible();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  await input.setInputFiles({ name: 'arc.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg viewBox="0 0 24 24"><path d="M2 2 A4 4 0 0 1 8 8"/></svg>') });
  await expect(page.getByText('SVG arcs were converted to cubic segments')).toBeVisible();
  await input.setInputFiles({ name: 'unsafe.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg viewBox="0 0 24 24"><script/></svg>') });
  await expect(page.getByRole('alert')).toContainText('Scripts are never imported. Remove the <script> element.');
  await expect(page.getByRole('button', { name: 'unsafe' })).toHaveCount(0);
  // A paint reference to something that is not a gradient names the value class and the safe id, never other values.
  await input.setInputFiles({ name: 'pointer.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n<rect id="box" width="2" height="2" fill="#c0ffee"/>\n'
    + '<rect width="20" height="20" stroke="url(#box)"/></svg>') });
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The "stroke" attribute on <rect> is allowed, but its value stroke="url(#box)" points to a <rect>, not a gradient');
  await expect(alert).toContainText('(line 3, column 1)');
  await expect(alert).not.toContainText('#c0ffee');
  await expect(page.getByRole('button', { name: 'pointer' })).toHaveCount(0);
});

test('ADR-028 picker converts a gradient to a flat colour, says so, keeps the original and undoes in one step', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const input = page.getByLabel('Import SVG');
  await expect(input).toBeEnabled();
  const original = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n<defs><linearGradient id="logo">'
    + '<stop offset="0" stop-color="color(srgb-linear .863 .072 .054)"/><stop offset="1" stop-color="color(srgb-linear .956 .468 .082)"/>'
    + '</linearGradient></defs>\n<path d="M2 2 H22 V22 Z" fill="url(#logo)"/>\n<path d="M2 4 H12 V12 Z" fill="url(#logo)" pointer-events="none"/></svg>');
  await input.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: original });
  await expect(page.getByRole('button', { name: 'logo', exact: true })).toBeVisible();
  const notice = page.getByRole('status').filter({ hasText: 'Gradient replaced' });
  await expect(notice).toContainText('Gradient replaced with flat colour #F58E4A on 2 paths (lines 3, 4): icons use flat colours. '
    + 'The original file is kept in the project.');
  await expect(notice).toContainText('Removed the "pointer-events" attribute from 1 path (line 4)');
  await expect(page.locator('svg path[data-node-id]').first()).toHaveAttribute('fill', /#f58e4a/i);
  const dismiss = page.getByRole('button', { name: 'Dismiss rule.import-converted' }).first();
  await expect(page.getByText('Imported icon converted from gradient').first()).toBeVisible();
  expect((await axeViolations(page))).toEqual([]);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const archive = await decodeProjectArchive(await readFile((await (await downloadPromise).path())!));
  const record = archive.project.provenance[0]!;
  expect(record.conversions).toEqual(['import.converted.gradient-to-flat']);
  expect(Buffer.from(archive.attachments[`originals/${record.originalSha256}.svg`]!)).toEqual(original);
  // Dismissing the finding is its own undoable edit.
  await dismiss.click();
  await expect(page.getByText('Imported icon converted from gradient')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('Imported icon converted from gradient').first()).toBeVisible();
  // The import itself is one command: one more Undo removes the icon.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'logo', exact: true })).toHaveCount(0);
});

test('WU-12 browser flattens a simple clip path and rejects an unsupported clip atomically', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const input = page.getByLabel('Import SVG');
  await expect(input).toBeEnabled();
  await input.setInputFiles({ name: 'clipped.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><clipPath id="c"><circle cx="12" cy="12" r="9"/></clipPath>'
    + '<rect x="2" y="2" width="20" height="12" clip-path="url(#c)"/></svg>') });
  await expect(page.getByRole('button', { name: 'clipped' })).toBeVisible();
  await expect(page.getByText('Clip paths were flattened into the clipped shapes by Boolean intersection')).toBeVisible();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  // The first clipped shape is supported, the stroked one is not: nothing from this file may be committed.
  await input.setInputFiles({ name: 'partial.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><clipPath id="c"><rect width="12" height="24"/></clipPath>'
    + '<rect width="20" height="20" clip-path="url(#c)"/>'
    + '<circle cx="12" cy="12" r="6" fill="none" stroke="#000" clip-path="url(#c)"/></svg>') });
  await expect(page.getByRole('alert')).toContainText('This clip path is not supported');
  await expect(page.getByRole('button', { name: 'partial' })).toHaveCount(0);
  await page.getByRole('button', { name: 'clipped' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
});

test('Phase 2 imported primitives and arc paths retain their raster silhouette', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g transform="translate(2 1)" fill="#123456">'
    + '<rect x="1" y="2" width="4" height="6" rx="1"/>'
    + '<path d="M8 4 A4 4 0 0 1 16 4 L16 10 Z"/></g></svg>';
  const input = page.getByLabel('Import SVG');
  await expect(input).toBeEnabled();
  await input.setInputFiles({ name: 'fidelity.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from(source) });
  await expect(page.getByRole('button', { name: 'fidelity' })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const exported = await readFile((await (await downloadPromise).path())!, 'utf8');
  const iou = await page.evaluate(async ({ source, exported }) => {
    const pixels = async (svg: string): Promise<Uint8ClampedArray> => {
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        // 768 px (32x): measures geometric fidelity. At 192 px the alpha>=128 threshold turns engine-specific
        // edge antialiasing into 0.4-0.8 % IoU noise (WebKit 0.994 at 192 px, 0.999 at 768 px; Firefox 1.0).
        canvas.width = canvas.height = 768;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0, 768, 768);
        return context.getImageData(0, 0, 768, 768).data;
      } finally { URL.revokeObjectURL(url); }
    };
    const a = await pixels(source);
    const b = await pixels(exported);
    let intersection = 0;
    let union = 0;
    for (let index = 3; index < a.length; index += 4) {
      const sourceFilled = a[index]! >= 128;
      const outputFilled = b[index]! >= 128;
      if (sourceFilled && outputFilled) intersection++;
      if (sourceFilled || outputFilled) union++;
    }
    return intersection / union;
  }, { source, exported });
  expect(iou).toBeGreaterThanOrEqual(0.995);
});

test('Phase 2 browser normalizes safe styles, named and functional paint, and px viewport', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const input = page.getByLabel('Import SVG');
  await expect(input).toBeEnabled();
  await input.setInputFiles({ name: 'styled.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg width="24px" height="24px"><rect width="8" height="8" style="fill: red; stroke: blue; stroke-width: 1"/><circle cx="50%" cy="50%" r="12.5%" fill="hsl(120 100% 25% / 50%)" fill-opacity="0.5"/></svg>') });
  await expect(page.getByRole('button', { name: 'styled' })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const exported = await readFile((await (await downloadPromise).path())!, 'utf8');
  expect(exported).toContain('viewBox="0 0 24 24"');
  expect(exported).toContain('fill="#ff0000"');
  expect(exported).toContain('stroke="#0000ff"');
  expect(exported).toContain('#00800040');
  expect(exported).toContain('cx="12" cy="12" rx="3" ry="3"');
});

test('M1 explains a missing required browser capability before enabling edits', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  });
  await page.goto(baseUrl);
  await expect(page.getByRole('alert')).toContainText('Web Locks');
  await expect(page.getByRole('button', { name: 'Create project' })).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('iconforge:last-project'))).toBeNull();
});

test('M1 reports module worker startup failure without opening storage', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Worker', { value: class { constructor() { throw new Error('blocked'); } }, configurable: true });
  });
  await page.goto(baseUrl);
  await expect(page.getByRole('alert')).toContainText('module Web Workers');
  await expect(page.getByRole('button', { name: 'Create project' })).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('iconforge:last-project'))).toBeNull();
});

test('M1 warns on best-effort storage and downloads a project backup', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'storage', { configurable: true, value: {
      persisted: async () => false, persist: async () => false,
    } });
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.getByText('Browser storage may be cleared')).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Untitled project.iconproj');
  const archive = await decodeProjectArchive(await readFile((await download.path())!));
  expect(archive.project.icons[0]?.nodes).toHaveLength(1);
  await page.reload();
  await expect(page.getByText('Browser storage may be cleared')).toBeVisible();
});

test('M2 Save falls back to a project download and Ctrl+S saves the latest revision', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  let downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save project' }).click();
  let archive = await decodeProjectArchive(await readFile((await (await downloadPromise).path())!));
  expect(archive.project.icons).toHaveLength(1);
  await expect(page.locator('.status')).toHaveText('Saved to file');

  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  downloadPromise = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  archive = await decodeProjectArchive(await readFile((await (await downloadPromise).path())!));
  expect(archive.project.icons).toHaveLength(2);
  await expect(page.locator('.status')).toHaveText('Saved to file');
});

test('M2 native Save reuses its handle after the first picker choice', async ({ page }) => {
  await page.addInitScript(() => {
    const state = { pickerCalls: 0, saves: [] as number[][] };
    (window as typeof window & { __saveTest?: typeof state }).__saveTest = state;
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async () => {
      state.pickerCalls++;
      return { createWritable: async () => ({
        write: async (bytes: Uint8Array) => { state.saves.push(Array.from(bytes)); },
        close: async () => {},
      }) };
    } });
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('.status')).toHaveText('Saved to file');
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.status')).toHaveText('Saved to file');
  const state = await page.evaluate(() => (window as typeof window & {
    __saveTest: { pickerCalls: number; saves: number[][] } }).__saveTest);
  expect(state.pickerCalls).toBe(1);
  expect(state.saves).toHaveLength(2);
  expect((await decodeProjectArchive(Uint8Array.from(state.saves[1]!))).project.icons).toHaveLength(2);
});

test('M2 cancelling the Save picker leaves the project and status intact', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true,
      value: async () => { await new Promise(resolve => setTimeout(resolve, 500)); throw new DOMException('Cancelled', 'AbortError'); } });
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByRole('button', { name: 'Save project' })).toBeEnabled();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('M2 reminds after 30 minutes of browser-only changes and clears after file save', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Save project' })).toBeEnabled();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  const reminder = page.getByText('Save a project file to back up recent changes');
  await expect(reminder).toHaveCount(0);
  await page.clock.fastForward(30 * 60 * 1000);
  await expect(reminder).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save project' }).click();
  await downloadPromise;
  await expect(reminder).toHaveCount(0);
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  await page.clock.fastForward(30 * 60 * 1000);
  await expect(reminder).toBeVisible();
});

test('M1 restores a downloaded project with its original SVG and rejects damaged archives', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const original = Buffer.from('<svg viewBox="0 0 24 24"><rect width="8" height="8"/></svg>');
  const importInput = page.getByLabel('Import SVG');
  await expect(importInput).toBeEnabled();
  await importInput.setInputFiles({ name: 'restored.svg', mimeType: 'image/svg+xml', buffer: original });
  await expect(page.getByRole('button', { name: 'restored' })).toBeVisible();
  let downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const sourceBytes = await readFile((await (await downloadPromise).path())!);
  const source = await decodeProjectArchive(sourceBytes);

  await page.getByLabel('Open project file').setInputFiles({ name: 'restore.iconproj',
    mimeType: 'application/zip', buffer: sourceBytes });
  await expect(page.getByRole('button', { name: 'restored' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'the file opened as a copy' })).toBeVisible();
  downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const restored = await decodeProjectArchive(await readFile((await (await downloadPromise).path())!));
  expect(restored.project.id).not.toBe(source.project.id);
  expect(restored.project.icons).toEqual(source.project.icons);
  expect(restored.attachments).toEqual(source.attachments);

  await page.getByLabel('Open project file').setInputFiles({ name: 'damaged.iconproj',
    mimeType: 'application/zip', buffer: sourceBytes.subarray(0, 20) });
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('iconforge:last-project'))).toBe(restored.project.id);
  await page.reload();
  await expect(page.getByRole('button', { name: 'restored' })).toBeVisible();
  const freshId = '0198e09b-a810-7000-8000-000000009999';
  const freshBytes = await encodeProjectArchive({ ...source.project, id: freshId }, source.attachments);
  await page.getByLabel('Open project file').setInputFiles({ name: 'fresh.iconproj',
    mimeType: 'application/zip', buffer: Buffer.from(freshBytes) });
  await expect(page.getByRole('status').filter({ hasText: 'Restored from project file' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('iconforge:last-project'))).toBe(freshId);
});

test('M2 browser downloads a sprite archive matching the pure compiler', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  const projectDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const project = (await decodeProjectArchive(await readFile((await (await projectDownload).path())!))).project;
  const expected = compileSpriteProfile(project, 'web-sprite');
  const spriteDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download sprite' }).click();
  const archive = unzipSync(await readFile((await (await spriteDownload).path())!));
  expect(Object.keys(archive).sort()).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'manifest.json', 'sprite.svg', 'usage.html']);
  expect(archive['sprite.svg']).toEqual(expected.artifacts['sprite.svg']);
  expect(archive['usage.html']).toEqual(expected.artifacts['usage.html']);
  expect(archive['manifest.json']).toEqual(expected.manifestBytes);
});

test('M2 set overview previews and filters icons without changing the project', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  let downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const before = (await decodeProjectArchive(await readFile((await (await downloadPromise).path())!))).project;

  await page.getByRole('button', { name: 'Set overview' }).click();
  const overview = page.getByRole('region', { name: 'Set overview' });
  await expect(overview.getByRole('img', { name: 'icon-1 preview' })).toHaveAttribute('src', /^data:image\/svg\+xml,/);
  await expect.poll(() => overview.getByRole('img', { name: 'icon-1 preview' })
    .evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(overview.getByRole('img', { name: 'icon-2 preview' })).toBeVisible();
  await overview.getByRole('searchbox', { name: 'Find icons' }).fill('icon-2');
  await expect(overview.getByRole('img')).toHaveCount(1);
  await overview.getByRole('button', { name: 'Open icon-2' }).click();
  await expect(page.getByRole('button', { name: 'Set overview' })).toBeVisible();
  await expect(page.locator('.canvas svg ellipse[data-node-id]')).toBeVisible();

  downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const after = (await decodeProjectArchive(await readFile((await (await downloadPromise).path())!))).project;
  expect(after).toEqual(before);

  const fixtureId = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
  const templateIcon = before.icons[0]!;
  const many = { ...before, icons: Array.from({ length: 25 }, (_, index) => ({ ...templateIcon,
    id: fixtureId(100 + index), name: `sample-${String(index + 1).padStart(2, '0')}`,
    nodes: templateIcon.nodes.map((node, nodeIndex) => ({ ...node, id: fixtureId(200 + index * 10 + nodeIndex) })),
  })) };
  await page.getByLabel('Open project file').setInputFiles({ name: 'many.iconproj',
    mimeType: 'application/zip', buffer: Buffer.from(await encodeProjectArchive(many)) });
  await expect(page.getByRole('button', { name: 'sample-25' })).toBeVisible();
  await page.getByRole('button', { name: 'Set overview' }).click();
  await overview.getByRole('searchbox', { name: 'Find icons' }).fill('');
  await expect(overview.getByRole('status').first()).toContainText('25 icons');
  await overview.getByRole('group', { name: 'Icon grid' }).evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(overview.getByRole('img', { name: 'sample-25 preview' })).toBeVisible();
});

test('WU-17 set overview virtualizes 500 icons and keeps live thumbnails under 300', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const base = (await decodeProjectArchive(await readFile((await (await downloadPromise).path())!))).project;
  const fixtureId = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
  const template = base.icons[0]!;
  const many = { ...base, icons: Array.from({ length: 500 }, (_, index) => ({ ...template,
    id: fixtureId(1000 + index), name: `icon-${String(index + 1).padStart(3, '0')}`,
    nodes: template.nodes.map((node, nodeIndex) => ({ ...node, id: fixtureId(5000 + index * 4 + nodeIndex),
      ...(index === 499 && 'stroke' in node && node.stroke ? { stroke: { ...node.stroke, width: 3 } } : {}) })),
  })) };
  await page.getByLabel('Open project file').setInputFiles({ name: 'five-hundred.iconproj',
    mimeType: 'application/zip', buffer: Buffer.from(await encodeProjectArchive(many)) });
  await expect(page.locator('.status')).toHaveText(/Saved|Opened as a copy/);
  await page.getByRole('button', { name: 'Set overview' }).click();
  const overview = page.getByRole('region', { name: 'Set overview' });
  await expect(overview.getByRole('status').first()).toContainText('500 icons, 1 with warnings');
  const rendered = await overview.getByRole('img').count();
  expect(rendered).toBeGreaterThan(0);
  expect(rendered).toBeLessThanOrEqual(300);
  const viewport = overview.getByRole('group', { name: 'Icon grid' });
  await viewport.focus();
  await page.keyboard.press('End');
  await expect(overview.getByRole('button', { name: /Open icon-500/ })).toContainText('1 stroke width differs');
  expect(await overview.getByRole('img').count()).toBeLessThanOrEqual(300);
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{
      violations: { id: string }[] }> } }).axe;
    return (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations.map(v => v.id);
  });
  expect(violations).toEqual([]);
  await overview.getByRole('searchbox', { name: 'Find icons' }).fill('icon-250');
  await expect(overview.getByRole('img')).toHaveCount(1);
});

test('M2 set overview warns about stroke widths that differ from the set policy', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('2.5');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('stroke-width', '2.5');

  await page.getByRole('button', { name: 'Set overview' }).click();
  const overview = page.getByRole('region', { name: 'Set overview' });
  await expect(overview.getByRole('button', { name: /Open icon-1/ }))
    .toContainText('1 stroke width differs from set width 1.75');
  await page.getByRole('button', { name: 'Return to editor' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('stroke-width', '1.75');
  await page.getByRole('button', { name: 'Set overview' }).click();
  await expect(overview.getByRole('button', { name: /Open icon-1/ })).not.toContainText('differs');
});

test('M2 set overview locates geometry outside the safe area and clears after undo', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('spinbutton', { name: 'X position' }).fill('-3');
  await page.getByRole('button', { name: 'Apply position' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 -3 0)');
  await page.getByRole('button', { name: 'Set overview' }).click();
  const card = page.getByRole('button', { name: 'Open icon-1' });
  await expect(card).toContainText('1 shape crosses the set safe area');
  await page.getByRole('button', { name: 'Return to editor' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Set overview' }).click();
  await expect(card).not.toContainText('safe area');
});

test('Phase 4 applies a current stroke rule fix and undoes it', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('2.5');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  const line = page.locator('svg line[data-node-id]');
  await expect(line).toHaveAttribute('stroke-width', '2.5');
  await expect(page.getByText('Stroke width 2.5 differs from set width 1.75')).toBeVisible();
  await page.getByRole('button', { name: 'Fix rule.stroke-width-mismatch' }).click();
  await expect(line).toHaveAttribute('stroke-width', '1.75');
  await page.reload();
  await expect(line).toHaveAttribute('stroke-width', '1.75');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(line).toHaveAttribute('stroke-width', '2.5');
});

test('M2 starter library creates five editable icons with licensed source in backups', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Pick starter' })).toBeEnabled();
  await page.getByRole('button', { name: 'Pick starter' }).click();
  for (const name of ['Home', 'Search', 'Plus', 'Check', 'Arrow right']) {
    await page.getByRole('searchbox', { name: 'Search starters' }).fill(name);
    await page.locator('.starter-list').getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('button', { name: name.toLowerCase().replace(' ', '-'), exact: true })).toBeVisible();
  }
  await page.locator('.asset').filter({ hasText: 'home' }).click();
  await expect(page.locator('.canvas svg [data-node-id]').first()).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const archive = await decodeProjectArchive(await readFile((await (await downloadPromise).path())!));
  expect(archive.project.icons).toHaveLength(5);
  expect(archive.project.provenance).toHaveLength(5);
  for (const record of archive.project.provenance) {
    expect(record.license).toBe('MIT');
    expect(record.source).toMatch(/^IconForge starter library\//);
    expect(archive.attachments[`originals/${record.originalSha256}.svg`]).toBeDefined();
  }
});

test('M2 grid presets set the project, new icon geometry and starter artboard', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('combobox', { name: 'Grid preset' }).selectOption('16');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('.canvas svg')).toHaveAttribute('viewBox', '0 0 16 16');
  await expect(page.locator('.canvas svg rect[data-node-id]')).toHaveAttribute('width', '10');
  await expect(page.getByText('16 × 16 icon grid')).toBeVisible();
  await page.getByRole('button', { name: 'Pick starter' }).click();
  await page.getByRole('searchbox', { name: 'Search starters' }).fill('home');
  await page.locator('.starter-list').getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.locator('.canvas svg')).toHaveAttribute('viewBox', '0 0 16 16');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const archive = await decodeProjectArchive(await readFile((await (await downloadPromise).path())!));
  expect(archive.project.designSystem.grid).toEqual({ width: 16, height: 16 });
  expect(archive.project.icons.map(icon => icon.viewBox)).toEqual([[0, 0, 16, 16], [0, 0, 16, 16]]);
  expect(new TextDecoder().decode(archive.attachments[`originals/${archive.project.provenance[0]!.originalSha256}.svg`]))
    .toContain('viewBox="0 0 16 16"');

  await page.getByRole('combobox', { name: 'Grid preset' }).selectOption('32');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add line' }).click();
  await expect(page.locator('.canvas svg')).toHaveAttribute('viewBox', '0 0 32 32');
  await expect(page.locator('.canvas svg line[data-node-id]')).toHaveAttribute('x2', '27');
  await expect(page.getByText('32 × 32 icon grid')).toBeVisible();
});

test('M2 browser flow creates five icons and exports SVG, sprite and project file', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Navigation');
  await page.getByRole('button', { name: 'Apply project name' }).click();
  await page.getByRole('button', { name: 'Pick starter' }).click();
  for (const name of ['Home', 'Search', 'Plus', 'Check', 'Arrow right']) {
    await page.getByRole('searchbox', { name: 'Search starters' }).fill(name);
    await page.locator('.starter-list').getByRole('button', { name, exact: true }).click();
    await expect(page.locator('.asset')).toHaveCount(['Home', 'Search', 'Plus', 'Check', 'Arrow right'].indexOf(name) + 1);
  }

  await page.locator('.asset').filter({ hasText: 'home' }).click();
  let downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const svgDownload = await downloadPromise;
  expect(svgDownload.suggestedFilename()).toBe('home.svg');
  expect(await readFile((await svgDownload.path())!, 'utf8')).toContain('<svg');

  downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download sprite' }).click();
  const spriteDownload = await downloadPromise;
  const sprite = new TextDecoder().decode(unzipSync(await readFile((await spriteDownload.path())!))['sprite.svg']);
  for (const name of ['home', 'search', 'plus', 'check', 'arrow-right']) {
    expect(sprite).toContain(`id="if-${name}"`);
  }

  downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save project' }).click();
  const projectDownload = await downloadPromise;
  expect(projectDownload.suggestedFilename()).toBe('Navigation.iconproj');
  const saved = await decodeProjectArchive(await readFile((await projectDownload.path())!));
  expect(saved.project.icons).toHaveLength(5);
  expect(saved.project.provenance).toHaveLength(5);
  await expect(page.locator('.status')).toHaveText('Saved to file');
});

test('M2 set style changes are undoable without rewriting icon geometry', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await expect(page.locator('.canvas svg rect[data-node-id]')).toHaveAttribute('stroke-width', '1.75');
  const beforeStroke = await page.locator('.canvas svg rect[data-node-id]').getAttribute('stroke-width');

  await page.getByLabel('Visual language').selectOption('duotone');
  await page.getByRole('spinbutton', { name: 'Set stroke width' }).fill('2.25');
  await page.getByRole('spinbutton', { name: 'Roundness', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Apply set style' }).click();
  await expect(page.locator('.canvas svg rect[data-node-id]')).toHaveAttribute('stroke-width', beforeStroke!);
  await page.getByRole('button', { name: 'Set overview' }).click();
  await expect(page.getByRole('button', { name: 'Open icon-1' }))
    .toContainText('1 stroke width differs from set width 2.25');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const saved = (await decodeProjectArchive(await readFile((await (await downloadPromise).path())!))).project;
  expect(saved.designSystem.style).toBe('duotone');
  expect(saved.designSystem.cornerRadius).toBe(3);
  await page.getByRole('button', { name: 'Return to editor' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByLabel('Visual language')).toHaveValue('outline');
  await expect(page.getByRole('spinbutton', { name: 'Set stroke width' })).toHaveValue('1.75');
});

test('Phase 4 batch stroke preview applies across icons and undoes atomically', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('2.5');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '2.5');
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '3');
  await page.getByRole('button', { name: 'Preview matching stroke policy' }).click();
  const preview = page.getByRole('region', { name: 'Batch style preview' });
  await expect(preview).toContainText('2 shape changes across the set');
  await expect(preview).toContainText('icon-1 / line: 2.5 units');
  await expect(preview).toContainText('icon-2 / line: 3 units');
  const before = preview.getByRole('img', { name: 'icon-1 before style preview' });
  const after = preview.getByRole('img', { name: 'icon-1 after style preview' });
  await expect(before).toBeVisible();
  await expect(after).toBeVisible();
  await expect.poll(() => before.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect.poll(() => after.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect(await before.getAttribute('src')).toContain('stroke-width%3D%222.5%22');
  expect(await after.getAttribute('src')).toContain('stroke-width%3D%221.75%22');
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '3');
  await preview.getByRole('button', { name: 'Apply stroke policy to set' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '1.75');
  await page.getByRole('button', { name: 'icon-1' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '1.75');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '2.5');
  await page.getByRole('button', { name: 'icon-2' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '3');
  await page.getByRole('button', { name: 'Lock Line' }).click();
  await page.getByRole('button', { name: 'Preview matching stroke policy' }).click();
  // I-11: locked mismatches reject the whole batch; the eligible subset is a separate explicit proposal.
  await expect(preview).toContainText('The set change is rejected as a whole');
  await expect(preview).toContainText('icon-2: A locked shape cannot take this style change; unlock it first');
  await expect(preview.getByRole('button', { name: 'Apply stroke policy to set' })).toBeDisabled();
  await preview.getByRole('button', { name: 'Preview eligible icons only (1)' }).click();
  await expect(preview).toContainText('1 shape changes across 1 eligible icons');
  await expect(preview.getByRole('button', { name: 'Apply stroke policy to set' })).toBeEnabled();
});

test('Phase 4 batch preview explains an inapplicable icon and applies eligible icons', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('2.5');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  await page.getByRole('button', { name: 'Lock Line' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  await page.getByRole('button', { name: 'Preview matching stroke policy' }).click();
  const preview = page.getByRole('region', { name: 'Batch style preview' });
  await expect(preview).toContainText('The set change is rejected as a whole');
  await expect(preview).toContainText('icon-1: A locked shape cannot take this style change; unlock it first');
  await expect(preview.getByRole('button', { name: 'Apply stroke policy to set' })).toBeDisabled();
  await preview.getByRole('button', { name: 'Preview eligible icons only (1)' }).click();
  await expect(preview).toContainText('1 shape changes across 1 eligible icons');
  await expect(preview.getByRole('img', { name: 'icon-2 after style preview' })).toBeVisible();
  await preview.getByRole('button', { name: 'Apply stroke policy to set' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '1.75');
  await page.getByRole('button', { name: 'icon-1' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '2.5');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'icon-2' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('stroke-width', '3');
});

test('Phase 4 exit: Make Consistent normalizes a mixed set with explainable results and a byte-identical undo', async ({ page }) => {
  const dispatcher = new ProjectDispatcher();
  const uuid = (n: number): string => `0198e09b-a810-7000-8000-${n.toString(16).padStart(12, '0')}`;
  const projectId = uuid(0xe001);
  const base = { commandVersion: '1.0' as const, projectId, issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' as const } };
  let command = 0;
  const send = (type: string, payload: unknown): void => {
    dispatcher.dispatch({ ...base, commandId: uuid(0xe100 + command++), type, payload } as never);
  };
  send('project.create', { id: projectId, name: 'Mixed set' });
  const token = { kind: 'token' as const, token: 'currentColor' };
  const stroke = (width: number, cap: 'round' | 'butt', paint: unknown) => ({ paint, width, cap, join: 'round', miterLimit: 4 });
  const icon = (n: number, name: string, nodes: unknown[]) => ({ id: uuid(n), name, aliases: [], tags: [], viewBox: [0, 0, 24, 24],
    nodes, variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] });
  const rect = (n: number, extra: Record<string, unknown>) => ({ id: uuid(n), type: 'rect', visible: true, locked: false,
    x: 4, y: 4, width: 12, height: 12, rx: 0, ry: 0, ...extra });
  send('icon.add', { icon: icon(0xe010, 'heavy', [rect(0xe011, { stroke: stroke(3, 'round', token) })]) });
  send('icon.add', { icon: icon(0xe020, 'sharp', [rect(0xe021, { rx: 1, ry: 1, stroke: stroke(1.75, 'round', token) })]) });
  send('icon.add', { icon: icon(0xe030, 'coloured', [rect(0xe031, { rx: 2, ry: 2,
    stroke: stroke(1.75, 'butt', { kind: 'color', value: '#ff0000' }) })]) });
  send('icon.add', { icon: icon(0xe040, 'tidy', [rect(0xe041, { rx: 2, ry: 2, stroke: stroke(1.75, 'round', token) })]) });
  const mixed = dispatcher.project!;
  const archive = await encodeProjectArchive(mixed);
  const download = async (): Promise<ProjectV1> => {
    const promise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download project' }).click();
    return (await decodeProjectArchive(await readFile((await (await promise).path())!))).project;
  };
  const addressed = ['rule.stroke-width-mismatch', 'rule.stroke-cap-mismatch', 'rule.corner-radius-mismatch', 'rule.default-paint-token'];
  const issues = (project: ProjectV1): string[] => project.icons.flatMap(item => evaluateIconRules(project, item)
    .map(result => `${item.name}:${result.diagnostic.code}`).filter(entry => addressed.includes(entry.split(':')[1]!)));
  expect(issues(mixed)).toEqual(['heavy:rule.stroke-width-mismatch', 'sharp:rule.corner-radius-mismatch', 'coloured:rule.stroke-cap-mismatch', 'coloured:rule.default-paint-token']);

  await page.goto(baseUrl);
  await expect(page.getByLabel('Open project file')).toBeEnabled();
  await page.getByLabel('Open project file').setInputFiles({ name: 'mixed.iconproj', mimeType: 'application/zip', buffer: Buffer.from(archive) });
  await expect(page.getByRole('status').filter({ hasText: 'Restored from project file' })).toBeVisible();
  await page.getByRole('button', { name: 'Set overview' }).click();
  const grid = page.getByRole('group', { name: 'Icon grid' });
  await expect(grid.getByRole('button', { name: 'Open heavy' })).toContainText('stroke width differs');
  await expect(grid.getByRole('button', { name: 'Open sharp' })).toContainText('differs from set corner radius 2');
  await expect(grid.getByRole('button', { name: 'Open coloured' })).toContainText('paint differs from the default colour token');
  await expect(grid.getByRole('button', { name: 'Open tidy' })).not.toContainText('differ');
  const before = await download();

  // Selecting icons narrows the batch to exactly those icons.
  await grid.getByRole('checkbox', { name: 'Select sharp' }).check();
  await page.getByRole('button', { name: 'Make consistent (1 selected)' }).click();
  const preview = page.getByRole('region', { name: 'Batch style preview' });
  await expect(preview).toContainText('1 shape changes across 1 selected icons');
  await expect(preview).toContainText('sharp / rect: corner radius 1 → corner radius 2');
  await grid.getByRole('checkbox', { name: 'Select sharp' }).uncheck();

  await page.getByRole('button', { name: 'Make consistent' }).click();
  await expect(preview).toContainText('3 shape changes across the set');
  await expect(preview).toContainText('heavy / rect: 3 units · round cap · round join · 4 miter limit → 1.75 units');
  await expect(preview).toContainText('coloured / rect: 1.75 units · butt cap');
  await expect(preview).toContainText('stroke paint colour #ff0000');
  await expect(preview.getByRole('img', { name: 'coloured after style preview' })).toBeVisible();
  await expect(preview.getByRole('img', { name: 'tidy before style preview' })).toHaveCount(0);
  expect(JSON.stringify(await download())).toBe(JSON.stringify(before));
  await preview.getByRole('button', { name: 'Apply consistency changes' }).click();
  await expect(preview).toHaveCount(0);
  await expect(grid.getByRole('button', { name: 'Open heavy' })).not.toContainText('differs');
  const normalized = await download();
  expect(issues(normalized)).toEqual([]);
  expect(normalized.revision).toBe(before.revision + 1);

  await grid.getByRole('button', { name: 'Open heavy' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Set overview' }).click();
  await expect(grid.getByRole('button', { name: 'Open heavy' })).toContainText('stroke width differs');
  const restored = await download();
  // Undo is itself a journaled revision, so the counter advances; every other byte of the project is restored.
  expect(restored.revision).toBe(normalized.revision + 1);
  expect(canonicalJson({ ...restored, revision: 0 })).toBe(canonicalJson({ ...before, revision: 0 }));
});

test('M2 project name survives reload and can be undone', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('textbox', { name: 'Project name' })).toHaveValue('Untitled project');
  await page.getByRole('textbox', { name: 'Project name' }).fill('Navigation Icons');
  await page.getByRole('button', { name: 'Apply project name' }).click();
  await expect(page.locator('.project-name')).toHaveText('Navigation Icons');
  await page.reload();
  await expect(page.locator('.project-name')).toHaveText('Navigation Icons');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.project-name')).toHaveText('Untitled project');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('.project-name')).toHaveText('Navigation Icons');
});

test('M2 previews the active icon at four sizes in light and dark without edits', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  let downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const before = (await decodeProjectArchive(await readFile((await (await downloadPromise).path())!))).project;

  await page.getByRole('button', { name: 'Preview sizes' }).click();
  const previews = page.getByRole('region', { name: 'Icon size and theme preview' });
  await expect(previews.getByRole('img')).toHaveCount(8);
  for (const size of [16, 20, 24, 32]) {
    for (const theme of ['Light', 'Dark']) {
      const image = previews.getByRole('img', { name: `${theme} ${size} px preview` });
      await expect(image).toBeVisible();
      expect(await image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      expect(await image.evaluate(element => Math.round(element.getBoundingClientRect().width))).toBe(size);
    }
  }
  const darkSource = await previews.getByRole('img', { name: 'Dark 24 px preview' }).getAttribute('src');
  expect(decodeURIComponent(darkSource!.split(',')[1]!)).toContain('color="#ffffff"');
  const contextPicker = previews.getByRole('combobox', { name: 'Preview in' });
  await expect(previews.locator('.preview-context.as-button')).toHaveCount(8);
  await contextPicker.selectOption('Navigation');
  await expect(previews.locator('.preview-context.as-navigation')).toHaveCount(8);
  await expect(previews.getByText('Home')).toHaveCount(8);
  await contextPicker.selectOption('Toolbar');
  await expect(previews.locator('.preview-context.as-toolbar')).toHaveCount(8);
  await expect(previews.getByRole('img')).toHaveCount(8);
  downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const after = (await decodeProjectArchive(await readFile((await (await downloadPromise).path())!))).project;
  expect(after).toEqual(before);
});

test('M2 semantic icon names are journalled and drive sprite IDs', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Add icon' })).toBeEnabled();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('textbox', { name: 'Icon name' })).toHaveValue('icon-2');
  await page.getByRole('textbox', { name: 'Icon name' }).fill('Medical Plus');
  await page.getByRole('button', { name: 'Apply icon name' }).click();
  await expect(page.getByRole('button', { name: 'medical-plus' })).toBeVisible();

  await page.getByRole('button', { name: 'icon-1' }).click();
  await expect(page.getByRole('textbox', { name: 'Icon name' })).toHaveValue('icon-1');
  await page.getByRole('textbox', { name: 'Icon name' }).fill('medical-plus');
  await page.getByRole('button', { name: 'Apply icon name' }).click();
  await expect(page.getByRole('alert')).toContainText('Duplicate icon name');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'icon-2' })).toBeVisible();
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.getByRole('button', { name: 'medical-plus' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'medical-plus' })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download sprite' }).click();
  const sprite = new TextDecoder().decode(unzipSync(await readFile((await (await downloadPromise).path())!))['sprite.svg']);
  expect(sprite).toContain('id="if-medical-plus"');
});

test('M2 informative icon label is exported, journalled and reversible', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Icon use' }).selectOption('informative');
  await page.getByRole('textbox', { name: 'Accessible name' }).fill('Navigation home');
  await page.getByRole('button', { name: 'Apply icon use' }).click();
  await expect(page.locator('.canvas svg title')).toHaveText('Navigation home');
  let downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const informativeSvg = await readFile((await (await downloadPromise).path())!, 'utf8');
  expect(informativeSvg).toContain('role="img"><title>Navigation home</title>');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.canvas svg')).toHaveAttribute('aria-hidden', 'true');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('.canvas svg title')).toHaveText('Navigation home');
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Accessible name' })).toHaveValue('Navigation home');
  await page.getByRole('combobox', { name: 'Icon use' }).selectOption('decorative');
  await page.getByRole('button', { name: 'Apply icon use' }).click();
  downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const decorativeSvg = await readFile((await (await downloadPromise).path())!, 'utf8');
  expect(decorativeSvg).toContain('aria-hidden="true"');
  expect(decorativeSvg).not.toContain('<title>');
});

test('B-11 interactive icon exports hidden and keeps its control name', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Icon use' }).selectOption('interactive');
  await expect(page.getByText('The icon is hidden from screen readers.')).toBeVisible();
  await page.getByRole('textbox', { name: 'Accessible name' }).fill('Close dialog');
  await page.getByRole('button', { name: 'Apply icon use' }).click();
  await expect(page.locator('.canvas svg')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.canvas svg title')).toHaveCount(0);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const svg = await readFile((await (await downloadPromise).path())!, 'utf8');
  expect(svg).toContain('aria-hidden="true"');
  expect(svg).not.toContain('Close dialog');
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Icon use' })).toHaveValue('interactive');
  await expect(page.getByRole('textbox', { name: 'Accessible name' })).toHaveValue('Close dialog');
});

test('ready-made motion is saved with the icon, previews on the canvas and exports as motion.css', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Preview motion' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Motion', exact: true }).selectOption('pulse');
  const duration = page.getByRole('spinbutton', { name: 'Motion duration (ms)' });
  await duration.fill('50');
  await duration.blur();
  await expect(duration).toHaveValue('200');
  await duration.fill('3000');
  await duration.blur();
  await page.getByRole('combobox', { name: 'Motion repeat' }).selectOption('once');
  await page.getByRole('button', { name: 'Apply motion' }).click();
  await expect(page.getByRole('button', { name: 'Preview motion' })).toBeEnabled();
  await page.getByRole('button', { name: 'Preview motion' }).click();
  await expect.poll(() => page.locator('.canvas svg').evaluate(svg => svg.getAnimations().length)).toBe(1);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Motion', exact: true })).toHaveValue('pulse');
  await expect(page.getByRole('spinbutton', { name: 'Motion duration (ms)' })).toHaveValue('3000');
  await expect(page.getByRole('combobox', { name: 'Motion repeat' })).toHaveValue('once');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download sprite' }).click();
  const css = new TextDecoder().decode(unzipSync(await readFile((await (await downloadPromise).path())!))['motion.css']);
  expect(css).toContain('.iconforge-motion-icon-1{animation:iconforge-pulse 3000ms ease-in-out 1 both');
  expect(css).toContain('prefers-reduced-motion:reduce');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('combobox', { name: 'Motion', exact: true })).toHaveValue('none');
  await expect(page.getByRole('button', { name: 'Preview motion' })).toBeDisabled();
});

test('S-06 idle compaction keeps undo available after reload', async ({ page }) => {
  await page.clock.install();
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.locator('svg rect[data-node-id]').click(); // An identity gesture must keep idle compaction scheduled.
  await page.clock.fastForward(31_000);
  await expect.poll(() => page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const get = db.transaction('projects', 'readonly').objectStore('projects').get(id);
    const row = await new Promise<{ journal: unknown[]; checkpoint?: unknown }>((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    db.close();
    return { journalLength: row.journal.length, checkpoint: Boolean(row.checkpoint) };
  })).toEqual({ journalLength: 0, checkpoint: true });
  await page.reload();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(0);
});

test('M1 primitive tools and snapped pointer drag commit one reversible edit', async ({ page }) => {
  test.setTimeout(15_000);
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await expect(page.locator('svg ellipse[data-node-id]')).toHaveCount(1);
  await expect(page.locator('svg line[data-node-id]')).toHaveCount(1);
  const ellipse = page.locator('svg ellipse[data-node-id]');
  const shape = await ellipse.boundingBox();
  const svg = await page.locator('.canvas svg').boundingBox();
  expect(shape && svg).toBeTruthy();
  const startX = shape!.x + shape!.width / 2;
  const startY = shape!.y + shape!.height / 4;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + svg!.width * 4.2 / 24, startY + svg!.height * 3.2 / 24, { steps: 4 });
  await expect(ellipse).toHaveAttribute('transform', 'matrix(1 0 0 1 4 3)');
  await page.mouse.up();
  await expect(ellipse).toHaveAttribute('transform', 'matrix(1 0 0 1 4 3)');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(ellipse).not.toHaveAttribute('transform');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(ellipse).toHaveAttribute('transform', 'matrix(1 0 0 1 4 3)');
});

test('@perf M1 drag feedback keeps a 225-shape scene stable', async ({ page }, testInfo) => {
  const dispatcher = new ProjectDispatcher();
  const id = '0198e09b-a810-7000-8000-00000000a001';
  const iconId = '0198e09b-a810-7000-8000-00000000a002';
  const base = { commandVersion: '1.0' as const, projectId: id,
    issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' as const } };
  dispatcher.dispatch({ ...base, commandId: '0198e09b-a810-7000-8000-00000000a003',
    type: 'project.create', payload: { id, name: 'Drag scene' } });
  const nodes = Array.from({ length: 225 }, (_, index) => ({
    id: `0198e09b-a810-7000-8000-${(0xa100 + index).toString(16).padStart(12, '0')}`,
    type: 'rect' as const, visible: true, locked: false,
    x: (index % 15) * 1.5, y: Math.floor(index / 15) * 1.5,
    width: 1, height: 1, rx: 0, ry: 0, fill: { kind: 'token' as const, token: 'currentColor' },
  }));
  dispatcher.dispatch({ ...base, commandId: '0198e09b-a810-7000-8000-00000000a004',
    type: 'icon.add', payload: { icon: { id: iconId, name: 'grid', aliases: [], tags: [],
      viewBox: [0, 0, 24, 24], variants: [], provenanceIds: [],
      accessibility: { kind: 'decorative' }, nodes } } });
  await page.goto(baseUrl);
  await page.evaluate(({ id, project }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('iconforge-web-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'id' });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('projects', 'readwrite');
      transaction.objectStore('projects').put({ id, revision: project.revision, snapshot: project, journal: [] });
      transaction.oncomplete = () => { localStorage.setItem('iconforge:last-project', id); db.close(); resolve(); };
      transaction.onerror = () => reject(transaction.error);
    };
  }), { id, project: dispatcher.project! });
  await page.reload();
  const first = page.locator('svg [data-node-id]').first();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(225);
  const bounds = await first.boundingBox();
  const svgBounds = await page.locator('.canvas svg').boundingBox();
  expect(bounds && svgBounds).toBeTruthy();
  expect(bounds!.y).toBeLessThan(page.viewportSize()!.height);
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await page.mouse.down();
  await page.evaluate(() => { (window as typeof window & { dragSvg?: SVGSVGElement }).dragSvg = document.querySelector('.canvas svg')!; });
  await page.mouse.move(bounds!.x + bounds!.width / 2 + svgBounds!.width * 2.2 / 24,
    bounds!.y + bounds!.height / 2 + svgBounds!.height * 1.2 / 24, { steps: 20 });
  const feedback = await page.evaluate(() => ({
    stable: document.querySelector('.canvas svg') === (window as typeof window & { dragSvg?: SVGSVGElement }).dragSvg,
    samples: performance.getEntriesByName('iconforge.transform-feedback', 'measure').map(entry => entry.duration),
  }));
  expect(feedback.stable).toBe(true);
  expect(feedback.samples.length).toBeGreaterThanOrEqual(10);
  const p95 = feedback.samples.sort((a, b) => a - b)[Math.ceil(feedback.samples.length * 0.95) - 1]!;
  if (testInfo.project.name === 'chromium') {
    expect(p95).toBeLessThanOrEqual(gate(BUDGET.transformFrameMs));
    expect(Math.max(...feedback.samples), 'never below 30 fps during a drag').toBeLessThanOrEqual(gate(BUDGET.transformWorstFrameMs));
  }
  await expect(first).toHaveAttribute('transform', 'matrix(1 0 0 1 2 1)');
  await page.mouse.up();
  await expect(first).toHaveAttribute('transform', 'matrix(1 0 0 1 2 1)');
});

test('M1 second tab can take over a read-only project', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  const viewer = await page.context().newPage();
  await viewer.goto(baseUrl);
  await expect(viewer.getByText('Read-only (open in another tab)')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Add rectangle' })).toBeDisabled();
  await viewer.getByRole('button', { name: 'Take over editing' }).click();
  await expect(viewer.getByText('Saved in browser only')).toBeVisible();
  await viewer.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(viewer.locator('svg rect[data-node-id]')).toHaveCount(1);
  await page.bringToFront();
  await expect(page.getByText('Read-only (open in another tab)')).toBeVisible();
  await viewer.close();
});

test('M1 damaged journal tail offers explicit recovery of valid edits', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction('projects', 'readwrite');
    const store = transaction.objectStore('projects');
    const get = store.get(id);
    const row = await new Promise<{ revision: number; journal: { checksum: string }[] }>((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    row.journal.push({ ...row.journal.at(-1)!, checksum: '0'.repeat(64) });
    row.revision++;
    store.put(row);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  });
  await page.reload();
  await expect(page.getByText('Recovery needed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeDisabled();
  await page.getByRole('button', { name: 'Recover valid edits' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(1);
  await expect(page.getByText('Recovered valid edits')).toBeVisible();
  await page.reload();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(1);
  await expect(page.getByText('Saved in browser only')).toBeVisible();
});

test('M1 damaged checkpoint opens valid post-snapshot edits and recovers a separate copy', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  const sourceId = await page.evaluate(() => localStorage.getItem('iconforge:last-project')!);
  const initial = await page.evaluate(async id => {
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const row = await new Promise<SavedProject>((resolve, reject) => {
      const get = db.transaction('projects').objectStore('projects').get(id);
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    db.close();
    return row;
  }, sourceId);
  const dispatcher = ProjectDispatcher.replay(initial.snapshot, initial.journal);
  await page.evaluate(async ({ id, snapshot, checkpoint }) => {
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction('projects', 'readwrite');
    transaction.objectStore('projects').put({ id, revision: snapshot.revision, snapshot, journal: [], checkpoint });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, { id: sourceId, snapshot: dispatcher.project!, checkpoint: dispatcher.checkpoint() });
  await page.reload();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.evaluate(async id => {
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction('projects', 'readwrite');
    const store = transaction.objectStore('projects');
    const row = await new Promise<SavedProject>((resolve, reject) => {
      const get = store.get(id);
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    row.checkpoint!.checksum = '0'.repeat(64);
    store.put(row);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, sourceId);
  await page.reload();
  await expect(page.getByText('Recovery needed')).toBeVisible();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeDisabled();
  const rawDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download recovery data' }).click();
  const raw = JSON.parse(await readFile((await (await rawDownload).path())!, 'utf8')) as SavedProject;
  expect(raw.id).toBe(sourceId);
  expect(raw.checkpoint?.checksum).toBe('0'.repeat(64));
  expect(raw.journal).toHaveLength(1);
  await page.getByRole('button', { name: 'Recover as copy' }).click();
  await expect(page.getByText('Recovered as a copy')).toBeVisible();
  const recoveredId = await page.evaluate(() => localStorage.getItem('iconforge:last-project')!);
  expect(recoveredId).not.toBe(sourceId);
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(2);
  await page.reload();
  await expect(page.locator('svg rect[data-node-id]')).toHaveCount(2);
  const original = await page.evaluate(async id => {
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const row = await new Promise<SavedProject>((resolve, reject) => {
      const get = db.transaction('projects').objectStore('projects').get(id);
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    db.close();
    return row;
  }, sourceId);
  expect(original.checkpoint?.checksum).toBe('0'.repeat(64));
  expect(original.journal).toHaveLength(1);
});

test('M1 grid and safe-area guides are editor-only overlays', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('svg [data-editor-grid] line')).toHaveCount(50);
  await expect(page.locator('svg [data-safe-area]')).toHaveAttribute('x', '2');
  await page.getByRole('button', { name: 'Hide grid' }).click();
  await expect(page.locator('svg [data-editor-grid]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show grid' }).click();
  await expect(page.locator('svg [data-editor-grid] line')).toHaveCount(50);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const download = await downloadPromise;
  const exported = await readFile(await download.path()!, 'utf8');
  expect(exported).not.toContain('data-editor-grid');
  expect(exported).not.toContain('data-safe-area');
});

test('M1 layer selection groups and ungroups shapes with undo and redo', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('button', { name: 'Ellipse layer' }).click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Group selection', exact: true }).click();
  await expect(page.locator('svg g[data-node-id]')).toHaveCount(1);
  await expect(page.locator('svg g[data-node-id] [data-node-id]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg g[data-node-id]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg g[data-node-id]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Group layer' }).click();
  await page.getByRole('button', { name: 'Ungroup selection' }).click();
  await expect(page.locator('svg g[data-node-id]')).toHaveCount(0);
  await expect(page.locator('svg [data-node-id]')).toHaveCount(2);
});

test('M1 selected layers delete as one reversible saved command', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('button', { name: 'Ellipse layer' }).click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Delete selection' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Rectangle layer' }).focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
});

test('M1 outline shapes are created outlined and filled shapes cannot be converted (I-12)', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  const rect = page.locator('svg rect[data-node-id]');
  await expect(rect).toHaveAttribute('fill', 'none');
  await expect(rect).toHaveAttribute('stroke', 'currentColor');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(rect).toHaveAttribute('fill', 'none');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const download = await downloadPromise;
  expect(await readFile(await download.path()!, 'utf8')).toContain('stroke="currentColor"');
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  // Two rectangles are numbered; "Rectangle layer" only matched while the second was not yet rendered.
  await page.getByRole('button', { name: 'Rectangle 2 layer' }).click();
  const convert = page.getByRole('button', { name: 'Convert outline ↔ filled' });
  await expect(convert).toBeDisabled();
  await expect(convert).toHaveAccessibleDescription(/not convertible/);
  await expect(page.getByRole('button', { name: 'Fill shape' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Outline shape' })).toHaveCount(0);
});

test('M1 keyboard layer controls move a shape through journalled commands', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  const layer = page.getByRole('button', { name: 'Rectangle layer' });
  await layer.focus();
  await layer.press('ArrowRight');
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
  await layer.press('ArrowUp');
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 -1)');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
});

test('M1 numeric inspector applies a precise reversible position', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('spinbutton', { name: 'X position' }).fill('3.5');
  await page.getByRole('spinbutton', { name: 'Y position' }).fill('-2.25');
  await page.getByRole('button', { name: 'Apply position' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 3.5 -2.25)');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).not.toHaveAttribute('transform');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 3.5 -2.25)');
});

test('M1 selection scales and rotates around its center with undo and export', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  const rect = page.locator('svg rect[data-node-id]');
  await page.getByRole('spinbutton', { name: 'Scale percent' }).fill('200');
  await page.getByRole('button', { name: 'Apply scale' }).click();
  await expect(rect).toHaveAttribute('transform', /^matrix\(2 0 0 2 /);
  const scaled = await rect.getAttribute('transform');
  expect(scaled).toMatch(/^matrix\(2 0 0 2 /);
  await page.getByRole('spinbutton', { name: 'Rotate degrees' }).fill('90');
  await page.getByRole('button', { name: 'Apply rotation' }).click();
  await expect(rect).toHaveAttribute('transform', /^matrix\(0 2 -2 0 /);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  expect((await readFile(await (await downloadPromise).path()!)).toString('utf8')).toContain('matrix(0 2 -2 0');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).toHaveAttribute('transform', scaled!);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).not.toHaveAttribute('transform');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(rect).toHaveAttribute('transform', scaled!);
});

test('M1 selection flips around its center and each flip can be undone', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  const rect = page.locator('svg rect[data-node-id]');
  await page.getByRole('button', { name: 'Flip horizontal' }).click();
  await expect(rect).toHaveAttribute('transform', /^matrix\(-1 0 0 1 /);
  const horizontal = await rect.getAttribute('transform');
  await page.getByRole('button', { name: 'Flip vertical' }).click();
  await expect(rect).toHaveAttribute('transform', /^matrix\(-1 0 0 -1 /);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).toHaveAttribute('transform', horizontal!);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).not.toHaveAttribute('transform');
});

test('M1 layer visibility and lock survive reload and undo', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  const rect = page.locator('svg rect[data-node-id]');
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('button', { name: 'Hide Rectangle' }).click();
  await expect(rect).toHaveCount(0);
  await page.getByRole('button', { name: 'Show Rectangle' }).click();
  await expect(rect).toHaveCount(1);
  await page.getByRole('button', { name: 'Lock Rectangle' }).click();
  // The lock is saved once the toggle flips; a disabled button alone can just mean "saving".
  await expect(page.getByRole('button', { name: 'Unlock Rectangle' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply position' })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Unlock Rectangle' })).toBeVisible();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('button', { name: 'Unlock Rectangle' }).click();
  await expect(page.getByRole('button', { name: 'Apply position' })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Unlock Rectangle' })).toBeVisible();
});

test('M1 layout distributes and aligns selected shapes as reversible commands', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  for (let index = 0; index < 3; index++) await page.getByRole('button', { name: 'Add rectangle' }).click();
  const rects = page.locator('svg rect[data-node-id]');
  await page.getByRole('button', { name: 'Rectangle 2 layer' }).click();
  await page.getByRole('spinbutton', { name: 'X position' }).fill('5');
  await page.getByRole('button', { name: 'Apply position' }).click();
  await expect(rects.nth(1)).toHaveAttribute('transform', 'matrix(1 0 0 1 5 0)');
  await page.getByRole('button', { name: 'Rectangle 3 layer' }).click();
  await expect(page.getByRole('spinbutton', { name: 'X position' })).toHaveValue('0');
  await page.getByRole('spinbutton', { name: 'X position' }).fill('15');
  await page.getByRole('button', { name: 'Apply position' }).click();
  await expect(rects.nth(2)).toHaveAttribute('transform', 'matrix(1 0 0 1 15 0)');
  await page.getByRole('button', { name: 'Rectangle 1 layer' }).click();
  await page.getByRole('button', { name: 'Rectangle 2 layer' }).click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Rectangle 3 layer' }).click({ modifiers: ['Shift'] });
  await page.getByRole('combobox', { name: 'Align or distribute' }).selectOption('distribute-x');
  await page.getByRole('button', { name: 'Apply layout' }).click();
  await expect(rects.nth(1)).toHaveAttribute('transform', 'matrix(1 0 0 1 7.5 0)');
  await page.getByRole('combobox', { name: 'Align or distribute' }).selectOption('left');
  await page.getByRole('button', { name: 'Apply layout' }).click();
  await expect(rects.nth(1)).toHaveAttribute('transform', 'matrix(1 0 0 1 0 0)');
  await expect(rects.nth(2)).toHaveAttribute('transform', 'matrix(1 0 0 1 0 0)');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rects.nth(1)).toHaveAttribute('transform', 'matrix(1 0 0 1 7.5 0)');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rects.nth(1)).toHaveAttribute('transform', 'matrix(1 0 0 1 5 0)');
});

test('M1 inspector color and stroke width changes survive export and reload', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByLabel('Fill color').fill('#cc3344');
  await page.getByRole('button', { name: 'Apply fill color' }).click();
  const rect = page.locator('svg rect[data-node-id]');
  await expect(rect).toHaveAttribute('fill', '#cc3344');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const download = await downloadPromise;
  expect(await readFile(await download.path()!, 'utf8')).toContain('#cc3344');
  // A filled rectangle has no stroke: Weight thickens the filled shape instead (offset, see expert.pw.ts).
  await expect(page.getByRole('spinbutton', { name: 'Stroke width', exact: true })).toHaveCount(0);
  await expect(page.getByRole('spinbutton', { name: 'Thicken by (negative thins)', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle 2 layer' }).click();
  const stroked = page.locator('svg rect[data-node-id]').nth(1);
  await page.getByRole('spinbutton', { name: 'Stroke width', exact: true }).fill('2.5');
  await page.getByRole('button', { name: 'Apply stroke width' }).click();
  await expect(stroked).toHaveAttribute('stroke-width', '2.5');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(stroked).toHaveAttribute('stroke-width', '1.75');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(stroked).toHaveAttribute('stroke-width', '2.5');
  await page.reload();
  await expect(page.locator('svg rect[data-node-id]').nth(1)).toHaveAttribute('stroke-width', '2.5');
});

test('M1 repeated shapes have distinct keyboard-accessible layer names', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  const first = page.getByRole('button', { name: 'Rectangle 1 layer' });
  const second = page.getByRole('button', { name: 'Rectangle 2 layer' });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await second.focus();
  await second.press('ArrowRight');
  await expect(page.locator('svg rect[data-node-id]').nth(0)).not.toHaveAttribute('transform');
  await expect(page.locator('svg rect[data-node-id]').nth(1)).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
});

test('M2 rounded rectangle uses set roundness and polygon exports as an editable shape', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('spinbutton', { name: 'Roundness', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Apply set style' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Roundness', exact: true })).toHaveValue('3');
  await page.getByRole('button', { name: 'Add rounded rectangle' }).click();
  await expect(page.locator('.canvas svg rect[data-node-id]')).toHaveAttribute('rx', '3');
  await page.getByRole('button', { name: 'Add polygon' }).click();
  await expect(page.locator('.canvas svg polygon[data-node-id]')).toBeVisible();
  let downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const exported = await readFile((await (await downloadPromise).path())!, 'utf8');
  expect(exported).toContain('rx="3" ry="3"');
  expect(exported).toContain('<polygon');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.canvas svg polygon[data-node-id]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('.canvas svg polygon[data-node-id]')).toBeVisible();
  await page.reload();
  await expect(page.locator('.canvas svg polygon[data-node-id]')).toBeVisible();
  downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const saved = (await decodeProjectArchive(await readFile((await (await downloadPromise).path())!))).project;
  expect(saved.icons[0]!.nodes.map(node => node.type)).toEqual(['rect', 'polyline']);
});

test('M2 rectangle roundness edits are reversible and reject out-of-range values', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rounded rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  const rect = page.locator('.canvas svg rect[data-node-id]');
  await expect(rect).toHaveAttribute('rx', '2');
  await page.getByRole('spinbutton', { name: 'Shape roundness' }).fill('3.5');
  await page.getByRole('button', { name: 'Apply shape roundness' }).click();
  await expect(rect).toHaveAttribute('rx', '3.5');
  await expect(rect).toHaveAttribute('ry', '3.5');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  expect(await readFile((await (await downloadPromise).path())!, 'utf8')).toContain('rx="3.5" ry="3.5"');
  await page.getByRole('spinbutton', { name: 'Shape roundness' }).fill('9');
  await page.getByRole('button', { name: 'Apply shape roundness' }).click();
  await expect(page.getByRole('alert')).toContainText('Roundness must fit inside the rectangle');
  await expect(rect).toHaveAttribute('rx', '3.5');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rect).toHaveAttribute('rx', '2');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(rect).toHaveAttribute('rx', '3.5');
  await page.reload();
  await expect(rect).toHaveAttribute('rx', '3.5');
  await page.getByRole('button', { name: 'Add polygon' }).click();
  await page.getByRole('button', { name: 'Polyline layer' }).click();
  // A closed filled polygon has no corner radius of its own: Roundness rounds its corners as a filled shape instead.
  await expect(page.getByRole('spinbutton', { name: 'Shape roundness' })).toHaveCount(0);
  await expect(page.getByRole('spinbutton', { name: 'Round corners (radius)', exact: true })).toBeEnabled();
});

test('M1 open polyline uses the set stroke and exports without a fill', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1' })).toBeVisible();
  await page.getByRole('spinbutton', { name: 'Set stroke width' }).fill('2.25');
  await page.getByRole('button', { name: 'Apply set style' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Set stroke width' })).toHaveValue('2.25');
  await page.getByRole('button', { name: 'Add polyline' }).click();
  const line = page.locator('.canvas svg polyline[data-node-id]');
  await expect(line).toHaveAttribute('stroke-width', '2.25');
  await expect(line).toHaveAttribute('fill', 'none');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const exported = await readFile((await (await downloadPromise).path())!, 'utf8');
  expect(exported).toContain('<polyline');
  expect(exported).toContain('fill="none" stroke="currentColor" stroke-width="2.25"');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(line).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(line).toBeVisible();
});

test('M1 composite browser icon exports byte-identically through the CLI', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add ellipse' }).click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByLabel('Fill color').fill('#336699');
  await page.getByRole('button', { name: 'Apply fill color' }).click();
  await page.getByRole('button', { name: 'Ellipse layer' }).click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Group selection', exact: true }).click();
  await page.getByRole('button', { name: 'Move right' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  const download = await downloadPromise;
  const browserSvg = await readFile((await download.path())!);
  const saved = await page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const get = db.transaction('projects', 'readonly').objectStore('projects').get(id);
    const row = await new Promise<unknown>((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    db.close();
    return row;
  }) as SavedProject;
  const project = ProjectDispatcher.replay(saved.snapshot, saved.journal).project!;
  const dir = await mkdtemp(join(tmpdir(), 'iconforge-m1-cli-'));
  try {
    const archivePath = join(dir, 'project.iconproj');
    const out = join(dir, 'out');
    await writeFile(archivePath, await encodeProjectArchive(project));
    execFileSync(process.execPath, ['apps/cli/dist/iconforge.mjs', 'compile', archivePath,
      '--profile', 'web-svg', '--out', out], { cwd: process.cwd() });
    expect(await readFile(join(out, 'icon-1.svg'))).toEqual(browserSvg);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('M1 three-icon project keeps edits and browser CLI parity across reload', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('button', { name: 'Move right' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add outlined ellipse' }).click();
  await page.getByRole('button', { name: 'Ellipse layer' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await page.getByRole('button', { name: 'Move right' }).click();
  await page.getByRole('button', { name: 'icon-1' }).click();
  await expect(page.locator('svg rect[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'icon-3' }).click();
  await expect(page.locator('svg line[data-node-id]')).not.toHaveAttribute('transform');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('svg line[data-node-id]')).toHaveAttribute('transform', 'matrix(1 0 0 1 1 0)');
  await page.reload();
  const browserSvgs = new Map<string, Buffer>();
  for (const name of ['icon-1', 'icon-2', 'icon-3']) {
    await page.getByRole('button', { name }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export SVG' }).click();
    browserSvgs.set(`${name}.svg`, await readFile((await (await downloadPromise).path())!));
  }
  const saved = await page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const get = db.transaction('projects', 'readonly').objectStore('projects').get(id);
    const row = await new Promise<unknown>((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    db.close();
    return row;
  }) as SavedProject;
  const project = ProjectDispatcher.replay(saved.snapshot, saved.journal).project!;
  const dir = await mkdtemp(join(tmpdir(), 'iconforge-m1-multi-'));
  try {
    const archivePath = join(dir, 'project.iconproj');
    const out = join(dir, 'out');
    await writeFile(archivePath, await encodeProjectArchive(project));
    execFileSync(process.execPath, ['apps/cli/dist/iconforge.mjs', 'compile', archivePath,
      '--profile', 'web-svg', '--out', out], { cwd: process.cwd() });
    for (const [name, browserSvg] of browserSvgs) expect(await readFile(join(out, name))).toEqual(browserSvg);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('M1 editor passes automated WCAG 2.2 AA checks', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  const audit = () => page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{
      violations: { id: string; nodes: { target: string[] }[] }[] }>; } }).axe;
    const results = await axe.run(document, { runOnly: { type: 'tag',
      values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return results.violations.map(violation => ({ id: violation.id,
      targets: violation.nodes.map(node => node.target.join(' ')) }));
  });
  expect(await audit()).toEqual([]);
  await page.getByRole('button', { name: 'Set overview' }).click();
  // The overview is a deferred chunk: audit it once it is there, not while its first frame is still being bound.
  await expect(page.getByRole('searchbox', { name: 'Find icons' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Select icon-1' })).toBeVisible();
  expect(await audit()).toEqual([]);
  await page.getByRole('button', { name: 'Return to editor' }).click();
  await page.getByRole('button', { name: 'Preview sizes' }).click();
  expect(await audit()).toEqual([]);
});

test('M1 phone preview controls meet the 44 pixel target minimum', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 900, height: 844 }, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('button', { name: 'Add icon' }).click();
    await page.getByRole('button', { name: 'Add rectangle' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText('Mobile preview only')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add rectangle' })).toBeDisabled();
    await expect(page.locator('svg rect[data-node-id]')).toHaveCount(1);
    const controls = page.locator('button:visible');
    for (let index = 0; index < await controls.count(); index++) {
      const rect = await controls.nth(index).boundingBox();
      // 0.01 px of slack: bounding boxes are float32 differences, so a 44 px box at a fractional x reads 43.99998 in Firefox.
      expect(rect?.height).toBeGreaterThanOrEqual(43.99);
      expect(rect?.width).toBeGreaterThanOrEqual(43.99);
    }
  } finally { await context.close(); }
});

test('M3 starter picker scales: lazy library, search, category filter and pagination', async ({ page }) => {
  const scripts: string[] = [];
  page.on('response', response => { if (response.url().endsWith('.js')) scripts.push(response.url()); });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  const before = scripts.length;
  await page.getByRole('button', { name: 'Pick starter' }).click();
  const summary = page.locator('.starter-picker [role="status"]');
  await expect(summary).toHaveText(/Showing 1–24 of (\d{3,}) starters/);
  expect(scripts.length).toBeGreaterThan(before);
  const total = Number((await summary.innerText()).match(/of (\d+)/)![1]);
  expect(total).toBeGreaterThanOrEqual(300);
  await page.getByRole('button', { name: 'Next starters' }).click();
  await expect(summary).toHaveText(/Showing 25–48 of/);
  await page.getByRole('combobox', { name: 'Starter category' }).selectOption('Weather');
  await expect(summary).toHaveText(/Showing 1–\d+ of \d+ starters/);
  await page.getByRole('searchbox', { name: 'Search starters' }).fill('lightning');
  await page.locator('.starter-list').getByRole('button', { name: 'Cloud lightning', exact: true }).click();
  await expect(page.getByRole('button', { name: 'cloud-lightning' })).toBeVisible();
  await page.locator('.asset').filter({ hasText: 'cloud-lightning' }).click();
  await expect(page.locator('.canvas svg [data-node-id]').first()).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search starters' }).fill('zzzz-none');
  await expect(summary).toHaveText('No matching starters');
});

async function axeViolations(page: import('@playwright/test').Page) {
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{
      violations: { id: string; nodes: { target: string[] }[] }[] }>; } }).axe;
    const results = await axe.run(document, { runOnly: { type: 'tag',
      values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return results.violations.map(violation => ({ id: violation.id,
      targets: violation.nodes.map(node => node.target.join(' ')) }));
  });
}

test('WU-14 beginner home offers three starts, honest Describe, and a visual language choice', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await expect(page.getByRole('heading', { name: 'What do you want to make?' })).toBeVisible();
  const describe = page.getByRole('button', { name: 'Describe', exact: true });
  await expect(describe).toBeDisabled();
  await expect(describe).toHaveAccessibleDescription(/not available yet/);
  await expect(page.getByText('No saved projects in this browser yet.')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.getByLabel('Icon grid size').selectOption('16');
  await page.getByLabel('Starting style').selectOption('filled');
  await page.getByLabel('Starting stroke weight').fill('2');
  await page.getByLabel('Starting roundness').fill('3');
  await page.getByRole('button', { name: 'Build from shapes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.getByLabel('Visual language')).toHaveValue('filled');
  await expect(page.getByRole('spinbutton', { name: 'Set stroke width' })).toHaveValue('2');
  await expect(page.getByRole('spinbutton', { name: 'Roundness', exact: true })).toHaveValue('3');
  await expect(page.getByText('16 × 16 icon grid')).toBeVisible();

  await page.getByRole('button', { name: 'Projects' }).click();
  await expect(page.locator('.recent-projects').getByRole('button', { name: /Untitled project · 1 icon$/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Pick & modify', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search starters' })).toBeVisible();
  await page.getByRole('button', { name: 'Projects' }).click();
  await expect(page.locator('.recent-projects button')).toHaveCount(2);
  await page.locator('.recent-projects button').first().click();
  await expect(page.getByRole('heading', { name: 'What do you want to make?' })).toHaveCount(0);
});

test('WU-14 import existing set creates a project from several SVG files', async ({ page }) => {
  await page.goto(baseUrl);
  await expect(page.getByRole('button', { name: 'Create project' })).toBeEnabled();
  const svg = (shape: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${shape}</svg>`);
  await page.getByLabel('Import existing set').setInputFiles([
    { name: 'alpha.svg', mimeType: 'image/svg+xml', buffer: svg('<rect width="8" height="8"/>') },
    { name: 'beta.svg', mimeType: 'image/svg+xml', buffer: svg('<circle cx="12" cy="12" r="6"/>') },
    { name: 'broken.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg') },
    { name: 'shiny.svg', mimeType: 'image/svg+xml', buffer: svg('<radialGradient id="g"><stop stop-color="gold"/></radialGradient><rect width="8" height="8" fill="url(#g)"/>') },
  ]);
  await expect(page.getByRole('button', { name: 'alpha', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'beta', exact: true })).toBeVisible();
  await expect(page.getByText('Imported 3 of 4 files')).toBeVisible();
  await expect(page.getByText(/broken\.svg: skipped/)).toBeVisible();
  // ADR-028: a gradient no longer skips the file; it is converted and the person is told.
  await expect(page.getByText('shiny.svg: Gradient replaced with flat colour #FFD700 on 1 rectangle (line 1): icons use flat colours. '
    + 'The original file is kept in the project.')).toBeVisible();
});

test('WU-14 capability matrix gives one-line reasons and no conversion', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.getByText('Weight: Select a shape to use this control.')).toBeVisible();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Line layer' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Stroke width', exact: true })).toBeEnabled();
  await expect(page.getByText('Roundness: Caps and joins follow the set style')).toBeVisible();
  await expect(page.getByText('Colour: Line colour follows the set colour token')).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Thicken by (negative thins)', exact: true })).toBeEnabled();
  await expect(page.getByRole('spinbutton', { name: 'Shape roundness' })).toBeEnabled();
  await expect(page.getByText('Select two or more unlocked shapes')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Convert outline ↔ filled' })).toBeDisabled();
  expect(await axeViolations(page)).toEqual([]);
});

test('WU-15 reopening after a crash reports recovered changes with an inspector', async ({ page }) => {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    // Simulate a crash: the clean-exit marker never reaches storage.
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('iconforge:session:') && value.startsWith('clean')) return;
      set.call(this, key, value);
    };
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  // Wait for each command's visible result: the status chip alone can still show the previous save.
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add rectangle', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  await page.reload();
  await expect(page.getByText('Recovered 5 changes')).toBeVisible();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Inspect changes' }).click();
  await expect(page.getByRole('list', { name: 'Recovered changes list' }).getByRole('listitem')).toHaveCount(5);
  await expect(page.getByText('node: add')).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByText(/Recovered \d+ changes/)).toHaveCount(0);
});

test('WU-15 a clean reload shows no recovered-changes banner and the exact save chips', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  // The icon appears only after its journal write completes; the status chip alone can show the prior save.
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  await page.reload();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.getByText(/Recovered \d+ change/)).toHaveCount(0);
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
});

/** The stored revision of the open project, read straight from IndexedDB. */
const storedRevision = (page: import('@playwright/test').Page): Promise<number> => page.evaluate(async () => {
  const id = localStorage.getItem('iconforge:last-project')!;
  const request = indexedDB.open('iconforge-web-v1');
  const db = await new Promise<IDBDatabase>((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
  const get = db.transaction('projects', 'readonly').objectStore('projects').get(id);
  const row = await new Promise<{ revision: number } | undefined>((done, fail) => { get.onsuccess = () => done(get.result); get.onerror = () => fail(get.error); });
  db.close();
  return row?.revision ?? 0;
});

// The pagehide marker used to be skipped while a save was pending, so a reload that landed on an in-flight save (slow runner, UI already
// showing the edit) was reported as a crash. The orderly exit is now recorded with the revision the save will reach and judged against storage.
test('WU-15 an orderly exit with a save still in flight is not a crash, and the save lands', async ({ page }) => {
  await page.addInitScript(() => {
    // Once armed, the app is never told that an IndexedDB transaction completed: its save stays pending, while the write itself commits.
    const original = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!;
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { configurable: true, get() { return original.get!.call(this); },
      set(handler: ((event: Event) => void) | null) {
        original.set!.call(this, typeof handler === 'function'
          ? (event: Event) => { if (!(window as unknown as { __holdSaves?: boolean }).__holdSaves) handler.call(this, event); }
          : handler);
      } });
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add rectangle', exact: true })).toBeEnabled();
  const before = await storedRevision(page);
  await page.evaluate(() => { (window as unknown as { __holdSaves: boolean }).__holdSaves = true; });
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  await expect.poll(() => storedRevision(page)).toBe(before + 1);
  await page.reload();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  await expect(page.getByText(/Recovered \d+ change/)).toHaveCount(0);
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
});

test('WU-15 an exit marker whose save never reached storage is still reported as recovered changes', async ({ page }) => {
  await page.addInitScript(() => {
    // The real exit marker is dropped (as in a crash); the test plants its own with the unpatched setter.
    const set = Storage.prototype.setItem;
    (window as unknown as { __rawSet: typeof set }).__rawSet = set;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('iconforge:session:') && value.startsWith('clean')) return;
      set.call(this, key, value);
    };
  });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect(page.locator('.status')).toHaveText('Saved in browser only');
  const revision = await storedRevision(page);
  await page.evaluate(async rev => {
    const id = localStorage.getItem('iconforge:last-project')!;
    (window as unknown as { __rawSet: Storage['setItem'] }).__rawSet.call(localStorage, `iconforge:session:${id}`, `clean@${rev + 1}`);
  }, revision);
  await page.reload();
  await expect(page.getByText(/Recovered \d+ changes/)).toBeVisible();
});

test('WU-15 storage cleared: the project is restored from its saved file', async ({ page, browser }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add rectangle', exact: true }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const bytes = await readFile((await (await downloadPromise).path())!);

  const cleared = await browser.newContext();
  try {
    const fresh = await cleared.newPage();
    await fresh.goto(baseUrl);
    await expect(fresh.getByRole('button', { name: 'Create project' })).toBeEnabled();
    await expect(fresh.getByText('No saved projects in this browser yet.')).toBeVisible();
    await fresh.getByLabel('Open project file').setInputFiles({ name: 'backup.iconproj',
      mimeType: 'application/zip', buffer: bytes });
    await expect(fresh.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
    await expect(fresh.locator('svg rect[data-node-id]')).toHaveCount(1);
    await expect(fresh.getByRole('status').filter({ hasText: 'Restored from project file' })).toBeVisible();
    await expect(fresh.locator('.status')).toHaveText('Saved to file');
    await fresh.getByRole('button', { name: 'Add ellipse', exact: true }).click();
    await expect(fresh.locator('.status')).toHaveText('Saved in browser only');
  } finally { await cleared.close(); }
});

test('WU-16 export wizard previews files and licences, disables unavailable targets and downloads an SVG package', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Pick starter' }).click();
  await page.locator('.starter-list').getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('LICENSES.txt');
  await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('ATTRIBUTIONS.md');
  await expect(dialog.locator('.export-licence')).toContainText('MIT: 1');
  for (const name of ['PNG images', 'ICO']) await expect(dialog.getByRole('radio', { name: new RegExp(name) })).toBeEnabled();
  await expect(dialog.getByRole('radio', { name: /Icon font/ })).toBeEnabled();
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{
      violations: { id: string }[] }> } }).axe;
    return (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations.map(v => v.id);
  });
  expect(violations).toEqual([]);
  await dialog.getByRole('radio', { name: /SVG sprite/ }).check();
  await expect(dialog.getByRole('list', { name: 'Files in this export' })).toContainText('sprite.svg');
  await dialog.getByRole('radio', { name: /SVG files/ }).check();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const files = unzipSync(await readFile((await (await download).path())!));
  expect(Object.keys(files).sort()).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'home.svg', 'manifest.json']);
  expect(new TextDecoder().decode(files['LICENSES.txt'])).toContain('SPDX-License-Identifier: MIT');
  await expect(dialog).toHaveCount(0);
});

test('Export wizard builds framework packages in the compiler worker with the chosen frameworks and package name', async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Pick starter' }).click();
  await page.locator('.starter-list').getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: /Framework packages/ }).check();
  const files = dialog.getByRole('list', { name: 'Files in this export' });
  await expect(files).toContainText('react/package.json');
  await expect(files).toContainText('angular/package.json');
  await dialog.getByRole('checkbox', { name: 'Vue' }).uncheck();
  await dialog.getByRole('checkbox', { name: 'Angular' }).uncheck();
  await expect(files).not.toContainText('angular/package.json');
  const name = dialog.getByRole('textbox', { name: 'npm package name' });
  await name.fill('Bad Name');
  await name.press('Tab');
  await expect(dialog.getByRole('alert')).toContainText('lower-case npm name');
  await name.fill('@acme/icons');
  await name.press('Tab');
  await expect(files).toContainText('web-component/index.js');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const zip = unzipSync(await readFile((await (await download).path())!));
  const roots = [...new Set(Object.keys(zip).map(path => path.split('/')[0]))].sort();
  expect(roots).toEqual(['manifest.json', 'react', 'web-component']);
  expect(JSON.parse(new TextDecoder().decode(zip['react/package.json'])).name).toBe('@acme/icons-react');
});

test('WU-14/15 leftovers: Padding is a journalled set control and an opened file handle receives later saves', async ({ page, browser }) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  const padding = page.getByRole('spinbutton', { name: 'Padding' });
  await padding.fill('3');
  await page.getByRole('button', { name: 'Apply padding' }).click();
  await expect(padding).toHaveValue('3');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(padding).toHaveValue('2');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(padding).toHaveValue('3');
  await padding.fill('9');
  await page.getByRole('button', { name: 'Apply padding' }).click();
  await expect(page.getByRole('alert')).toContainText('Enter a padding from 0 to 6');
  await padding.fill('3');
  await page.getByRole('button', { name: 'Apply padding' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const bytes = await readFile((await (await downloadPromise).path())!);
  expect((await decodeProjectArchive(bytes)).project.designSystem.safeArea).toEqual({ top: 3, right: 3, bottom: 3, left: 3 });

  const fresh = await browser.newContext({ acceptDownloads: true });
  try {
    const other = await fresh.newPage();
    await other.exposeFunction('readSource', () => bytes.toString('base64'));
    await other.addInitScript(() => {
      const w = window as unknown as { __writes: number[]; readSource: () => Promise<string>; showOpenFilePicker: unknown };
      w.__writes = [];
      w.showOpenFilePicker = async () => [{
        getFile: async () => { const raw = atob(await w.readSource()); const data = Uint8Array.from(raw, ch => ch.charCodeAt(0));
          return { size: data.length, arrayBuffer: async () => data.buffer }; },
        queryPermission: async () => 'granted',
        createWritable: async () => ({ write: async (data: Uint8Array) => { w.__writes.push(data.length); }, close: async () => undefined }),
      }];
    });
    await other.goto(baseUrl);
    await other.getByLabel('Open project file').click();
    await expect(other.getByRole('spinbutton', { name: 'Padding' })).toHaveValue('3');
    await expect(other.locator('.status')).toHaveText('Saved to file');
    await other.getByRole('button', { name: 'Add ellipse', exact: true }).click();
    await expect(other.locator('.status')).toHaveText('Saved in browser only');
    await other.getByRole('button', { name: 'Save project' }).click();
    await expect(other.locator('.status')).toHaveText('Saved to file');
    expect(await other.evaluate(() => (window as unknown as { __writes: number[] }).__writes)).toHaveLength(1);
  } finally { await fresh.close(); }
});

async function startHomeProject(page: import('@playwright/test').Page): Promise<void> {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Pick starter' }).click();
  await page.locator('.starter-list').getByRole('button', { name: 'Home', exact: true }).click();
}

test('WU-22 PNG and ICO export run in the compiler worker and match the Node compiler byte for byte', async ({ page }) => {
  await startHomeProject(page);
  const projectDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project' }).click();
  const { project } = await decodeProjectArchive(await readFile((await (await projectDownload).path())!));
  const rasterizer = await nodeRasterizer();
  await page.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: /PNG images/ }).check();
  const files = dialog.getByRole('list', { name: 'Files in this export' });
  await expect(files).toContainText('home-16.png');
  await expect(files).toContainText('home-256.png');
  await dialog.getByText('Advanced settings').click();
  await dialog.getByRole('checkbox', { name: '256' }).uncheck();
  await expect(files).not.toContainText('home-256.png');
  await dialog.getByRole('checkbox', { name: '256' }).check();
  const pngDownload = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const png = unzipSync(await readFile((await (await pngDownload).path())!));
  const expectedPng = compileProfile(scopeForExport(project, 'png', DEFAULT_ADVANCED), 'wizard', rasterizer);
  expect(Object.keys(png)).toEqual([...Object.keys(expectedPng.artifacts), 'manifest.json'].sort());
  for (const [path, bytes] of Object.entries(expectedPng.artifacts)) expect(Buffer.from(png[path]!).equals(Buffer.from(bytes)), path).toBe(true);
  expect(Buffer.from(png['manifest.json']!).equals(Buffer.from(expectedPng.manifestBytes))).toBe(true);
  expect(JSON.parse(new TextDecoder().decode(png['manifest.json']))).toMatchObject({ compilerVersion: expect.stringMatching(/^0\.3\.0\+wasm\.resvg-[0-9a-f]{16}$/) });
  expect(decodePng(png['home-64.png']!)).toMatchObject({ width: 64, height: 64 });

  await page.getByRole('button', { name: 'Export…' }).click();
  await dialog.getByRole('radio', { name: /ICO/ }).check();
  await expect(files).toContainText('home.ico');
  const icoDownload = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const ico = unzipSync(await readFile((await (await icoDownload).path())!));
  const expectedIco = compileProfile(scopeForExport(project, 'ico', DEFAULT_ADVANCED), 'wizard', rasterizer);
  expect(Buffer.from(ico['home.ico']!).equals(Buffer.from(expectedIco.artifacts['home.ico']!))).toBe(true);
  expect(decodeIco(ico['home.ico']!).map(frame => frame.size)).toEqual([16, 32, 48, 256]);
});

test('WU-22 a failed raster engine disables PNG and ICO with a reason while editing and SVG export continue', async ({ page }) => {
  await page.route('**/assets/resvg/index_bg.wasm', route => route.abort());
  await startHomeProject(page);
  await page.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: /PNG images/ }).click();
  await expect(dialog.getByRole('radio', { name: /^PNG images/ })).toBeDisabled();
  await expect(dialog.getByRole('radio', { name: /^ICO/ })).toBeDisabled();
  await expect(dialog).toContainText('raster engine could not be loaded');
  await expect(dialog.getByRole('radio', { name: /SVG files/ })).toBeChecked();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  expect(Object.keys(unzipSync(await readFile((await (await download).path())!))).sort()).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'home.svg', 'manifest.json']);
  await expect(page.getByRole('button', { name: 'Add rectangle', exact: true })).toBeEnabled();
});
