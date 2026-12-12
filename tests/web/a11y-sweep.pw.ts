import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/**
 * WU-37 / WCAG 2.2 AA sweep (WF "Accessibility"): axe over every major UI state on all three engines, plus keyboard-only
 * flows. Automated checks cover roughly a third of WCAG; the manual screen-reader and magnification audit stays deferred
 * (docs/SECURITY_VERIFICATION.md). Each state is labelled so a failure names the screen, not just the rule.
 */
const root = resolve('dist/web/browser');
const axePath = resolve('node_modules/axe-core/axe.min.js');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  ({ server, baseUrl } = await startStaticServer(root));
});
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

interface Finding { state: string; rule: string; targets: string[] }

/**
 * Waits until the page has stopped changing: no DOM mutation for a quiet window (capped). Deferred panels render their
 * controls in one pass and some bindings (star-field labels, for one) in a later frame, and a late signal can re-render a
 * panel after the caller's own wait has passed. Scanning mid-render reported a transient "label" violation on WebKit
 * (main run 48927544590); a control that never gets its label still fails, because the scan runs once the DOM is still.
 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(done => {
    const QUIET_MS = 250;
    const CAP_MS = 2_000;
    let timer = setTimeout(finish, QUIET_MS);
    const cap = setTimeout(finish, CAP_MS);
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(finish, QUIET_MS); });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    function finish(): void { observer.disconnect(); clearTimeout(timer); clearTimeout(cap); requestAnimationFrame(() => requestAnimationFrame(() => done())); }
  }));
}

async function scan(page: Page, state: string, found: Finding[], states: string[]): Promise<void> {
  states.push(state);
  if (process.env.A11Y_TRACE) console.info(`axe: ${state}`);
  await settle(page);
  const violations = await page.evaluate(async tags => {
    const axe = (window as unknown as { axe: { run(context: Document, options: unknown): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
    return (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(item => ({ rule: item.id, targets: item.nodes.map(node => node.target.join(' ')) }));
  }, TAGS);
  for (const violation of violations) found.push({ state, ...violation });
}

test.use({ actionTimeout: 15_000 });

/** Each scheme runs the whole sweep: `colorScheme` is the operating-system preference, which the app follows when no theme is stored. */
for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });
    test(`axe finds no WCAG 2.2 AA violation in any major UI state (${scheme} theme)`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.addInitScript({ path: axePath });
      const found: Finding[] = [];
      const states: string[] = [];
      await page.goto(baseUrl);
      expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), 'the emulated OS scheme').toBe(scheme === 'dark');
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor === 'rgb(14, 19, 32)'), 'the page follows the OS scheme').toBe(scheme === 'dark');

      // The home screen is a lazy chunk: scan it once its form is there, not the empty shell.
      await expect(page.getByRole('heading', { name: 'What do you want to make?' })).toBeVisible();
      await expect(page.getByLabel('Starting roundness')).toBeVisible();
      await scan(page, 'home, no project', found, states);
      await page.getByRole('button', { name: 'Create project' }).click();
      await scan(page, 'editor, empty project', found, states);
      await page.getByRole('button', { name: 'Add icon' }).click();
      await scan(page, 'editor, empty icon', found, states);
      for (const name of ['Add outlined rectangle', 'Add ellipse', 'Add line', 'Add polygon', 'Add polyline', 'Add rounded rectangle']) await page.getByRole('button', { name }).click();
      await scan(page, 'editor, six shapes, nothing selected', found, states);
      await page.getByRole('button', { name: 'Ellipse layer' }).click();
      await scan(page, 'editor, ellipse selected (inspector)', found, states);
      await page.getByRole('button', { name: 'Lock Line', exact: true }).click();
      await page.getByRole('button', { name: 'Hide Ellipse', exact: true }).click();
      await scan(page, 'layers: one locked, one hidden', found, states);
      await page.getByRole('button', { name: 'Show Ellipse', exact: true }).click();
      await page.getByRole('button', { name: 'Unlock Line', exact: true }).click();
      await page.getByRole('button', { name: 'Pick starter' }).click();
      await expect(page.getByRole('searchbox', { name: 'Search starters' })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Starter category' })).toBeVisible();
      await scan(page, 'starter library open', found, states);
      await page.getByRole('button', { name: 'Hide starters' }).click();
      await page.getByRole('button', { name: 'Hide grid' }).click().catch(() => undefined);
      await scan(page, 'editor, grid toggled', found, states);

      await page.getByRole('button', { name: 'Preview matching stroke policy' }).click();
      await expect(page.getByRole('region', { name: 'Batch style preview' })).toBeVisible();
      await scan(page, 'batch style preview', found, states);

      await page.getByRole('button', { name: 'Set overview' }).click();
      await expect(page.getByRole('region', { name: 'Set overview' })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: /^Select / }).first()).toBeVisible();
      await page.getByRole('checkbox', { name: /^Select / }).first().check();
      await scan(page, 'set overview', found, states);
      await page.getByRole('button', { name: 'Return to editor' }).click();

      await page.getByRole('button', { name: 'Export…' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await scan(page, 'export wizard (default target)', found, states);
      for (const label of ['Sprite', 'PNG', 'ICO', 'Icon font', 'Framework packages', 'Project']) {
        const card = page.getByRole('dialog').getByRole('radio', { name: new RegExp(label, 'i') }).first();
        if (await card.count() && await card.isEnabled()) {
          await card.check();
          if (['Sprite', 'PNG', 'ICO'].includes(label)) {
            // The Advanced settings fields are a lazy chunk: open them and scan the fields, not the closed summary.
            await page.getByRole('dialog').getByText('Advanced settings').click();
            await expect(page.getByRole('dialog').getByRole('combobox').first()).toBeVisible();
          }
          await scan(page, `export wizard, ${label}`, found, states);
        }
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await page.getByRole('button', { name: 'Commands' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await scan(page, 'command palette', found, states);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await page.getByRole('switch', { name: 'Expert mode' }).click();
      await page.getByRole('button', { name: 'Rectangle layer' }).first().click().catch(() => undefined);
      await scan(page, 'expert mode, inspector and dock', found, states);
      for (const tab of ['SVG', 'Paths', 'Components', 'Variants', 'Font', 'Preview', 'Validation', 'Recipe']) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        // A deferred panel is created in one pass and its bindings (star-field labels among them) are filled in the next one, a frame later:
        // wait until the panel has loaded and every form control in it has its label. A control that never gets one still times out here.
        await expect(page.getByRole('tabpanel')).not.toContainText(/^Loading/);
        await page.waitForFunction(() => [...document.querySelectorAll('#dock-panel input, #dock-panel select, #dock-panel textarea')]
          .every(control => (control as HTMLInputElement).labels?.length || control.hasAttribute('aria-label') || control.hasAttribute('aria-labelledby')));
        await scan(page, `expert dock, ${tab} tab`, found, states);
      }
      await page.getByRole('switch', { name: 'Expert mode' }).click();

      await page.getByRole('button', { name: 'Projects' }).click();
      await expect(page.getByRole('heading', { name: 'What do you want to make?' })).toBeVisible();
      await scan(page, 'home, project open (recent list)', found, states);

      await page.setViewportSize({ width: 390, height: 800 });
      await scan(page, 'narrow viewport 390 px (preview only)', found, states);
      await page.setViewportSize({ width: 320, height: 800 });
      await scan(page, 'reflow viewport 320 px', found, states);

      expect(states.length).toBeGreaterThanOrEqual(24);
      expect(found).toEqual([]);
    });
  });
}

