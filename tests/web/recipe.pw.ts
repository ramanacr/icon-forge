import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';
import { unzipSync } from 'fflate';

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

async function storedRow(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
    const get = db.transaction('projects', 'readonly').objectStore('projects').get(id);
    const row = await new Promise<unknown>((done, fail) => { get.onsuccess = () => done(get.result); get.onerror = () => fail(get.error); });
    db.close();
    return JSON.stringify(row);
  });
}

async function axeViolations(page: Page) {
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{
      violations: { id: string; nodes: { target: string[] }[] }[] }>; } }).axe;
    const results = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return results.violations.map(violation => ({ id: violation.id, targets: violation.nodes.map(node => node.target.join(' ')) }));
  });
}

async function openRecipe(page: Page) {
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('tab', { name: 'Recipe', exact: true }).click();
  const panel = page.locator('[data-recipe-panel]');
  await expect(panel).toBeVisible();
  return panel;
}

async function newProject(page: Page): Promise<void> {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
}

const recipe = (radius: number, extra: Record<string, unknown> = {}) => ({ version: 1, canvas: { width: 24, height: 24 }, style: 'outline',
  parameters: { stroke: 1.75, radius },
  nodes: [{ type: 'document', id: 'body', x: 4, y: 2, width: 16, height: 20, radius: '$radius' }, { type: 'medicalCross', id: 'cross', cx: 12, cy: 13, size: 6 }],
  paint: { stroke: 'currentColor', strokeWidth: '$stroke', lineCap: 'round', lineJoin: 'round' }, ...extra });

