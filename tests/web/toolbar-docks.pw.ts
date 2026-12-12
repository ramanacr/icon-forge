import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startStaticServer } from '../helpers/static-server.js';

/** ADR-029 R3: the editing toolbar, the Expert docks and the command palette on star-ng controls, with the icon and label convention. */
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

async function newIcon(page: Page): Promise<void> {
  await page.addInitScript({ path: axePath });
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
}

test('the editing toolbar is groups of icon-only star buttons, each named, with the shortcut in its tooltip', async ({ page }) => {
  await newIcon(page);
  const toolbar = page.locator('.toolbar');
  // The view switch is a primary action: icon plus label. The tools are icon-only.
  await expect(toolbar.getByRole('button', { name: 'Set overview' })).toContainText('Set overview');
  await expect(toolbar.getByRole('group')).toHaveCount(2);
  await expect(toolbar.getByRole('group', { name: 'Add shapes' }).getByRole('button')).toHaveCount(8);
  await expect(toolbar.getByRole('group', { name: 'Edit' }).getByRole('button')).toHaveCount(7);
  for (const button of await toolbar.getByRole('group').getByRole('button').all()) {
    expect((await button.textContent())?.trim(), 'no visible text on an icon-only tool').toBe('');
    expect(await button.getAttribute('aria-label')).toBeTruthy();
    await expect(button.locator('svg[aria-hidden="true"]')).toHaveCount(1);
    await expect(button).not.toHaveAttribute('title', /.+/);
  }
  // Keyboard focus shows the tooltip with the shortcut, and the control keeps announcing the shortcut.
  const undo = toolbar.getByRole('button', { name: 'Undo' });
  await expect(undo).toHaveAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
  await toolbar.getByRole('button', { name: 'Add polyline' }).focus();
  await page.keyboard.press('Tab');
  await expect(undo).toBeFocused();
  await expect(page.getByRole('tooltip')).toContainText(/^Undo\s*(Ctrl|Cmd)\+Z$/);
  // The grid toggle's name and tooltip follow its state.
  await toolbar.getByRole('button', { name: 'Hide grid' }).click();
  await expect(toolbar.getByRole('button', { name: 'Show grid' })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('Expert tools join the toolbar lazily, are described by the reason text and run the operations', async ({ page }) => {
  await newIcon(page);
  const toolbar = page.locator('.toolbar');
  await expect(toolbar.getByRole('group', { name: 'Path and combine tools' })).toHaveCount(0);
  await expect(toolbar.getByRole('button', { name: 'Add path' })).toHaveCount(0);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  const tools = toolbar.getByRole('group', { name: 'Path and combine tools' });
  await expect(tools.getByRole('button')).toHaveCount(6);
  for (const name of ['Add path', 'Union', 'Subtract', 'Intersect', 'Exclude', 'Outline stroke']) {
    await expect(tools.getByRole('button', { name })).toBeVisible();
    await expect(tools.getByRole('button', { name }).locator('svg[aria-hidden="true"]')).toHaveCount(1);
  }
  await expect(tools.getByRole('button', { name: 'Union' })).toHaveAttribute('aria-describedby', 'expert-op-reason');
  await expect(tools.getByRole('button', { name: 'Union' })).toBeDisabled();
  await tools.getByRole('button', { name: 'Add path' }).click();
  await expect(page.locator('svg path[data-node-id]')).toHaveCount(1);
  expect(await axeViolations(page)).toEqual([]);
});

test('Expert docks: path actions are icon-only, the part choice is a radio group, checkboxes are star checkboxes', async ({ page }) => {
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('button', { name: 'Add path' }).click();
  await page.getByRole('tab', { name: 'Paths' }).click();
  await page.locator('.path-node').first().click();
  const dock = page.getByRole('region', { name: 'Playground dock' });
  const actions = dock.getByRole('group', { name: 'Path node actions' });
  for (const name of ['Add node after', 'Delete node', /(Close|Open) path/]) {
    const button = actions.getByRole('button', { name });
    await expect(button).toBeVisible();
    expect((await button.textContent())?.trim()).toBe('');
  }
  const parts = dock.getByRole('radiogroup', { name: 'Edit' });
  await expect(parts.getByRole('radio')).toHaveCount(3);
  await expect(parts.getByRole('radio', { name: 'Node' })).toBeChecked();
  await expect(dock.getByLabel('Node X')).toHaveClass(/star-input/);
  const nodes = await dock.locator('.path-node').count();
  await actions.getByRole('button', { name: 'Add node after' }).click();
  await expect(dock.locator('.path-node')).toHaveCount(nodes + 1);

  // A boolean parameter: the checkbox is a star checkbox in the Add form, the default list, the instance arguments and the insert form.
  await page.getByRole('button', { name: 'Add outlined rectangle' }).click();
  await page.getByRole('button', { name: 'Rectangle layer' }).click();
  await page.getByRole('tab', { name: 'Components' }).click();
  const panel = page.getByRole('region', { name: 'Components' });
  await panel.getByLabel('New component name').fill('tag');
  await panel.getByRole('button', { name: 'Create from selection' }).click();
  const form = panel.getByRole('group', { name: 'Add parameter' });
  await form.getByLabel('Parameter name').fill('shown');
  await form.getByLabel('Type').selectOption('boolean');
  await form.getByLabel('Target field').selectOption('visible');
  await expect(form.getByRole('checkbox', { name: 'Default on' })).toBeChecked();
  await form.getByRole('checkbox', { name: 'Default on' }).uncheck();
  await form.getByRole('button', { name: 'Add parameter' }).click();
  await expect(panel.getByRole('status')).toContainText('Parameter added and bound.');
  await expect(panel.locator('.star-check').first()).toBeVisible();
  const list = panel.locator('.parameter-list');
  await expect(list.getByRole('checkbox', { name: 'Default' })).not.toBeChecked();
  await list.getByRole('checkbox', { name: 'Default' }).check();
  await expect(panel.getByRole('status')).toContainText('Default updated.');
  await expect(list.getByRole('checkbox', { name: 'Default' })).toBeChecked();
  const insert = panel.getByRole('group', { name: /Insert into/ });
  await insert.getByRole('checkbox', { name: 'shown' }).uncheck();
  await insert.getByRole('button', { name: 'Insert instance' }).click();
  await expect(panel.getByRole('status')).toContainText('Instance inserted');
  const instance = panel.getByRole('group', { name: 'Selected instance of tag' });
  await expect(instance.getByRole('checkbox', { name: 'shown' })).not.toBeChecked();
  await instance.getByRole('checkbox', { name: 'shown' }).check();
  await instance.getByRole('button', { name: 'Apply arguments' }).click();
  await expect(panel.getByRole('status')).toContainText('Arguments applied.');
  expect(await axeViolations(page)).toEqual([]);
});

test('Font Lab and Recipe use star controls and keep their accessible names', async ({ page }) => {
  await newIcon(page);
  await page.getByRole('switch', { name: 'Expert mode' }).click();
  await page.getByRole('tab', { name: 'Font' }).click();
  const lab = page.getByRole('region', { name: 'Font Lab' });
  await expect(lab.getByLabel('Family name')).toHaveClass(/star-input/);
  await expect(lab.getByRole('checkbox', { name: 'Ligatures (type the icon name to get the icon)' })).toBeChecked();
  const save = lab.getByRole('button', { name: 'Save glyph mapping for icon-1' });
  await expect(save).toBeVisible();
  expect((await save.textContent())?.trim(), 'the glyph row Save is icon-only').toBe('');
  await expect(lab.getByRole('button', { name: 'Save font settings' })).toContainText('Save font settings');
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('tab', { name: 'Recipe' }).click();
  const recipe = page.getByRole('region', { name: 'Recipe editor' });
  await expect(recipe.getByLabel('Recipe (JSON)')).toHaveClass(/star-input/);
  await expect(recipe.getByRole('button', { name: 'Create icon from recipe' })).toBeEnabled();
  expect(await axeViolations(page)).toEqual([]);
});

test('the command palette is a star dialog: header close button, focus return, reopen right after closing', async ({ page }) => {
  await newIcon(page);
  const commands = page.getByRole('button', { name: 'Commands' });
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await commands.click();
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('combobox', { name: 'Search commands' })).toBeFocused();
  await palette.getByRole('button', { name: 'Close command palette' }).click();
  await expect(palette).toBeHidden();
  await expect(commands).toBeFocused();
  // Reopened in the same task as a close: a fresh dialog, never a stale closed one.
  await commands.evaluate(button => { (button as HTMLElement).click(); (button as HTMLElement).click(); });
  await expect(palette).toBeVisible();
  await palette.press('Escape');
  await expect(palette).toBeHidden();
  await expect(commands).toBeFocused();
  // Closed and reopened in one task: the old dialog's native close event arrives after the reopen and must not close the new one.
  await commands.click();
  await expect(palette).toBeVisible();
  const closeButton = await palette.getByRole('button', { name: 'Close command palette' }).elementHandle();
  const commandsButton = await commands.elementHandle();
  await page.evaluate(([close, open]) => { (close as HTMLElement).click(); (open as HTMLElement).click(); }, [closeButton, commandsButton] as const);
  await page.evaluate(() => new Promise(done => setTimeout(done, 100)));
  await expect(palette).toBeVisible();
  await palette.press('Escape');
  await expect(palette).toBeHidden();
  await expect(commands).toBeFocused();
  // A click on the backdrop closes it too.
  await commands.click();
  await expect(palette).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(palette).toBeHidden();
  expect(await axeViolations(page)).toEqual([]);
});