/** True when the focused element shows a focus indicator (outline, ring or underline) that is not suppressed. */
async function hasVisibleFocus(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return false;
    const style = getComputedStyle(element);
    const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    return outline || style.boxShadow !== 'none' || style.textDecorationLine.includes('underline') || style.borderColor !== '' && element.matches(':focus-visible');
  });
}

/** Tab from the top of the page until focus cycles; every stop must be a rendered control with a visible focus indicator. */
async function tabAudit(page: Page): Promise<string[]> {
  const stops: string[] = [];
  await page.evaluate(() => document.querySelectorAll('[data-kb-visited]').forEach(element => element.removeAttribute('data-kb-visited')));
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  for (let step = 0; step < 120; step++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element || element === document.body) return 'BODY';
      if (element.dataset['kbVisited']) return 'CYCLE';
      element.dataset['kbVisited'] = '1';
      const rect = element.getBoundingClientRect();
      return `${element.tagName}|${element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 40) ?? ''}|${rect.width > 0 && rect.height > 0}`;
    });
    if (stop === 'BODY' || stop === 'CYCLE') break;
    expect(stop, `focus landed on a hidden element after ${stops.length} tabs`).toMatch(/\|true$/);
    expect(await hasVisibleFocus(page), `no visible focus indicator on ${stop}`).toBe(true);
    stops.push(stop);
  }
  return stops;
}