test('WU-41 recipe editor: live quantized preview, create, update and undo are journalled commands, and the recipe persists', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newProject(page);
  const panel = await openRecipe(page);
  await expect(panel.locator('#recipe-source')).toHaveValue(/"medicalCross"/);
  await expect(panel.getByRole('status').first()).toContainText('The recipe is valid');
  await expect(panel.getByRole('img', { name: 'Recipe preview' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Update this icon' })).toBeDisabled();
  expect(await axeViolations(page)).toEqual([]);

  // An invalid recipe is explained and cannot be applied.
  await panel.locator('#recipe-source').fill('{"version":1,"canvas":{"width":24,"height":24},"style":"outline","nodes":[{"type":"rect","id":"a","x":"alert(1)","y":1,"width":3,"height":3}]}');
  await expect(panel.locator('.recipe-problem').first()).toContainText('does not match the recipe schema');
  await expect(panel.getByRole('button', { name: 'Create icon from recipe' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Revert edits' }).click();

  await panel.getByLabel('New icon name').fill('med-doc');
  await panel.getByRole('button', { name: 'Create icon from recipe' }).click();
  await expect(page.getByRole('button', { name: 'med-doc', exact: true })).toBeVisible();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(2);
  const panelAfter = page.locator('[data-recipe-panel]');
  await expect(panelAfter.getByRole('img', { name: 'Current icon' })).toBeVisible();
  const before = await page.locator('svg path[data-node-id]').first().getAttribute('d');

  // Parameter controls edit the recipe; the preview follows, the icon changes only on Update.
  await panelAfter.getByLabel('radius').fill('6');
  await panelAfter.getByLabel('radius').press('Tab');
  await expect(panelAfter.locator('#recipe-source')).toHaveValue(/"radius": 6/);
  expect(await page.locator('svg path[data-node-id]').first().getAttribute('d')).toBe(before);
  await panelAfter.getByRole('button', { name: 'Update this icon' }).click();
  await expect.poll(() => page.locator('svg path[data-node-id]').first().getAttribute('d')).not.toBe(before);
  await expect(panelAfter.getByRole('button', { name: 'Update this icon' })).toBeDisabled();
  let row = await storedRow(page);
  expect(row).toContain('icon.applyRecipe');
  expect(row).toContain('iconforge.recipes');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => page.locator('svg path[data-node-id]').first().getAttribute('d')).toBe(before);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(() => page.locator('svg path[data-node-id]').first().getAttribute('d')).not.toBe(before);

  // The recipe is part of the project: it is still editable after a reload.
  await page.reload();
  await page.getByRole('button', { name: 'med-doc', exact: true }).click();
  await page.getByRole('tab', { name: 'Recipe', exact: true }).click();
  const reopened = page.locator('[data-recipe-panel]');
  await expect(reopened.getByLabel('radius')).toHaveValue('6');
  row = await storedRow(page);
  expect(row).toContain('"recipeRef"');
});

test('WU-41 AI proposal gateway: invalid and oversized proposals never preview; a valid one is data until confirmed, then one undoable ai-proposal command', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await newProject(page);
  await page.evaluate(() => { (window as unknown as { pwned?: number }).pwned = 0; });
  const panel = await openRecipe(page);
  await panel.getByLabel('New icon name').fill('med-doc');
  await panel.getByRole('button', { name: 'Create icon from recipe' }).click();
  await expect(page.getByRole('button', { name: 'med-doc', exact: true })).toBeVisible();
  const ai = page.locator('[data-recipe-panel]');
  const proposal = ai.getByLabel('Proposal text');
  const review = ai.getByRole('button', { name: 'Review proposal' });
  await expect(ai.getByText('No AI provider is configured')).toBeVisible();
  const revisionBefore = await storedRow(page);

  for (const [text, message] of [
    ['Sure! Here is <svg onload="window.pwned=1">', 'not valid JSON'],
    ['x'.repeat(70 * 1024), 'limited to 64 KiB'],
    [JSON.stringify(recipe(2, { nodes: [{ type: 'script', id: 's', src: 'https://evil.example/x.js' }] })), 'does not match the recipe schema'],
    [JSON.stringify(recipe(2, { canvas: { width: 32, height: 32 } })), 'keep its size'],
  ] as const) {
    await proposal.fill(text);
    await review.click();
    await expect(ai.locator('[data-proposal-error]')).toContainText(message);
    await expect(ai.locator('[data-proposal-review]')).toHaveCount(0);
  }
  expect(await storedRow(page)).toBe(revisionBefore);

  const rationale = '<img src=x onerror="window.pwned=1"> Rounder corners \u202e';
  await proposal.fill(JSON.stringify({ kind: 'iconforge.recipe-proposal', version: 1, recipe: recipe(5), rationale }));
  await review.click();
  const preview = ai.locator('[data-proposal-review]');
  await expect(preview).toBeVisible();
  await expect(preview.locator('[data-rationale]')).toContainText('<img src=x onerror="window.pwned=1"> Rounder corners');
  await expect(preview.locator('img')).toHaveCount(0);
  await expect(preview.getByText('Parameter radius 2 → 5')).toBeVisible();
  await expect(preview).toContainText('1 changed');
  await expect(ai.getByRole('img', { name: 'Proposal preview' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { pwned: number }).pwned)).toBe(0);
  expect(await axeViolations(page)).toEqual([]);
  // Reviewing is not applying: nothing was journalled.
  expect(await storedRow(page)).toBe(revisionBefore);
  const d = await page.locator('svg path[data-node-id]').first().getAttribute('d');

  await preview.getByRole('button', { name: 'Apply proposal' }).click();
  await expect.poll(() => page.locator('svg path[data-node-id]').first().getAttribute('d')).not.toBe(d);
  await expect(ai.locator('[data-proposal-review]')).toHaveCount(0);
  const row = await storedRow(page);
  expect(row).toContain('"kind":"ai-proposal"');
  expect(row.match(/"kind":"ai-proposal"/g)).toHaveLength(1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => page.locator('svg path[data-node-id]').first().getAttribute('d')).toBe(d);
});

test('WU-41 provider interface: a registered mock provider receives exactly the shown request, its reply is only data, and Describe stays honest', async ({ page }) => {
  await page.addInitScript({ path: axePath });
  await page.addInitScript(() => {
    localStorage.setItem('iconforge:flag:ai', '1');
    const requests: unknown[] = [];
    (window as unknown as Record<string, unknown>).seenRequests = requests;
    (window as unknown as Record<string, unknown>).iconforgeProposalProviders = [{ id: 'mock', label: 'Mock provider',
      propose: async (request: unknown) => {
        requests.push(request);
        return JSON.stringify({ kind: 'iconforge.recipe-proposal', version: 1, rationale: 'A new badge', recipe: {
          version: 1, canvas: { width: 24, height: 24 }, style: 'filled', parameters: { r: 6 },
          nodes: [{ type: 'circle', id: 'badge', cx: 12, cy: 12, r: '$r' }], paint: { fill: 'currentColor' } } });
      } }];
  });
  await page.goto(baseUrl);
  await expect(page.getByRole('button', { name: 'Describe', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Describe', exact: true })).toHaveAccessibleDescription(/not available yet.*nothing is sent anywhere/);
  await page.getByRole('button', { name: 'Create project' }).click();
  const panel = await openRecipe(page);
  await panel.getByLabel('Name if the proposal creates an icon').fill('badge');
  await panel.getByLabel('What should change?').fill('Make a round badge');
  const shown = await panel.getByLabel('Request that will be sent to the provider').textContent();
  expect(JSON.parse(shown!)).toEqual({ contract: 'iconforge.recipe-proposal', instruction: 'Make a round badge', recipe: null });
  expect(await page.evaluate(() => (window as unknown as { seenRequests: unknown[] }).seenRequests.length)).toBe(0);
  expect(await axeViolations(page)).toEqual([]);
  await panel.getByRole('button', { name: 'Send request' }).click();
  const review = panel.locator('[data-proposal-review]');
  await expect(review).toContainText('A new badge');
  await expect(review).toContainText('New recipe with 1 node');
  expect(await page.evaluate(() => (window as unknown as { seenRequests: unknown[] }).seenRequests)).toEqual([JSON.parse(shown!)]);
  await review.getByRole('button', { name: 'Apply proposal' }).click();
  await expect(page.getByRole('button', { name: 'badge', exact: true })).toBeVisible();
  await expect(page.locator('svg ellipse[data-node-id], svg path[data-node-id]')).toHaveCount(1);
  expect(await storedRow(page)).toContain('"kind":"ai-proposal"');
});

test('WU-41 closing the proposal preview returns focus to the Review proposal button, even when the click never focused it', async ({ page }) => {
  await newProject(page);
  const panel = await openRecipe(page);
  const proposal = panel.getByLabel('Proposal text');
  const review = panel.getByRole('button', { name: 'Review proposal' });
  await proposal.fill(JSON.stringify({ kind: 'iconforge.recipe-proposal', version: 1, recipe: recipe(5) }));
  await review.dispatchEvent('click');
  const preview = panel.locator('[data-proposal-review]');
  await expect(preview).toBeVisible();
  await panel.getByRole('button', { name: 'Discard proposal' }).dispatchEvent('click');
  await expect(preview).toHaveCount(0);
  await expect(review).toBeFocused();
  await review.dispatchEvent('click');
  await expect(preview).toBeVisible();
  await preview.getByRole('button', { name: 'Apply proposal' }).dispatchEvent('click');
  await expect(preview).toHaveCount(0);
  // Applying empties the proposal text, which disables Review: focus goes to the text box instead of being lost.
  await expect(proposal).toBeFocused();
});
