import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { contentSecurityPolicy } from '../../deploy/web/headers.mjs';
import { ProjectDispatcher } from '@iconforge/application';
import { AutomationSession, toCallToolResult } from '@iconforge/automation';
import type { SavedProject } from '@iconforge/persistence';

/**
 * WU-39 (S-10, ADR-024): the experimental WebMCP adapter. WebMCP ships in no stable engine, so the model context is a
 * page-level mock; the registration test runs in Chromium (the origin-trial engine), graceful absence on all engines. Covers flagged
 * registration, MCP-identical results, journalled undoable edits, the `webmcp` confirmation policy and graceful absence.
 */
const root = resolve('dist/web/browser');
let server: Server;
let baseUrl: string;
const requested: string[] = [];

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    requested.push(url.pathname);
    const target = resolve(root, `.${url.pathname === '/' ? '/index.html' : url.pathname}`);
    if (!target.startsWith(`${root}/`)) { response.writeHead(404).end(); return; }
    try {
      const content = await readFile(target);
      const type = extname(target) === '.wasm' ? 'application/wasm' : extname(target) === '.js' ? 'text/javascript' : extname(target) === '.css' ? 'text/css' : 'text/html';
      response.writeHead(200, { 'content-type': type, 'content-security-policy': contentSecurityPolicy({ upgradeInsecureRequests: false }) });
      response.end(content);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }); });

async function mockModelContext(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const tools = new Map<string, { execute(input: unknown): Promise<unknown> }>();
    Object.assign(window, { __webmcpTools: tools });
    Object.defineProperty(document, 'modelContext', { configurable: true, value: {
      registerTool: (tool: { name: string; execute(input: unknown): Promise<unknown> }) => { tools.set(tool.name, tool); },
      unregisterTool: (name: string) => { tools.delete(name); },
    } });
  });
}

type CallResult = { isError: boolean; content: { type: string; text: string }[]; structuredContent: Record<string, unknown> };
const call = (page: Page, name: string, input: unknown): Promise<CallResult> => page.evaluate(([tool, args]) =>
  (window as unknown as { __webmcpTools: Map<string, { execute(input: unknown): Promise<unknown> }> }).__webmcpTools.get(tool as string)!
    .execute(args) as Promise<CallResult>, [name, input] as const);
const data = (result: CallResult): any => JSON.parse(result.content[0]!.text);

async function savedProject(page: Page): Promise<SavedProject> {
  return await page.evaluate(async () => {
    const id = localStorage.getItem('iconforge:last-project')!;
    const request = indexedDB.open('iconforge-web-v1');
    const db = await new Promise<IDBDatabase>((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
    const get = db.transaction('projects', 'readonly').objectStore('projects').get(id);
    const row = await new Promise<unknown>((done, fail) => { get.onsuccess = () => done(get.result); get.onerror = () => fail(get.error); });
    db.close();
    return row;
  }) as SavedProject;
}

test('flagged WebMCP registers the MCP tool set, matches MCP results and honours the webmcp confirmation policy', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'WebMCP is a Chromium origin trial; the adapter is engine-neutral and unit-tested');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockModelContext(page);
  await page.goto(`${baseUrl}/?webmcp=1`);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => [...(window as unknown as { __webmcpTools: Map<string, unknown> }).__webmcpTools.keys()]))
    .toEqual(['project_summary', 'list_icons', 'get_icon', 'validate_project', 'import_svg', 'create_icon_from_primitives',
      'apply_set_style', 'apply_fix', 'create_variant', 'compile_profile']);

  const created = await call(page, 'create_icon_from_primitives', { name: 'agent-arrow', shapes: [{ type: 'line', x1: 4, y1: 12, x2: 20, y2: 12 }] });
  expect(created.isError, created.content[0]!.text).toBe(false);
  expect(data(created)).toMatchObject({ status: 'applied', patchSummary: { added: 1 } });
  await expect(page.getByRole('button', { name: 'agent-arrow', exact: true })).toBeVisible();

  // Same results as the stdio MCP adapter over the same (journalled) project.
  const saved = await savedProject(page);
  const project = ProjectDispatcher.replay(saved.snapshot, saved.journal, saved.checkpoint).project!;
  const mcp = new AutomationSession(project, {}, { actor: 'mcp', newId: () => crypto.randomUUID(), now: () => Date.now() });
  const agentIcon = project.icons.find(icon => icon.name === 'agent-arrow')!;
  for (const [name, args] of [['project_summary', {}], ['list_icons', {}], ['validate_project', {}], ['get_icon', { iconId: agentIcon.id }],
    ['compile_profile', { profileName: 'web-svg' }], ['get_icon', { iconId: 'not-a-uuid' }]] as const) {
    expect(await call(page, name, args), name).toEqual(toCallToolResult(await mcp.callTool(name, args)));
  }

  // Batch edits from the webmcp actor need a dry run, then an apply that confirms it.
  const iconIds = project.icons.map(icon => icon.id);
  const refused = await call(page, 'apply_set_style', { iconIds, changes: ['setStrokePolicy'] });
  expect(refused.isError).toBe(true);
  expect(data(refused).error.code).toBe('confirmation.required');
  const preview = data(await call(page, 'apply_set_style', { iconIds, changes: ['setStrokePolicy'], dryRun: true }));
  expect(preview).toMatchObject({ status: 'dry-run', confirmation: { expiresInSeconds: 600 } });
  const applied = await call(page, 'apply_set_style', { iconIds, changes: ['setStrokePolicy'], confirmsDryRun: preview.confirmation.confirmsDryRun });
  expect(applied.isError, applied.content[0]!.text).toBe(false);

  // Agent edits are ordinary journalled commands: Undo reverts them in the UI.
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'agent-arrow', exact: true })).toHaveCount(0);
  expect((await savedProject(page)).journal.map(entry => entry.command.actor.kind)).toContain('webmcp');
  expect(errors).toEqual([]);
});

test('WebMCP is a no-op when the API is absent or the flag is off', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  requested.length = 0;
  await page.goto(`${baseUrl}/?webmcp=1`);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await expect(page.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  expect(await page.evaluate(() => 'modelContext' in document || 'modelContext' in navigator)).toBe(false);
  const chunks = requested.filter(path => path.endsWith('.js'));
  const loaded = await Promise.all(chunks.map(async path => (await readFile(resolve(root, `.${path}`), 'utf8')).includes('tool.input.invalid')));
  expect(loaded.some(Boolean), 'adapter chunk must not load without the API').toBe(false);

  // The API exists but the flag is off: nothing registers.
  const flagOff = await page.context().newPage();
  await mockModelContext(flagOff);
  await flagOff.goto(baseUrl);
  await expect(flagOff.getByRole('button', { name: 'icon-1', exact: true })).toBeVisible();
  expect(await flagOff.evaluate(() => (window as unknown as { __webmcpTools: Map<string, unknown> }).__webmcpTools.size)).toBe(0);
  expect(errors).toEqual([]);
});