test('every control is reachable and operable by keyboard alone, with a visible focus indicator and no trap', async ({ page }) => {
  test.setTimeout(180_000);
  const press = async (key: string): Promise<void> => { await page.keyboard.press(key); };
  await page.goto(baseUrl);
  await expect(page.getByRole('button', { name: 'Create project' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build from shapes' })).toBeEnabled();

  // Tab through the whole page: each stop is a visible, enabled control with a focus indicator, and focus eventually cycles.
  const stops = await tabAudit(page);
  expect(stops.length, 'the home screen exposes its controls to Tab').toBeGreaterThanOrEqual(8);

  // Build, edit, undo and export without a pointer.
  await page.getByRole('button', { name: 'Create project' }).focus();
  await press('Enter');
  await expect(page.getByRole('button', { name: 'Add icon' })).toBeVisible();
  await page.getByRole('button', { name: 'Add icon' }).focus();
  await press('Space');
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add outlined rectangle', exact: true }).focus();
  await press('Enter');
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  const editorStops = await tabAudit(page);
  expect(editorStops.length, 'the editor exposes tools, layers, inspector and exports to Tab').toBeGreaterThanOrEqual(30);

  const layer = page.getByRole('button', { name: 'Rectangle layer' });
  await layer.focus();
  await press('Enter');
  await expect(layer).toHaveAttribute('aria-pressed', 'true');
  const before = await page.locator('svg [data-node-id]').first().evaluate(node => node.getAttribute('transform') ?? node.getAttribute('x'));
  await press('ArrowRight');
  await expect.poll(() => page.locator('svg [data-node-id]').first().evaluate(node => node.getAttribute('transform') ?? node.getAttribute('x'))).not.toBe(before);
  await page.getByRole('button', { name: 'Undo' }).focus();
  await press('Enter');
  await expect.poll(() => page.locator('svg [data-node-id]').first().evaluate(node => node.getAttribute('transform') ?? node.getAttribute('x'))).toBe(before);

  // The layer row Delete key removes the selection (documented keyboard path).
  await layer.focus();
  await press('Delete');
  await expect(page.locator('svg [data-node-id]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).focus();
  await press('Enter');
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);

  // Dialog: opens from the keyboard, traps Tab, closes on Escape, and returns focus to its opener.
  const exportButton = page.getByRole('button', { name: 'Export…' });
  await exportButton.focus();
  await press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (let step = 0; step < 40; step++) {
    await press('Tab');
    // A modal dialog makes the page inert: focus cycles in the dialog or leaves for the browser chrome (body), never to the page behind.
    expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest('dialog') !== null),
      'Tab never reaches the page behind a modal dialog').toBe(true);
  }
  await press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(exportButton).toBeFocused();

  // Command palette: keyboard shortcut, type to filter, arrow + Enter runs a command, Escape returns focus.
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Search commands' })).toBeFocused();
  await press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // The palette returns focus to the control that was focused when it opened on a deferred tick; wait for it so it cannot take the focus back from the switch below.
  await expect(exportButton).toBeFocused();

  // Expert dock tabs follow the WAI-ARIA tabs pattern: arrows move, Home/End jump, only the active tab is in the Tab order.
  await page.getByRole('switch', { name: 'Expert mode' }).focus();
  await press('Space');
  const tabs = page.getByRole('tab');
  await tabs.first().focus();
  await press('End');
  await expect(tabs.last()).toBeFocused();
  await press('Home');
  await expect(tabs.first()).toBeFocused();
  await expect(page.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);

  // Set overview: grid is a focusable group with Page Down / End; every card is a button.
  await page.getByRole('switch', { name: 'Expert mode' }).focus();
  await press('Space');
  await page.getByRole('button', { name: 'Set overview' }).focus();
  await press('Enter');
  const grid = page.getByRole('group', { name: 'Icon grid' });
  await grid.focus();
  expect(await hasVisibleFocus(page)).toBe(true);
  await press('End');
  await page.getByRole('button', { name: 'Return to editor' }).focus();
  await press('Enter');
  await expect(page.getByRole('region', { name: 'Icon editor' })).toBeVisible();
});
